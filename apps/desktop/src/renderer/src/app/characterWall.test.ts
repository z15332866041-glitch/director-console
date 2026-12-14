import { describe, expect, it } from 'vitest'
import {
  characterStateLabel,
  characterSummary,
  filterCharacters,
  maxSegmentsOf,
  npcWithoutSheet,
  presencePercent,
  sampleValid,
  sortCharacters,
  voiceBadge
} from './characterWall'
import type { CharacterLike } from './characterWall'

const one = (name: string, importance: CharacterLike['importance'], aliases: string[], segments: number): CharacterLike => ({
  id: name,
  name,
  importance,
  aliases,
  stats: { segments, shots: segments * 2, lines: segments + 2 },
  samples: []
})

const CHARACTER_STUB: CharacterLike[] = [
  one('赵建飞', 'lead', ['建飞', '赵总'], 18),
  one('张敏', 'lead', ['敏姐'], 16),
  one('李伟', 'lead', ['伟哥'], 14),
  one('王芳', 'support', ['芳姐'], 9),
  one('刘洋', 'support', [], 8),
  one('陈静', 'support', [], 7),
  one('周涛', 'support', ['涛子'], 6),
  one('孙倩', 'support', [], 5),
  one('路人甲', 'npc', [], 4),
  one('保安', 'npc', [], 3),
  one('服务员', 'npc', [], 2),
  one('司机', 'npc', [], 1)
]

describe('filterCharacters', () => {
  it('按重要度筛选', () => {
    expect(filterCharacters(CHARACTER_STUB, 'all', '')).toHaveLength(12)
    expect(filterCharacters(CHARACTER_STUB, 'lead', '')).toHaveLength(3)
    expect(filterCharacters(CHARACTER_STUB, 'support', '')).toHaveLength(5)
    expect(filterCharacters(CHARACTER_STUB, 'npc', '')).toHaveLength(4)
  })

  it('按名字或别名搜索', () => {
    expect(filterCharacters(CHARACTER_STUB, 'all', '赵').map((c) => c.name)).toEqual(['赵建飞'])
    expect(filterCharacters(CHARACTER_STUB, 'all', '建飞').map((c) => c.name)).toEqual(['赵建飞'])
    expect(filterCharacters(CHARACTER_STUB, 'all', '姐').length).toBeGreaterThan(0)
    expect(filterCharacters(CHARACTER_STUB, 'npc', '路人').map((c) => c.name)).toEqual(['路人甲'])
  })

  it('筛选与搜索叠加', () => {
    // 「姐」命中别名：敏姐（主角）、芳姐（配角）
    expect(filterCharacters(CHARACTER_STUB, 'lead', '姐').map((c) => c.name)).toEqual(['张敏'])
    expect(filterCharacters(CHARACTER_STUB, 'support', '姐').map((c) => c.name)).toEqual(['王芳'])
    expect(filterCharacters(CHARACTER_STUB, 'npc', '姐')).toHaveLength(0)
  })
})

describe('characterSummary', () => {
  it('统计总数与三档重要度', () => {
    expect(characterSummary(CHARACTER_STUB)).toEqual({ total: 12, lead: 3, support: 5, npc: 4 })
  })
})

describe('sortCharacters', () => {
  it('主角 → 配角 → NPC，同档按出场段数降序', () => {
    const sorted = sortCharacters(CHARACTER_STUB)
    expect(sorted[0]?.name).toBe('赵建飞')
    expect(sorted.slice(0, 3).every((c) => c.importance === 'lead')).toBe(true)
    expect(sorted[3]?.importance).toBe('support')
    expect(sorted[11]?.importance).toBe('npc')
    expect(sorted.map((c) => c.stats.segments)).toEqual([18, 16, 14, 9, 8, 7, 6, 5, 4, 3, 2, 1])
  })

  it('不改原数组', () => {
    const copy = [...CHARACTER_STUB]
    sortCharacters(CHARACTER_STUB)
    expect(CHARACTER_STUB).toEqual(copy)
  })
})

describe('voiceBadge / sampleValid', () => {
  it('没有样本 → 未绑音色（灰）', () => {
    expect(voiceBadge([])).toEqual({ text: '未绑音色', tone: 'none' })
  })

  it('≥ 10s → 10s 音色（绿）', () => {
    expect(voiceBadge([{ durationSec: 10 }])).toEqual({ text: '10s 音色', tone: 'ok' })
    expect(voiceBadge([{ durationSec: 5 }, { durationSec: 10 }])).toEqual({ text: '10s 音色', tone: 'ok' })
  })

  it('≥ 8s 有效：8s / 9.6s 绿，< 8s 标红', () => {
    expect(voiceBadge([{ durationSec: 8 }])).toEqual({ text: '8s 音色', tone: 'ok' })
    expect(voiceBadge([{ durationSec: 9.6 }])).toEqual({ text: '9.6s 音色', tone: 'ok' })
    expect(voiceBadge([{ durationSec: 5 }])).toEqual({ text: '5s 无效', tone: 'bad' })
    expect(voiceBadge([{ durationSec: 3 }, { durationSec: 7.9 }])).toEqual({ text: '7.9s 无效', tone: 'bad' })
  })

  it('阈值 8s：≥8 有效，<8 与空值无效', () => {
    expect(sampleValid(8)).toBe(true)
    expect(sampleValid(9.9)).toBe(true)
    expect(sampleValid(10)).toBe(true)
    expect(sampleValid(12)).toBe(true)
    expect(sampleValid(7.9)).toBe(false)
    expect(sampleValid(5)).toBe(false)
    expect(sampleValid(null)).toBe(false)
  })
})

describe('出场占比', () => {
  it('按本页最高段数折算比例，最小 6%', () => {
    const max = maxSegmentsOf(CHARACTER_STUB)
    expect(max).toBe(18)
    expect(presencePercent(18, max)).toBe(100)
    expect(presencePercent(9, max)).toBe(50)
    expect(presencePercent(1, max)).toBe(6)
    expect(presencePercent(0, max)).toBe(0)
  })
})

describe('characterStateLabel', () => {
  it('三档重要度中文标签', () => {
    expect(characterStateLabel(CHARACTER_STUB[0]!)).toBe('主角')
    expect(characterStateLabel(CHARACTER_STUB[3]!)).toBe('配角')
    expect(characterStateLabel(CHARACTER_STUB[8]!)).toBe('NPC')
  })
})

describe('npcWithoutSheet', () => {
  it('只挑 NPC 且还没有人设图的角色', () => {
    const withImage = new Set(['保安'])
    const targets = npcWithoutSheet(CHARACTER_STUB, (name) => withImage.has(name))
    expect(targets.map((c) => c.name)).toEqual(['路人甲', '服务员', '司机'])
    expect(targets.every((c) => c.importance === 'npc')).toBe(true)
  })

  it('没有任何 NPC 缺图时返回空数组', () => {
    expect(npcWithoutSheet(CHARACTER_STUB, () => true)).toEqual([])
  })

  it('保持传入顺序（角色墙已按主角 → 配角 → NPC 排好）', () => {
    const shuffled = sortCharacters(CHARACTER_STUB)
    const targets = npcWithoutSheet(shuffled, () => false)
    expect(targets.map((c) => c.name)).toEqual(['路人甲', '保安', '服务员', '司机'])
  })
})

describe('旁白', () => {
  const narrator: CharacterLike = {
    ...one('旁白', 'npc', ['叙述者'], 6),
    isNarrator: true
  }
  const WITH_NARRATOR: CharacterLike[] = [narrator, ...CHARACTER_STUB]

  it('旁白固定置顶', () => {
    expect(sortCharacters(WITH_NARRATOR)[0]?.name).toBe('旁白')
  })

  it('只出现在「全部」，不混进主角/配角/NPC 筛选', () => {
    expect(filterCharacters(WITH_NARRATOR, 'all', '').some((c) => c.isNarrator)).toBe(true)
    expect(filterCharacters(WITH_NARRATOR, 'lead', '').some((c) => c.isNarrator)).toBe(false)
    expect(filterCharacters(WITH_NARRATOR, 'support', '').some((c) => c.isNarrator)).toBe(false)
    expect(filterCharacters(WITH_NARRATOR, 'npc', '').some((c) => c.isNarrator)).toBe(false)
  })

  it('统计不计入主角/配角/NPC，但总数包含', () => {
    const s = characterSummary(WITH_NARRATOR)
    expect(s.total).toBe(13)
    expect(s.lead).toBe(3)
    expect(s.support).toBe(5)
    expect(s.npc).toBe(4)
  })

  it('NPC 一键生成永远不含旁白（即使重要度被误设成 npc）', () => {
    const targets = npcWithoutSheet(sortCharacters(WITH_NARRATOR), () => false)
    expect(targets.some((c) => c.isNarrator)).toBe(false)
    expect(targets.map((c) => c.name)).toEqual(['路人甲', '保安', '服务员', '司机'])
  })

  it('音色有效口径统一为 8–15s（9.3s 有效，7.9s 与 16s 无效）', () => {
    expect(sampleValid(9.3)).toBe(true)
    expect(sampleValid(8)).toBe(true)
    expect(sampleValid(15)).toBe(true)
    expect(sampleValid(7.9)).toBe(false)
    expect(sampleValid(15.1)).toBe(false)
    expect(voiceBadge([{ durationSec: 9.3 }])).toEqual({ text: '9.3s 音色', tone: 'ok' })
    expect(voiceBadge([{ durationSec: 16 }])).toEqual({ text: '16s 无效', tone: 'bad' })
  })
})
