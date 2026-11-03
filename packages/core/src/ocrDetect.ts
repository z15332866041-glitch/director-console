export interface OcrBox {
  text: string
  x: number
  y: number
  width: number
  height: number
  confidence?: number
}

export interface OcrFrame {
  width: number
  height: number
  time?: number
  boxes: OcrBox[]
}

export interface OcrEvent {
  kind: 'subtitle' | 'overlay'
  text: string
  time?: number
  confidence: number
  box: OcrBox
}

export interface OcrOptions {
  bottomBandRatio?: number
  minConfidence?: number
}

export function detectTextViolations(
  frames: OcrFrame[],
  opts: OcrOptions = {}
): { events: OcrEvent[]; subtitleCount: number; overlayCount: number } {
  const band = opts.bottomBandRatio ?? 0.18
  const minConfidence = opts.minConfidence ?? 0.5
  const events: OcrEvent[] = []

  for (const frame of frames) {
    if (!frame.width || !frame.height) continue
    const bandTop = frame.height * (1 - band)
    for (const box of frame.boxes) {
      const confidence = box.confidence ?? 1
      if (confidence < minConfidence) continue
      if (!box.text.trim()) continue
      const isBottom = box.y + box.height >= bandTop
      events.push({
        kind: isBottom ? 'subtitle' : 'overlay',
        text: box.text,
        ...(frame.time === undefined ? {} : { time: frame.time }),
        confidence,
        box
      })
    }
  }

  return {
    events,
    subtitleCount: events.filter((e) => e.kind === 'subtitle').length,
    overlayCount: events.filter((e) => e.kind === 'overlay').length
  }
}
