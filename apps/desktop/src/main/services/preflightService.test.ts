import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createPreflightService } from './preflightService'
import { createWorkflowService } from './workflowService'
import { createAssetService } from './assetService'

function setup(withPrompt = true) {
  const root = mkdtempSync(join(tmpdir(), 'dc-pre-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  const db = projects.getDb(project.path)!
  const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
  db.prepare(
    "INSERT INTO segment (id, project_id, no, requested_sec, frames, actual_sec, content_sec, status, current_version) VALUES ('s1', ?, 1, 15, 362, 15.08, 14.08, 'locked', 1)"
  ).run(pid)
  if (withPrompt) {
    db.prepare(
      "INSERT INTO prompt_rev (id, segment_id, rev, text, skill_id, style_id, style_version, created_by) VALUES ('r1', 's1', 1, 'p', 'dc', 'minimax-h3', '1', 'template')"
    ).run()
  }
  const wf = createWorkflowService({ getDb: (p) => projects.getDb(p) })
  const profile = wf.importProfile({
    projectPath: project.path,
    name: 'wf',
    workflowId: 'w',
    graphJson: JSON.stringify({ 3: { class_type: 'CLIPTextEncode', inputs: { text: 'a' } } })
  })
  return { root, projects, project, db, profile }
}

describe('preflightService', () => {
  it('passes with prompt, profile and warns no audio slot', () => {
    const { projects, project, profile } = setup()
    const pre = createPreflightService({ getDb: (p) => projects.getDb(p) })
    const r = pre.check({ projectPath: project.path, profileId: profile.id })
    expect(r.errors).toBe(0)
    expect(r.issues.some((i) => i.code === 'NO_AUDIO_SLOT')).toBe(true)
    expect(r.canProceed).toBe(true)
    projects.close({ path: project.path })
  })

  it('blocks on missing prompt', () => {
    const { projects, project, profile } = setup(false)
    const pre = createPreflightService({ getDb: (p) => projects.getDb(p) })
    const r = pre.check({ projectPath: project.path, profileId: profile.id })
    expect(r.canProceed).toBe(false)
    expect(r.issues.some((i) => i.code === 'NO_PROMPT')).toBe(true)
    projects.close({ path: project.path })
  })

  it('blocks on missing reference file', () => {
    const { root, projects, project, db, profile } = setup()
    const assets = createAssetService({ getDb: (p) => projects.getDb(p) })
    const img = join(root, 'a.png')
    writeFileSync(img, Buffer.from([1]))
    const a = assets.upsert({ projectPath: project.path, kind: 'character', name: '小明', filePath: img })
    assets.bind({ projectPath: project.path, segmentNo: 1, assetIds: [a.id] })
    db.prepare('DELETE FROM asset WHERE id = ?').run(a.id)
    const pre = createPreflightService({ getDb: (p) => projects.getDb(p) })
    const r = pre.check({ projectPath: project.path, profileId: profile.id })
    expect(r.issues.some((i) => i.code === 'REF_MISSING')).toBe(true)
    projects.close({ path: project.path })
  })
})
