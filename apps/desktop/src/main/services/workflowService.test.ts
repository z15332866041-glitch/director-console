import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createWorkflowService } from './workflowService'
import { probeWorkflowSlots } from './workflowProbe'

const graph = JSON.stringify({
  3: { class_type: 'CLIPTextEncode', inputs: { text: 'a cat' } },
  5: { class_type: 'LoadImage', inputs: { image: 'x.png' } },
  7: { class_type: 'LoadAudio', inputs: { audio: 'a.mp3' } },
  9: { class_type: 'KSampler', inputs: { seed: 1, steps: 20 } }
})

describe('workflow probe', () => {
  it('detects text/image/audio slots', () => {
    const slots = probeWorkflowSlots(graph)
    expect(slots.find((s) => s.mediaType === 'text')?.fieldName).toBe('text')
    expect(slots.find((s) => s.mediaType === 'image')?.nodeId).toBe('5')
    expect(slots.find((s) => s.mediaType === 'audio')?.fieldName).toBe('audio')
  })

  it('rejects invalid json', () => {
    expect(() => probeWorkflowSlots('not json')).toThrowError(/ComfyUI/)
  })
})

describe('workflowService', () => {
  function setup() {
    const root = mkdtempSync(join(tmpdir(), 'dc-wf-'))
    const projects = createProjectService({ recentFile: join(root, 'recent.json') })
    const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
    return { projects, project }
  }

  it('imports a profile and lists it', () => {
    const { projects, project } = setup()
    const svc = createWorkflowService({ getDb: (p) => projects.getDb(p) })
    const p = svc.importProfile({ projectPath: project.path, name: 'H3 标准', workflowId: 'wf-1', graphJson: graph })
    expect(p.summary).toEqual({ text: 1, image: 1, audio: 1 })
    const list = svc.list({ projectPath: project.path })
    expect(list).toHaveLength(1)
    expect(list[0]?.slots).toHaveLength(3)
    projects.close({ path: project.path })
  })

  it('按模型名自动填能力上限，未知模型回落 9/3/15', () => {
    const { projects, project } = setup()
    const svc = createWorkflowService({ getDb: (p) => projects.getDb(p) })
    const h3 = svc.importProfile({ projectPath: project.path, name: 'H3 标准', workflowId: 'wf-h3', graphJson: graph })
    expect(h3.capability).toMatchObject({ maxImages: 9, maxAudioClips: 3, maxAudioSeconds: 15 })
    const sd20 = svc.importProfile({ projectPath: project.path, name: 'Seedance 2.0', workflowId: 'wf-20', graphJson: graph })
    expect(sd20.capability).toMatchObject({ maxImages: 9, maxAudioClips: 3, maxAudioSeconds: 15 })
    const sd25 = svc.importProfile({ projectPath: project.path, name: 'Seedance 2.5', workflowId: 'wf-25', graphJson: graph })
    expect(sd25.capability).toMatchObject({ maxImages: 30, maxAudioClips: 10, maxAudioSeconds: 30 })
    const wan = svc.importProfile({ projectPath: project.path, name: 'Wan3.0', workflowId: 'wf-wan', graphJson: graph })
    expect(wan.capability).toMatchObject({ maxImages: 10, maxAudioClips: 5, maxAudioSeconds: 15 })
    const unknown = svc.importProfile({ projectPath: project.path, name: '自定义工作流', workflowId: 'wf-x', graphJson: graph })
    expect(unknown.capability).toMatchObject({ maxImages: 9, maxAudioClips: 3, maxAudioSeconds: 15 })
    projects.close({ path: project.path })
  })

  it('UI 改过的能力上限会持久化，更新映射不覆盖', () => {
    const { projects, project } = setup()
    const svc = createWorkflowService({ getDb: (p) => projects.getDb(p) })
    const p = svc.importProfile({ projectPath: project.path, name: 'H3 标准', workflowId: 'wf-h3', graphJson: graph })
    const saved = svc.setCapability({
      projectPath: project.path,
      id: p.id,
      capability: { maxImages: 12, maxAudioClips: 4, maxAudioSeconds: 20 }
    })
    expect(saved.capability).toMatchObject({ maxImages: 12, maxAudioClips: 4, maxAudioSeconds: 20 })
    const updated = svc.updateMapping({
      projectPath: project.path,
      id: p.id,
      slots: [{ nodeId: '3', classType: 'CLIPTextEncode', fieldName: 'text', mediaType: 'text' }]
    })
    expect(updated.capability).toMatchObject({ maxImages: 12, maxAudioClips: 4, maxAudioSeconds: 20 })
    projects.close({ path: project.path })
  })

  it('updates mapping', () => {
    const { projects, project } = setup()
    const svc = createWorkflowService({ getDb: (p) => projects.getDb(p) })
    const p = svc.importProfile({ projectPath: project.path, name: 'wf', workflowId: 'w', graphJson: graph })
    const updated = svc.updateMapping({
      projectPath: project.path,
      id: p.id,
      slots: [{ nodeId: '3', classType: 'CLIPTextEncode', fieldName: 'text', mediaType: 'text' }]
    })
    expect(updated.summary.text).toBe(1)
    expect(updated.summary.audio).toBe(0)
    projects.close({ path: project.path })
  })
})
