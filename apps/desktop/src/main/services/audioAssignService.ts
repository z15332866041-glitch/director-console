import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import { AUDIO_LIMITS, allocateAudioRefs, validateAudioPlan } from '@dc/core'
import type { AudioAllocation, AudioLine, AudioTarget, VoiceSample } from '@dc/core'
import { readNarrator } from './narrator'
import { resolveProfileCapability } from './assetService'
import { resolveSegmentRef } from './episodeService'

export interface SegmentAllocation extends AudioAllocation {
  segmentNo: number
  episodeId: string
  episodeNo: number
  speakers: string[]
  target: AudioTarget
  limits: { maxClips: number; maxTotalSec: number; allowAudioOnly: boolean }
  valid: boolean
  problem: string
  /** 超过档案能力被截断的说明；空数组表示没有截断。 */
  warnings: string[]
}

export interface AudioAssignService {
  allocateSegment(input: {
    projectPath: string
    segmentNo: number
    /** 不传 = 默认集（第 1 集） */
    episodeId?: string
    target?: AudioTarget
    profileId?: string
  }): SegmentAllocation
  allocateAll(input: { projectPath: string; target?: AudioTarget; profileId?: string }): SegmentAllocation[]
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

  function allocate(
    projectPath: string,
    segmentNo: number,
    target: AudioTarget = 'h3',
    profileId?: string,
    episodeId?: string
  ): SegmentAllocation {
    const db = dbOf(projectPath)
    const ref = resolveSegmentRef(db, segmentNo, episodeId)
    if (!ref) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
    const seg = { id: ref.id }
    const shots = db
      .prepare('SELECT speaker, line, line_kind FROM shot WHERE segment_id = ? ORDER BY no')
      .all(seg.id) as { speaker: string | null; line: string | null; line_kind: string | null }[]
    const speakers = [...new Set(shots.map((s) => (s.speaker ?? '').trim()).filter((s) => s && s !== '未知'))]
    // 每句台词带上分类（dialogue 开口 / vo 旁白 / inner 心声）：旁白走旁白音色，心声用本人音色
    const lines: AudioLine[] = shots
      .map((s) => ({ speaker: (s.speaker ?? '').trim(), text: s.line, kind: s.line_kind }))
      .filter((l) => l.speaker && l.speaker !== '未知')
    // 选了档案就按档案能力（可在工作流页改）；没有档案时沿用目标模型的默认上限
    const baseLimits = AUDIO_LIMITS[target]
    const capability = profileId ? resolveProfileCapability(db, profileId) : null
    const limits = capability
      ? {
          maxClips: capability.maxAudioClips,
          maxTotalSec: capability.maxAudioSeconds,
          perClipMax: capability.maxAudioSeconds,
          allowAudioOnly: baseLimits.allowAudioOnly
        }
      : baseLimits
    const importance = Object.fromEntries(
      (db.prepare('SELECT name, importance FROM character').all() as { name: string; importance: string }[]).map((r) => [
        r.name,
        r.importance as 'lead' | 'support' | 'npc'
      ])
    )
    // 旁白：优先旁白自己的 10s 样本；勾了使用主角音色 / 无有效样本才回退主角
    const narrator = readNarrator(db)
    // 先用宽松上限分配，再按档案能力显式截断，确保超限部分能写进 warnings
    // 终极版音画解耦：旁白（vo）与心声（inner）纯画面出片、不向视频模型分配参考音频，避免串音/抢口型/乱码
    // H3 音色策略：短于 5s 模仿效果差故底线为 ≥5s；多人对话保「主角 10s + 配角 5s」（共 ≤15s），其他 NPC 不配音色
    const allocation = allocateAudioRefs(speakers, samplesOf(db), {
      maxClips: Math.max(limits.maxClips, 10),
      maxTotalSec: Math.max(limits.maxTotalSec, 15),
      perClipMax: Math.max(limits.perClipMax, 15),
      minSampleSec: target === 'h3' ? 5 : 8,
      multiSpeakerLeadSupport: target === 'h3',
      importance,
      lines,
      skipOffScreenAudio: true,
      narrator: narrator ? { name: narrator.name, aliases: narrator.aliases, useLead: narrator.useLead } : undefined
    })
    const warnings: string[] = []
    let clips = allocation.clips
    let totalSec = allocation.totalSec
    if (clips.length > limits.maxClips) {
      const dropped = clips.slice(limits.maxClips).map((c) => c.character)
      warnings.push(`参考音频超过 ${limits.maxClips} 条上限，已丢弃：${dropped.join('、')}`)
      clips = clips.slice(0, limits.maxClips)
      totalSec = clips.reduce((sum, c) => sum + c.durationSec, 0)
    }
    while (totalSec > limits.maxTotalSec && clips.length > 0) {
      const dropped = clips[clips.length - 1]!
      clips = clips.slice(0, -1)
      totalSec -= dropped.durationSec
      warnings.push(`参考音频超过 ${limits.maxTotalSec}s 上限，已丢弃「${dropped.character}」`)
    }
    const check = validateAudioPlan(target, {
      clipCount: clips.length,
      totalSec,
      hasVisualRef: true
    })
    return {
      segmentNo,
      episodeId: ref.episodeId,
      episodeNo: ref.episodeNo,
      speakers,
      ...allocation,
      clips,
      totalSec,
      target,
      limits: { maxClips: limits.maxClips, maxTotalSec: limits.maxTotalSec, allowAudioOnly: limits.allowAudioOnly },
      valid: check.ok,
      problem: check.message,
      warnings
    }
  }

  return {
    allocateSegment({ projectPath, segmentNo, episodeId, target, profileId }) {
      return allocate(projectPath, segmentNo, target ?? 'h3', profileId, episodeId)
    },

    allocateAll({ projectPath, target, profileId }) {
      const db = dbOf(projectPath)
      // 带上每段所属集与集号：跨集同号段不能按集号默认落点解析，按集号+段号排序
      const segs = db
        .prepare(
          `SELECT s.no, s.episode_id, COALESCE(e.no, 1) AS episode_no
           FROM segment s LEFT JOIN episode e ON e.id = s.episode_id
           ORDER BY COALESCE(e.no, 1), s.no`
        )
        .all() as {
        no: number
        episode_id: string | null
        episode_no: number
      }[]
      const all = segs.map((s) => allocate(projectPath, s.no, target ?? 'h3', profileId, s.episode_id ?? undefined))
      mkdirSync(join(projectPath, '剧本'), { recursive: true })
      writeFileSync(join(projectPath, '剧本', '音频分配.json'), JSON.stringify(all, null, 2), 'utf-8')
      return all
    }
  }
}
