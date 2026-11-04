import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createAudioExportService } from './audioExportService'
import { createVoiceService } from './voiceService'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-audioexp-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  const db = projects.getDb(project.path)!
  const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
  db.prepare(
    "INSERT INTO segment (id, project_id, no, requested_sec, frames, actual_sec, content_sec, status, current_version) VALUES ('s1', ?, 1, 15, 362, 15.08, 14.08, 'locked', 1)"
  ).run(pid)
  db.prepare("INSERT INTO shot (id, segment_id, no, dur_sec, visual, size, camera, line, speaker) VALUES ('h1','s1',1,15,'a','中景','固定','走。','小明')").run()
  const sample = join(root, 's.wav')
  writeFileSync(sample, 'x')
  createVoiceService({ getDb: (p) => projects.getDb(p) }).add({
    projectPath: project.path,
    character: '小明',
    sourcePath: sample,
    durationSec: 10,
    isLead: true
  })
  return { projects, project, exp: createAudioExportService({ getDb: (p) => projects.getDb(p) }) }
}

describe('audioExportService', () => {
  it('exports track and checklist', () => {
    const { projects, project, exp } = setup()
    const r = exp.exportTracks({ projectPath: project.path })
    expect(r.clips).toBe(1)
    expect(existsSync(join(project.path, '交付', '配音轨', '段01-小明-10s.wav'))).toBe(true)
    expect(readFileSync(join(project.path, '交付', '音色试听清单.md'), 'utf-8')).toContain('小明')
    projects.close({ path: project.path })
  })
})
