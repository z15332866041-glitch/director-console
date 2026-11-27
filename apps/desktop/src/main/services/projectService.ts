import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError, RecentProjectSchema } from '@dc/contracts'
import type { Project, RecentProject } from '@dc/contracts'
import { DB_DIR, DB_FILE, openDatabase } from '../db/database'
import { commitAll, commitMessage, initRepo, isGitAvailable, ensureSkeleton } from './workspaceService'
import { refreshMediaManifest } from './mediaManifest'
import { ensureNarrator } from './narrator'
import { ensureDefaultEpisode } from './episodeService'

const ILLEGAL = /[<>:"/\\|?*]/

export interface CreateProjectInput {
  name: string
  path: string
  aspect?: string
  fps?: number
}

export interface CreateProjectResult {
  project: Project
  warnings: string[]
}

export interface ProjectService {
  create(input: CreateProjectInput): CreateProjectResult
  open(input: { path: string }): Project
  close(input: { path: string }): void
  listRecent(): RecentProject[]
  getDb(path: string): DatabaseSync | null
}

export function createProjectService(opts: { recentFile: string }): ProjectService {
  const dbs = new Map<string, DatabaseSync>()

  /**
   * 最近项目去重键：同一目录可能以 `D:/a/b` 与 `D:\a\b`、大小写不同等形式写入，
   * 直接比字符串会在列表里出现同一个项目两条（新建时记一次、打开时再记一次就会撞）。
   */
  function recentKey(path: string): string {
    return resolve(path).replace(/\\/g, '/').toLowerCase()
  }

  function recordRecent(p: Project): void {
    const list = readRecent()
    const key = recentKey(p.path)
    const next: RecentProject[] = [
      { id: p.id, name: p.name, path: resolve(p.path), lastOpenedAt: new Date().toISOString(), missing: false },
      ...list.filter((x) => recentKey(x.path) !== key)
    ].slice(0, 10)
    writeFileSync(opts.recentFile, JSON.stringify(next, null, 2), 'utf-8')
  }

  function readRecent(): RecentProject[] {
    if (!existsSync(opts.recentFile)) return []
    try {
      const raw: unknown = JSON.parse(readFileSync(opts.recentFile, 'utf-8'))
      const parsed = RecentProjectSchema.array().safeParse(raw)
      return parsed.success ? parsed.data : []
    } catch {
      return []
    }
  }

  function rowToProject(row: Record<string, unknown>): Project {
    return {
      id: String(row['id']),
      name: String(row['name']),
      path: String(row['path']),
      aspect: String(row['aspect'] ?? '16:9'),
      fps: Number(row['fps'] ?? 24),
      createdAt: String(row['created_at'])
    }
  }

  return {
    create(input) {
      const name = input.name.trim()
      if (!name) throw appError('validate', 'VALIDATION', '项目名不能为空')
      if (ILLEGAL.test(name)) throw appError('validate', 'VALIDATION', '项目名包含非法字符')

      if (!isAbsolute(input.path)) throw appError('validate', 'VALIDATION', '项目路径必须是绝对路径')
      const target = resolve(input.path)

      if (existsSync(target)) {
        let entries: string[] = []
        try {
          entries = readdirSync(target)
        } catch {
          throw appError('local', 'PATH_NOT_WRITABLE', `目录不可读：${target}`)
        }
        if (entries.length > 0)
          throw appError('local', 'PROJECT_EXISTS', `该目录已有内容，不能作为新项目目录：${target}。如果是已有项目，用「导入项目」直接打开。`)
      } else {
        try {
          mkdirSync(target, { recursive: true })
        } catch (e) {
          throw appError('local', 'PATH_NOT_WRITABLE', `无法创建目录：${String(e)}`)
        }
      }

      const dbPath = join(target, DB_DIR, DB_FILE)
      const db = openDatabase(dbPath)
      const project: Project = {
        id: randomUUID(),
        name,
        path: target,
        aspect: input.aspect ?? '16:9',
        fps: input.fps ?? 24,
        createdAt: new Date().toISOString()
      }
      try {
        db.prepare(
          'INSERT INTO project (id, name, path, aspect, fps, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        ).run(project.id, project.name, project.path, project.aspect, project.fps, project.createdAt)
      } catch (e) {
        db.close()
        throw appError('local', 'DB_CORRUPTED', `写入项目失败：${String(e)}`)
      }
      // 每个项目固定一条「旁白」：只给音色，不出人设图
      ensureNarrator(db)
      // 一部剧至少一集：新建项目立刻建「第 1 集」+ 占位剧本
      ensureDefaultEpisode(db, project.id)
      dbs.set(project.path, db)
      const warnings: string[] = []
      ensureSkeleton(project.path)
      try {
        refreshMediaManifest(project.path)
      } catch (e) {
        warnings.push(`媒体清单生成失败：${String(e)}`)
      }
      if (isGitAvailable()) {
        try {
          initRepo(project.path)
          commitAll(project.path, commitMessage('①项目', '初始化', `${project.name} 骨架`))
        } catch (e) {
          warnings.push(`Git 初始化失败：${e instanceof Error ? e.message : String(e)}`)
        }
      } else {
        warnings.push('未检测到 Git，自动提交已降级')
      }
      recordRecent(project)
      return { project, warnings }
    },

    open(input) {
      const target = resolve(input.path)
      const dbPath = join(target, DB_DIR, DB_FILE)
      if (!existsSync(dbPath)) {
        throw appError('local', 'PROJECT_NOT_FOUND', `未找到项目库：${dbPath}`)
      }
      const existing = dbs.get(target)
      const db = existing ?? openDatabase(dbPath)
      const row = db.prepare('SELECT * FROM project LIMIT 1').get() as
        | Record<string, unknown>
        | undefined
      if (!row) {
        if (!existing) db.close()
        throw appError('local', 'DB_CORRUPTED', '项目库缺少 project 记录')
      }
      dbs.set(target, db)
      // 打开旧项目时补齐旁白（幂等）
      ensureNarrator(db)
      // 旧项目补「第 1 集」（迁移已回填，这里兜底幂等）
      ensureDefaultEpisode(db, String(row['id']))
      const project = rowToProject(row)
      recordRecent(project)
      return project
    },

    close(input) {
      const target = resolve(input.path)
      const db = dbs.get(target)
      if (!db) return
      db.close()
      dbs.delete(target)
    },

    listRecent() {
      // 历史遗留的重复项（同一目录不同写法）在这里合并，保留最近打开的一条
      const seen = new Set<string>()
      const deduped: RecentProject[] = []
      for (const r of readRecent()) {
        const key = recentKey(r.path)
        if (seen.has(key)) continue
        seen.add(key)
        deduped.push(r)
      }
      return deduped.map((r) => ({
        ...r,
        missing: !existsSync(join(r.path, DB_DIR, DB_FILE))
      }))
    },

    getDb(path) {
      return dbs.get(resolve(path)) ?? null
    }
  }
}
