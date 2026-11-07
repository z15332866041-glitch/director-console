export const ROUTES = [
  'home',
  'project',
  'script',
  'storyboard',
  'prompt',
  'assets',
  'generate',
  'approval',
  'report',
  'usage',
  'voice',
  'assistant',
  'diagnostics',
  'settings'
] as const

export type RouteKey = (typeof ROUTES)[number]

/** 旧地址迁移：角色库已并入资产库，进资产页并停在「人物」筛选。 */
export const LEGACY_ROUTES: Record<string, string> = {
  characters: 'assets'
}

export function parseHash(hash: string): RouteKey {
  const raw = hash.replace(/^#\/?/, '').split('?')[0] ?? ''
  if ((ROUTES as readonly string[]).includes(raw)) return raw as RouteKey
  if (raw in LEGACY_ROUTES) return LEGACY_ROUTES[raw] as RouteKey
  return 'home'
}

/** 解析 hash 查询串：[[#/assets?filter=character]] → { filter: 'character' } */
export function parseHashQuery(hash: string): Record<string, string> {
  const query = hash.split('?')[1] ?? ''
  if (!query) return {}
  const out: Record<string, string> = {}
  for (const [key, value] of new URLSearchParams(query)) out[key] = value
  return out
}

export function routeHref(key: RouteKey): string {
  return `#/${key}`
}

export const ROUTE_LABELS: Record<RouteKey, string> = {
  home: '首页',
  project: '项目',
  script: '剧本',
  storyboard: '分镜',
  prompt: '提示词',
  assets: '资产',
  generate: '生成',
  approval: '审批',
  report: '报告',
  usage: '用量',
  assistant: '助手',
  voice: '音色',
  diagnostics: '自检',
  settings: '设置'
}
