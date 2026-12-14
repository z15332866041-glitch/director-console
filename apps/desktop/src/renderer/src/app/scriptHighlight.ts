/** 剧本对照页的纯文本高亮：角色名/别名 → 同色分片。无 DOM，便于单测。 */

export interface CharacterLike {
  name: string
  aliases?: string[]
}

export interface NameEntry {
  label: string
  index: number
}

export interface TextPiece {
  text: string
  /** 命中的角色序号；null 表示普通文本 */
  index: number | null
  /** 命中的写法（名字或别名） */
  hit: string | null
}

export const VIS_COLORS = 8

const PALETTE = ['--vis-c1', '--vis-c2', '--vis-c3', '--vis-c4', '--vis-c5', '--vis-c6', '--vis-c7', '--vis-c8']

export function characterColor(index: number): string {
  return `var(${PALETTE[(index % VIS_COLORS + VIS_COLORS) % VIS_COLORS]})`
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 角色名 + 别名索引：长词优先（「韩梅梅」先于「韩」），重复写法归第一个角色。
 * 结果按长度降序，供正则交替匹配。
 */
export function nameIndex(characters: CharacterLike[]): NameEntry[] {
  const seen = new Map<string, number>()
  characters.forEach((c, i) => {
    const labels = [c.name, ...(c.aliases ?? [])].map((s) => s.trim()).filter(Boolean)
    for (const label of labels) {
      if (!seen.has(label)) seen.set(label, i)
    }
  })
  return [...seen.entries()]
    .map(([label, index]) => ({ label, index }))
    .sort((a, b) => b.label.length - a.label.length || a.label.localeCompare(b.label))
}

/** 把原文切成「普通文本 / 命中角色」分片；同色由 index 决定，左右两栏共用。 */
export function highlightText(text: string, names: NameEntry[]): TextPiece[] {
  if (!text) return []
  if (names.length === 0) return [{ text, index: null, hit: null }]
  const re = new RegExp(names.map((n) => escapeRegExp(n.label)).join('|'), 'g')
  const pieces: TextPiece[] = []
  let last = 0
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0
    if (at > last) pieces.push({ text: text.slice(last, at), index: null, hit: null })
    const hit = m[0]
    const entry = names.find((n) => n.label === hit)
    pieces.push({ text: hit, index: entry?.index ?? null, hit })
    last = at + hit.length
  }
  if (last < text.length) pieces.push({ text: text.slice(last), index: null, hit: null })
  return pieces
}

/** 角色越多、颜色越容易撞；页面上用首位字母/首字做色块内的识别符。 */
export function characterInitial(name: string): string {
  const t = name.trim()
  if (!t) return '?'
  return /^[A-Za-z]/.test(t) ? t[0]!.toUpperCase() : t[0]!
}

export function countOccurrences(pieces: TextPiece[], index: number): number {
  return pieces.reduce((sum, p) => sum + (p.index === index ? 1 : 0), 0)
}

export function dialogueKindLabel(kind: string): string {
  if (kind === 'vo') return '画外'
  if (kind === 'inner') return '心声'
  if (kind === 'action') return '动作'
  return '对白'
}
