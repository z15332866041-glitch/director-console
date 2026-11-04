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
}

interface UiNode {
  id?: number | string
  type?: string
  title?: string
  inputs?: UiInput[]
  widgets_values?: unknown
}

function probeUiFormat(nodes: UiNode[]): WorkflowSlot[] {
  const hasAggregatedImages = nodes.some((n) => (n.inputs ?? []).some((i) => /^ref_images\./.test(i.name ?? '')))
  const slots: WorkflowSlot[] = []
  for (const node of nodes) {
    const classType = String(node.type ?? '')
    if (/MarkdownNote|Note$/i.test(classType)) continue
    if (hasAggregatedImages && /loadimage/i.test(classType)) continue
    const widgets = node.widgets_values
    const firstString = Array.isArray(widgets) ? widgets.find((w) => typeof w === 'string') : undefined
    for (const input of node.inputs ?? []) {
      const name = input.name ?? ''
      const type = (input.type ?? '').toUpperCase()
      let mediaType: WorkflowSlot['mediaType'] = 'other'
      if (type === 'AUDIO' || /audio/i.test(name)) mediaType = 'audio'
      else if (type === 'IMAGE' || /image/i.test(name)) mediaType = 'image'
      else if (type === 'STRING' && /prompt|text/i.test(name)) mediaType = 'text'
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
    for (const [fieldName, value] of Object.entries(inputs)) {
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
