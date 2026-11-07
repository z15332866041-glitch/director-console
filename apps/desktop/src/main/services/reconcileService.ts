import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError, ScriptStructuredSchema } from '@dc/contracts'
import { matchDialogue } from '@dc/core'
import type { MatchResult } from '@dc/core'
import { commitAll } from './workspaceService'

export interface ReconcileService {
  run(input: { projectPath: string; transcript: string }): MatchResult
}

export function createReconcileService(deps: { getDb: (path: string) => DatabaseSync | null }): ReconcileService {
  return {
    run({ projectPath, transcript }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      if (!transcript.trim()) throw appError('validate', 'VALIDATION', '转写文本为空')
      const row = db
        .prepare('SELECT structured FROM script_doc WHERE structured IS NOT NULL ORDER BY rowid DESC LIMIT 1')
        .get() as { structured: string } | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '还没有导入剧本')
      const extraction = ScriptStructuredSchema.parse(JSON.parse(row.structured)).extraction
      const dialogue = extraction?.dialogue ?? []
      if (dialogue.length === 0) throw appError('validate', 'VALIDATION', '还没有台词，先做结构化抽取')

      const lines = transcript
        .split(/\r?\n/)
        .map((t) => t.trim())
        .filter(Boolean)
        .map((text) => ({ text }))
      const result = matchDialogue(
        dialogue.map((d) => ({ id: d.id, speaker: d.speaker, text: d.text })),
        lines
      )
      writeFileSync(join(projectPath, '剧本', '台词对账.json'), JSON.stringify(result, null, 2), 'utf-8')
      commitAll(
        projectPath,
        `[②剧本] 台词对账: 覆盖 ${(result.coverage * 100).toFixed(0)}%，缺 ${result.missing.length}，疑 ${result.mismatched.length}`
      )
      return result
    }
  }
}
