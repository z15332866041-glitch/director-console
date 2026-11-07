export * from './segment'
export * from './validate'
export * from './prompt'
export * from './diff'
export * from './consistency'
export * from './asrMatch'
export * from './ocrDetect'
export * from './faceConsistency'
export * from './dialogue'
export * from './audioRefs'
export * from './phases'

export const CORE_VERSION = '0.1.0'

/** TICKET-001 冒烟函数：保证测试链路可用；TICKET-013 起替换为真实分段规则。 */
export function ping(): string {
  return 'pong'
}
