/**
 * 分镜图（单镜头首帧图）契约：
 * - 一张分镜图只服务「该镜头单独生成」，不影响所属段参考图；
 * - 默认关闭，用户在指定镜头上手动开启；
 * - 候选图保留最近 30 张，pick 后 apply 才把首帧参考注册到该镜头。
 */
import { z } from 'zod'

/** 一次最多抽几张候选图（滑块 1–5） */
export const SHOT_BOARD_MAX_COUNT = 5
/** 候选图最多保留最近多少张 */
export const SHOT_BOARD_MAX_CANDIDATES = 30

/** 生成时允许选的资产类型：场景 / 人物 / 道具（分镜图本身代替场景+大部分人物） */
export const SHOT_BOARD_REF_KINDS = ['scene', 'character', 'prop'] as const

export interface ShotBoardCandidate {
  /** 项目相对路径（POSIX 分隔符） */
  path: string
  /** 生成落库时间（ISO） */
  createdAt: string
}

export interface ShotBoardView {
  shotId: string
  segmentId: string
  segmentNo: number
  shotNo: number
  enabled: boolean
  prompt: string | null
  refAssetIds: string[]
  candidates: ShotBoardCandidate[]
  pickedPath: string | null
  /** 本次生成的一次性提示（例如当前生图通道不支持参考图，已按文字描述生成） */
  notice?: string
}

/** 生成页「生成分镜镜头」列表的一行：已启用分镜图的镜头 + 是否已单独出片 */
export interface ShotBoardShotView {
  shotId: string
  segmentId: string
  segmentNo: number
  shotNo: number
  size: string | null
  durSec: number
  visual: string
  enabled: boolean
  pickedPath: string | null
  prompt: string | null
  /** true = 该镜头已有成功落库的单镜头产物 */
  generated: boolean
}

/** draftPrompt 的 LLM 输出结构：只要一段画面描述提示词 */
export const ShotBoardDraftSchema = z.object({
  prompt: z.string().trim().min(1).max(4000)
})
export type ShotBoardDraft = z.infer<typeof ShotBoardDraftSchema>
