import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { nativeImage } from 'electron'
import { appError } from '@dc/contracts'

export interface OcrItem {
  text: string
  score: number
  box: [number, number, number, number]
}

export interface OcrService {
  recognize(input: { imagePath: string }): Promise<{ items: OcrItem[]; text: string }>
  recognizeVideo(input: { videoPath: string; fps?: number; subtitleZone?: number }): Promise<{ events: { timeSec: number; text: string }[] }>
  available(): boolean
}

const MEAN = [0.485, 0.456, 0.406]
const STD = [0.229, 0.224, 0.225]

type Session = import('onnxruntime-node').InferenceSession

function resolveModelDir(candidates: string[]): string {
  const found = candidates.find((d) => d && existsSync(join(d, 'det.onnx')) && existsSync(join(d, 'rec.onnx')))
  if (!found) throw appError('local', 'NOT_FOUND', '找不到 OCR 模型目录（det.onnx/rec.onnx），可设置 DC_OCR_MODEL')
  return found
}

function loadDict(dir: string): string[] {
  const p = [join(dir, 'ppocr_keys_v1.txt'), join(dir, 'keys.txt')].find((f) => existsSync(f))
  if (!p) throw appError('local', 'NOT_FOUND', '找不到 OCR 字典 ppocr_keys_v1.txt')
  return readFileSync(p, 'utf-8').split(/\r?\n/).filter((l) => l.length > 0)
}

export function createOcrService(opts: { modelDir?: string; candidates?: string[]; ffmpegPath?: string } = {}): OcrService {
  const candidates = [opts.modelDir ?? process.env['DC_OCR_MODEL'] ?? '', ...(opts.candidates ?? [])].filter(Boolean)
  let det: Session | null = null
  let rec: Session | null = null
  let dict: string[] | null = null

  async function init(): Promise<{ det: Session; rec: Session; dict: string[] }> {
    if (det && rec && dict) return { det, rec, dict }
    const ort = await import('onnxruntime-node')
    const dir = resolveModelDir(candidates)
    dict = loadDict(dir)
    det = await ort.InferenceSession.create(join(dir, 'det.onnx'))
    rec = await ort.InferenceSession.create(join(dir, 'rec.onnx'))
    return { det, rec, dict }
  }

  async function recognize({ imagePath }: { imagePath: string }): Promise<{ items: OcrItem[]; text: string }> {
    if (!existsSync(imagePath)) throw appError('validate', 'VALIDATION', `找不到图片：${imagePath}`)
    const img = nativeImage.createFromPath(imagePath)
    if (img.isEmpty()) throw appError('validate', 'VALIDATION', '图片无法解码')
    const size = img.getSize()
    const bmp = img.toBitmap() // BGRA
    const ort = await import('onnxruntime-node')
    const { det: detS, rec: recS, dict: keys } = await init()

    // 1) det: 等比缩放到 max side 960，且为 32 的倍数
    const maxSide = 960
    const scale0 = Math.min(1, maxSide / Math.max(size.width, size.height))
    const W = Math.max(32, Math.round((size.width * scale0) / 32) * 32)
    const H = Math.max(32, Math.round((size.height * scale0) / 32) * 32)
    const detInput = new Float32Array(3 * H * W)
    for (let y = 0; y < H; y++) {
      const sy = Math.min(size.height - 1, Math.floor((y * size.height) / H))
      for (let x = 0; x < W; x++) {
        const sx = Math.min(size.width - 1, Math.floor((x * size.width) / W))
        const o = (sy * size.width + sx) * 4
        const r = bmp[o + 2]! / 255
        const g = bmp[o + 1]! / 255
        const b = bmp[o]! / 255
        const idx = y * W + x
        detInput[idx] = (r - MEAN[0]!) / STD[0]!
        detInput[H * W + idx] = (g - MEAN[1]!) / STD[1]!
        detInput[2 * H * W + idx] = (b - MEAN[2]!) / STD[2]!
      }
    }
    const detOut = await detS.run({ x: new ort.Tensor('float32', detInput, [1, 3, H, W]) })
    const prob = detOut[detS.outputNames[0]!]!.data as Float32Array
    const pw = W
    const ph = H

    // 2) 阈值 + 连通域找文本框
    const th = 0.3
    const visited = new Uint8Array(pw * ph)
    const boxes: { x0: number; y0: number; x1: number; y1: number; score: number }[] = []
    const stack: number[] = []
    for (let i = 0; i < prob.length; i++) {
      if (prob[i]! < th || visited[i]) continue
      stack.length = 0
      stack.push(i)
      visited[i] = 1
      let minX = pw
      let minY = ph
      let maxX = 0
      let maxY = 0
      let sum = 0
      let n = 0
      while (stack.length) {
        const p = stack.pop()!
        const y = Math.floor(p / pw)
        const x = p - y * pw
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
        sum += prob[p]!
        n++
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1]
        ] as const) {
          const nx = x + dx
          const ny = y + dy
          if (nx < 0 || ny < 0 || nx >= pw || ny >= ph) continue
          const np = ny * pw + nx
          if (!visited[np] && prob[np]! >= th) {
            visited[np] = 1
            stack.push(np)
          }
        }
      }
      if (n < 8) continue
      const score = sum / n
      if (score < 0.45) continue
      if ((maxX - minX) < 4 || (maxY - minY) < 4) continue
      // 扩展到原图坐标（det 缩放 + unclip 近似 30%）
      const padX = (maxX - minX) * 0.08 + 4
      const padY = (maxY - minY) * 0.55 + 4
      const sx = size.width / pw
      const sy = size.height / ph
      boxes.push({
        x0: Math.max(0, Math.floor((minX - padX) * sx)),
        y0: Math.max(0, Math.floor((minY - padY) * sy)),
        x1: Math.min(size.width, Math.ceil((maxX + padX) * sx)),
        y1: Math.min(size.height, Math.ceil((maxY + padY) * sy)),
        score
      })
    }
    boxes.sort((a, b) => (Math.abs(a.y0 - b.y0) > 10 ? a.y0 - b.y0 : a.x0 - b.x0))

    // 3) rec
    const items: OcrItem[] = []
    for (const b of boxes) {
      const cw = Math.max(1, b.x1 - b.x0)
      const ch = Math.max(1, b.y1 - b.y0)
      const recH = 48
      const recW = Math.min(640, Math.max(16, Math.round((cw / ch) * recH)))
      const input = new Float32Array(3 * recH * recW)
      for (let y = 0; y < recH; y++) {
        const sy = b.y0 + Math.min(ch - 1, Math.floor((y * ch) / recH))
        for (let x = 0; x < recW; x++) {
          const sx = b.x0 + Math.min(cw - 1, Math.floor((x * cw) / recW))
          const o = (sy * size.width + sx) * 4
          const idx = y * recW + x
          input[idx] = (bmp[o + 2]! / 255 - 0.5) / 0.5
          input[recH * recW + idx] = (bmp[o + 1]! / 255 - 0.5) / 0.5
          input[2 * recH * recW + idx] = (bmp[o]! / 255 - 0.5) / 0.5
        }
      }
      const out = await recS.run({ x: new ort.Tensor('float32', input, [1, 3, recH, recW]) })
      const data = out[recS.outputNames[0]!]!
      const dims = data.dims as number[]
      const T = dims[1]!
      const C = dims[2]!
      const raw = data.data as Float32Array
      let prev = -1
      let text = ''
      let confSum = 0
      let confN = 0
      for (let t = 0; t < T; t++) {
        let best = 0
        let bestI = 0
        for (let c = 0; c < C; c++) {
          const v = raw[t * C + c]!
          if (v > best) {
            best = v
            bestI = c
          }
        }
        if (bestI !== 0 && bestI !== prev) {
          const ch2 = keys[bestI - 1]
          if (ch2) text += ch2
          confSum += best
          confN++
        }
        prev = bestI
        if (bestI === 0 && t > T / 2 && confN > 0) {
          // 允许中间空白，不提前结束
        }
      }
      if (text.trim()) items.push({ text: text.trim(), score: confN ? confSum / confN : 0, box: [b.x0, b.y0, b.x1, b.y1] })
    }
    return { items, text: items.map((i) => i.text).join('\n') }
  }

  async function recognizeVideo({
    videoPath,
    fps = 1,
    subtitleZone = 0.7
  }: {
    videoPath: string
    fps?: number
    subtitleZone?: number
  }): Promise<{ events: { timeSec: number; text: string }[] }> {
    if (!existsSync(videoPath)) throw appError('validate', 'VALIDATION', `找不到视频：${videoPath}`)
    const ff = opts.ffmpegPath ?? process.env['DC_FFMPEG'] ?? 'ffmpeg'
    const { mkdtempSync, rmSync, readdirSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { execFile } = await import('node:child_process')
    const dir = mkdtempSync(join(tmpdir(), 'dc-ocr-'))
    try {
      await new Promise<void>((resolve, reject) => {
        execFile(ff, ['-v', 'error', '-i', videoPath, '-vf', `fps=${fps}`, '-y', join(dir, 'f-%05d.png')], (e) =>
          e ? reject(appError('run', 'PROVIDER_ERROR', `抽帧失败：${e.message}`)) : resolve()
        )
      })
      const frames = readdirSync(dir)
        .filter((f) => f.endsWith('.png'))
        .sort()
      const events: { timeSec: number; text: string }[] = []
      for (let i = 0; i < frames.length; i++) {
        const r = await recognize({ imagePath: join(dir, frames[i]!) })
        const img = nativeImage.createFromPath(join(dir, frames[i]!))
        const h = img.getSize().height
        const zoneText = r.items
          .filter((it) => it.box[1] >= h * subtitleZone)
          .map((it) => it.text)
          .join(' ')
          .trim()
        if (zoneText.length >= 2 && zoneText !== events[events.length - 1]?.text) {
          events.push({ timeSec: Number((i / fps).toFixed(2)), text: zoneText })
        }
      }
      return { events }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  return {
    recognize,
    recognizeVideo,
    available() {
      try {
        return candidates.some((d) => existsSync(join(d, 'det.onnx')))
      } catch {
        return false
      }
    }
  }
}
