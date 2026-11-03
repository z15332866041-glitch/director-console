import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { appError, err, ok } from '@dc/contracts'
import type { Result } from '@dc/contracts'

export interface SidecarOptions {
  pythonPath?: string
  scriptPath: string
  timeoutMs?: number
  env?: NodeJS.ProcessEnv
}

interface Pending {
  resolve: (r: Result<unknown>) => void
  timer: NodeJS.Timeout
}

export interface Sidecar {
  request(method: string, params?: unknown): Promise<Result<unknown>>
  ping(): Promise<Result<{ pong: boolean; version: string }>>
  close(): void
}

export function createSidecar(opts: SidecarOptions): Sidecar {
  const python = opts.pythonPath ?? process.env['DC_PYTHON'] ?? 'python'
  const timeoutMs = opts.timeoutMs ?? 30_000
  const child: ChildProcess = spawn(python, [opts.scriptPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ...(opts.env ?? {}) }
  })
  let seq = 0
  let stderr = ''
  const pending = new Map<number, Pending>()
  let buffer = ''

  function failAll(code: string, message: string): void {
    for (const [, p] of pending) {
      clearTimeout(p.timer)
      p.resolve(err(appError('run', code as never, message)))
    }
    pending.clear()
  }

  child.stderr?.on('data', (d: Buffer) => {
    stderr = (stderr + d.toString()).slice(-4000)
  })
  child.on('exit', (code) => {
    failAll('PROVIDER_ERROR', `sidecar 退出（${code ?? '?'}）${stderr ? `：${stderr.slice(0, 300)}` : ''}`)
  })
  child.on('error', (e) => {
    failAll('PROVIDER_ERROR', `sidecar 启动失败：${e.message}`)
  })

  child.stdout?.on('data', (d: Buffer) => {
    buffer += d.toString()
    let idx = buffer.indexOf('\n')
    while (idx >= 0) {
      const line = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      if (line) {
        try {
          const msg = JSON.parse(line) as { id: number; result?: unknown; error?: { code: number; message: string } }
          const p = pending.get(msg.id)
          if (p) {
            pending.delete(msg.id)
            clearTimeout(p.timer)
            if (msg.error) {
              p.resolve(err(appError('run', 'PROVIDER_ERROR', `sidecar: ${msg.error.message}`)))
            } else {
              p.resolve(ok(msg.result))
            }
          }
        } catch {
          // 忽略非 JSON 行
        }
      }
      idx = buffer.indexOf('\n')
    }
  })

  return {
    request(method, params) {
      const id = ++seq
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          resolve(err(appError('run', 'TIMEOUT', `sidecar 请求超时：${method}`, { retryable: true })))
        }, timeoutMs)
        pending.set(id, { resolve, timer })
        child.stdin?.write(JSON.stringify({ id, method, params: params ?? {} }) + '\n')
      })
    },
    async ping() {
      const r = await this.request('ping')
      return r.ok ? ok(r.data as { pong: boolean; version: string }) : r
    },
    close() {
      child.kill()
    }
  }
}
