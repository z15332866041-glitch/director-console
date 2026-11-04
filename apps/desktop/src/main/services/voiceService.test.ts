import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createVoiceService } from './voiceService'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-voice-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  const src = join(root, 'a.wav')
  writeFileSync(src, 'x')
  return { projects, project, src, voice: createVoiceService({ getDb: (p) => projects.getDb(p) }) }
}

describe('voiceService', () => {
  it('adds a sample and lists it', () => {
    const { projects, project, src, voice } = setup()
    const r = voice.add({ projectPath: project.path, character: '小明', sourcePath: src, durationSec: 10, isLead: true })
    expect(r.durationSec).toBe(10)
    const list = voice.list({ projectPath: project.path })
    expect(list.samples).toHaveLength(1)
    expect(list.characters).toContain('小明')
    projects.close({ path: project.path })
  })

  it('rejects out-of-range duration', () => {
    const { projects, project, src, voice } = setup()
    expect(() => voice.add({ projectPath: project.path, character: '小明', sourcePath: src, durationSec: 20 })).toThrowError(/2–15/)
    projects.close({ path: project.path })
  })

  it('removes a sample', () => {
    const { projects, project, src, voice } = setup()
    const r = voice.add({ projectPath: project.path, character: '小明', sourcePath: src, durationSec: 5 })
    expect(voice.remove({ projectPath: project.path, id: r.id }).removed).toBe(true)
    expect(voice.list({ projectPath: project.path }).samples).toHaveLength(0)
    projects.close({ path: project.path })
  })
})
