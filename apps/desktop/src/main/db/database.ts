import { existsSync, mkdirSync, copyFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import { MIGRATIONS } from './schema'
import type { Migration } from './schema'

export const DB_DIR = '.director'
export const DB_FILE = 'app.db'

function currentVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined
  return row?.user_version ?? 0
}

/**
 * 重建表迁移（rebuild）必须在事务外先关外键：DROP 父表时 SQLite 会隐式删行，
 * 开着外键会直接报 FOREIGN KEY constraint failed。迁移提交前用
 * PRAGMA foreign_key_check 自检，有悬挂引用就回滚，保证子表仍指向 segment(id) 且不丢数据。
 */
function assertionAfterRebuild(db: DatabaseSync, migration: Migration): void {
  const violations = db.prepare('PRAGMA foreign_key_check').all()
  if (violations.length > 0) {
    throw new Error(
      `迁移 ${migration.version} 后外键自检失败：${JSON.stringify(violations.slice(0, 3))}`
    )
  }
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
    if (m.rebuild) db.exec('PRAGMA foreign_keys = OFF')
    db.exec('BEGIN')
    try {
      db.exec(m.sql)
      m.run?.(db)
      if (m.rebuild) assertionAfterRebuild(db, m)
      db.exec(`PRAGMA user_version = ${m.version}`)
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw appError('local', 'DB_MIGRATION_FAILED', `迁移 ${m.version} 失败：${String(e)}`)
    } finally {
      // 回滚/提交后都要恢复外键，否则后续所有写入都不受约束
      if (m.rebuild) db.exec('PRAGMA foreign_keys = ON')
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
