import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createApprovalService } from './approvalService'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-appr-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  const db = projects.getDb(project.path)!
  const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
  db.prepare(
    "INSERT INTO segment (id, project_id, no, requested_sec, frames, actual_sec, content_sec, status, current_version) VALUES ('s1', ?, 1, 15, 362, 15.08, 14.08, 'pending', 0)"
  ).run(pid)
  db.prepare(
    "INSERT INTO generation (id, segment_id, version, provider, state, file) VALUES ('g1', 's1', 1, 'runninghub', 'done', '生成/段01/段01-V1.mp4')"
  ).run()
  return { projects, project, appr: createApprovalService({ getDb: (p) => projects.getDb(p) }) }
}

describe('approvalService', () => {
  it('lists and passes a segment', () => {
    const { projects, project, appr } = setup()
    expect(appr.list({ projectPath: project.path })[0]?.file).toContain('段01-V1')
    const r = appr.submit({ projectPath: project.path, segmentNo: 1, verdict: 'pass' })
    expect(r.verdict).toBe('pass')
    expect(appr.list({ projectPath: project.path })[0]?.verdict).toBe('pass')
    projects.close({ path: project.path })
  })

  it('batch passes segments with files', () => {
    const { projects, project, appr } = setup()
    const first = appr.batchPass({ projectPath: project.path })
    expect(first.passed).toBe(1)
    const again = appr.batchPass({ projectPath: project.path })
    expect(again.passed).toBe(0)
    expect(again.skipped).toBe(1)
    projects.close({ path: project.path })
  })

  it('requires a reason for reject', () => {
    const { projects, project, appr } = setup()
    expect(() => appr.submit({ projectPath: project.path, segmentNo: 1, verdict: 'reject' })).toThrowError(/原因/)
    projects.close({ path: project.path })
  })

  it('rejects segments without a finished generation', () => {
    const { projects, project, appr } = setup()
    const db = projects.getDb(project.path)!
    db.prepare("INSERT INTO segment (id, project_id, no, requested_sec, frames, actual_sec, content_sec, status, current_version) VALUES ('s2', (SELECT id FROM project LIMIT 1), 2, 15, 362, 15.08, 14.08, 'pending', 0)").run()
    expect(() => appr.submit({ projectPath: project.path, segmentNo: 2, verdict: 'pass' })).toThrowError(/还没有生成/)
    projects.close({ path: project.path })
  })
})
