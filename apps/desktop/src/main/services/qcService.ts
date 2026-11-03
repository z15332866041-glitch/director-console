import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import { checkFaceConsistency, detectTextViolations } from '@dc/core'
import type { FaceIssue, FaceReference, FaceSample, OcrEvent, OcrFrame } from '@dc/core'
import { commitAll } from './workspaceService'

export interface QcService {
  ocrCheck(input: { projectPath: string; json: string }): {
    subtitleCount: number
    overlayCount: number
    events: OcrEvent[]
  }
  faceCheck(input: { projectPath: string; json: string }): {
    issues: FaceIssue[]
    checked: number
    flagged: number
  }
}

export function createQcService(deps: { getDb: (path: string) => DatabaseSync | null }): QcService {
  return {
    faceCheck({ projectPath, json }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      let parsed: { references?: FaceReference[]; samples?: FaceSample[] }
      try {
        parsed = JSON.parse(json) as { references?: FaceReference[]; samples?: FaceSample[] }
      } catch {
        throw appError('validate', 'VALIDATION', '人脸结果不是合法 JSON')
      }
      if (!parsed.references?.length || !parsed.samples?.length) {
        throw appError('validate', 'VALIDATION', '需要 references 与 samples')
      }
      const result = checkFaceConsistency(parsed.references, parsed.samples)
      mkdirSync(join(projectPath, '质检'), { recursive: true })
      writeFileSync(join(projectPath, '质检', '人脸一致性.json'), JSON.stringify(result, null, 2), 'utf-8')
      commitAll(projectPath, `[⑦质检] 人脸一致性: 检查 ${result.checked}，可疑 ${result.flagged} 段`)
      return result
    },

    ocrCheck({ projectPath, json }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      let parsed: unknown
      try {
        parsed = JSON.parse(json)
      } catch {
        throw appError('validate', 'VALIDATION', 'OCR 结果不是合法 JSON')
      }
      const frames = Array.isArray(parsed)
        ? (parsed as OcrFrame[])
        : ((parsed as { frames?: OcrFrame[] }).frames ?? [])
      if (!Array.isArray(frames) || frames.length === 0) {
        throw appError('validate', 'VALIDATION', 'OCR 结果没有 frames')
      }
      const result = detectTextViolations(frames)
      mkdirSync(join(projectPath, '质检'), { recursive: true })
      writeFileSync(join(projectPath, '质检', '字幕检测.json'), JSON.stringify(result, null, 2), 'utf-8')
      commitAll(
        projectPath,
        `[⑦质检] 字幕检测: 字幕 ${result.subtitleCount} / 画面文字 ${result.overlayCount}`
      )
      return result
    }
  }
}
