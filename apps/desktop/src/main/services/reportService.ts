import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import { refreshMediaManifest } from './mediaManifest'
import { createUsageService } from './usageService'
import { commitAll } from './workspaceService'

export interface ReportResult {
  mdFile: string
  manifestFile: string
  counts: Record<string, number>
}

export interface ReportService {
  generate(input: { projectPath: string }): ReportResult
  get(input: { projectPath: string }): { md: string | null; manifest: unknown }
}

function readJson(file: string): unknown {
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf-8')) : null
  } catch {
    return null
  }
}

export function createReportService(deps: { getDb: (path: string) => DatabaseSync | null }): ReportService {
  return {
    generate({ projectPath }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const project = db.prepare('SELECT name, aspect, fps FROM project LIMIT 1').get() as
        | { name: string; aspect: string | null; fps: number | null }
        | undefined
      const count = (sql: string): number => Number((db.prepare(sql).get() as { c: number }).c)

      const segments = count('SELECT COUNT(*) AS c FROM segment')
      const shots = count('SELECT COUNT(*) AS c FROM shot')
      const locked = count("SELECT COUNT(*) AS c FROM segment WHERE status = 'locked'")
      const approved = count("SELECT COUNT(*) AS c FROM approval WHERE verdict = 'pass'")
      const rejected = count("SELECT COUNT(*) AS c FROM approval WHERE verdict = 'reject'")
      const doneGen = count("SELECT COUNT(*) AS c FROM generation WHERE state = 'done'")
      const failedGen = count("SELECT COUNT(*) AS c FROM generation WHERE state = 'failed'")
      const promptSegs = count('SELECT COUNT(DISTINCT segment_id) AS c FROM prompt_rev')
      const usage = createUsageService({ getDb: deps.getDb }).summary({ projectPath })

      const qcDir = join(projectPath, '质检')
      const reconcile = readJson(join(projectPath, '剧本', '台词对账.json')) as { coverage?: number } | null
      const ocr = readJson(join(qcDir, '字幕检测.json')) as { subtitleCount?: number; overlayCount?: number } | null
      const face = readJson(join(qcDir, '人脸一致性.json')) as { flagged?: number } | null

      const media = refreshMediaManifest(projectPath)
      const lines: string[] = []
      lines.push('# 生产报告', '')
      lines.push(`- 项目：${project?.name ?? '未命名'}｜画幅：${project?.aspect ?? '9:16'}｜FPS：${project?.fps ?? 24}`)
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

      lines.push('', '## 用量', '')
      lines.push('| 类型 | 次数 | 输入 token | 输出 token | 成本 |', '|---|---|---|---|---|')
      for (const t of usage.totals) {
        lines.push(`| ${t.kind} | ${t.count} | ${t.promptTokens} | ${t.completionTokens} | ${t.cost} |`)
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
      const mdFile = join(dir, '生产报告.md')
      const manifestFile = join(dir, 'manifest.json')
      writeFileSync(mdFile, lines.join('\n'), 'utf-8')
      writeFileSync(
        manifestFile,
        JSON.stringify(
          {
            project: project?.name ?? '未命名',
            generatedAt: new Date().toISOString(),
            counts: { segments, shots, locked, approved, rejected, doneGen, failedGen, promptSegs },
            qc: { reconcile, ocr, face, audioPlan },
            usage: usage.totals,
            files: media
          },
          null,
          2
        ),
        'utf-8'
      )
      commitAll(projectPath, `[⑨报告] 生成: ${segments} 段 / ${shots} 镜`)
      return { mdFile, manifestFile, counts: { segments, shots, locked, approved, rejected, doneGen, failedGen } }
    },

    get({ projectPath }) {
      const mdFile = join(projectPath, '报告', '生产报告.md')
      const manifestFile = join(projectPath, '报告', 'manifest.json')
      return {
        md: existsSync(mdFile) ? readFileSync(mdFile, 'utf-8') : null,
        manifest: readJson(manifestFile)
      }
    }
  }
}
