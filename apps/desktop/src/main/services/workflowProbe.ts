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

export function probeWorkflowSlots(graphJson: string): WorkflowSlot[] {
  let graph: Record<string, GraphNode>
  try {
    graph = JSON.parse(graphJson) as Record<string, GraphNode>
  } catch {
    throw new Error('不是合法的 ComfyUI API JSON')
  }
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
