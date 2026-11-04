import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { appError } from '@dc/contracts'

export interface AsrService {
  transcribe(input: { mediaPath: string }): Promise<{ text: string }>
}

function withEnv(envName: string, list: string[]): string[] {
  const env = process.env[envName]
  return env ? [env, ...list] : list
}

export function createAsrService(opts: {
  scriptPath: string
  run?: (python: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>
}): AsrService {
  const run =
    opts.run ??
    ((python, args) =>
      new Promise((resolve) => {
        execFile(
          python,
          args,
          { timeout: 10 * 60_000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' } },
          (err, stdout, stderr) => {
          resolve({ code: err ? 1 : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
        })
      }))

  return {
    async transcribe({ mediaPath }) {
      if (!existsSync(mediaPath)) throw appError('validate', 'VALIDATION', `找不到媒体文件：${mediaPath}`)
      const python = withEnv('DC_ASR_PYTHON', [
        'D:\\dev\\asr-runtime\\runtime\\python.exe',
        'python'
      ]).find((p) => p === 'python' || existsSync(p))
      const model = withEnv('DC_ASR_MODEL', [
        join(process.env['LOCALAPPDATA'] ?? '', 'director-console', 'models', 'sensevoice'),
        'D:\\work\\.tmp\\models\\sensevoice'
      ]).find((p) => existsSync(p))
      if (!python) throw appError('local', 'NOT_FOUND', '找不到可用的 Python（可设置 DC_ASR_PYTHON）')
      if (!model) {
        throw appError('local', 'NOT_FOUND', '找不到 SenseVoice 模型目录（可设置 DC_ASR_MODEL；目录必须是纯 ASCII 路径）')
      }
      const r = await run(python, [opts.scriptPath, '--input', mediaPath, '--model', model])
      const line = r.stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? ''
      try {
        const j = JSON.parse(line) as { ok?: boolean; text?: string; error?: string }
        if (!j.ok) throw appError('run', 'PROVIDER_ERROR', `转写失败：${j.error ?? '未知错误'}`)
        // 兜底：清掉 SenseVoice 的情绪/语种标签，避免污染台词对账
        return { text: (j.text ?? '').replace(/<\|[^|]*\|>/g, '').trim() }
      } catch (e) {
        if (e && typeof e === 'object' && 'code' in e) throw e
        throw appError('run', 'PROVIDER_ERROR', `转写输出无法解析：${r.stderr.slice(-200) || line.slice(-200)}`)
      }
    }
  }
}
