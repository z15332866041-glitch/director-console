import { existsSync, mkdirSync, copyFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import { MIGRATIONS } from './schema'

export const DB_DIR = '.director'
export const DB_FILE = 'app.db'

function currentVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined
  return row?.user_version ?? 0
}

function migrate(db: DatabaseSync, dbPath: string, existed: boolean): void {
  const target = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0
  const from = currentVersion(db)
  if (from >= target) return

  if (existed && from > 0) {
    try {
      copyFileSync(dbPath, `${dbPath}.bak`)
    } catch (e) {
      throw appError('local', 'DB_MIGRATION_FAILED', `备份失败：${String(e)}`)
    }
  }

  for (const m of MIGRATIONS) {
    if (m.version <= from) continue
    db.exec('BEGIN')
    try {
      db.exec(m.sql)
      db.exec(`PRAGMA user_version = ${m.version}`)
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw appError('local', 'DB_MIGRATION_FAILED', `迁移 ${m.version} 失败：${String(e)}`)
    }
  }
}

export function openDatabase(dbPath: string): DatabaseSync {
  const existed = existsSync(dbPath)
  try {
    mkdirSync(dirname(dbPath), { recursive: true })
    const db = new DatabaseSync(dbPath)
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA foreign_keys = ON')
    migrate(db, dbPath, existed)
    return db
  } catch (e) {
    if (e && typeof e === 'object' && 'code' in e) throw e
    throw appError('local', 'DB_MIGRATION_FAILED', String(e))
  }
}
