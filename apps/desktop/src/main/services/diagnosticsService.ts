import { execFileSync } from 'node:child_process'
import { existsSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { SecretInfo } from '@dc/contracts'

export interface DiagItem {
  name: string
  ok: boolean
  detail: string
}

export interface DiagnosticsService {
  run(input: { projectPath?: string }): Promise<{ items: DiagItem[]; okCount: number; failCount: number }>
}

export function createDiagnosticsService(deps: {
  getDb: (path: string) => DatabaseSync | null
  pingSidecar: () => Promise<{ ok: boolean; version?: string; message?: string }>
  listKeys: () => SecretInfo[]
  templatesDir: () => string
}): DiagnosticsService {
  return {
    async run({ projectPath }) {
      const items: DiagItem[] = []
      const add = (name: string, ok: boolean, detail: string): void => {
        items.push({ name, ok, detail })
      }

      add('Electron', true, `${process.versions['electron'] ?? '—'} / Node ${process.versions.node} / Chromium ${process.versions.chrome ?? '—'}`)

      try {
        const out = execFileSync('git', ['--version'], { encoding: 'utf-8' }).trim()
        add('Git', true, out)
      } catch (e) {
        add('Git', false, `不可用：${e instanceof Error ? e.message : String(e)}`)
      }

      const ping = await deps.pingSidecar()
      add('Python sidecar', ping.ok, ping.ok ? `pong ${ping.version ?? ''}` : (ping.message ?? '无响应'))

      const tpl = deps.templatesDir()
      add('模板目录', existsSync(join(tpl, 'styles')), tpl)

      const keys = deps.listKeys()
      const present = keys.map((k) => k.provider)
      add('供应商密钥', present.length > 0, present.length ? present.join(' / ') : '一个都没填')

      if (projectPath) {
        const db = deps.getDb(projectPath)
        if (db) {
          const v = db.prepare('PRAGMA user_version').get() as { user_version: number }
          add('项目数据库', true, `user_version=${v.user_version}`)
        } else {
          add('项目数据库', false, '未能打开 app.db')
        }
        try {
          const fs = statfsSync(projectPath)
          const freeGb = (Number(fs.bavail) * Number(fs.bsize)) / 1024 ** 3
          add('磁盘剩余', freeGb > 2, `${freeGb.toFixed(1)} GB`)
        } catch (e) {
          add('磁盘剩余', false, String(e))
        }
      } else {
        add('项目', false, '未打开项目，跳过数据库/磁盘检查')
      }

      const failCount = items.filter((i) => !i.ok).length
      return { items, okCount: items.length - failCount, failCount }
    }
  }
}
