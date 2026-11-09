/**
 * 提示词历史版本正文缓存。
 *
 * main 侧 prompt IPC 只回传「最新正文」和「最近两版 diff」，更早的 rev 正文拿不到；
 * 这里把页面能观察到的版本正文（服务端 diff 反推的旧版 + 本页保存/改写返回的新版）
 * 按项目落到 localStorage，让 V1/V2/V3 版本选择和任意相邻版本对比都能用。
 * 容量有上限，只保留每段最近 5 版，超出静默丢弃。
 */

const KEY = 'dc-prompt-revs'
const MAX_REVS_PER_SEGMENT = 5
const MAX_BYTES = 400_000

type SegRevs = Record<string, string>
type ProjectRevs = Record<string, SegRevs>
type Store = Record<string, ProjectRevs>

let memory: Store | null = null

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null
    return localStorage
  } catch {
    return null
  }
}

function load(): Store {
  if (memory) return memory
  const st = storage()
  if (!st) {
    memory = {}
    return memory
  }
  try {
    const raw = st.getItem(KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : {}
    memory = isStore(parsed) ? parsed : {}
  } catch {
    memory = {}
  }
  return memory
}

function isStore(v: unknown): v is Store {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function settle(store: Store): void {
  const size = JSON.stringify(store).length
  if (size <= MAX_BYTES) return
  // 超限：从最早写入的项目/段开始丢，先丢低 rev（保守地只丢到容量达标）
  for (const projectPath of Object.keys(store)) {
    const project = store[projectPath]!
    for (const no of Object.keys(project)) {
      const seg = project[no]!
      const revs = Object.keys(seg)
        .map(Number)
        .sort((a, b) => a - b)
      for (const r of revs) {
        delete seg[String(r)]
        if (JSON.stringify(store).length <= MAX_BYTES * 0.8) return
      }
      if (Object.keys(seg).length === 0) delete project[no]
      if (JSON.stringify(store).length <= MAX_BYTES * 0.8) return
    }
    if (Object.keys(project).length === 0) delete store[projectPath]
    if (JSON.stringify(store).length <= MAX_BYTES * 0.8) return
  }
}

export function rememberRev(projectPath: string, no: number, rev: number, text: string): void {
  if (!projectPath || !Number.isFinite(no) || !Number.isFinite(rev) || rev < 1) return
  const store = load()
  const project = (store[projectPath] ??= {})
  const seg = (project[String(no)] ??= {})
  seg[String(rev)] = text
  const keys = Object.keys(seg)
    .map(Number)
    .sort((a, b) => a - b)
  while (keys.length > MAX_REVS_PER_SEGMENT) {
    const drop = keys.shift()
    if (drop !== undefined) delete seg[String(drop)]
  }
  settle(store)
  const st = storage()
  if (!st) return
  try {
    st.setItem(KEY, JSON.stringify(store))
  } catch {
    /* 容量/权限问题：内存里还有，静默降级 */
  }
}

/** 删除某版后清掉本地缓存，避免已删版本还能被选中/对比。 */
export function forgetRev(projectPath: string, no: number, rev: number): void {
  const store = load()
  const seg = store[projectPath]?.[String(no)]
  if (!seg) return
  delete seg[String(rev)]
  if (Object.keys(seg).length === 0) delete store[projectPath]![String(no)]
  const st = storage()
  if (!st) return
  try {
    st.setItem(KEY, JSON.stringify(store))
  } catch {
    /* 写不进去也不影响本次页面 */
  }
}

export function recallRev(projectPath: string, no: number, rev: number): string | null {
  const seg = load()[projectPath]?.[String(no)]
  const hit = seg?.[String(rev)]
  return typeof hit === 'string' ? hit : null
}

export function knownRevs(projectPath: string, no: number): number[] {
  const seg = load()[projectPath]?.[String(no)]
  if (!seg) return []
  return Object.keys(seg)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n >= 1)
    .sort((a, b) => a - b)
}

/** 单测/切换项目时用；不影响 UI。 */
export function resetRevCache(): void {
  memory = {}
  const st = storage()
  try {
    st?.removeItem(KEY)
  } catch {
    /* ignore */
  }
}
