import { describe, expect, it } from 'vitest'
import { probeWorkflowSlots, slotSummary } from './workflowProbe'

describe('probeWorkflowSlots', () => {
  it('reads API format', () => {
    const slots = probeWorkflowSlots(JSON.stringify({ 3: { class_type: 'CLIPTextEncode', inputs: { text: 'a' } } }))
    expect(slots[0]).toMatchObject({ nodeId: '3', mediaType: 'text' })
  })

  it('does not invent audio slots from H3 ref inputs', () => {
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
    expect(slots.filter((s) => s.mediaType === 'audio')).toHaveLength(0)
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
    expect(slotSummary(slots)).toEqual({ text: 1, image: 1, audio: 0 })
    expect(slots.find((s) => s.mediaType === 'image')?.fieldName).toBe('image')
  })

  it('API 格式也识别 width/height 画幅槽', () => {
    const graph = JSON.stringify({
      33: { class_type: 'MiniMaxH3ReferenceToVideo', inputs: { prompt: '', width: 1280, height: 736, length: 124 } }
    })
    const slots = probeWorkflowSlots(graph)
    expect(slots.filter((s) => s.mediaType === 'aspectWidth')).toHaveLength(1)
    expect(slots.filter((s) => s.mediaType === 'aspectHeight')).toHaveLength(1)
  })

  it('识别视频节点的 width/height 画幅槽', () => {
    const graph = JSON.stringify({
      nodes: [
        {
          id: 33,
          type: 'MiniMaxH3ReferenceToVideo',
          inputs: [
            { name: 'prompt', type: 'STRING', link: null },
            { name: 'width', type: 'INT', link: null },
            { name: 'height', type: 'INT', link: null },
            { name: 'length', type: 'INT', link: null }
          ],
          widgets_values: ['', 1280, 736, 124]
        }
      ]
    })
    const slots = probeWorkflowSlots(graph)
    expect(slots.filter((s) => s.mediaType === 'aspectWidth').map((s) => s.fieldName)).toEqual(['width'])
    expect(slots.filter((s) => s.mediaType === 'aspectHeight').map((s) => s.fieldName)).toEqual(['height'])
  })

  it('识别数值型时长输入：length → frames，duration/seconds → seconds', () => {
    const graph = JSON.stringify({
      3: { class_type: 'CLIPTextEncode', inputs: { text: '走路' } },
      33: { class_type: 'MiniMaxH3ReferenceToVideo', inputs: { prompt: '', length: 124 } },
      40: { class_type: 'SomeVideoNode', inputs: { duration: 6, seconds: 6.5 } }
    })
    const slots = probeWorkflowSlots(graph)
    expect(slots.find((s) => s.fieldName === 'length')).toMatchObject({
      nodeId: '33',
      mediaType: 'duration',
      unit: 'frames',
      currentValue: '124'
    })
    expect(slots.find((s) => s.fieldName === 'duration')).toMatchObject({ mediaType: 'duration', unit: 'seconds' })
    expect(slots.find((s) => s.fieldName === 'seconds')).toMatchObject({ mediaType: 'duration', unit: 'seconds' })
    // 字符串节点仍按原规则归为文本槽
    expect(slots.find((s) => s.nodeId === '3')?.mediaType).toBe('text')
  })

  it('字符串节点不受影响，加载/文本编码节点不产生时长槽', () => {
    const graph = JSON.stringify({
      3: { class_type: 'CLIPTextEncode', inputs: { text: '走路', length: 8 } },
      5: { class_type: 'LoadImage', inputs: { image: 'a.png', frames: 24 } },
      7: { class_type: 'LoadAudio', inputs: { audio: 'a.wav', duration: 3 } },
      9: { class_type: 'SomeVideoNode', inputs: { width: 1280, height: 736, steps: 20 } }
    })
    const slots = probeWorkflowSlots(graph)
    expect(slots.some((s) => s.mediaType === 'duration')).toBe(false)
    expect(slots.find((s) => s.nodeId === '3')?.mediaType).toBe('text')
    expect(slots.find((s) => s.nodeId === '5')?.mediaType).toBe('image')
    expect(slots.find((s) => s.nodeId === '7')?.mediaType).toBe('audio')
  })

  it('UI 格式按 widget 元数据对齐 widgets_values 识别时长；无 widget 元数据则跳过', () => {
    const withWidget = JSON.stringify({
      nodes: [
        {
          id: 33,
          type: 'MiniMaxH3ReferenceToVideo',
          inputs: [
            { name: 'prompt', type: 'STRING', link: null, widget: { name: 'prompt' } },
            { name: 'width', type: 'INT', link: null, widget: { name: 'width' } },
            { name: 'height', type: 'INT', link: null, widget: { name: 'height' } },
            { name: 'length', type: 'INT', link: null, widget: { name: 'length' } }
          ],
          widgets_values: ['hello', 1280, 736, 124]
        }
      ]
    })
    expect(probeWorkflowSlots(withWidget).find((s) => s.fieldName === 'length')).toMatchObject({
      mediaType: 'duration',
      unit: 'frames',
      currentValue: '124'
    })

    const noWidget = JSON.stringify({
      nodes: [
        {
          id: 34,
          type: 'MiniMaxH3ReferenceToVideo',
          inputs: [{ name: 'length', type: 'INT', link: null }],
          widgets_values: [124]
        }
      ]
    })
    expect(probeWorkflowSlots(noWidget).some((s) => s.mediaType === 'duration')).toBe(false)
  })
})
