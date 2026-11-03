export interface ConsistencyIssue {
  level: 'error' | 'warn' | 'info'
  code: string
  message: string
  segmentNo?: number
}

export interface ConsistencyInput {
  characters: { name: string; aliases: string[] }[]
  scenes: { name: string }[]
  prompts: { no: number; text: string }[]
}

export function checkConsistency(input: ConsistencyInput): {
  issues: ConsistencyIssue[]
  errors: number
  warnings: number
} {
  const issues: ConsistencyIssue[] = []
  const prompts = input.prompts.filter((p) => p.text.trim())

  for (const c of input.characters) {
    const names = [c.name, ...c.aliases].filter(Boolean)
    const hits = prompts.filter((p) => names.some((n) => p.text.includes(n)))
    if (hits.length === 0) {
      issues.push({ level: 'warn', code: 'CHARACTER_MISSING', message: `角色「${c.name}」未在任何提示词中出现` })
      continue
    }
    for (const p of prompts) {
      const usesAlias = c.aliases.some((a) => a && p.text.includes(a))
      if (usesAlias && !p.text.includes(c.name)) {
        issues.push({
          level: 'info',
          code: 'ALIAS_USED',
          message: `第 ${p.no} 段用别名指代「${c.name}」，建议统一用正式名`,
          segmentNo: p.no
        })
      }
    }
  }

  for (const s of input.scenes) {
    if (!prompts.some((p) => p.text.includes(s.name))) {
      issues.push({ level: 'warn', code: 'SCENE_MISSING', message: `场景「${s.name}」未在任何提示词中出现` })
    }
  }

  if (prompts.length === 0) {
    issues.push({ level: 'warn', code: 'NO_PROMPT', message: '还没有渲染任何提示词' })
  }

  return {
    issues,
    errors: issues.filter((i) => i.level === 'error').length,
    warnings: issues.filter((i) => i.level === 'warn').length
  }
}
