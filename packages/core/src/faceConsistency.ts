export interface FaceReference {
  character: string
  embedding: number[]
}

export interface FaceSample {
  segmentNo: number
  time?: number
  character: string
  embedding: number[]
  confidence?: number
}

export interface FaceIssue {
  level: 'warn' | 'info'
  code: 'LOW_CONFIDENCE' | 'FACE_DRIFT' | 'UNKNOWN_CHARACTER'
  segmentNo: number
  time?: number
  character: string
  similarity: number
  message: string
}

export function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!
    na += a[i]! * a[i]!
    nb += b[i]! * b[i]!
  }
  if (na === 0 || nb === 0) return 0
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}

export function checkFaceConsistency(
  refs: FaceReference[],
  samples: FaceSample[],
  opts: { threshold?: number; minConfidence?: number } = {}
): { issues: FaceIssue[]; checked: number; flagged: number } {
  const threshold = opts.threshold ?? 0.45
  const minConfidence = opts.minConfidence ?? 0.5
  const byName = new Map(refs.map((r) => [r.character, r.embedding]))
  const issues: FaceIssue[] = []

  for (const s of samples) {
    const ref = byName.get(s.character)
    if (!ref) {
      issues.push({
        level: 'warn',
        code: 'UNKNOWN_CHARACTER',
        segmentNo: s.segmentNo,
        ...(s.time === undefined ? {} : { time: s.time }),
        character: s.character,
        similarity: 0,
        message: `角色「${s.character}」没有参考人脸`
      })
      continue
    }
    const sim = cosine(ref, s.embedding)
    if ((s.confidence ?? 1) < minConfidence) {
      issues.push({
        level: 'info',
        code: 'LOW_CONFIDENCE',
        segmentNo: s.segmentNo,
        ...(s.time === undefined ? {} : { time: s.time }),
        character: s.character,
        similarity: sim,
        message: `第 ${s.segmentNo} 段 ${s.character} 人脸置信度低（${(s.confidence ?? 0).toFixed(2)}），建议抽帧复核`
      })
    }
    if (sim < threshold) {
      issues.push({
        level: 'warn',
        code: 'FACE_DRIFT',
        segmentNo: s.segmentNo,
        ...(s.time === undefined ? {} : { time: s.time }),
        character: s.character,
        similarity: sim,
        message: `第 ${s.segmentNo} 段 ${s.character} 与参考相似度 ${sim.toFixed(2)}，疑似换脸`
      })
    }
  }

  const flagged = new Set(issues.map((i) => i.segmentNo)).size
  return { issues, checked: samples.length, flagged }
}
