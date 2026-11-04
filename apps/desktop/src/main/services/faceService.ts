import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { nativeImage } from 'electron'
import { appError } from '@dc/contracts'

export interface FaceItem {
  box: [number, number, number, number]
  detScore: number
  embedding: number[]
}

export interface FaceService {
  detect(input: { imagePath: string }): Promise<FaceItem[]>
  compare(input: { a: string; b: string }): Promise<{ similarity: number; same: boolean; faces: [number, number] }>
  available(): boolean
}

const ARCFACE_TEMPLATE: [number, number][] = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041]
]
const STH = 112

function similarityTransform(src: [number, number][], dst: [number, number][]): number[] {
  // 最小二乘求相似变换 [a b tx; c d ty]（不含透视）
  const n = src.length
  let Sxx = 0
  let Sxy = 0
  let Syy = 0
  let Sx = 0
  let Sy = 0
  let Sdx = 0
  let Sdy = 0
  let Sxd = 0
  let Syd = 0
  let Sxu = 0
  let Syu = 0
  for (let i = 0; i < n; i++) {
    const [x, y] = src[i]!
    const [u, v] = dst[i]!
    Sxx += x * x
    Sxy += x * y
    Syy += y * y
    Sx += x
    Sy += y
    Sdx += u
    Sdy += v
    Sxd += x * u
    Syd += y * u
    Sxu += x * v
    Syu += y * v
  }
  // 解 [x y 1] * [a c tx] = u 与 [x y 1] * [b d ty] = v
  const A = [
    [Sxx, Sxy, Sx],
    [Sxy, Syy, Sy],
    [Sx, Sy, n]
  ]
  const solve = (B: number[]): number[] => {
    const m = A.map((r, i) => [...r, B[i]!])
    for (let i = 0; i < 3; i++) {
      let p = i
      for (let k = i + 1; k < 3; k++) if (Math.abs(m[k]![i]!) > Math.abs(m[p]![i]!)) p = k
      ;[m[i], m[p]] = [m[p]!, m[i]!]
      const piv = m[i]![i]!
      if (Math.abs(piv) < 1e-9) return [0, 0, 0]
      for (let j = i; j < 4; j++) m[i]![j] = m[i]![j]! / piv
      for (let k = 0; k < 3; k++) {
        if (k === i) continue
        const f = m[k]![i]!
        for (let j = i; j < 4; j++) m[k]![j] = m[k]![j]! - f * m[i]![j]!
      }
    }
    return [m[0]![3]!, m[1]![3]!, m[2]![3]!]
  }
  const [a, c, tx] = solve([Sxd, Syd, Sdx])
  const [b, d, ty] = solve([Sxu, Syu, Sdy])
  return [a!, b!, tx!, c!, d!, ty!]
}

function warp(
  bmp: Buffer,
  w: number,
  h: number,
  m: number[],
  outW = STH,
  outH = STH
): Float32Array {
  const out = new Float32Array(3 * outW * outH)
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      // inverse affine (m maps src -> dst); approximate inverse via solving 2x2
      const a = m[0]!
      const b = m[1]!
      const tx = m[2]!
      const c = m[3]!
      const d = m[4]!
      const ty = m[5]!
      const det = a * d - b * c
      if (Math.abs(det) < 1e-9) continue
      const dx = x - tx
      const dy = y - ty
      const sx = (d * dx - b * dy) / det
      const sy = (-c * dx + a * dy) / det
      const x0 = Math.floor(sx)
      const y0 = Math.floor(sy)
      if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) continue
      const fx = sx - x0
      const fy = sy - y0
      const idx = y * outW + x
      for (let ch = 0; ch < 3; ch++) {
        const p = (yy: number, xx: number): number => bmp[(yy * w + xx) * 4 + (2 - ch)]!
        const v00 = p(y0, x0)
        const v10 = p(y0, x0 + 1)
        const v01 = p(y0 + 1, x0)
        const v11 = p(y0 + 1, x0 + 1)
        const v = v00 * (1 - fx) * (1 - fy) + v10 * fx * (1 - fy) + v01 * (1 - fx) * fy + v11 * fx * fy
        out[ch * outW * outH + idx] = v
      }
    }
  }
  return out
}

function nms<T extends { box: [number, number, number, number]; score: number }>(items: T[], iouTh: number): T[] {
  const sorted = [...items].sort((a, b) => b.score - a.score)
  const keep: T[] = []
  for (const it of sorted) {
    let ok = true
    for (const k of keep) {
      const [ax1, ay1, ax2, ay2] = it.box
      const [bx1, by1, bx2, by2] = k.box
      const ix = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1))
      const iy = Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1))
      const inter = ix * iy
      const areaA = (ax2 - ax1) * (ay2 - ay1)
      const areaB = (bx2 - bx1) * (by2 - by1)
      if (inter / Math.max(1e-6, areaA + areaB - inter) > iouTh) {
        ok = false
        break
      }
    }
    if (ok) keep.push(it)
  }
  return keep
}

export function createFaceService(opts: { modelDir?: string; candidates?: string[] } = {}): FaceService {
  const candidates = [opts.modelDir ?? process.env['DC_FACE_MODEL'] ?? '', ...(opts.candidates ?? [])].filter(Boolean)
  let det: import('onnxruntime-node').InferenceSession | null = null
  let emb: import('onnxruntime-node').InferenceSession | null = null
  const dir = (): string => {
    const f = candidates.find((d) => d && existsSync(join(d, 'yunet.onnx')) && existsSync(join(d, 'w600k_r50.onnx')))
    if (!f) throw appError('local', 'NOT_FOUND', '找不到人脸模型（det_10g.onnx / w600k_r50.onnx），可设置 DC_FACE_MODEL')
    return f
  }
  async function init(): Promise<{ det: import('onnxruntime-node').InferenceSession; emb: import('onnxruntime-node').InferenceSession }> {
    if (det && emb) return { det, emb }
    const ort = await import('onnxruntime-node')
    const d = dir()
    det = await ort.InferenceSession.create(join(d, 'yunet.onnx'))
    emb = await ort.InferenceSession.create(join(d, 'w600k_r50.onnx'))
    return { det, emb }
  }

  async function detectOn(bmp: Buffer, w: number, h: number): Promise<{ faces: FaceItem[]; kps: [number, number][][] }> {
    const ort = await import('onnxruntime-node')
    const { det: ds } = await init()
    const scale = 640 / Math.max(w, h)
    const nw = Math.round(w * scale)
    const nh = Math.round(h * scale)
    const canvas = new Float32Array(3 * 640 * 640)
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        const sx = Math.min(w - 1, Math.floor(x / scale))
        const sy = Math.min(h - 1, Math.floor(y / scale))
        const o = (sy * w + sx) * 4
        const idx = y * 640 + x
        canvas[idx] = bmp[o]!
        canvas[640 * 640 + idx] = bmp[o + 1]!
        canvas[2 * 640 * 640 + idx] = bmp[o + 2]!
      }
    }
    const out = await ds.run({ [ds.inputNames[0]!]: new ort.Tensor('float32', canvas, [1, 3, 640, 640]) })
    const names = ds.outputNames
    const byStride = (prefix: string): { idx: number; shape: number[] } | null => {
      const i = names.findIndex((n) => n.startsWith(prefix))
      if (i < 0) return null
      return { idx: i, shape: Array.from(out[names[i]!]!.dims as unknown as number[]) }
    }
    const raw: { box: [number, number, number, number]; score: number; kps: [number, number][] }[] = []
    for (const stride of [8, 16, 32]) {
      const clsN = byStride(`cls_${stride}`)
      const objN = byStride(`obj_${stride}`)
      const bboxN = byStride(`bbox_${stride}`)
      const kpsN = byStride(`kps_${stride}`)
      if (!clsN || !objN || !bboxN || !kpsN) continue
      const cls = out[names[clsN.idx]!]!.data as Float32Array
      const obj = out[names[objN.idx]!]!.data as Float32Array
      const bbox = out[names[bboxN.idx]!]!.data as Float32Array
      const kps = out[names[kpsN.idx]!]!.data as Float32Array
      const cols = 640 / stride
      const n = cls.length
      for (let i = 0; i < n; i++) {
        const score = Math.sqrt(Math.max(0, cls[i]!) * Math.max(0, obj[i]!))
        if (score < 0.5) continue
        const cx = ((i % cols) + bbox[i * 4]!) * stride
        const cy = (Math.floor(i / cols) + bbox[i * 4 + 1]!) * stride
        const bw = Math.exp(bbox[i * 4 + 2]!) * stride
        const bh = Math.exp(bbox[i * 4 + 3]!) * stride
        const x1 = cx - bw / 2
        const y1 = cy - bh / 2
        const pts: [number, number][] = []
        for (let k = 0; k < 5; k++) {
          pts.push([((i % cols) + kps[i * 10 + k * 2]!) * stride, (Math.floor(i / cols) + kps[i * 10 + k * 2 + 1]!) * stride])
        }
        raw.push({ box: [x1, y1, x1 + bw, y1 + bh], score, kps: pts })
      }
    }
    const kept = nms(raw, 0.3).slice(0, 8)
    if (kept.length === 0) throw appError('run', 'PROVIDER_ERROR', '未检测到人脸')
    const toOrig = (p: [number, number]): [number, number] => [p[0] / scale, p[1] / scale]
    return {
      faces: kept.map((d) => ({
        box: [d.box[0] / scale, d.box[1] / scale, d.box[2] / scale, d.box[3] / scale] as [number, number, number, number],
        detScore: d.score,
        embedding: []
      })),
      kps: kept.map((d) => d.kps.map(toOrig))
    }
  }

  async function embed(bmp: Buffer, w: number, h: number, kps: [number, number][]): Promise<number[]> {
    const ort = await import('onnxruntime-node')
    const { emb: es } = await init()
    const m = similarityTransform(kps, ARCFACE_TEMPLATE)
    const rgb = warp(bmp, w, h, m)
    const input = new Float32Array(3 * STH * STH)
    for (let i = 0; i < STH * STH * 3; i++) input[i] = (rgb[i]! - 127.5) / 127.5
    const out = await es.run({ [es.inputNames[0]!]: new ort.Tensor('float32', input, [1, 3, STH, STH]) })
    const v = Array.from(out[es.outputNames[0]!]!.data as Float32Array)
    const norm = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1
    return v.map((x) => x / norm)
  }

  async function detect({ imagePath }: { imagePath: string }): Promise<FaceItem[]> {
    if (!existsSync(imagePath)) throw appError('validate', 'VALIDATION', `找不到图片：${imagePath}`)
    const img = nativeImage.createFromPath(imagePath)
    if (img.isEmpty()) throw appError('validate', 'VALIDATION', '图片无法解码')
    const size = img.getSize()
    const bmp = img.toBitmap()
    const { faces, kps } = await detectOn(bmp, size.width, size.height)
    for (let i = 0; i < faces.length; i++) faces[i]!.embedding = await embed(bmp, size.width, size.height, kps[i]!)
    return faces
  }

  async function compare({ a, b }: { a: string; b: string }): Promise<{ similarity: number; same: boolean; faces: [number, number] }> {
    const fa = await detect({ imagePath: a })
    const fb = await detect({ imagePath: b })
    if (!fa.length || !fb.length) throw appError('run', 'PROVIDER_ERROR', '图片中未检测到人脸')
    const x = fa[0]!.embedding
    const y = fb[0]!.embedding
    let dot = 0
    for (let i = 0; i < Math.min(x.length, y.length); i++) dot += x[i]! * y[i]!
    return { similarity: dot, same: dot >= 0.4, faces: [fa.length, fb.length] }
  }

  return {
    detect,
    compare,
    available() {
      return candidates.some((d) => existsSync(join(d, 'det_10g.onnx')))
    }
  }
}
