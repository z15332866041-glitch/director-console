/**
 * 提示词版本 diff：行级 LCS，再把相邻的「删+增」成对归成「修改」，用于绿/红/黄三色高亮。
 * 渲染层纯逻辑，不依赖 main；版本正文缓存见 promptRevs.ts。
 */

export type DiffKind = 'same' | 'add' | 'del' | 'mod'

export interface DiffRow {
  kind: DiffKind
  /** 当前版本的这一行（same/add/mod 有意义） */
  text: string
  /** 修改前的旧行（仅 mod） */
  oldText?: string
}

export interface DiffStats {
  add: number
  del: number
  mod: number
  same: number
}

function splitLines(text: string): string[] {
  return text === '' ? [] : text.split('\n')
}

/** 纯 LCS 行匹配；超长文本退化为逐行对齐，避免 O(n·m) 卡住渲染线程。 */
function lcsWalk(before: string[], after: string[]): { type: 'same' | 'add' | 'del'; text: string }[] {
  const n = before.length
  const m = after.length
  if (n * m > 1_000_000) {
    const out: { type: 'same' | 'add' | 'del'; text: string }[] = []
    const len = Math.max(n, m)
    for (let i = 0; i < len; i++) {
      const a = before[i]
      const b = after[i]
      if (a !== undefined && b !== undefined) {
        out.push(a === b ? { type: 'same', text: a } : { type: 'add', text: b })
        if (a !== b) out.push({ type: 'del', text: a })
      } else if (a !== undefined) out.push({ type: 'del', text: a })
      else if (b !== undefined) out.push({ type: 'add', text: b })
    }
    return out
  }

  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = before[i] === after[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
    }
  }
  const out: { type: 'same' | 'add' | 'del'; text: string }[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (before[i] === after[j]) {
      out.push({ type: 'same', text: before[i]! })
      i++
      j++
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ type: 'del', text: before[i]! })
      i++
    } else {
      out.push({ type: 'add', text: after[j]! })
      j++
    }
  }
  while (i < n) out.push({ type: 'del', text: before[i++]! })
  while (j < m) out.push({ type: 'add', text: after[j++]! })
  return out
}

/** 行级 diff；同一处删+增配对成「修改」（黄底），未配对的删除（红）/新增（绿）。 */
export function lineDiff(before: string, after: string): DiffRow[] {
  const raw = lcsWalk(splitLines(before), splitLines(after))
  const out: DiffRow[] = []
  let i = 0
  while (i < raw.length) {
    const cur = raw[i]!
    if (cur.type === 'same') {
      out.push({ kind: 'same', text: cur.text })
      i++
      continue
    }
    const dels: string[] = []
    const adds: string[] = []
    while (i < raw.length && raw[i]!.type !== 'same') {
      const it = raw[i]!
      if (it.type === 'del') dels.push(it.text)
      else adds.push(it.text)
      i++
    }
    const pairs = Math.min(dels.length, adds.length)
    for (let k = 0; k < pairs; k++) out.push({ kind: 'mod', text: adds[k]!, oldText: dels[k]! })
    for (let k = pairs; k < dels.length; k++) out.push({ kind: 'del', text: dels[k]! })
    for (let k = pairs; k < adds.length; k++) out.push({ kind: 'add', text: adds[k]! })
  }
  return out
}

export function diffStats(rows: DiffRow[]): DiffStats {
  const out: DiffStats = { add: 0, del: 0, mod: 0, same: 0 }
  for (const r of rows) out[r.kind] += 1
  return out
}

/**
 * 由服务端 diff（只回传最近两版）反推旧版正文。
 * diff 的行顺序保留原文顺序，所以「非新增行」按序拼回就是旧版正文。
 */
export function beforeTextFromDiff(lines: { type: string; text: string }[]): string {
  return lines
    .filter((l) => l.type !== 'add')
    .map((l) => l.text)
    .join('\n')
}

/** 版本号收敛：只保留 1..current 范围、去重、升序；超过 max 个时保留最新 max 个。 */
export function normalizeRevs(revs: number[], current: number, max = 9): number[] {
  const cur = Number.isFinite(current) ? Math.max(0, Math.trunc(current)) : 0
  const set = new Set<number>()
  for (const r of revs) {
    const n = Math.trunc(r)
    if (n >= 1 && n <= cur) set.add(n)
  }
  if (cur >= 1) set.add(cur)
  const sorted = [...set].sort((a, b) => a - b)
  return sorted.length > max ? sorted.slice(sorted.length - max) : sorted
}

/** 选定版本的前一版（用于「与上一版对比」）。 */
export function previousRev(revs: number[], selected: number): number | null {
  const lower = revs.filter((r) => r < selected)
  return lower.length ? lower[lower.length - 1]! : null
}
