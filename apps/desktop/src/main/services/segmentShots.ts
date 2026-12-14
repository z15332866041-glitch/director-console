import type { DatabaseSync } from 'node:sqlite'
import { chooseRequestSec, lineAnnotation, resolveLineKind, timingFor } from '@dc/core'
import type { Timing } from '@dc/core'
import { readNarrator } from './narrator'

/**
 * 分镜镜头列表与段时长的共用逻辑（主进程）：
 * - 组段 shotList / 时长预算时排除已开启分镜图的镜头；
 * - 段时长按剩余镜头重算（前后各 0.5s 余量不变，容器仍按 17n+5 帧规则选最小合法值）；
 * - 段内镜头全部被剥离时 timing = null，调用方按「本段不可再生成」处理。
 */

export interface ShotRow {
  id: string
  segment_id: string
  no: number
  dur_sec: number
  size: string | null
  camera: string | null
  visual: string
  line: string | null
  speaker: string | null
  /** dialogue / vo / inner / action；旧数据为 null */
  line_kind: string | null
  sound: string | null
  scene_index?: number | null
}

export interface ShotTimingPlan {
  /** 该段全部镜头数 */
  total: number
  /** 被分镜图剥离的镜头数 */
  excluded: number
  /** 剩余参与整段生成的镜头数 */
  remaining: number
  /** 剩余镜头真实 dur_sec 之和（用于精确注入生成帧数，避免容器取整多出 1.5s 空白尾巴） */
  contentSumSec: number
  /** 剩余镜头的段容器时长；remaining = 0 时为 null */
  timing: Timing | null
}

/** 分镜镜头单独生成时，提示词里固定追加的一句首帧说明。 */
export const SHOT_BOARD_FIRST_FRAME_LINE = '首帧为 @图片1 的分镜图，画面从这一帧开始延续'

export function shotsOfSegment(db: DatabaseSync, segmentId: string): ShotRow[] {
  return db
    .prepare('SELECT * FROM shot WHERE segment_id = ? ORDER BY no')
    .all(segmentId) as unknown as ShotRow[]
}

/** 本集/本段里已启用分镜图的 shot_id 集合（enabled = 1 才剥离）。 */
export function boardEnabledShotIds(db: DatabaseSync, projectId: string): Set<string> {
  const rows = db
    .prepare('SELECT shot_id FROM shot_board WHERE project_id = ? AND enabled = 1')
    .all(projectId) as { shot_id: string }[]
  return new Set(rows.map((row) => String(row.shot_id)))
}

/** 已启用分镜图的镜头从整段 shotList 中剔除，其余镜头保持原顺序。 */
export function remainingShots(shots: ShotRow[], enabledIds: ReadonlySet<string>): ShotRow[] {
  return shots.filter((shot) => !enabledIds.has(shot.id))
}

/** 按剩余镜头重算段容器：sum + 前后余量 → 最小合法限制容器（4–15s）。 */
export function planShotTiming(shots: ShotRow[], enabledIds: ReadonlySet<string>): ShotTimingPlan {
  const remaining = remainingShots(shots, enabledIds)
  const excluded = shots.length - remaining.length
  if (remaining.length === 0) {
    return { total: shots.length, excluded, remaining: 0, contentSumSec: 0, timing: null }
  }
  const sum = remaining.reduce((acc, shot) => acc + Math.max(0, Number(shot.dur_sec) || 0), 0)
  return {
    total: shots.length,
    excluded,
    remaining: remaining.length,
    contentSumSec: Number(sum.toFixed(2)),
    timing: timingFor(chooseRequestSec(sum))
  }
}

/** 单段（含分镜镜头排除）的当前时长计划。 */
export function segmentShotPlan(db: DatabaseSync, segmentId: string, projectId: string): ShotTimingPlan & {
  shots: ShotRow[]
  remainingList: ShotRow[]
} {
  const shots = shotsOfSegment(db, segmentId)
  const enabled = boardEnabledShotIds(db, projectId)
  const plan = planShotTiming(shots, enabled)
  return { ...plan, shots, remainingList: remainingShots(shots, enabled) }
}

/** 把剩余镜头渲染成时间行：`1. 0.0–5.0s｜中景｜画面｜角色（开口）：台词｜运镜`。 */
export function shotListText(shots: ShotRow[], narratorAliases: readonly string[], startAt = 0): string {
  let cursor = Math.max(0, Number(startAt) || 0)
  return shots
    .map((shot, index) => {
      const start = cursor
      cursor += Number(shot.dur_sec) || 0
      const spoken = shot.line
        ? `｜${shot.speaker ?? '未知'}${lineAnnotation(
            resolveLineKind({ speaker: shot.speaker, text: shot.line, kind: shot.line_kind }, [...narratorAliases])
          )}：<d>${shot.line}</d>`
        : ''
      return `${index + 1}. ${start.toFixed(1)}–${cursor.toFixed(1)}s｜${shot.size ?? '中景'}｜${shot.visual}${spoken}｜${
        shot.camera ?? '固定'
      }`
    })
    .join('\n')
}

/** 单镜头单独生成：只有一行镜头描述，时间从 0 起算。 */
export function singleShotLine(shot: ShotRow, narratorAliases: readonly string[]): string {
  return shotListText([shot], narratorAliases, 0)
}

export function dialogueText(shots: ShotRow[], narratorAliases: readonly string[]): string {
  return (
    shots
      .filter((shot) => shot.line)
      .map((shot) => {
        const kind = resolveLineKind(
          { speaker: shot.speaker, text: shot.line, kind: shot.line_kind },
          [...narratorAliases]
        )
        return `镜${shot.no} ${shot.speaker ?? '未知'}：${shot.line}${lineAnnotation(kind)}`
      })
      .join('\n') || '（本段无台词）'
  )
}

/** 项目旁白别名：与提示词渲染保持一致，旁白/心声不配口型。 */
export function narratorAliasesOf(db: DatabaseSync): string[] {
  return readNarrator(db)?.aliases ?? []
}
