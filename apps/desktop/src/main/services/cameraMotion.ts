/**
 * MiniMax-H3 运镜「三件套」：`<type> with <amplitude> amplitude at <speed> speed`。
 * 输入是中文运镜文本（如「缓慢推近」「正面固定」「过肩」），输出英文标记。
 * 纯函数，方便单测；不依赖任何运行时环境。
 */

export type CameraAmplitude = 'small' | 'medium'
export type CameraSpeed = 'slow' | 'medium' | 'fast'

/** 中文运镜 → 英文运镜类型（枚举见规范）。未识别一律 fixed camera。 */
export function cameraType(camera: string | null): string {
  const text = (camera ?? '').trim()
  if (!text) return 'fixed camera'
  // 「后退跟」要在「跟拍」之前判断，否则会被「跟」抢先命中成 tracks forward
  if (text.includes('后退跟')) return 'tracks backward'
  if (text.includes('跟拍')) return 'tracks forward'
  if (text.includes('左移') || text.includes('左摇')) return 'trucks left'
  if (text.includes('右移') || text.includes('右摇')) return 'trucks right'
  if (text.includes('摇左')) return 'pans left'
  if (text.includes('摇右')) return 'pans right'
  if (text.includes('推')) return 'pushes in'
  if (text.includes('拉') || text.includes('后拉')) return 'pulls back'
  if (text.includes('俯') || text.includes('下摇')) return 'tilts down'
  if (text.includes('仰') || text.includes('上摇')) return 'tilts up'
  if (text.includes('固定')) return 'fixed camera'
  return 'fixed camera'
}

/**
 * 幅度解析：显式「小/小幅/微」→ small；「大/大幅」→ medium（上限只到 medium）；
 * 未写幅度时按叙事默认 medium（配合「默认 medium + medium」）。
 */
export function cameraAmplitude(camera: string | null): CameraAmplitude {
  const text = (camera ?? '').trim()
  if (/小|小幅|微/.test(text)) return 'small'
  if (/大幅|大/.test(text)) return 'medium'
  return 'medium'
}

/** 速度解析：含「缓/慢」→ slow；含「快/急」→ fast；否则 medium。 */
export function cameraSpeed(camera: string | null): CameraSpeed {
  const text = (camera ?? '').trim()
  if (/缓|慢/.test(text)) return 'slow'
  if (/快|急/.test(text)) return 'fast'
  return 'medium'
}

/**
 * 运镜三件套完整标记。
 * - 固定镜只输出 `fixed camera`（不带幅度/速度）；
 * - 其它运镜输出 `<type> with <amplitude> amplitude at <speed> speed`。
 */
export function cameraThreePiece(camera: string | null): string {
  const type = cameraType(camera)
  if (type === 'fixed camera') return 'fixed camera'
  return `${type} with ${cameraAmplitude(camera)} amplitude at ${cameraSpeed(camera)} speed`
}
