export interface WorkflowSlot {
  nodeId: string
  classType: string
  fieldName: string
  mediaType: 'text' | 'image' | 'audio' | 'other'
  currentValue?: string
}

interface GraphNode {
  class_type?: string
  inputs?: Record<string, unknown>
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
    for (const input of node.inputs ?? []) {
      const name = input.name ?? ''
      const type = (input.type ?? '').toUpperCase()
      if (input.link !== null && input.link !== undefined) continue
      let mediaType: WorkflowSlot['mediaType'] = 'other'
      if (type === 'AUDIO' && /^ref_audios\./.test(name)) mediaType = 'audio'
      else if (type === 'AUDIO' && /loadaudio/i.test(classType) && name === 'audio') mediaType = 'audio'
      else if (type === 'IMAGE' && /^ref_images\./.test(name)) mediaType = 'image'
      else if (type === 'IMAGE' && /loadimage/i.test(classType) && name === 'image') mediaType = 'image'
      else if (type === 'STRING' && (name === 'prompt' || name === 'text')) mediaType = 'text'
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
  const openRefImages = slots.filter((s) => s.mediaType === 'image' && /^ref_images\./.test(s.fieldName)).length
  return openRefImages > 0 ? slots.filter((s) => !/^LoadImage$/i.test(s.classType)) : slots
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
    const hasRefImages = Object.keys(inputs).some((k) => /^ref_images\./.test(k))
    for (const [fieldName, value] of Object.entries(inputs)) {
      if (typeof value !== 'string') continue
      const mediaType = mediaOf(classType, fieldName, value)
      if (mediaType === 'other') continue
      slots.push({ nodeId, classType, fieldName, mediaType, currentValue: value })
    }
    // H3 的 ref_audios 是可选输入：未连接时 API JSON 里不会出现，按节点能力补齐
    if (hasRefImages && /MiniMaxH3ReferenceToVideo/i.test(classType)) {
      for (let i = 0; i < 3; i++) {
        const fieldName = `ref_audios.ref_audio_${i}`
        if (!slots.some((s) => s.nodeId === nodeId && s.fieldName === fieldName)) {
          slots.push({ nodeId, classType, fieldName, mediaType: 'audio' })
        }
      }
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
