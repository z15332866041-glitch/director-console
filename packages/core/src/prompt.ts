export interface RenderResult {
  text: string
  missing: string[]
  used: string[]
}

const PLACEHOLDER = /\{\{([a-zA-Z0-9_]+)\}\}/g

export function renderPrompt(body: string, vars: Record<string, string | undefined>): RenderResult {
  const used = new Set<string>()
  const missing = new Set<string>()
  const text = body.replace(PLACEHOLDER, (_m, name: string) => {
    used.add(name)
    const value = vars[name]
    if (value === undefined) {
      missing.add(name)
      return `{{${name}}}`
    }
    return value
  })
  return { text, missing: [...missing], used: [...used] }
}
