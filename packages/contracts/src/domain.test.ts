import { describe, expect, it } from 'vitest'
import {
  DialogueLineSchema,
  ProjectSchema,
  ScriptExtractionSchema,
  StorySettingSchema,
  VoiceProfileSchema,
  WorkflowProfileSchema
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
