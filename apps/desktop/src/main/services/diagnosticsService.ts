import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statfsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { SecretInfo } from '@dc/contracts'

export interface DiagItem {
  name: string
  ok: boolean
  detail: string
  hint?: string
  /** 可选能力：不影响基本流程 */
  optional?: boolean
}

export interface DiagPaths {
  ocr: string[]
  face: string[]
  asrModel: string[]
  ffmpeg: string[]
  python: string[]
}

export interface DiagnosticsService {
  run(input: { projectPath?: string }): Promise<{ items: DiagItem[]; okCount: number; failCount: number }>
  exportBundle(input: { projectPath?: string }): Promise<{ file: string }>
}

function firstExisting(list: string[]): string | null {
  for (const p of list) {
    if (p === 'python' || p === 'ffmpeg') return p
    if (p && existsSync(p)) return p
  }
  return null
}

export function createDiagnosticsService(deps: {
  getDb: (path: string) => DatabaseSync | null
  pingSidecar: () => Promise<{ ok: boolean; version?: string; message?: string }>
  listKeys: () => SecretInfo[]
  templatesDir: () => string
  paths: () => DiagPaths
  logsDir?: () => string
  llmConfig?: () => unknown
}): DiagnosticsService {
  const redact = (text: string): string =>
    text.replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***').replace(/(Bearer\s+)[A-Za-z0-9._-]{8,}/gi, '$1***')

  return {
    async run({ projectPath }) {
      const items: DiagItem[] = []
      const add = (name: string, ok: boolean, detail: string, hint?: string, optional?: boolean): void => {
        items.push({ name, ok, detail, ...(hint ? { hint } : {}), ...(optional ? { optional } : {}) })
      }

      add(
        'Electron',
        true,
        `${process.versions['electron'] ?? '—'} / Node ${process.versions.node} / Chromium ${process.versions.chrome ?? '—'}`
      )

      try {
        const out = execFileSync('git', ['--version'], { encoding: 'utf-8' }).trim()
        add('Git', true, out)
      } catch (e) {
        add('Git', false, `不可用：${e instanceof Error ? e.message : String(e)}`, '安装 Git 并确认在 PATH 中')
      }

      const ping = await deps.pingSidecar()
      add('Python sidecar', ping.ok, ping.ok ? `pong ${ping.version ?? ''}` : (ping.message ?? '无响应'), '重装应用或查看安装目录下 sidecar', true)

      const tpl = deps.templatesDir()
      add('模板目录', existsSync(join(tpl, 'styles')), tpl)

      // 密钥：逐个检查，缺什么直接说
      const keys = deps.listKeys().map((k) => k.provider) as string[]
      const need: { id: string; label: string; hint: string }[] = [
        { id: 'openai', label: 'LLM / VLM', hint: '设置页填 OpenAI 兼容 Key（opencode go / 智谱 / 通义等）' },
        { id: 'runninghub', label: 'RunningHub', hint: '设置页填 RunningHub API Key，用于视频生成' },
        { id: 'agnes', label: 'Agnes', hint: '设置页填 Agnes Key，用于生图' }
      ]
      for (const n of need) {
        add(`密钥 · ${n.label}`, keys.includes(n.id), keys.includes(n.id) ? '已保存' : '未配置', n.hint)
      }

      const paths = deps.paths()
      const ocr = firstExisting(paths.ocr)
      add('OCR 模型', Boolean(ocr), ocr ?? '未找到 det.onnx/rec.onnx', '随安装包分发；也可用 DC_OCR_MODEL 指定目录')
      const face = firstExisting(paths.face)
      add('人脸模型', Boolean(face), face ?? '未找到 yunet.onnx/w600k_r50.onnx', '随安装包分发；也可用 DC_FACE_MODEL 指定目录')
      const asrModel = firstExisting(paths.asrModel)
      add('ASR 模型', Boolean(asrModel), asrModel ?? '未找到 SenseVoice', '把 SenseVoice 放到纯 ASCII 路径，并用 DC_ASR_MODEL 指定')
      const python = firstExisting(paths.python)
      add('ASR Python', Boolean(python), python ?? '未找到带 funasr 的 Python', '设置 DC_ASR_PYTHON 指向可用 Python')
      const ffmpeg = firstExisting(paths.ffmpeg)
      add('ffmpeg', Boolean(ffmpeg), ffmpeg ?? '未找到', '设置 DC_FFMPEG，或把 ffmpeg 放进 PATH')

      if (projectPath) {
        const db = deps.getDb(projectPath)
        if (db) {
          const v = db.prepare('PRAGMA user_version').get() as { user_version: number }
          add('项目数据库', true, `user_version=${v.user_version}`)
        } else {
          add('项目数据库', false, '未能打开 app.db', '重新打开项目')
        }
        try {
          const fs = statfsSync(projectPath)
          const freeGb = (Number(fs.bavail) * Number(fs.bsize)) / 1024 ** 3
          add('磁盘剩余', freeGb > 2, `${freeGb.toFixed(1)} GB`, freeGb > 2 ? undefined : '清理磁盘，至少留 2GB')
        } catch (e) {
          add('磁盘剩余', false, String(e))
        }
      } else {
        add('项目', false, '未打开项目，跳过数据库/磁盘检查', undefined, true)
      }

      const failCount = items.filter((i) => !i.ok && !i.optional).length
      const optionalFail = items.filter((i) => !i.ok && i.optional).length
      return { items, okCount: items.filter((i) => i.ok).length, failCount, optionalFail }
    },

    async exportBundle({ projectPath }) {
      const run = await this.run({ ...(projectPath ? { projectPath } : {}) })
      let logTail = ''
      try {
        const dir = deps.logsDir?.()
        if (dir) {
          const p = join(dir, 'app.log')
          if (existsSync(p)) {
            const raw = readFileSync(p, 'utf-8')
            logTail = raw.split(/\r?\n/).slice(-300).join('\n')
          }
        }
      } catch {
        logTail = ''
      }
      const payload = {
        at: new Date().toISOString(),
        versions: {
          electron: process.versions['electron'],
          node: process.versions.node,
          chrome: process.versions.chrome,
          app: process.env['npm_package_version'] ?? '0.1.0'
        },
        paths: deps.paths(),
        items: run.items,
        llm: deps.llmConfig?.() ?? null,
        logTail: redact(logTail)
      }
      const dir = projectPath ? join(projectPath, '诊断') : deps.logsDir?.() ?? deps.templatesDir()
      mkdirSync(dir, { recursive: true })
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const file = join(dir, `诊断-${stamp}.json`)
      writeFileSync(file, redact(JSON.stringify(payload, null, 2)), 'utf-8')
      return { file }
    }
  }
}
