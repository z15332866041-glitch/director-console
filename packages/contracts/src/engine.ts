export const ENGINE_METHODS = {
  asr: 'qc.asr',
  ocr: 'qc.ocr',
  face: 'qc.face',
  speaker: 'qc.speaker',
  mediaProbe: 'media.probe',
  health: 'health.ping'
} as const

export type EngineMethod = (typeof ENGINE_METHODS)[keyof typeof ENGINE_METHODS]
