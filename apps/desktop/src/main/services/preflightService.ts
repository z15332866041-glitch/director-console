import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import { resolveEpisode } from './episodeService'

export interface PreflightIssue {
  level: 'error' | 'warn'
  code: string
  message: string
  segmentNo?: number
}

export interface PreflightResult {
  issues: PreflightIssue[]
  errors: number
  warnings: number
  canProceed: boolean
}

export interface PreflightService {
  check(input: {
    projectPath: string
    /** 只预检该集的段；不传 = 默认集（第 1 集），保持旧调用可用 */
    episodeId?: string
    segmentFrom?: number
    segmentTo?: number
    profileId?: string
  }): PreflightResult
}

export function createPreflightService(deps: { getDb: (path: string) => DatabaseSync | null }): PreflightService {
  return {
    check({ projectPath, episodeId, segmentFrom, segmentTo, profileId }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const issues: PreflightIssue[] = []
      const push = (level: 'error' | 'warn', code: string, message: string, segmentNo?: number): void => {
        issues.push({ level, code, message, ...(segmentNo === undefined ? {} : { segmentNo }) })
      }

      const from = segmentFrom ?? 1
      const to = segmentTo ?? Number.MAX_SAFE_INTEGER
      // 多集段号只在集内唯一：必须按集取段，否则会把别集同号段一起预检
      // OR episode_id IS NULL 只兼容 v11 之前手工插入的旧行（迁移已回填）
      const episode = resolveEpisode(db, episodeId)
      if (!episode) throw appError('local', 'DB_CORRUPTED', '项目缺少集记录')
      const segs = db
        .prepare(
          'SELECT id, no, status, scene, "cast", ref_override FROM segment WHERE (episode_id = ? OR episode_id IS NULL) AND no BETWEEN ? AND ? ORDER BY no'
        )
        .all(episode.id, from, to) as {
        id: string
        no: number
        status: string
        scene: string | null
        cast: string | null
        ref_override: string | null
      }[]
      if (segs.length === 0) push('error', 'NO_SEGMENT', '范围内没有分段')

      const sceneAssets = db
        .prepare("SELECT name, images FROM asset WHERE kind = 'scene'")
        .all() as { name: string; images: string | null }[]
      const hasReadySceneAsset = (sceneName: string | null): boolean => {
        const target = (sceneName ?? '').trim()
        if (!target) return false
        return sceneAssets.some((a) => {
          const imgs = a.images ? (JSON.parse(a.images) as { path: string }[]) : []
          const rel = imgs[imgs.length - 1]?.path
          if (!rel || !existsSync(join(projectPath, rel))) return false
          const name = a.name.trim()
          if (name === target || name.includes(target) || target.includes(name)) return true
          const [short, long] = name.length <= target.length ? [name, target] : [target, name]
          if (short.length < 3) return false
          let i = 0
          for (let j = 0; j < long.length && i < short.length; j++) if (short[i] === long[j]) i++
          return i === short.length
        })
      }

      let unlocked = 0
      for (const seg of segs) {
        if (seg.status !== 'locked') unlocked++
        const rev = db
          .prepare('SELECT text FROM prompt_rev WHERE segment_id = ? ORDER BY rev DESC LIMIT 1')
          .get(seg.id) as { text: string } | undefined
        if (!rev?.text) push('error', 'NO_PROMPT', `第 ${seg.no} 段没有提示词`, seg.no)

        const cast = seg.cast ? (JSON.parse(seg.cast) as string[]) : []
        let overrideItems: { name?: string; path?: string }[] = []
        if (seg.ref_override) {
          try {
            const parsed = JSON.parse(seg.ref_override) as unknown
            if (Array.isArray(parsed)) overrideItems = parsed as { name?: string; path?: string }[]
          } catch {
            overrideItems = []
          }
        }
        const autoSceneReady = hasReadySceneAsset(seg.scene)
        if (cast.length === 0 && overrideItems.length === 0 && !autoSceneReady) {
          push('warn', 'NO_REF', `第 ${seg.no} 段未绑定参考图`, seg.no)
        }
        for (const id of cast) {
          const a = db.prepare('SELECT name, images FROM asset WHERE id = ?').get(id) as
            | { name: string; images: string | null }
            | undefined
          const images = a?.images ? (JSON.parse(a.images) as { path: string }[]) : []
          const rel = images[0]?.path
          if (!rel || !existsSync(join(projectPath, rel))) {
            push('error', 'REF_MISSING', `第 ${seg.no} 段参考图缺图：${a?.name ?? id}`, seg.no)
          }
        }
        for (const item of overrideItems) {
          if (!item.path || !existsSync(join(projectPath, item.path))) {
            push('error', 'REF_MISSING', `第 ${seg.no} 段手动参考图缺图：${item.name ?? item.path ?? '未知'}`, seg.no)
          }
        }
      }
      if (unlocked > 0) push('warn', 'NOT_LOCKED', `有 ${unlocked} 段未锁版，建议先锁版再批量生成`)

      if (profileId) {
        const p = db.prepare('SELECT capability FROM workflow_profile WHERE id = ?').get(profileId) as
          | { capability: string | null }
          | undefined
        if (!p) push('error', 'NO_PROFILE', '找不到工作流档案')
        else {
          const cap = p.capability ? (JSON.parse(p.capability) as { audioSlots?: number }) : {}
          if ((cap.audioSlots ?? 0) === 0) {
            push('warn', 'NO_AUDIO_SLOT', '该工作流无音频槽位：参考音频不会注入，本批无声纹参考')
          }
        }
      } else {
        push('warn', 'NO_PROFILE', '未选择工作流档案，任务将无法提交')
      }

      const budgetRow = db.prepare("SELECT value FROM setting WHERE key = 'cost.budget'").get() as
        | { value: string }
        | undefined
      const budget = Number(budgetRow?.value ?? 0)
      if (budget > 0) {
        const rows = db.prepare('SELECT cost FROM generation WHERE state = ?').all('done') as { cost: string | null }[]
        const spent = rows.reduce((sum, r) => {
          if (!r.cost) return sum
          try {
            return sum + Number((JSON.parse(r.cost) as { amount: number }).amount)
          } catch {
            return sum
          }
        }, 0)
        if (spent > budget) push('warn', 'OVER_BUDGET', `已花费 ${spent}，超过预算 ${budget}`)
      }

      const errors = issues.filter((i) => i.level === 'error').length
      const warnings = issues.filter((i) => i.level === 'warn').length
      return { issues, errors, warnings, canProceed: errors === 0 }
    }
  }
}
