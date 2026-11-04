import { describe, expect, it } from 'vitest'
import { allocatable, buildVoiceCards, filterVoiceCards, importanceOf, voiceSummary, waveHeights, waveTone } from './voiceWall'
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

  it('10s 徽标口径：10s 有效 / 5s 无效 / 无样本未绑', () => {
    const zhao = cards.find((c) => c.name === '赵建飞')
    const zhang = cards.find((c) => c.name === '张敏')
    const liu = cards.find((c) => c.name === '周涛')
    expect(zhao?.badge).toEqual({ text: '10s 音色', tone: 'ok' })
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
    expect(filterVoiceCards(cards, 'ok', '').map((c) => c.name)).toEqual(['赵建飞', '路人甲'])
    expect(filterVoiceCards(cards, 'invalid', '').map((c) => c.name)).toEqual(['张敏', '王芳'])
    expect(filterVoiceCards(cards, 'none', '').map((c) => c.name)).toEqual(['周涛', '保安'])
    expect(filterVoiceCards(cards, 'npc', '').map((c) => c.name)).toHaveLength(2)
  })

  it('按名字搜索叠加', () => {
    expect(filterVoiceCards(cards, 'all', '张').map((c) => c.name)).toEqual(['张敏'])
    expect(filterVoiceCards(cards, 'ok', '张')).toHaveLength(0)
  })

  it('汇总口径与卡片一致', () => {
    const s = voiceSummary(cards)
    expect(s).toEqual({ total: 6, ok: 2, invalid: 2, none: 2, npc: 2 })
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
