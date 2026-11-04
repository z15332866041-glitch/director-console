import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import type { AudioTarget } from '@dc/core'
import { createAudioAssignService } from './audioAssignService'
import { commitAll } from './workspaceService'

export interface AudioExportResult {
  files: string[]
  segments: number
  clips: number
  missingFiles: string[]
}

export interface AudioExportService {
  exportTracks(input: { projectPath: string; target?: AudioTarget }): AudioExportResult
}

export function createAudioExportService(deps: { getDb: (path: string) => DatabaseSync | null }): AudioExportService {
  return {
    exportTracks({ projectPath, target }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const assign = createAudioAssignService({ getDb: deps.getDb })
      const allocations = assign.allocateAll({ projectPath, ...(target ? { target } : {}) })
      const dir = join(projectPath, '交付', '配音轨')
      mkdirSync(dir, { recursive: true })

      const files: string[] = []
      const missingFiles: string[] = []
      const checklist: string[] = [
        '# 音色试听清单',
        '',
        `- 目标模型：${target ?? 'h3'}`,
        `- 导出时间：${new Date().toISOString()}`,
        '',
        '| 段 | 角色 | 样本 | 时长 | 主角 | 试听结论 |',
        '|---|---|---|---|---|---|'
      ]
      let clips = 0
      for (const a of allocations) {
        for (const c of a.clips) {
          const src = join(projectPath, c.path)
          if (!existsSync(src)) {
            missingFiles.push(c.path)
            continue
          }
          const safe = c.character.replace(/[\\/:*?"<>|]/g, '_')
          const rel = join('交付', '配音轨', `段${String(a.segmentNo).padStart(2, '0')}-${safe}-${c.durationSec}s${extname(c.path) || '.wav'}`)
          copyFileSync(src, join(projectPath, rel))
          files.push(rel)
          clips++
          checklist.push(`| ${a.segmentNo} | ${c.character} | ${c.path} | ${c.durationSec}s | ${c.isLead ? '是' : '否'} | ☐ |`)
        }
      }
      if (clips === 0) checklist.push('| — | — | 尚未绑定样本或没有可分配的角色 | — | — | — |')
      if (missingFiles.length) {
        checklist.push('', `> 缺失样本文件 ${missingFiles.length} 个：${missingFiles.slice(0, 10).join('、')}`)
      }
      const checklistFile = join(projectPath, '交付', '音色试听清单.md')
      writeFileSync(checklistFile, checklist.join('\n'), 'utf-8')
      files.push(join('交付', '音色试听清单.md'))

      const manifestFile = join(projectPath, '交付', '音频分配.json')
      writeFileSync(manifestFile, JSON.stringify(allocations, null, 2), 'utf-8')
      files.push(join('交付', '音频分配.json'))

      commitAll(projectPath, `[⑩音色] 导出配音轨: ${clips} 条 / ${allocations.length} 段`)
      return { files, segments: allocations.length, clips, missingFiles }
    }
  }
}
