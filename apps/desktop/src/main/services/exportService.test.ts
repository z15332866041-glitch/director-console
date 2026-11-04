import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createExportService } from './exportService'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-export-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  const db = projects.getDb(project.path)!
  const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
  db.prepare(
    "INSERT INTO segment (id, project_id, no, requested_sec, frames, actual_sec, content_sec, status, current_version) VALUES ('s1', ?, 1, 15, 362, 15.08, 14.08, 'locked', 1)"
  ).run(pid)
  db.prepare("INSERT INTO shot (id, segment_id, no, dur_sec, visual, size, camera, line, speaker) VALUES ('h1', 's1', 1, 5, '小明起身', '中景', '固定', '走。', '小明')").run()
  db.prepare("INSERT INTO generation (id, segment_id, version, provider, state, file) VALUES ('g1', 's1', 1, 'runninghub', 'done', '生成/段01/段01-V1.mp4')").run()
  return { projects, project, exportSvc: createExportService({ getDb: (p) => projects.getDb(p) }) }
}

describe('exportService', () => {
  it('writes three deliverables', () => {
    const { projects, project, exportSvc } = setup()
    const r = exportSvc.deliverables({ projectPath: project.path })
    expect(r.files).toHaveLength(3)
    expect(readFileSync(join(project.path, '交付', '成片清单.md'), 'utf-8')).toContain('段01-V1')
    expect(readFileSync(join(project.path, '交付', '时间码表.csv'), 'utf-8')).toContain('小明起身')
    projects.close({ path: project.path })
  })

  it('rejects without segments', () => {
    const { projects, project, exportSvc } = setup()
    const db = projects.getDb(project.path)!
    db.prepare('DELETE FROM generation').run()
    db.prepare('DELETE FROM shot').run()
    db.prepare('DELETE FROM segment').run()
    expect(() => exportSvc.deliverables({ projectPath: project.path })).toThrowError(/分镜/)
    projects.close({ path: project.path })
  })
})
