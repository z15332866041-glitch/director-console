export const ROUTES = [
  'home',
  'project',
  'script',
  'storyboard',
  'prompt',
  'characters',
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

export function parseHash(hash: string): RouteKey {
  const raw = hash.replace(/^#\/?/, '').split('?')[0] ?? ''
  return (ROUTES as readonly string[]).includes(raw) ? (raw as RouteKey) : 'home'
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
  characters: '角色库',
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
