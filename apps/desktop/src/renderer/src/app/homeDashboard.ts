/** 首页仪表盘的纯逻辑：进度、关键缺口、最近任务。无 DOM。 */

export interface HomeTaskLike {
  segmentNo: number
  version: number
  state: string
  errorCode?: string | null
}

export function progressOf(passed: number, total: number): { pct: number; text: string; sub: string } {
  const t = Number.isFinite(total) && total > 0 ? total : 0
  const p = Number.isFinite(passed) && passed > 0 ? Math.min(passed, t || passed) : 0
  if (t === 0) return { pct: 0, text: '0 段', sub: '还没有分段' }
  return {
    pct: Math.round((p / t) * 1000) / 10,
    text: `${p} / ${t} 段`,
    sub: `通过率 ${Math.round((p / t) * 1000) / 10}%`
  }
}

/** generation.list 按插入顺序返回，最近的在末尾：取最后 n 条并倒序展示。 */
export function recentTasks(tasks: HomeTaskLike[], n = 5): HomeTaskLike[] {
  const count = Math.max(0, Math.trunc(n) || 0)
  return tasks.slice(Math.max(0, tasks.length - count)).reverse()
}

export function taskStateLabel(state: string): { label: string; badge: string } {
  if (state === 'done') return { label: '成功', badge: 'b-ok' }
  if (state === 'failed') return { label: '失败', badge: 'b-bad' }
  if (state === 'running') return { label: '生成中', badge: 'b-run' }
  if (state === 'queued') return { label: '排队中', badge: 'b-run' }
  if (state === 'cancelled') return { label: '已取消', badge: 'b-idle' }
  return { label: state || '未知', badge: 'b-idle' }
}

export interface GapItem {
  key: 'keys' | 'model' | 'images' | 'voices'
  label: string
  value: string
  ok: boolean
  hint: string
  href: string
}

/** 四个关键缺口：Key / 模型 / 缺图段 / 缺音色。 */
export function homeGaps(input: {
  missingKeys: string[]
  model: string
  gapSegments: number
  missingVoices: string[]
}): GapItem[] {
  const keys = input.missingKeys
  return [
    {
      key: 'keys',
      label: '密钥',
      value: keys.length === 0 ? '齐全' : `缺 ${keys.length} 个`,
      ok: keys.length === 0,
      hint: keys.length === 0 ? 'LLM / RunningHub / Agnes 都已配置' : `缺：${keys.join('、')}`,
      href: '#/settings'
    },
    {
      key: 'model',
      label: '模型',
      value: input.model?.trim() ? input.model.trim() : '未配置',
      ok: Boolean(input.model?.trim()),
      hint: input.model?.trim() ? 'Agent 与抽取用这个模型' : '到设置页选一个 LLM 模型',
      href: '#/settings'
    },
    {
      key: 'images',
      label: '缺图段',
      value: input.gapSegments > 0 ? `${input.gapSegments} 段` : '无缺口',
      ok: input.gapSegments === 0,
      hint: input.gapSegments > 0 ? '这些段还没有绑定参考图' : '每段都有参考图',
      href: '#/assets'
    },
    {
      key: 'voices',
      label: '缺音色',
      value: input.missingVoices.length > 0 ? `${input.missingVoices.length} 个角色` : '齐了',
      ok: input.missingVoices.length === 0,
      hint:
        input.missingVoices.length > 0
          ? `还没绑 10s 样本：${input.missingVoices.slice(0, 4).join('、')}${input.missingVoices.length > 4 ? ' 等' : ''}`
          : '主角/配角都有 10s 样本',
      href: '#/voice'
    }
  ]
}

export interface VoiceLike {
  name: string
  importance: string
  samples: { durationSec: number }[]
}

/** 缺音色的角色：非 NPC 且没有任何 ≥8s 的样本（8s 或没有）。 */
export function missingVoiceNames(characters: VoiceLike[]): string[] {
  return characters
    .filter((c) => c.importance !== 'npc')
    .filter((c) => !c.samples.some((s) => Number(s.durationSec) >= 8))
    .map((c) => c.name)
}

export function summarizeTasks(tasks: HomeTaskLike[]): { total: number; done: number; failed: number; running: number } {
  return {
    total: tasks.length,
    done: tasks.filter((t) => t.state === 'done').length,
    failed: tasks.filter((t) => t.state === 'failed').length,
    running: tasks.filter((t) => t.state === 'running' || t.state === 'queued').length
  }
}
