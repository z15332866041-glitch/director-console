import { app } from 'electron'
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { redact, redactFields } from './redact'

const MAX_BYTES = 5 * 1024 * 1024
const KEEP = 5

let logFile: string | null = null
let logDirPath: string | null = null

export function initLogger(): void {
  logDirPath = app.getPath('logs')
  if (!existsSync(logDirPath)) mkdirSync(logDirPath, { recursive: true })
  logFile = join(logDirPath, 'app.log')
  rotateIfNeeded()
}

function rotateIfNeeded(): void {
  if (!logFile || !logDirPath) return
  try {
    if (existsSync(logFile) && statSync(logFile).size > MAX_BYTES) {
      for (let i = KEEP - 1; i >= 1; i--) {
        const from = `${logFile}.${i}`
        const to = `${logFile}.${i + 1}`
        if (existsSync(from)) renameSync(from, to)
      }
      renameSync(logFile, `${logFile}.1`)
    }
  } catch {
    // 日志失败不能影响主流程
  }
}

type Level = 'info' | 'warn' | 'error'

export function log(level: Level, message: string, meta?: unknown): void {
  const line = JSON.stringify({
    t: new Date().toISOString(),
    level,
    msg: redact(message),
    meta: meta === undefined ? undefined : redactFields(meta)
  })
  if (!logFile) {
    process.stderr.write(line + '\n')
    return
  }
  try {
    appendFileSync(logFile, line + '\n', 'utf-8')
  } catch {
    process.stderr.write(line + '\n')
  }
}
