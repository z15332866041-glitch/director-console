import { describe, expect, it } from 'vitest'
import {
  adoptableSec,
  allocatable,
  buildVoiceCards,
  createDesignSlots,
  designErrorText,
  designProgress,
  estimateSec,
  failedSlotIndices,
  filterVoiceCards,
  importanceOf,
  mergeCandidates,
  nextSlotIndex,
  previewCharCount,
  previewLimit,
  retryFailedSlots,
  voiceSummary,
  waveHeights,
  waveTone
} from './voiceWall'
import type { VoiceSampleLike } from './voiceWall'
import type { Importance } from '../ui/roleRules'

const sample = (id: string, durationSec: number, isLead = false): VoiceSampleLike => ({
  id,
  path: `资产/音色/${id}.wav`,
  durationSec,
  isLead
})

const NAMES = ['赵建飞', '张敏', '王芳', '周涛', '路人甲', '保安']
const IMPORTANCE: Record<string, Importance> = {
  赵建飞: 'lead',
  张敏: 'lead',
  王芳: 'support',
  周涛: 'support',
  路人甲: 'npc',
  保安: 'npc'
}
const SAMPLES: Record<string, VoiceSampleLike[]> = {
  赵建飞: [sample('v1', 10, true)],
  张敏: [sample('v2', 5, true)],
  王芳: [sample('v3', 8)],
  路人甲: [sample('v4', 10)]
}

const cards = buildVoiceCards({ names: NAMES, importance: IMPORTANCE, samples: SAMPLES })

describe('buildVoiceCards', () => {
  it('按 主角 → 配角 → NPC 排序', () => {
    expect(cards.map((c) => c.importance)).toEqual(['lead', 'lead', 'support', 'support', 'npc', 'npc'])
    expect(cards[0]?.name).toBe('张敏')
  })

  it('徽标口径：10s / 8s 有效 / 5s 无效 / 无样本未绑', () => {
    const zhao = cards.find((c) => c.name === '赵建飞')
    const zhang = cards.find((c) => c.name === '张敏')
    const wang = cards.find((c) => c.name === '王芳')
    const liu = cards.find((c) => c.name === '周涛')
    expect(zhao?.badge).toEqual({ text: '10s 音色', tone: 'ok' })
    expect(wang?.badge).toEqual({ text: '8s 音色', tone: 'ok' })
    expect(wang?.valid).toBe(true)
    expect(zhang?.badge).toEqual({ text: '5s 无效', tone: 'bad' })
    expect(zhang?.valid).toBe(false)
    expect(liu?.badge).toEqual({ text: '未绑音色', tone: 'none' })
    expect(liu?.samples).toHaveLength(0)
  })

  it('多个样本时长排序：有效样本在前、长的在前', () => {
    const multi = buildVoiceCards({
      names: ['王芳'],
      importance: { 王芳: 'support' },
      samples: { 王芳: [sample('a', 5), sample('b', 10), sample('c', 12)] }
    })
    expect(multi[0]?.samples.map((s) => s.durationSec)).toEqual([12, 10, 5])
    expect(multi[0]?.longest).toBe(12)
  })

  it('NPC 标记不参与分配', () => {
    const npc = cards.filter((c) => c.npc).map((c) => c.name)
    expect(npc).toEqual(['保安', '路人甲'].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')))
    expect(allocatable(cards.find((c) => c.name === '路人甲')!)).toBe(false)
    expect(allocatable(cards.find((c) => c.name === '赵建飞')!)).toBe(true)
  })

  it('重名只出现一次，空名跳过', () => {
    const dup = buildVoiceCards({ names: ['甲', '甲', ''], importance: { 甲: 'support' }, samples: {} })
    expect(dup).toHaveLength(1)
  })
})

describe('importanceOf', () => {
  it('没有显式重要度时按是否有主角样本推断', () => {
    expect(importanceOf('新人', {}, [sample('x', 10, true)])).toBe('lead')
    expect(importanceOf('新人', {}, [sample('x', 10, false)])).toBe('support')
    expect(importanceOf('新人', { 新人: 'npc' }, [sample('x', 10, true)])).toBe('npc')
  })
})

describe('filterVoiceCards / voiceSummary', () => {
  it('筛选有效 / 无效 / 未绑 / NPC', () => {
    expect(filterVoiceCards(cards, 'ok', '').map((c) => c.name)).toEqual(['赵建飞', '王芳', '路人甲'])
    expect(filterVoiceCards(cards, 'invalid', '').map((c) => c.name)).toEqual(['张敏'])
    expect(filterVoiceCards(cards, 'none', '').map((c) => c.name)).toEqual(['周涛', '保安'])
    expect(filterVoiceCards(cards, 'npc', '').map((c) => c.name)).toHaveLength(2)
  })

  it('按名字搜索叠加', () => {
    expect(filterVoiceCards(cards, 'all', '张').map((c) => c.name)).toEqual(['张敏'])
    expect(filterVoiceCards(cards, 'ok', '张')).toHaveLength(0)
  })

  it('汇总口径与卡片一致', () => {
    const s = voiceSummary(cards)
    expect(s).toEqual({ total: 6, ok: 3, invalid: 1, none: 2, npc: 2 })
  })
})

describe('waveHeights / waveTone', () => {
  it('同一 seed 稳定、长度可控、值在 0–1', () => {
    const a = waveHeights('赵建飞-10')
    const b = waveHeights('赵建飞-10')
    expect(a).toEqual(b)
    expect(a).toHaveLength(40)
    expect(a.every((h) => h > 0.05 && h <= 1)).toBe(true)
    expect(waveHeights('x', 8)).toHaveLength(8)
    expect(waveHeights('x', 1)).toHaveLength(4)
  })

  it('不同角色波形不同', () => {
    expect(waveHeights('赵建飞')).not.toEqual(waveHeights('张敏'))
  })

  it('tone 跟 10s 口径走', () => {
    expect(waveTone(cards.find((c) => c.name === '赵建飞')!)).toBe('normal')
    expect(waveTone(cards.find((c) => c.name === '张敏')!)).toBe('bad')
    expect(waveTone(cards.find((c) => c.name === '周涛')!)).toBe('muted')
    expect(waveTone(cards.find((c) => c.name === '保安')!)).toBe('muted')
  })
})

/* ---------- 音色设计（参考音生成） ---------- */

const text = (chars: number): string => '一'.repeat(chars)

describe('estimateSec / previewCharCount', () => {
  it('字数按码点算，一个汉字 = 1', () => {
    expect(previewCharCount('')).toBe(0)
    expect(previewCharCount('赵建飞，我回来了。')).toBe(9)
    expect(previewCharCount('😀')).toBe(1)
  })

  it('预计时长 = 字数 / 4.2，四舍五入到 0.1s', () => {
    expect(estimateSec('')).toBe(0)
    expect(estimateSec(text(42))).toBe(10)
    expect(estimateSec(text(50))).toBe(11.9)
    expect(estimateSec(text(63))).toBe(15)
    expect(estimateSec(text(64))).toBe(15.2)
  })
})

describe('previewLimit', () => {
  it('正常区间不提示', () => {
    const ok = previewLimit(text(60)) // 14.3s
    expect(ok.sec).toBe(14.3)
    expect(ok.warn).toBe(false)
    expect(ok.disabled).toBe(false)
    expect(ok.reason).toBe('')
  })

  it('>14.5s 标黄但不拦', () => {
    const warn = previewLimit(text(62)) // 14.8s
    expect(warn.sec).toBe(14.8)
    expect(warn.warn).toBe(true)
    expect(warn.disabled).toBe(false)
    expect(warn.reason).toContain('接近 15s')
  })

  it('>15s 禁用生成', () => {
    const bad = previewLimit(text(64)) // 15.2s
    expect(bad.warn).toBe(true)
    expect(bad.disabled).toBe(true)
    expect(bad.reason).toContain('15s')
    // 63 字正好 15.0s，属于「不超过 15s」，可以生成
    expect(previewLimit(text(63)).disabled).toBe(false)
  })
})

describe('adoptableSec', () => {
  it('采用口径 2–15s（与后端一致）', () => {
    expect(adoptableSec(null)).toBe(false)
    expect(adoptableSec(undefined)).toBe(false)
    expect(adoptableSec(2)).toBe(false)
    expect(adoptableSec(2.1)).toBe(true)
    expect(adoptableSec(10)).toBe(true)
    expect(adoptableSec(15)).toBe(true)
    expect(adoptableSec(15.1)).toBe(false)
  })
})

describe('mergeCandidates', () => {
  const candidate = (id: string) => ({
    id,
    characterId: '赵建飞',
    trialPath: `资产/音色/候选/${id}.wav`,
    durationSec: null,
    status: 'candidate'
  })

  it('按 id 去重、保留已有顺序、新的追加', () => {
    const first = mergeCandidates([], [candidate('a'), candidate('b')])
    expect(first.map((c) => c.id)).toEqual(['a', 'b'])
    const second = mergeCandidates(first, [candidate('b'), candidate('c')])
    expect(second.map((c) => c.id)).toEqual(['a', 'b', 'c'])
    expect(mergeCandidates(first, [])).toHaveLength(2)
  })

  it('重复合并幂等', () => {
    const once = mergeCandidates([candidate('a')], [candidate('b')])
    expect(mergeCandidates(once, [candidate('a'), candidate('b')])).toEqual(once)
  })
})

describe('design slots', () => {
  it('串行队列按 0→1→2 走', () => {
    const slots = createDesignSlots(3)
    expect(slots.map((s) => s.status)).toEqual(['pending', 'pending', 'pending'])
    expect(nextSlotIndex(slots)).toBe(0)
    const first = slots.map((s) => (s.index === 0 ? { ...s, status: 'done' as const } : s))
    expect(nextSlotIndex(first)).toBe(1)
  })

  it('失败重试只重试失败项，成功的不重跑', () => {
    let slots = createDesignSlots(3)
    slots = slots.map((s) =>
      s.index === 0 ? { ...s, status: 'done' as const, candidateId: 'c0' } : s.index === 1 ? { ...s, status: 'failed' as const, error: '限流' } : { ...s, status: 'done' as const, candidateId: 'c2' }
    )
    expect(nextSlotIndex(slots)).toBeNull()
    expect(failedSlotIndices(slots)).toEqual([1])
    expect(designProgress(slots)).toEqual({ current: 3, total: 3, done: 2, failed: 1 })

    const retried = retryFailedSlots(slots)
    expect(retried.map((s) => s.status)).toEqual(['done', 'pending', 'done'])
    expect(retried[0]?.candidateId).toBe('c0')
    expect(retried[2]?.candidateId).toBe('c2')
    expect(retried[1]?.error).toBeUndefined()
    expect(nextSlotIndex(retried)).toBe(1)
    expect(failedSlotIndices(retried)).toEqual([])
  })

  it('进度文案跟着 running 走', () => {
    const slots = createDesignSlots(3).map((s) => (s.index === 1 ? { ...s, status: 'running' as const } : s))
    expect(designProgress(slots)).toEqual({ current: 2, total: 3, done: 0, failed: 0 })
    expect(designProgress(createDesignSlots(1))).toEqual({ current: 1, total: 1, done: 0, failed: 0 })
  })
})

describe('designErrorText', () => {
  it('后端 hints 优先，其次按错误码给可执行动作', () => {
    expect(designErrorText({ code: 'PROVIDER_ERROR', message: '账户余额不足', hints: ['到控制台充值'] })).toBe(
      '账户余额不足；到控制台充值'
    )
    expect(designErrorText({ code: 'AUTH', message: '未配置音色设计 Key' })).toContain('设置')
    expect(designErrorText({ code: 'PROJECT_NOT_FOUND', message: '请先打开项目' })).toContain('项目')
    expect(designErrorText({ code: 'LOCAL', message: '写入失败' })).toBe('写入失败（LOCAL）')
  })

  it('过滤 contracts 的泛化提示，按文案给更具体的动作', () => {
    const limited = designErrorText({
      code: 'PROVIDER_ERROR',
      message: '音色接口限流（20 RPM），请稍后重试',
      hints: ['检查模型名与请求参数', '稍后重试或换供应商']
    })
    expect(limited).toContain('等 1 分钟')
    expect(limited).not.toContain('检查模型名')

    expect(designErrorText({ code: 'AUTH', message: '未配置音色设计 Key', hints: ['稍后重试或换供应商'] })).toContain(
      'MiniMax API Key'
    )
    expect(designErrorText({ code: 'PROVIDER_ERROR', message: 'MiniMax 账户余额不足' })).toContain('充值')
  })
})
