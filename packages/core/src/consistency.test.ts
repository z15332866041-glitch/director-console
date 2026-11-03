import { describe, expect, it } from 'vitest'
import { checkConsistency } from './consistency'

const characters = [{ name: '小明', aliases: ['明明'] }]
const scenes = [{ name: '客厅' }]

describe('checkConsistency', () => {
  it('passes when names appear', () => {
    const r = checkConsistency({ characters, scenes, prompts: [{ no: 1, text: '小明在客厅' }] })
    expect(r.warnings).toBe(0)
  })

  it('warns missing character', () => {
    const r = checkConsistency({ characters, scenes, prompts: [{ no: 1, text: '客厅空镜' }] })
    expect(r.issues.some((i) => i.code === 'CHARACTER_MISSING')).toBe(true)
  })

  it('warns missing scene', () => {
    const r = checkConsistency({ characters, scenes, prompts: [{ no: 1, text: '小明走进来' }] })
    expect(r.issues.some((i) => i.code === 'SCENE_MISSING')).toBe(true)
  })

  it('flags alias-only usage', () => {
    const r = checkConsistency({ characters, scenes, prompts: [{ no: 2, text: '明明坐下，客厅' }] })
    expect(r.issues.some((i) => i.code === 'ALIAS_USED' && i.segmentNo === 2)).toBe(true)
  })

  it('warns when no prompt', () => {
    const r = checkConsistency({ characters: [], scenes: [], prompts: [] })
    expect(r.issues.some((i) => i.code === 'NO_PROMPT')).toBe(true)
  })
})
