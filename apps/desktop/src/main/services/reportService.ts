import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import { refreshMediaManifest } from './mediaManifest'
import { createUsageService } from './usageService'
import { commitAll } from './workspaceService'
import { resolveEpisode } from './episodeService'
import type { Episode } from '@dc/contracts'

export interface ReportResult {
  mdFile: string
  manifestFile: string
  counts: Record<string, number>
}

export interface ReportService {
  /** 传 episodeId = 只生成该集报告（报告/第NN集-生产报告.md）；不传 = 全项目报告 */
  generate(input: { projectPath: string; episodeId?: string }): ReportResult
  get(input: { projectPath: string; episodeId?: string }): { md: string | null; manifest: unknown }
}

function readJson(file: string): unknown {
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf-8')) : null
  } catch {
    return null
  }
}

function episodeTag(episode: Episode): string {
  return `第${String(episode.no).padStart(2, '0')}集`
}

export function createReportService(deps: { getDb: (path: string) => DatabaseSync | null }): ReportService {
  return {
    generate({ projectPath, episodeId }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const project = db.prepare('SELECT name, aspect, fps FROM project LIMIT 1').get() as
        | { name: string; aspect: string | null; fps: number | null }
        | undefined
      const count = (sql: string, params: (string | number)[] = []): number =>
        Number((db.prepare(sql).get(...params) as { c: number }).c)
      const episode = episodeId ? resolveEpisode(db, episodeId) : null
      const segIds = episode
        ? (
            db
              .prepare('SELECT id FROM segment WHERE (episode_id = ? OR episode_id IS NULL)')
              .all(episode.id) as { id: string }[]
          ).map((r) => r.id)
        : []
      const scopedIn = (): string => `segment_id IN (${segIds.map(() => '?').join(',')})`
      const countScopedWhere = (table: string, where: string): number => {
        if (!episode) return count(`SELECT COUNT(*) AS c FROM ${table} WHERE ${where}`)
        if (segIds.length === 0) return 0
        return count(`SELECT COUNT(*) AS c FROM ${table} WHERE ${scopedIn()} AND ${where}`, segIds)
      }
      const countDistinctScoped = (table: string): number => {
        if (!episode) return count(`SELECT COUNT(DISTINCT segment_id) AS c FROM ${table}`)
        if (segIds.length === 0) return 0
        return count(
          `SELECT COUNT(DISTINCT segment_id) AS c FROM ${table} WHERE segment_id IN (${segIds.map(() => '?').join(',')})`,
          segIds
        )
      }

      const segments = episode
        ? count('SELECT COUNT(*) AS c FROM segment WHERE (episode_id = ? OR episode_id IS NULL)', [episode.id])
        : count('SELECT COUNT(*) AS c FROM segment')
      const shots = countScopedWhere('shot', '1 = 1')
      const locked = episode
        ? count("SELECT COUNT(*) AS c FROM segment WHERE (episode_id = ? OR episode_id IS NULL) AND status = 'locked'", [
            episode.id
          ])
        : count("SELECT COUNT(*) AS c FROM segment WHERE status = 'locked'")
      const approved = countScopedWhere('approval', "verdict = 'pass'")
      const rejected = countScopedWhere('approval', "verdict = 'reject'")
      const doneGen = countScopedWhere('generation', "state = 'done'")
      const failedGen = countScopedWhere('generation', "state = 'failed'")
      const promptSegs = countDistinctScoped('prompt_rev')
      // 用量日志没有集维度：集报告不带全项目用量，避免把别集成本算进来
      const usage = episode ? null : createUsageService({ getDb: deps.getDb }).summary({ projectPath })

      const qcDir = join(projectPath, '质检')
      const reconcile = readJson(join(projectPath, '剧本', '台词对账.json')) as { coverage?: number } | null
      const ocr = readJson(join(qcDir, '字幕检测.json')) as { subtitleCount?: number; overlayCount?: number } | null
      const face = readJson(join(qcDir, '人脸一致性.json')) as { flagged?: number } | null

      const media = refreshMediaManifest(projectPath)
      const lines: string[] = []
      lines.push('# 生产报告', '')
      lines.push(`- 项目：${project?.name ?? '未命名'}｜画幅：${project?.aspect ?? '9:16'}｜FPS：${project?.fps ?? 24}`)
      if (episode) lines.push(`- 集：第 ${episode.no} 集「${episode.title}」`)
      lines.push(`- 生成时间：${new Date().toISOString()}`)
      lines.push('', '## 概览', '')
      lines.push('| 指标 | 数值 |', '|---|---|')
      lines.push(`| 分段 | ${segments} |`)
      lines.push(`| 镜头 | ${shots} |`)
      lines.push(`| 已锁版段 | ${locked} |`)
      lines.push(`| 已渲染提示词段 | ${promptSegs} |`)
      lines.push(`| 生成成功/失败 | ${doneGen} / ${failedGen} |`)
      lines.push(`| 审批通过/驳回 | ${approved} / ${rejected} |`)

      lines.push('', '## 质检', '')
      lines.push(`- 台词对账覆盖率：${reconcile?.coverage !== undefined ? `${Math.round(reconcile.coverage * 100)}%` : '未做'}`)
      lines.push(`- 字幕/画面文字：${ocr ? `${ocr.subtitleCount ?? 0} / ${ocr.overlayCount ?? 0}` : '未做'}`)
      lines.push(`- 人脸可疑段：${face?.flagged ?? 0}`)

      if (usage) {
        lines.push('', '## 用量', '')
        lines.push('| 类型 | 次数 | 输入 token | 输出 token | 成本 |', '|---|---|---|---|---|')
        for (const t of usage.totals) {
          lines.push(`| ${t.kind} | ${t.count} | ${t.promptTokens} | ${t.completionTokens} | ${t.cost} |`)
        }
      }

      lines.push('', '## 文件清单', '')
      for (const m of media.slice(0, 200)) {
        lines.push(`- ${m.file}（${m.bytes} 字节）`)
      }

      const audioPlan = readJson(join(projectPath, '剧本', '音频分配.json')) as
        | { segmentNo: number; note?: string; clips?: { character: string; durationSec: number }[]; missing?: string[] }[]
        | null
      if (Array.isArray(audioPlan) && audioPlan.length > 0) {
        lines.push('', '## 音频参考分配', '')
        lines.push('| 段 | 已分配 | 未分配 | 策略 |', '|---|---|---|---|')
        for (const a of audioPlan.slice(0, 200)) {
          const got = (a.clips ?? []).map((c) => `${c.character} ${c.durationSec}s`).join('、') || '—'
          lines.push(`| ${a.segmentNo} | ${got} | ${(a.missing ?? []).join('、') || '—'} | ${a.note ?? ''} |`)
        }
        lines.push('', '> 音色规则：10s 或没有；只有主角给主角、只有配角给配角、同段只给主角；三人及以上只给主角 10s；NPC 不参与。')
      }

      const dir = join(projectPath, '报告')
      mkdirSync(dir, { recursive: true })
      const tag = episode ? episodeTag(episode) : null
      const mdFile = join(dir, tag ? `${tag}-生产报告.md` : '生产报告.md')
      const manifestFile = join(dir, tag ? `${tag}-manifest.json` : 'manifest.json')
      writeFileSync(mdFile, lines.join('\n'), 'utf-8')
      writeFileSync(
        manifestFile,
        JSON.stringify(
          {
            project: project?.name ?? '未命名',
            episode: episode ? { id: episode.id, no: episode.no, title: episode.title } : null,
            generatedAt: new Date().toISOString(),
            counts: { segments, shots, locked, approved, rejected, doneGen, failedGen, promptSegs },
            qc: { reconcile, ocr, face, audioPlan },
            usage: usage?.totals ?? null,
            files: media
          },
          null,
          2
        ),
        'utf-8'
      )
      commitAll(
        projectPath,
        `[⑨报告] 生成${episode ? `（第${episode.no}集）` : ''}: ${segments} 段 / ${shots} 镜`
      )
      return { mdFile, manifestFile, counts: { segments, shots, locked, approved, rejected, doneGen, failedGen } }
    },

    get({ projectPath, episodeId }) {
      const db = deps.getDb(projectPath)
      const episode = episodeId && db ? resolveEpisode(db, episodeId) : null
      const tag = episode ? episodeTag(episode) : null
      const mdFile = join(projectPath, '报告', tag ? `${tag}-生产报告.md` : '生产报告.md')
      const manifestFile = join(projectPath, '报告', tag ? `${tag}-manifest.json` : 'manifest.json')
      return {
        md: existsSync(mdFile) ? readFileSync(mdFile, 'utf-8') : null,
        manifest: readJson(manifestFile)
      }
    }
  }
}
