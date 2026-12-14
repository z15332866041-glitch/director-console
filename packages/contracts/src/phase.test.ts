import { describe, expect, it } from 'vitest'
import { PHASE_AUTO_LIMITS, parsePhases, ScriptCharacterSchema, ScriptSceneSchema } from './index'

describe('phase contract', () => {
  it('parses optional phases on characters and scenes', () => {
    const character = ScriptCharacterSchema.parse({
      name: '李雷',
      phases: [
        { name: '常态', prompt: '深灰夹克' },
        { name: '受伤', prompt: '左脸擦伤', parentName: '常态', trigger: '受伤' }
      ]
    })
    expect(character.phases).toHaveLength(2)
    expect(character.phases?.[1]).toMatchObject({ name: '受伤', parentName: '常态', trigger: '受伤' })

    const scene = ScriptSceneSchema.parse({
      name: '客厅',
      phases: [{ name: '被砸毁', prompt: '家具翻倒' }]
    })
    expect(scene.phases?.[0]?.name).toBe('被砸毁')

    // 旧数据：没有 phases 也能解析
    expect(ScriptCharacterSchema.parse({ name: '韩梅梅' }).phases).toBeUndefined()
    expect(ScriptSceneSchema.parse({ name: '巷口' }).phases).toBeUndefined()
  })

  it('reads features.phases tolerantly', () => {
    const phases = parsePhases([
      { id: 'a', name: '常态', order: 0, prompt: 'p' },
      { id: 'a', name: '重复 id', order: 1, prompt: 'p' },
      { id: '', name: '坏数据', order: 2, prompt: 'p' },
      null,
      'nope'
    ])
    expect(phases.map((phase) => phase.id)).toEqual(['a'])
    expect(parsePhases(undefined)).toEqual([])
    expect(parsePhases({ not: 'array' })).toEqual([])
  })

  it('exposes the automatic caps (character 9 / npc 2 / scene 3)', () => {
    expect(PHASE_AUTO_LIMITS).toEqual({ character: 9, npc: 2, scene: 3 })
  })
})
