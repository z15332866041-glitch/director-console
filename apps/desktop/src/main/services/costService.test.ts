import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createCostService } from './costService'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-cost-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  const db = projects.getDb(project.path)!
  const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
  db.prepare(
    "INSERT INTO segment (id, project_id, no, requested_sec, frames, actual_sec, content_sec, status, current_version) VALUES ('s1', ?, 1, 15, 362, 15.08, 14.08, 'pending', 0)"
  ).run(pid)
  db.prepare(
    "INSERT INTO generation (id, segment_id, version, provider, state, cost) VALUES ('g1', 's1', 1, 'runninghub', 'done', ?)"
  ).run(JSON.stringify({ amount: 30, unit: 'credit' }))
  db.prepare(
    "INSERT INTO generation (id, segment_id, version, provider, state, cost) VALUES ('g2', 's1', 2, 'runninghub', 'done', ?)"
  ).run(JSON.stringify({ amount: 20, unit: 'credit' }))
  return { projects, project, cost: createCostService({ getDb: (p) => projects.getDb(p) }) }
}

describe('costService', () => {
  it('sums costs by unit', () => {
    const { projects, project, cost } = setup()
    const s = cost.summary({ projectPath: project.path })
    expect(s.totals.credit).toBe(50)
    expect(s.done).toBe(2)
    projects.close({ path: project.path })
  })

  it('aggregates a dashboard by segment and provider', () => {
    const { projects, project, cost } = setup()
    const d = cost.dashboard({ projectPath: project.path, topN: 1 })
    expect(d.totals.credit).toBe(50)
    expect(d.bySegment[0]?.no).toBe(1)
    expect(d.bySegment[0]?.amount).toBe(50)
    expect(d.byProvider[0]?.provider).toBe('runninghub')
    expect(d.topSegments).toHaveLength(1)
    projects.close({ path: project.path })
  })

  it('estimates and flags budget', () => {
    const { projects, project, cost } = setup()
    cost.setEstimate({ projectPath: project.path, perTask: 10, budget: 40 })
    const s = cost.summary({ projectPath: project.path })
    expect(s.perTaskEstimate).toBe(10)
    expect(s.exceeded).toBe(true)
    projects.close({ path: project.path })
  })
})
