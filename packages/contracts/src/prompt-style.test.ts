import { describe, expect, it } from 'vitest'
import { BUILTIN_PROMPT_STYLES, validatePromptStyle } from './prompt-style'

describe('prompt styles', () => {
  it('has five builtin styles including minimax-h3-infoflow', () => {
    expect(Object.keys(BUILTIN_PROMPT_STYLES)).toEqual([
      'minimax-h3',
      'minimax-h3-infoflow',
      'seedance-2.0',
      'seedance-2.5',
      'neutral'
    ])
  })

  it('flags missing required sections', () => {
    const style = BUILTIN_PROMPT_STYLES['minimax-h3']
    const r = validatePromptStyle(style, '只有一句描述')
    expect(r.ok).toBe(false)
    expect(r.missingSections.length).toBeGreaterThan(0)
  })

  it('passes when sections present', () => {
    const style = BUILTIN_PROMPT_STYLES['seedance-2.5']
    const text = '参考素材映射\n镜头与画面\n动作与表演\n音频与字幕约束\n【视频约束】'
    expect(validatePromptStyle(style, text).ok).toBe(true)
  })
})
