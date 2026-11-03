import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError, ScriptStructuredSchema } from '@dc/contracts'
import { checkConsistency, diffLines, renderPrompt } from '@dc/core'
import type { ConsistencyIssue, DiffLine } from '@dc/core'
import { commitAll } from './workspaceService'
import type { LlmLike } from './scriptService'

export interface StyleInfo {
  id: string
  displayName: string
  version: string
  model?: string
}

export interface PromptSegment {
  no: number
  text: string
  rev: number
  styleId: string | null
  edited: boolean
}

export interface PromptService {
  listStyles(): StyleInfo[]
  list(input: { projectPath: string }): PromptSegment[]
  save(input: { projectPath: string; no: number; text: string }): PromptSegment
  diff(input: { projectPath: string; no: number }): { fromRev: number; toRev: number; lines: DiffLine[] }
  consistency(input: { projectPath: string }): { issues: ConsistencyIssue[]; errors: number; warnings: number }
  exportDraft(input: { projectPath: string }): { file: string; segments: number }
  rewrite(input: { projectPath: string; no: number; instruction: string; llm: LlmLike }): Promise<PromptSegment>
  render(input: { projectPath: string; styleId: string }): { files: string[]; segments: { no: number; text: string }[] }
}

interface ShotRow {
  no: number
  dur_sec: number
  size: string | null
  camera: string | null
  visual: string
  line: string | null
  speaker: string | null
}

export function createPromptService(deps: {
  getDb: (path: string) => DatabaseSync | null
  templatesDir: string
}): PromptService {
  function styleDir(styleId: string): string {
    if (!/^[a-z0-9.-]+$/i.test(styleId)) throw appError('validate', 'VALIDATION', '模板 id 非法')
    const dir = join(deps.templatesDir, styleId)
    if (!existsSync(join(dir, 'template.md')) || !existsSync(join(dir, 'meta.json'))) {
      throw appError('validate', 'NOT_FOUND', `找不到模板：${styleId}`)
    }
    return dir
  }

  function insertRev(
    db: DatabaseSync,
    segmentId: string,
    text: string,
    styleId: string,
    styleVersion: string,
    createdBy: 'template' | 'manual' | 'ai'
  ): number {
    const max = db.prepare('SELECT MAX(rev) AS r FROM prompt_rev WHERE segment_id = ?').get(segmentId) as { r: number | null }
    const rev = (max.r ?? 0) + 1
    db.prepare(
      'INSERT INTO prompt_rev (id, segment_id, rev, text, skill_id, style_id, style_version, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(randomUUID(), segmentId, rev, text, 'director-console', styleId, styleVersion, createdBy)
    return rev
  }

  return {
    list({ projectPath }) {
      const db = deps.getDb(projectPath)
      if (!db) return []
      const segs = db.prepare('SELECT id, no FROM segment ORDER BY no').all() as { id: string; no: number }[]
      return segs.map((seg) => {
        const row = db
          .prepare('SELECT text, rev, style_id, created_by FROM prompt_rev WHERE segment_id = ? ORDER BY rev DESC LIMIT 1')
          .get(seg.id) as { text: string; rev: number; style_id: string; created_by: string } | undefined
        return {
          no: seg.no,
          text: row?.text ?? '',
          rev: row?.rev ?? 0,
          styleId: row?.style_id ?? null,
          edited: row?.created_by === 'manual'
        }
      })
    },

    save({ projectPath, no, text }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      if (!text.trim()) throw appError('validate', 'VALIDATION', '提示词不能为空')
      const seg = db.prepare('SELECT id FROM segment WHERE no = ?').get(no) as { id: string } | undefined
      if (!seg) throw appError('validate', 'NOT_FOUND', `找不到第 ${no} 段`)
      const latest = db
        .prepare('SELECT style_id, style_version FROM prompt_rev WHERE segment_id = ? ORDER BY rev DESC LIMIT 1')
        .get(seg.id) as { style_id: string; style_version: string } | undefined
      const rev = insertRev(db, seg.id, text, latest?.style_id ?? 'manual', latest?.style_version ?? '?', 'manual')
      mkdirSync(join(projectPath, '提示词'), { recursive: true })
      writeFileSync(join(projectPath, '提示词', `段-${String(no).padStart(3, '0')}.md`), text, 'utf-8')
      commitAll(projectPath, `[④提示词] 手改: 第 ${no} 段 rev${rev}`)
      return { no, text, rev, styleId: latest?.style_id ?? null, edited: true }
    },

    diff({ projectPath, no }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const seg = db.prepare('SELECT id FROM segment WHERE no = ?').get(no) as { id: string } | undefined
      if (!seg) throw appError('validate', 'NOT_FOUND', `找不到第 ${no} 段`)
      const revs = db
        .prepare('SELECT rev, text FROM prompt_rev WHERE segment_id = ? ORDER BY rev DESC LIMIT 2')
        .all(seg.id) as { rev: number; text: string }[]
      if (revs.length < 2) throw appError('validate', 'VALIDATION', '需要至少两个版本才能比较')
      const [to, from] = revs
      return { fromRev: from!.rev, toRev: to!.rev, lines: diffLines(from!.text, to!.text) }
    },

    exportDraft({ projectPath }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const project = db.prepare('SELECT name, aspect FROM project LIMIT 1').get() as
        | { name: string; aspect: string | null }
        | undefined
      const segs = this.list({ projectPath })
      if (segs.length === 0 || segs.every((s) => !s.text.trim())) {
        throw appError('validate', 'VALIDATION', '还没有提示词，先渲染')
      }

      const readJson = (name: string): unknown => {
        const f = join(projectPath, '提示词', name)
        return existsSync(f) ? JSON.parse(readFileSync(f, 'utf-8')) : null
      }
      const validation = readJson('一致性报告.json') as { issues?: { level: string; message: string }[] } | null
      const style = segs.find((s) => s.styleId)?.styleId ?? '未知'

      const lines: string[] = []
      lines.push('# 导演台提示词草稿', '')
      lines.push(`- 项目：${project?.name ?? '未命名'}｜画幅：${project?.aspect ?? '9:16'}`)
      lines.push(`- 模板：${style}｜导出时间：${new Date().toISOString()}`)
      lines.push(`- 段数：${segs.length}`, '')
      if (validation?.issues?.length) {
        lines.push('## 一致性摘要', '')
        for (const i of validation.issues.slice(0, 10)) lines.push(`- [${i.level}] ${i.message}`)
        lines.push('')
      }

      for (const seg of segs) {
        const row = db
          .prepare('SELECT requested_sec, content_sec, frames FROM segment WHERE no = ?')
          .get(seg.no) as { requested_sec: number; content_sec: number; frames: number } | undefined
        lines.push(`## 第 ${seg.no} 段`)
        if (row) {
          lines.push(
            `- 请求 ${row.requested_sec}s｜内容窗 ${Number(row.content_sec).toFixed(2)}s｜帧 ${row.frames}（rev${seg.rev}）`
          )
        }
        lines.push('', '```text', seg.text.trim(), '```', '')
      }

      const file = join(projectPath, '提示词', '草稿.md')
      writeFileSync(file, lines.join('\n'), 'utf-8')
      commitAll(projectPath, `[④提示词] 导出草稿: ${segs.length} 段`)
      return { file, segments: segs.length }
    },

    consistency({ projectPath }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db.prepare('SELECT structured FROM script_doc ORDER BY rowid DESC LIMIT 1').get() as
        | { structured: string }
        | undefined
      const structured = row ? ScriptStructuredSchema.parse(JSON.parse(row.structured)) : undefined
      const prompts = this.list({ projectPath })
      const result = checkConsistency({
        characters: structured?.extraction?.characters.map((c) => ({ name: c.name, aliases: c.aliases })) ?? [],
        scenes: structured?.extraction?.scenes.map((s) => ({ name: s.name })) ?? [],
        prompts: prompts.map((p) => ({ no: p.no, text: p.text }))
      })
      mkdirSync(join(projectPath, '提示词'), { recursive: true })
      writeFileSync(join(projectPath, '提示词', '一致性报告.json'), JSON.stringify(result, null, 2), 'utf-8')
      commitAll(projectPath, `[④提示词] 一致性: ${result.errors} error / ${result.warnings} warn`)
      return result
    },

    async rewrite({ projectPath, no, instruction, llm }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      if (!instruction.trim()) throw appError('validate', 'VALIDATION', '请填写改写指令')
      const seg = db.prepare('SELECT id FROM segment WHERE no = ?').get(no) as { id: string } | undefined
      if (!seg) throw appError('validate', 'NOT_FOUND', `找不到第 ${no} 段`)
      const latest = db
        .prepare('SELECT text, style_id, style_version FROM prompt_rev WHERE segment_id = ? ORDER BY rev DESC LIMIT 1')
        .get(seg.id) as { text: string; style_id: string; style_version: string } | undefined
      if (!latest) throw appError('validate', 'VALIDATION', '该段还没有提示词')
      if (!llm.complete) throw appError('run', 'PROVIDER_ERROR', '当前 LLM 不支持文本改写')
      const result = await llm.complete({
        system:
          '你是短剧提示词编辑。按用户指令改写提示词，保持原有段落结构与变量说明，不新增事实、不解释。只输出改写后的全文。',
        temperature: 0.3,
        messages: [{ role: 'user', content: `指令：${instruction}\n\n原文：\n${latest.text}` }]
      })
      if (!result.ok) throw result.error
      const text = result.data.trim()
      if (!text) throw appError('run', 'PROVIDER_ERROR', 'LLM 返回空内容')
      const rev = insertRev(db, seg.id, text, latest.style_id, latest.style_version, 'ai')
      writeFileSync(join(projectPath, '提示词', `段-${String(no).padStart(3, '0')}.md`), text, 'utf-8')
      commitAll(projectPath, `[④提示词] 改写: 第 ${no} 段 rev${rev}`)
      return { no, text, rev, styleId: latest.style_id, edited: true }
    },

    listStyles() {
      if (!existsSync(deps.templatesDir)) return []
      return readdirSync(deps.templatesDir)
        .filter((name) => existsSync(join(deps.templatesDir, name, 'template.md')))
        .map((id) => {
          const meta = JSON.parse(readFileSync(join(deps.templatesDir, id, 'meta.json'), 'utf-8')) as Record<string, unknown>
          return {
            id,
            displayName: String(meta['displayName'] ?? id),
            version: String(meta['version'] ?? '?'),
            ...(meta['model'] ? { model: String(meta['model']) } : {})
          }
        })
    },

    render({ projectPath, styleId }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const project = db.prepare('SELECT aspect, fps FROM project LIMIT 1').get() as
        | { aspect: string | null; fps: number | null }
        | undefined
      if (!project) throw appError('local', 'DB_CORRUPTED', '项目库缺少 project 记录')

      const dir = styleDir(styleId)
      const body = readFileSync(join(dir, 'template.md'), 'utf-8')
      const segs = db.prepare('SELECT * FROM segment ORDER BY no').all() as Record<string, unknown>[]
      if (segs.length === 0) throw appError('validate', 'VALIDATION', '还没有分镜，先到分镜页生成')

      const files: string[] = []
      const segments: { no: number; text: string }[] = []
      const outDir = join(projectPath, '提示词')
      mkdirSync(outDir, { recursive: true })

      for (const seg of segs) {
        const shots = db.prepare('SELECT * FROM shot WHERE segment_id = ? ORDER BY no').all(String(seg['id'])) as unknown as ShotRow[]
        let cursor = 0
        const shotList = shots
          .map((s, i) => {
            const start = cursor
            cursor += Number(s.dur_sec)
            return `${i + 1}. ${start.toFixed(1)}–${cursor.toFixed(1)}s｜${s.size ?? '中景'}｜${s.visual}｜${s.camera ?? '固定'}`
          })
          .join('\n')
        const dialogueLines =
          shots
            .filter((s) => s.line)
            .map((s) => `镜${s.no} ${s.speaker ?? '未知'}：${s.line}（开口）`)
            .join('\n') || '（本段无台词）'

        const rendered = renderPrompt(body, {
          aspect: project.aspect ?? '9:16',
          refImages: '（本段未绑定参考图；按上传顺序编号）',
          durationSec: String(seg['requested_sec']),
          contentSec: Number(seg['content_sec']).toFixed(2),
          leadInSec: String(seg['lead_in_sec'] ?? 0.5),
          tailOutSec: String(seg['tail_out_sec'] ?? 0.5),
          shotList,
          dialogueLines,
          styleNotes: ''
        })
        if (rendered.missing.length) {
          throw appError('validate', 'VALIDATION', `模板缺少变量：${rendered.missing.join(', ')}`)
        }

        const no = Number(seg['no'])
        const file = join(outDir, `段-${String(no).padStart(3, '0')}.md`)
        writeFileSync(file, rendered.text, 'utf-8')
        insertRev(db, String(seg['id']), rendered.text, styleId, String(JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf-8'))['version'] ?? '?'), 'template')
        files.push(file)
        segments.push({ no, text: rendered.text })
      }

      commitAll(projectPath, `[④提示词] 渲染: ${styleId}，${segments.length} 段`)
      return { files, segments }
    }
  }
}
