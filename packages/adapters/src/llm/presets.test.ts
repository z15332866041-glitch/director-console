import { describe, expect, it } from 'vitest'
import { LLM_PRESETS, findPreset } from './presets'

describe('llm presets', () => {
  it('has unique ids and https base urls when set', () => {
    const ids = LLM_PRESETS.map((p) => p.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const p of LLM_PRESETS) {
      if (p.baseUrl) expect(p.baseUrl).toMatch(/^https:\/\//)
    }
  })

  it('finds opencode go preset', () => {
    expect(findPreset('opencode-go')?.models).toContain('deepseek-v4.1-flash')
    expect(findPreset('opencode-go')?.baseUrl).toBe('https://opencode.ai/inference/go/openai/v1')
  })
})
