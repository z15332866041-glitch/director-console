const CN_DIGITS: Record<string, string> = {
  零: '0', 〇: '0', 一: '1', 二: '2', 两: '2', 三: '3', 四: '4',
  五: '5', 六: '6', 七: '7', 八: '8', 九: '9'
}
const UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 }

export function normalizeChinese(input: string): string {
  let s = input
    .replace(/[，。！？、；：“”‘’「」『』（）()《》…—.,!?;:'"\s-]/g, '')
    .replace(/[０-９]/g, (d) => String(d.charCodeAt(0) - 0xff10))
    .toLowerCase()

  // 中文数字转阿拉伯数字（覆盖到千位）
  s = s.replace(/[零〇一二两三四五六七八九十百千]+/g, (m) => {
    if (!/[十百千]/.test(m)) return [...m].map((c) => CN_DIGITS[c] ?? c).join('')
    let total = 0
    let current = 0
    for (const ch of m) {
      if (UNITS[ch]) {
        const unit = UNITS[ch]!
        total += (current === 0 ? 1 : current) * unit
        current = 0
      } else if (CN_DIGITS[ch]) {
        current = Number(CN_DIGITS[ch])
      }
    }
    return String(total + current)
  })
  return s
}

export interface ExpectedLine {
  id: string
  speaker: string
  text: string
}

export interface TranscriptLine {
  text: string
  start?: number
}

export interface MatchResult {
  matched: { id: string; speaker: string; text: string; index: number }[]
  missing: { id: string; speaker: string; text: string }[]
  mismatched: { id: string; speaker: string; text: string; candidate: string }[]
  extra: { text: string; index: number }[]
  coverage: number
}

function similarity(a: string, b: string): number {
  if (!a || !b) return 0
  if (a === b) return 1
  const m = a.length
  const n = b.length
  const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...new Array<number>(n).fill(0)])
  for (let j = 1; j <= n; j++) dp[0]![j] = j
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i]![j] = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)
      )
    }
  }
  return 1 - dp[m]![n]! / Math.max(m, n)
}

export function matchDialogue(expected: ExpectedLine[], transcript: TranscriptLine[], threshold = 0.6): MatchResult {
  const lines = transcript.map((t) => normalizeChinese(t.text)).filter(Boolean)
  const used = new Set<number>()
  const matched: MatchResult['matched'] = []
  const missing: MatchResult['missing'] = []
  const mismatched: MatchResult['mismatched'] = []

  for (const line of expected) {
    const target = normalizeChinese(line.text)
    let found = -1
    for (let i = 0; i < lines.length; i++) {
      if (used.has(i)) continue
      if (lines[i]!.includes(target)) {
        found = i
        break
      }
    }
    if (found >= 0) {
      used.add(found)
      matched.push({ id: line.id, speaker: line.speaker, text: line.text, index: found })
      continue
    }
    let best = -1
    let bestScore = 0
    for (let i = 0; i < lines.length; i++) {
      if (used.has(i)) continue
      const score = similarity(target, lines[i]!)
      if (score > bestScore) {
        bestScore = score
        best = i
      }
    }
    if (best >= 0 && bestScore >= threshold) {
      used.add(best)
      mismatched.push({ id: line.id, speaker: line.speaker, text: line.text, candidate: transcript[best]!.text })
    } else {
      missing.push({ id: line.id, speaker: line.speaker, text: line.text })
    }
  }

  const extra = transcript
    .map((t, i) => ({ text: t.text, index: i }))
    .filter((t) => !used.has(t.index))

  const coverage = expected.length === 0 ? 1 : matched.length / expected.length
  return { matched, missing, mismatched, extra, coverage }
}
