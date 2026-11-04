import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import { allocateAudioRefs } from '@dc/core'
import type { AudioAllocation, VoiceSample } from '@dc/core'
import { commitAll } from './workspaceService'

export interface SegmentAllocation extends AudioAllocation {
  segmentNo: number
  speakers: string[]
}

export interface AudioAssignService {
  allocateSegment(input: { projectPath: string; segmentNo: number }): SegmentAllocation
  allocateAll(input: { projectPath: string }): SegmentAllocation[]
}

function samplesOf(db: DatabaseSync): VoiceSample[] {
  const rows = db.prepare('SELECT * FROM voice_profile').all() as Record<string, unknown>[]
  return rows
    .filter((r) => r['sample_path'] && r['duration_s'] !== null)
    .map((r) => ({
      character: String(r['character_id']),
      path: String(r['sample_path']),
      durationSec: Number(r['duration_s']),
      isLead: Number(r['is_lead']) === 1,
      priority: Number(r['priority'])
    }))
}

export function createAudioAssignService(deps: { getDb: (path: string) => DatabaseSync | null }): AudioAssignService {
  function dbOf(projectPath: string): DatabaseSync {
    const db = deps.getDb(projectPath)
    if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
    return db
  }

  function allocate(projectPath: string, segmentNo: number): SegmentAllocation {
    const db = dbOf(projectPath)
    const seg = db.prepare('SELECT id FROM segment WHERE no = ?').get(segmentNo) as { id: string } | undefined
    if (!seg) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
    const shots = db.prepare('SELECT speaker FROM shot WHERE segment_id = ? ORDER BY no').all(seg.id) as { speaker: string | null }[]
    const speakers = [...new Set(shots.map((s) => (s.speaker ?? '').trim()).filter((s) => s && s !== '未知'))]
    const allocation = allocateAudioRefs(speakers, samplesOf(db))
    return { segmentNo, speakers, ...allocation }
  }

  return {
    allocateSegment({ projectPath, segmentNo }) {
      return allocate(projectPath, segmentNo)
    },

    allocateAll({ projectPath }) {
      const db = dbOf(projectPath)
      const segs = db.prepare('SELECT no FROM segment ORDER BY no').all() as { no: number }[]
      const all = segs.map((s) => allocate(projectPath, s.no))
      mkdirSync(join(projectPath, '剧本'), { recursive: true })
      writeFileSync(join(projectPath, '剧本', '音频分配.json'), JSON.stringify(all, null, 2), 'utf-8')
      commitAll(projectPath, `[⑩音色] 音频分配: ${all.length} 段`)
      return all
    }
  }
}
