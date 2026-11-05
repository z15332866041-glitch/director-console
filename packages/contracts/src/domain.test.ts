import { describe, expect, it } from 'vitest'
import {
  DialogueLineSchema,
  ProjectSchema,
  ScriptExtractionSchema,
  StorySettingSchema,
  VoiceProfileSchema,
  WorkflowProfileSchema,
  NIGHT_SCENE_PROMPT_CONSTRAINT,
  buildNightScenePrompt,
  nightSceneName,
  sceneBaseName,
  sceneNeedsNight,
  sceneTimeOfDay
} from './domain'

describe('domain schemas', () => {
  it('parses project with defaults', () => {
    const p = ProjectSchema.parse({ id: 'p1', name: 'x', path: 'D:/p', createdAt: 'now' })
    expect(p.aspect).toBe('16:9')
    expect(p.fps).toBe(24)
  })

  it('parses dialogue line', () => {
    const l = DialogueLineSchema.parse({
      id: 'l1',
      shotId: 's1',
      speaker: '小明',
      text: '走',
      kind: 'on_camera',
      targetSec: 3,
      charBudget: 12
    })
    expect(l.rate).toBe(1)
  })

  it('parses an optional story setting with all fields optional', () => {
    expect(StorySettingSchema.parse({})).toEqual({})
    expect(StorySettingSchema.parse({ era: '1990年代', country: '中国', region: '北方小城' })).toMatchObject({
      era: '1990年代',
      country: '中国'
    })
    // 旧抽取结果没有 setting 也能解析
    const legacy = ScriptExtractionSchema.parse({
      docType: 'prose',
      characters: [{ name: '小明' }],
      scenes: [],
      dialogue: [],
      suggestions: []
    })
    expect(legacy.setting).toBeUndefined()
    const modern = ScriptExtractionSchema.parse({
      docType: 'prose',
      setting: { era: '1990年代', country: '中国', region: '北方小城', note: '市井现实' },
      characters: [{ name: '保安', appearance: '中国人，东亚面孔，50 岁男性' }],
      scenes: [],
      dialogue: [],
      suggestions: []
    })
    expect(modern.setting?.era).toBe('1990年代')
    expect(modern.characters[0]?.appearance).toContain('中国人')
  })

  it('parses scene prompts, timeOfDay and props, and keeps old data compatible', () => {
    const extraction = ScriptExtractionSchema.parse({
      docType: 'prose',
      characters: [],
      scenes: [
        { name: '客厅', prompt: '1990年代中国北方小城客厅，白天，木家具，暖光', timeOfDay: ['day', 'night'] },
        { name: '巷口', prompt: '县城巷口，阴天，水泥墙，自行车' }
      ],
      props: [{ name: '搪瓷缸', prompt: '白底蓝边搪瓷缸，掉瓷，1990年代', scene: '客厅' }],
      dialogue: [],
      suggestions: []
    })
    expect(extraction.scenes[0]?.prompt).toContain('客厅')
    expect(extraction.scenes[0]?.timeOfDay).toEqual(['day', 'night'])
    expect(sceneTimeOfDay(extraction.scenes[1]!)).toEqual(['day'])
    expect(sceneNeedsNight(extraction.scenes[0]!)).toBe(true)
    expect(sceneNeedsNight(extraction.scenes[1]!)).toBe(false)
    expect(extraction.props?.[0]).toMatchObject({ name: '搪瓷缸', scene: '客厅' })

    // 旧抽取结果没有 prompt / timeOfDay / props 也能解析
    const legacy = ScriptExtractionSchema.parse({
      docType: 'prose',
      characters: [],
      scenes: [{ name: '客厅' }],
      dialogue: [],
      suggestions: []
    })
    expect(legacy.scenes[0]?.prompt).toBeUndefined()
    expect(legacy.props).toBeUndefined()
  })

  it('derives day/night scene names and enforces the night prompt constraint', () => {
    expect(nightSceneName('客厅')).toBe('客厅·夜')
    expect(nightSceneName('客厅·夜')).toBe('客厅·夜')
    expect(sceneBaseName('客厅·夜')).toBe('客厅')
    expect(buildNightScenePrompt('1990年代客厅')).toContain(NIGHT_SCENE_PROMPT_CONSTRAINT)
    // 幂等：已经带约束时不重复追加
    const once = buildNightScenePrompt('1990年代客厅')
    expect(buildNightScenePrompt(once)).toBe(once)
  })

  it('parses voice profile', () => {
    const v = VoiceProfileSchema.parse({
      id: 'v1',
      projectId: 'p1',
      characterId: 'c1',
      provider: 'tts-x',
      voiceId: 'voice-1'
    })
    expect(v.isLead).toBe(false)
  })

  it('parses workflow profile with slot policy', () => {
    const w = WorkflowProfileSchema.parse({
      id: 'w1',
      name: 'H3',
      provider: 'runninghub',
      workflowId: '123',
      mapping: {},
      capability: { maxImages: 9 }
    })
    expect(w.slotPolicy).toBe('derive')
    expect(w.capability.audioRefMax).toBe(0)
  })
})
