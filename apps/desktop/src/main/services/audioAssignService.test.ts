import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createAudioAssignService } from './audioAssignService'
import { createVoiceService } from './voiceService'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-assign-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  const db = projects.getDb(project.path)!
  const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
  db.prepare(
    "INSERT INTO segment (id, project_id, no, requested_sec, frames, actual_sec, content_sec, status, current_version) VALUES ('s1', ?, 1, 15, 362, 15.08, 14.08, 'locked', 1)"
  ).run(pid)
  db.prepare("INSERT INTO shot (id, segment_id, no, dur_sec, visual, size, camera, line, speaker) VALUES ('h1','s1',1,5,'a','中景','固定','走。','小明')").run()
  db.prepare("INSERT INTO shot (id, segment_id, no, dur_sec, visual, size, camera, line, speaker) VALUES ('h2','s1',2,5,'b','近景','固定','嗯。','小红')").run()
  const src = join(root, 'a.wav')
  writeFileSync(src, 'x')
  const voice = createVoiceService({ getDb: (p) => projects.getDb(p) })
  voice.add({ projectPath: project.path, character: '小明', sourcePath: src, durationSec: 10, isLead: true })
  voice.add({ projectPath: project.path, character: '小红', sourcePath: src, durationSec: 5 })
  return { projects, project, assign: createAudioAssignService({ getDb: (p) => projects.getDb(p) }) }
}

describe('audioAssignService', () => {
  it('allocates only the lead 10s for a two-speaker segment', () => {
    const { projects, project, assign } = setup()
    const r = assign.allocateSegment({ projectPath: project.path, segmentNo: 1 })
    expect(r.speakers).toEqual(['小明', '小红'])
    expect(r.totalSec).toBe(10)
    expect(r.clips.map((c) => c.character)).toEqual(['小明'])
    expect(r.clips.map((c) => c.durationSec)).toEqual([10])
    projects.close({ path: project.path })
  })

  it('reports missing when no sample', () => {
    const { projects, project, assign } = setup()
    const db = projects.getDb(project.path)!
    db.prepare("UPDATE shot SET speaker = '路人' WHERE id = 'h2'").run()
    const r = assign.allocateSegment({ projectPath: project.path, segmentNo: 1 })
    expect(r.missing).toContain('路人')
    projects.close({ path: project.path })
  })

  it('applies seedance 2.5 limits', () => {
    const { projects, project, assign } = setup()
    const r = assign.allocateSegment({ projectPath: project.path, segmentNo: 1, target: 'seedance-2.5' })
    expect(r.limits.maxClips).toBe(10)
    expect(r.limits.maxTotalSec).toBe(30)
    expect(r.valid).toBe(true)
    projects.close({ path: project.path })
  })

  it('writes allocation file for all segments', () => {
    const { projects, project, assign } = setup()
    const all = assign.allocateAll({ projectPath: project.path })
    expect(all).toHaveLength(1)
    projects.close({ path: project.path })
  })
})
