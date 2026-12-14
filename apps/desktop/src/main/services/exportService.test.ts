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

  it('excludes single-shot generation rows from 成片清单', () => {
    const { projects, project, exportSvc } = setup()
    const db = projects.getDb(project.path)!
    db.prepare(
      "INSERT INTO generation (id, segment_id, version, provider, state, file, request) VALUES ('g1-shot', 's1', 2, 'runninghub', 'done', '生成/第01集/分镜/段01-镜1-V2.mp4', ?)"
    ).run(JSON.stringify({ shotId: 'h1', prompt: 'p' }))
    exportSvc.deliverables({ projectPath: project.path })
    const manifest = readFileSync(join(project.path, '交付', '成片清单.md'), 'utf-8')
    expect(manifest).toContain('段01-V1.mp4')
    expect(manifest).not.toContain('段01-镜1-V2.mp4')
    projects.close({ path: project.path })
  })

  it('aggregates dialogue across multiple episodes in 配音脚本', () => {
    const { projects, project, exportSvc } = setup()
    const db = projects.getDb(project.path)!
    const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
    const ep1 = (db.prepare('SELECT id FROM episode ORDER BY no LIMIT 1').get() as { id: string }).id
    db.prepare("INSERT INTO episode (id, project_id, no, title, created_at, updated_at) VALUES ('ep2', ?, 2, '第2集', '2026-01-02', '2026-01-02')").run(pid)
    const makeDoc = (speaker: string, text: string) =>
      JSON.stringify({
        raw: `${speaker}：${text}`,
        scenes: [{ index: 1, title: '客厅', text: `${speaker}：${text}` }],
        stats: { chars: 10, scenes: 1 },
        extraction: {
          docType: 'prose',
          characters: [{ name: speaker, aliases: [], traits: '' }],
          scenes: [{ name: '客厅', time: '', mood: '' }],
          dialogue: [{ id: `d-${speaker}`, sceneIndex: 1, speaker, text, kind: 'dialogue' }],
          suggestions: []
        }
      })
    db.prepare("INSERT INTO script_doc (id, project_id, episode_id, src_path, kind, structured) VALUES ('doc1', ?, ?, 'a.md', 'prose', ?)").run(
      pid,
      ep1,
      makeDoc('小明', '第一集台词')
    )
    db.prepare("INSERT INTO script_doc (id, project_id, episode_id, src_path, kind, structured) VALUES ('doc2', ?, 'ep2', 'b.md', 'prose', ?)").run(
      pid,
      makeDoc('小红', '第二集台词')
    )
    const r = exportSvc.deliverables({ projectPath: project.path })
    expect(r.counts.dialogue).toBe(2)
    const voiceMd = readFileSync(join(project.path, '交付', '配音脚本.md'), 'utf-8')
    expect(voiceMd).toContain('第一集台词')
    expect(voiceMd).toContain('第二集台词')
    projects.close({ path: project.path })
  })
})
