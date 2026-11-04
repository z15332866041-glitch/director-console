import { describe, expect, it } from 'vitest'
import { probeWorkflowSlots, slotSummary } from './workflowProbe'

describe('probeWorkflowSlots', () => {
  it('reads API format', () => {
    const slots = probeWorkflowSlots(JSON.stringify({ 3: { class_type: 'CLIPTextEncode', inputs: { text: 'a' } } }))
    expect(slots[0]).toMatchObject({ nodeId: '3', mediaType: 'text' })
  })

  it('infers H3 audio slots in API format', () => {
    const graph = JSON.stringify({
      33: {
        class_type: 'MiniMaxH3ReferenceToVideo',
        inputs: {
          'ref_images.ref_image_0': ['2', 0],
          prompt: '',
          width: 1280,
          height: 736,
          length: 124,
          ref_image_size: 'max'
        }
      }
    })
    const slots = probeWorkflowSlots(graph)
    expect(slots.filter((s) => s.mediaType === 'audio')).toHaveLength(3)
    expect(slots.some((s) => s.mediaType === 'image' && s.fieldName === 'ref_image_size')).toBe(false)
  })

  it('reads UI format with aggregated ref inputs', () => {
    const graph = JSON.stringify({
      nodes: [
        { id: 2, type: 'LoadImage', inputs: [{ name: 'image', type: 'COMBO' }], widgets_values: ['a.png'] },
        {
          id: 33,
          type: 'MiniMaxH3ReferenceToVideo',
          inputs: [
            { name: 'ref_images.ref_image_0', type: 'IMAGE', link: null },
            { name: 'ref_audios.ref_audio_0', type: 'AUDIO', link: null },
            { name: 'ref_audios.ref_audio_1', type: 'AUDIO', link: null },
            { name: 'ref_video_audios.ref_video_audio_0', type: 'AUDIO', link: null },
            { name: 'audio_vae', type: 'VAE', link: 15 },
            { name: 'shift_audio', type: 'FLOAT', link: null },
            { name: 'latent_image', type: 'LATENT', link: 25 },
            { name: 'prompt', type: 'STRING', link: null }
          ],
          widgets_values: ['hello', 1280, 736, 124]
        }
      ]
    })
    const slots = probeWorkflowSlots(graph)
    expect(slotSummary(slots)).toEqual({ text: 1, image: 1, audio: 2 })
    expect(slots.find((s) => s.mediaType === 'audio')?.fieldName).toBe('ref_audios.ref_audio_0')
  })
})
