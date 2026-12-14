import { describe, expect, it } from 'vitest'
import { AUDIO_LIMITS, allocateAudioRefs, validateAudioPlan } from './audioRefs'

const s = (character: string, durationSec: number, isLead = false) => ({
  character,
  durationSec,
  isLead,
  path: `${character}-${durationSec}.wav`
})

describe('allocateAudioRefs', () => {
  it('single speaker prefers 10s', () => {
    const r = allocateAudioRefs(['小明'], [s('小明', 5), s('小明', 10)])
    expect(r.clips).toHaveLength(1)
    expect(r.clips[0]?.durationSec).toBe(10)
    expect(r.totalSec).toBe(10)
  })

  it('lead 10s only when lead and support share a segment', () => {
    const r = allocateAudioRefs(['小明', '小红'], [s('小明', 10, true), s('小红', 5), s('小红', 10)])
    expect(r.totalSec).toBe(10)
    expect(r.clips.map((c) => c.durationSec)).toEqual([10])
    expect(r.missing).toEqual(['小红'])
  })

  it('all 5s samples are treated as no audio', () => {
    const r = allocateAudioRefs(
      ['a', 'b', 'c', 'd'],
      [s('a', 5), s('b', 5), s('c', 5), s('d', 5)]
    )
    expect(r.clips).toHaveLength(0)
    expect(r.note).toContain('没有可用的 ≥8s')
  })

  it('three or more speakers keep the lead only', () => {
    const r = allocateAudioRefs(
      ['a', 'b', 'c'],
      [s('a', 10), s('b', 10), s('c', 10)],
      { importance: { a: 'lead', b: 'support', c: 'npc' } as never }
    )
    expect(r.clips).toHaveLength(1)
    expect(r.clips[0]!.character).toBe('a')
    expect(r.totalSec).toBe(10)
  })

  it('does not exceed 15s total', () => {
    const r = allocateAudioRefs(['a', 'b'], [s('a', 10), s('b', 10)], { maxTotalSec: 15 })
    expect(r.totalSec).toBeLessThanOrEqual(15)
    expect(r.clips).toHaveLength(1)
    expect(r.totalSec).toBe(10)
  })
})

describe('validateAudioPlan', () => {
  it('h3 allows 3 clips and 15s', () => {
    expect(validateAudioPlan('h3', { clipCount: 3, totalSec: 15, hasVisualRef: false }).ok).toBe(true)
    expect(validateAudioPlan('h3', { clipCount: 4, totalSec: 15, hasVisualRef: false }).ok).toBe(false)
  })

  it('seedance 2.0 forbids audio-only', () => {
    expect(validateAudioPlan('seedance-2.0', { clipCount: 1, totalSec: 5, hasVisualRef: false }).ok).toBe(false)
    expect(validateAudioPlan('seedance-2.0', { clipCount: 1, totalSec: 5, hasVisualRef: true }).ok).toBe(true)
  })

  it('seedance 2.5 allows 10 clips and 30s', () => {
    expect(validateAudioPlan('seedance-2.5', { clipCount: 10, totalSec: 30, hasVisualRef: false }).ok).toBe(true)
    expect(validateAudioPlan('seedance-2.5', { clipCount: 10, totalSec: 31, hasVisualRef: false }).ok).toBe(false)
    expect(AUDIO_LIMITS['seedance-2.5'].maxClips).toBe(10)
  })
})

describe('三人及以上同框', () => {
  const samples = [
    { character: '甲', path: 'a', durationSec: 10, isLead: true },
    { character: '乙', path: 'b', durationSec: 5 },
    { character: '丙', path: 'c', durationSec: 5 }
  ]

  it('H3 只保主角 10s，配角不分配', () => {
    const r = allocateAudioRefs(['甲', '乙', '丙'], samples, { maxClips: 3, maxTotalSec: 15, perClipMax: 15 })
    expect(r.clips.map((c) => c.character)).toEqual(['甲'])
    expect(r.totalSec).toBe(10)
    expect(r.missing).toEqual(['乙', '丙'])
    expect(r.note).toContain('只给')
  })

  it('Seedance 2.5 三人同框也只保主角（用户规则优先于预算）', () => {
    const all = [
      { character: '甲', path: 'a', durationSec: 10, isLead: true },
      { character: '乙', path: 'b', durationSec: 10 },
      { character: '丙', path: 'c', durationSec: 10 }
    ]
    const r = allocateAudioRefs(['甲', '乙', '丙'], all, { maxClips: 10, maxTotalSec: 30, perClipMax: 30 })
    expect(r.clips).toHaveLength(1)
    expect(r.totalSec).toBe(10)
  })
})

describe('角色重要度', () => {
  it('多人群像里 NPC 不占音频预算', () => {
    const samples = [
      { character: '甲', path: 'a', durationSec: 10 },
      { character: '乙', path: 'b', durationSec: 5 },
      { character: '丙', path: 'c', durationSec: 5 }
    ]
    const r = allocateAudioRefs(['甲', '乙', '丙'], samples, {
      maxClips: 3,
      maxTotalSec: 15,
      perClipMax: 15,
      importance: { 甲: 'lead', 乙: 'support', 丙: 'npc' }
    })
    // 三人同框：只保主角，即使另有配角样本也不分配
    expect(r.clips.map((c) => c.character)).toEqual(['甲'])
    expect(r.totalSec).toBe(10)
  })

  it('单人 NPC 也不参与音色分配', () => {
    const r = allocateAudioRefs(['丙'], [{ character: '丙', path: 'c', durationSec: 10 }], {
      importance: { 丙: 'npc' }
    })
    expect(r.clips).toHaveLength(0)
  })
})

describe('旁白', () => {
  const n = (character: string, durationSec = 10, isLead = false) => ({
    character,
    path: `${character}-${durationSec}.wav`,
    durationSec,
    isLead
  })

  it('旁白自己的 10s 样本优先', () => {
    const r = allocateAudioRefs(['旁白'], [n('旁白'), n('小明', 10, true)], {
      narrator: { useLead: false },
      importance: { 小明: 'lead' }
    })
    expect(r.clips.map((c) => c.character)).toEqual(['旁白'])
    expect(r.totalSec).toBe(10)
    expect(r.note).toContain('旁白优先')
  })

  it('旁白与主角同段时仍优先旁白（旁白不出人设图，不参与三人同框规则）', () => {
    const r = allocateAudioRefs(['旁白', '小明', '小红'], [n('旁白'), n('小明', 10, true), n('小红')], {
      narrator: { useLead: false },
      importance: { 小明: 'lead', 小红: 'support' }
    })
    expect(r.clips.map((c) => c.character)).toEqual(['旁白'])
    expect(r.missing).toEqual(['小明', '小红'])
  })

  it('勾选「旁白使用主角音色」后回退主角的 10s 样本', () => {
    const r = allocateAudioRefs(['旁白'], [n('旁白'), n('小明', 10, true)], {
      narrator: { useLead: true },
      importance: { 小明: 'lead' }
    })
    expect(r.clips.map((c) => c.character)).toEqual(['小明'])
    expect(r.totalSec).toBe(10)
    expect(r.note).toContain('主角音色')
  })

  it('旁白没有有效样本（<10s）时回退主角', () => {
    const r = allocateAudioRefs(['旁白'], [n('旁白', 5), n('小明', 10, true)], {
      narrator: { useLead: false },
      importance: { 小明: 'lead' }
    })
    expect(r.clips.map((c) => c.character)).toEqual(['小明'])
    expect(r.note).toContain('回退主角')
  })

  it('叙述者 / 画外音别名按旁白处理，并使用旁白样本', () => {
    for (const alias of ['叙述者', '画外音']) {
      const r = allocateAudioRefs([alias], [n('旁白'), n('小明', 10, true)], {
        narrator: { aliases: ['叙述者', '画外音'], useLead: false },
        importance: { 小明: 'lead' }
      })
      expect(r.clips.map((c) => c.character)).toEqual(['旁白'])
    }
  })

  it('自定义别名也按旁白处理', () => {
    const r = allocateAudioRefs(['老旁'], [n('旁白'), n('小明', 10, true)], {
      narrator: { aliases: ['老旁'], useLead: false },
      importance: { 小明: 'lead' }
    })
    expect(r.clips.map((c) => c.character)).toEqual(['旁白'])
  })

  it('旁白和主角都没有 ≥8s → 不分配', () => {
    const r = allocateAudioRefs(['旁白'], [n('旁白', 5), n('小明', 5, true)], {
      narrator: { useLead: false },
      importance: { 小明: 'lead' }
    })
    expect(r.clips).toHaveLength(0)
    expect(r.note).toContain('都没有 ≥8s')
  })

  it('勾了使用主角音色但主角没有 10s → 不拿旁白样本顶替', () => {
    const r = allocateAudioRefs(['旁白'], [n('旁白'), n('小明', 5, true)], {
      narrator: { useLead: true },
      importance: { 小明: 'lead' }
    })
    expect(r.clips).toHaveLength(0)
    expect(r.note).toContain('主角没有')
  })

  it('没有旁白 speaker 时仍走原有规则', () => {
    const r = allocateAudioRefs(['小明', '小红'], [n('小明', 10, true), n('小红')], {
      narrator: { useLead: false },
      importance: { 小明: 'lead', 小红: 'support' }
    })
    expect(r.clips.map((c) => c.character)).toEqual(['小明'])
  })
})

describe('台词三分类：心声 / 旁白 / 开口对白', () => {
  const v = (character: string, durationSec = 10, isLead = false) => ({
    character,
    path: `${character}-${durationSec}.wav`,
    durationSec,
    isLead
  })

  it('心声用本人 10s 音色（配角也可以有心声）', () => {
    const r = allocateAudioRefs(['甲', '乙'], [v('甲', 10, true), v('乙')], {
      importance: { 甲: 'lead', 乙: 'support' },
      lines: [{ speaker: '乙', kind: 'inner' }]
    })
    expect(r.clips.map((c) => c.character)).toEqual(['乙'])
    expect(r.totalSec).toBe(10)
    expect(r.note).toContain('本人')
  })

  it('心声没有本人 10s 样本时不借用主角或旁白音色', () => {
    const r = allocateAudioRefs(['甲', '乙'], [v('甲', 10, true), v('旁白')], {
      importance: { 甲: 'lead', 乙: 'support' },
      narrator: { name: '旁白' },
      lines: [{ speaker: '乙', kind: 'inner' }]
    })
    expect(r.clips).toHaveLength(0)
    expect(r.totalSec).toBe(0)
    expect(r.missing).toContain('乙')
    expect(r.note).toContain('不借用')
  })

  it('文本里的（心声）标记也能认出心声', () => {
    const r = allocateAudioRefs(['乙'], [v('甲', 10, true), v('乙')], {
      importance: { 甲: 'lead', 乙: 'support' },
      lines: [{ speaker: '乙', text: '（心声）我不能再等了' }]
    })
    expect(r.clips.map((c) => c.character)).toEqual(['乙'])
  })

  it('旁白段用旁白样本，画面里的人物不占音色', () => {
    const r = allocateAudioRefs(['旁白', '甲'], [v('旁白'), v('甲', 10, true)], {
      narrator: { name: '旁白' },
      importance: { 甲: 'lead' },
      lines: [{ speaker: '旁白', text: '五年后', kind: 'vo' }]
    })
    expect(r.clips.map((c) => c.character)).toEqual(['旁白'])
    expect(r.note).toContain('旁白优先')
  })

  it('三人同框只统计开口对白：主角只有心声时给开口的配角', () => {
    const r = allocateAudioRefs(['甲', '乙', '丙'], [v('甲', 10, true), v('乙'), v('丙')], {
      importance: { 甲: 'lead', 乙: 'support', 丙: 'npc' },
      lines: [
        { speaker: '甲', text: '他不能再等了', kind: 'inner' },
        { speaker: '乙', text: '你走吧。', kind: 'dialogue' },
        { speaker: '丙', text: '车来了。', kind: 'dialogue' }
      ]
    })
    expect(r.clips.map((c) => c.character)).toEqual(['乙'])
    expect(r.missing).toEqual(['甲', '丙'])
  })

  it('开口对白和心声同段时先保开口对白（口型必须对上）', () => {
    const r = allocateAudioRefs(['甲', '乙'], [v('甲', 10, true), v('乙')], {
      importance: { 甲: 'lead', 乙: 'support' },
      lines: [
        { speaker: '甲', text: '走。', kind: 'dialogue' },
        { speaker: '乙', text: '他心想，走不了了', kind: 'inner' }
      ]
    })
    expect(r.clips.map((c) => c.character)).toEqual(['甲'])
    expect(r.missing).toEqual(['乙'])
    expect(r.note).toContain('心声')
  })

  it('心声说话人是 NPC 时不参与音色分配', () => {
    const r = allocateAudioRefs(['丙'], [v('甲', 10, true), v('丙')], {
      importance: { 甲: 'lead', 丙: 'npc' },
      lines: [{ speaker: '丙', kind: 'inner' }]
    })
    expect(r.clips).toHaveLength(0)
    expect(r.note).toContain('NPC')
  })
})

describe('8s 有效口径', () => {
  it('8s 样本能分配，且 clip 用真实时长而不是写死 10', () => {
    const r = allocateAudioRefs(
      ['小明'],
      [{ character: '小明', path: 'a.wav', durationSec: 8, isLead: true }],
      { importance: { 小明: 'lead' } }
    )
    expect(r.clips).toHaveLength(1)
    expect(r.clips[0]?.durationSec).toBe(8)
    expect(r.totalSec).toBe(8)
  })

  it('7.9s 不足 8s → 不分配', () => {
    const r = allocateAudioRefs(
      ['小明'],
      [{ character: '小明', path: 'a.wav', durationSec: 7.9, isLead: true }],
      { importance: { 小明: 'lead' } }
    )
    expect(r.clips).toHaveLength(0)
  })

  it('H3 多人对白保主配（minSampleSec: 5 + multiSpeakerLeadSupport）：短于 5s 不配，多人保主角 10s + 配角 5s，NPC 不配音色', () => {
    // 4.5s 短于 5s：不分配
    const tooShort = allocateAudioRefs(
      ['苏晴'],
      [{ character: '苏晴', path: 'short-4.5s.wav', durationSec: 4.5, isLead: true }],
      { importance: { 苏晴: 'lead' }, minSampleSec: 5, multiSpeakerLeadSupport: true }
    )
    expect(tooShort.clips).toHaveLength(0)

    // 多人（主角 11.2s + 配角 13s + NPC 10s）：只保主角 10s + 配角 5s = 15s，NPC 忽略
    const multi = allocateAudioRefs(
      ['苏晴', '张姨', '前台姑娘'],
      [
        { character: '苏晴', path: 'linwan-11.2s.mp3', durationSec: 11.2, isLead: true },
        { character: '张姨', path: 'wangjie-13s.mp3', durationSec: 13, isLead: false },
        { character: '前台姑娘', path: 'npc-10s.mp3', durationSec: 10, isLead: false }
      ],
      {
        importance: { 苏晴: 'lead', 张姨: 'support', 前台姑娘: 'npc' },
        minSampleSec: 5,
        multiSpeakerLeadSupport: true
      }
    )
    expect(multi.clips).toHaveLength(2)
    expect(multi.clips[0]?.character).toBe('苏晴')
    expect(multi.clips[0]?.durationSec).toBe(10)
    expect(multi.clips[1]?.character).toBe('张姨')
    expect(multi.clips[1]?.durationSec).toBe(5)
    expect(multi.totalSec).toBe(15)
    expect(multi.missing).toEqual(['前台姑娘'])
  })
})

describe('终极版音画解耦（skipOffScreenAudio）', () => {
  const v = (character: string, durationSec = 10, isLead = false) => ({
    character,
    path: `${character}-${durationSec}.wav`,
    durationSec,
    isLead
  })

  it('纯旁白或纯心声段：不分配任何参考音频，也不报 missing', () => {
    const rVo = allocateAudioRefs(['旁白', '苏晴'], [v('苏晴', 10, true), v('旁白')], {
      skipOffScreenAudio: true,
      importance: { 苏晴: 'lead' },
      lines: [{ speaker: '旁白', text: '三十二岁的苏晴，攒了六年钱。', kind: 'vo' }]
    })
    expect(rVo.clips).toHaveLength(0)
    expect(rVo.missing).toHaveLength(0)
    expect(rVo.note).toContain('TTS')

    const rInner = allocateAudioRefs(['苏晴'], [v('苏晴', 10, true)], {
      skipOffScreenAudio: true,
      importance: { 苏晴: 'lead' },
      lines: [{ speaker: '苏晴', text: '她嘴里这套房不对劲。', kind: 'inner' }]
    })
    expect(rInner.clips).toHaveLength(0)
    expect(rInner.missing).toHaveLength(0)
    expect(rInner.note).toContain('TTS')
  })

  it('混合段（开口对白 + 旁白/心声）：只给开口对白分配参考音', () => {
    const r = allocateAudioRefs(['旁白', '苏晴', '张姨'], [v('苏晴', 10, true), v('张姨', 10)], {
      skipOffScreenAudio: true,
      importance: { 苏晴: 'lead', 张姨: 'support' },
      lines: [
        { speaker: '旁白', text: '售楼处里。', kind: 'vo' },
        { speaker: '张姨', text: '欢迎光临！', kind: 'dialogue' },
        { speaker: '苏晴', text: '她笑得太假了。', kind: 'inner' }
      ]
    })
    expect(r.clips.map((c) => c.character)).toEqual(['张姨'])
    expect(r.note).toContain('TTS')
  })
})
