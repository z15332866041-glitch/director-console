export interface WorkflowSlot {
  nodeId: string
  classType: string
  fieldName: string
  mediaType: 'text' | 'image' | 'audio' | 'duration' | 'aspect' | 'aspectWidth' | 'aspectHeight' | 'other'
  currentValue?: string
  /** duration 槽的单位：frames = 帧数（length/frames/num_frames/video_length），seconds = 秒（duration/seconds）。 */
  unit?: 'frames' | 'seconds'
}

interface GraphNode {
  class_type?: string
  inputs?: Record<string, unknown>
}

/** 数值型时长字段：工作流把这些输入写死时，生成器目前完全无法覆盖，探测出来才能按段内容时长注入。 */
const DURATION_FIELD = /^(length|frames|num_frames|video_length|duration|seconds)$/i

/** 这些节点上的同名字段不是生成时长（文本/图片/音频加载或文本编码），不参与探测。 */
const NON_TIMING_NODE = /cliptextencode|textencode|prompt|loadimage|imageinput|load_image|loadaudio|audioinput|load_audio/i

const ASPECT_FIELD = /(^|_)(aspect|ratio)$|比例|画幅/i

function durationUnitOf(fieldName: string): 'frames' | 'seconds' | null {
  if (!DURATION_FIELD.test(fieldName)) return null
  return /^(duration|seconds)$/i.test(fieldName) ? 'seconds' : 'frames'
}

function mediaOf(classType: string, fieldName: string, value: string): WorkflowSlot['mediaType'] {
  if (fieldName === 'ref_image_size') return 'other'
  if (/cliptextencode|textencode|prompt/i.test(classType)) return 'text'
  if (/loadimage|imageinput|load_image/i.test(classType)) return 'image'
  if (/loadaudio|audioinput|load_audio/i.test(classType)) return 'audio'
  if (/\.(png|jpe?g|webp|bmp)$/i.test(value) || /image/i.test(fieldName)) return 'image'
  if (/\.(mp3|wav|flac|m4a|ogg)$/i.test(value) || /audio/i.test(fieldName)) return 'audio'
  if (/text|prompt/i.test(fieldName)) return 'text'
  return 'other'
}

interface UiInput {
  name?: string
  type?: string
  link?: number | null
  /** ComfyUI UI 导出里 widget 输入带 `widget: { name }`；老导出可能没有该元数据。 */
  widget?: unknown
}

interface UiNode {
  id?: number | string
  type?: string
  title?: string
  inputs?: UiInput[]
  widgets_values?: unknown
}

function probeUiFormat(nodes: UiNode[]): WorkflowSlot[] {
  const slots: WorkflowSlot[] = []
  for (const node of nodes) {
    const classType = String(node.type ?? '')
    if (/MarkdownNote|Note$/i.test(classType)) continue
    const widgets = node.widgets_values
    const firstString = Array.isArray(widgets) ? widgets.find((w) => typeof w === 'string') : undefined
    const values = Array.isArray(widgets) ? widgets : []
    // widgets_values 与「带 widget 元数据的 inputs」按顺序一一对应；没有 widget 元数据的纯数值输入
    // 无法可靠定位（ComfyUI 旧版导出），这里直接跳过，避免把 width/height 之类误当成长度。
    let widgetIndex = 0
    for (const input of node.inputs ?? []) {
      const name = input.name ?? ''
      const type = (input.type ?? '').toUpperCase()
      const widgetSlot = input.widget === undefined || input.widget === null ? -1 : widgetIndex++
      let mediaType: WorkflowSlot['mediaType'] = 'other'
      if (/loadaudio/i.test(classType) && name === 'audio') mediaType = 'audio'
      else if (/loadimage/i.test(classType) && name === 'image') mediaType = 'image'
      else if (type === 'STRING' && (name === 'prompt' || name === 'text')) mediaType = 'text'
      if (
        mediaType === 'other' &&
        (input.link ?? null) === null &&
        (widgetSlot >= 0 || name === 'width' || name === 'height')
      ) {
        // 视频节点的 width/height 就是画幅入口（MiniMax H3 等）；由项目比例换算后注入
        const hasPrompt = (node.inputs ?? []).some((x) => x.name === 'prompt')
        const aspectSlot = widgetSlot >= 0 ? widgetSlot : (node.inputs ?? []).indexOf(input)
        const aspectRaw = values[aspectSlot]
        if (hasPrompt && (name === 'width' || name === 'height') && typeof aspectRaw === 'number') {
          slots.push({
            nodeId: String(node.id ?? ''),
            classType,
            fieldName: name,
            mediaType: name === 'width' ? 'aspectWidth' : 'aspectHeight',
            currentValue: String(aspectRaw)
          })
          continue
        }
        const rawAspect = values[widgetSlot]
        if (ASPECT_FIELD.test(name) && typeof rawAspect === 'string' && /^\d+\s*[:：]\s*\d+$/.test(rawAspect.trim())) {
          slots.push({
            nodeId: String(node.id ?? ''),
            classType,
            fieldName: name,
            mediaType: 'aspect',
            currentValue: rawAspect.trim()
          })
          continue
        }
        const unit = durationUnitOf(name)
        const raw = values[widgetSlot]
        if (unit && typeof raw === 'number' && Number.isFinite(raw) && !NON_TIMING_NODE.test(classType)) {
          slots.push({
            nodeId: String(node.id ?? ''),
            classType,
            fieldName: name,
            mediaType: 'duration',
            unit,
            currentValue: String(raw)
          })
          continue
        }
      }
      if (input.link !== null && input.link !== undefined) continue
      if (mediaType === 'other') continue
      slots.push({
        nodeId: String(node.id ?? ''),
        classType,
        fieldName: name,
        mediaType,
        ...(mediaType === 'text' && typeof firstString === 'string' ? { currentValue: firstString } : {})
      })
    }
  }
  return slots
}

export function probeWorkflowSlots(graphJson: string): WorkflowSlot[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(graphJson)
  } catch {
    throw new Error('不是合法的 ComfyUI JSON')
  }
  if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { nodes?: unknown }).nodes)) {
    return probeUiFormat((parsed as { nodes: UiNode[] }).nodes)
  }
  const graph = parsed as Record<string, GraphNode>
  const slots: WorkflowSlot[] = []
  for (const [nodeId, node] of Object.entries(graph)) {
    const classType = node.class_type ?? ''
    const inputs = node.inputs ?? {}
    const hasPrompt = 'prompt' in inputs
    for (const [fieldName, value] of Object.entries(inputs)) {
      // API 格式里时长/帧数是数值，先于字符串分支单独识别
      if (typeof value === 'number') {
        if (!Number.isFinite(value)) continue
        if (hasPrompt && (fieldName === 'width' || fieldName === 'height')) {
          slots.push({
            nodeId,
            classType,
            fieldName,
            mediaType: fieldName === 'width' ? 'aspectWidth' : 'aspectHeight',
            currentValue: String(value)
          })
          continue
        }
        const unit = durationUnitOf(fieldName)
        if (!unit || NON_TIMING_NODE.test(classType)) continue
        slots.push({ nodeId, classType, fieldName, mediaType: 'duration', unit, currentValue: String(value) })
        continue
      }
      if (typeof value !== 'string') continue
      const mediaType = mediaOf(classType, fieldName, value)
      if (mediaType === 'other') continue
      slots.push({ nodeId, classType, fieldName, mediaType, currentValue: value })
    }
  }
  return slots
}

export function slotSummary(slots: WorkflowSlot[]): { text: number; image: number; audio: number } {
  return {
    text: slots.filter((s) => s.mediaType === 'text').length,
    image: slots.filter((s) => s.mediaType === 'image').length,
    audio: slots.filter((s) => s.mediaType === 'audio').length
  }
}
