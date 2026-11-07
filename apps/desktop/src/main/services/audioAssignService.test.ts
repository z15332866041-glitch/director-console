import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createAudioAssignService } from './audioAssignService'
import { createVoiceService } from './voiceService'
import { createCharacterService } from './characterService'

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
  return {
    projects,
    project,
    db,
    src,
    voice,
    characters: createCharacterService({ getDb: (p) => projects.getDb(p) }),
    assign: createAudioAssignService({ getDb: (p) => projects.getDb(p) })
  }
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

  it('按档案能力截断音频秒数并写 warnings', () => {
    const { projects, project, db, assign } = setup()
    db.prepare(
      "INSERT INTO workflow_profile (id, name, provider, workflow_id, slot_policy, mapping, capability) VALUES ('wf-cap', 'H3', 'runninghub', 'w', 'derive', '[]', ?)"
    ).run(JSON.stringify({ maxImages: 9, maxAudioClips: 3, maxAudioSeconds: 5 }))
    const r = assign.allocateSegment({ projectPath: project.path, segmentNo: 1, profileId: 'wf-cap' })
    expect(r.limits.maxTotalSec).toBe(5)
    expect(r.clips).toHaveLength(0)
    expect(r.warnings.join()).toContain('5s 上限')
    projects.close({ path: project.path })
  })

  it('按档案能力截断音频条数并写 warnings', () => {
    const { projects, project, db, assign } = setup()
    db.prepare(
      "INSERT INTO workflow_profile (id, name, provider, workflow_id, slot_policy, mapping, capability) VALUES ('wf-cap', 'H3', 'runninghub', 'w', 'derive', '[]', ?)"
    ).run(JSON.stringify({ maxImages: 9, maxAudioClips: 0, maxAudioSeconds: 15 }))
    const r = assign.allocateSegment({ projectPath: project.path, segmentNo: 1, profileId: 'wf-cap' })
    expect(r.clips).toHaveLength(0)
    expect(r.warnings.join()).toContain('0 条上限')
    projects.close({ path: project.path })
  })

  it('writes allocation file for all segments', () => {
    const { projects, project, assign } = setup()
    const all = assign.allocateAll({ projectPath: project.path })
    expect(all).toHaveLength(1)
    projects.close({ path: project.path })
  })
})

describe('audioAssignService 旁白', () => {
  it('段里有旁白时优先旁白样本（即使主角也在场）', () => {
    const { projects, project, db, src, voice, assign } = setup()
    db.prepare("UPDATE shot SET speaker = '旁白' WHERE id = 'h2'").run()
    voice.add({ projectPath: project.path, character: '旁白', sourcePath: src, durationSec: 10 })
    const r = assign.allocateSegment({ projectPath: project.path, segmentNo: 1 })
    expect(r.speakers).toEqual(['小明', '旁白'])
    expect(r.clips.map((c) => c.character)).toEqual(['旁白'])
    expect(r.totalSec).toBe(10)
    projects.close({ path: project.path })
  })

  it('勾选「旁白使用主角音色」后回退主角的 10s 样本', () => {
    const { projects, project, db, src, voice, characters, assign } = setup()
    db.prepare("UPDATE shot SET speaker = '旁白' WHERE id = 'h2'").run()
    voice.add({ projectPath: project.path, character: '旁白', sourcePath: src, durationSec: 10 })
    characters.setNarratorUseLead({ projectPath: project.path, useLead: true })
    const r = assign.allocateSegment({ projectPath: project.path, segmentNo: 1 })
    expect(r.clips.map((c) => c.character)).toEqual(['小明'])
    expect(r.note).toContain('主角音色')
    projects.close({ path: project.path })
  })

  it('旁白没有有效样本时回退主角', () => {
    const { projects, project, db, src, voice, assign } = setup()
    db.prepare("UPDATE shot SET speaker = '旁白' WHERE id = 'h2'").run()
    voice.add({ projectPath: project.path, character: '旁白', sourcePath: src, durationSec: 5 })
    const r = assign.allocateSegment({ projectPath: project.path, segmentNo: 1 })
    expect(r.clips.map((c) => c.character)).toEqual(['小明'])
    expect(r.note).toContain('回退主角')
    projects.close({ path: project.path })
  })

  it('旁白和主角都没有 10s 样本 → 本段不分配', () => {
    const { projects, project, db, assign } = setup()
    db.prepare("DELETE FROM voice_profile WHERE character_id = '小明'").run()
    db.prepare("UPDATE shot SET speaker = '旁白' WHERE id = 'h1'").run()
    const r = assign.allocateSegment({ projectPath: project.path, segmentNo: 1 })
    expect(r.clips).toHaveLength(0)
    expect(r.note).toContain('都没有 ≥10s')
    projects.close({ path: project.path })
  })

  it('抽取出的叙述者说话时也用旁白样本', () => {
    const { projects, project, db, src, voice, assign } = setup()
    db.prepare("UPDATE shot SET speaker = '叙述者' WHERE id = 'h2'").run()
    voice.add({ projectPath: project.path, character: '旁白', sourcePath: src, durationSec: 10 })
    const r = assign.allocateSegment({ projectPath: project.path, segmentNo: 1 })
    expect(r.clips.map((c) => c.character)).toEqual(['旁白'])
    projects.close({ path: project.path })
  })
})

describe('audioAssignService 台词三分类', () => {
  it('配角心声也用它本人的 10s 音色', () => {
    const { projects, project, db, src, voice, characters, assign } = setup()
    db.prepare("DELETE FROM shot WHERE id = 'h1'").run()
    db.prepare("UPDATE shot SET line_kind = 'inner' WHERE id = 'h2'").run()
    voice.add({ projectPath: project.path, character: '小红', sourcePath: src, durationSec: 10 })
    characters.upsert({ projectPath: project.path, name: '小红', importance: 'support' })
    const r = assign.allocateSegment({ projectPath: project.path, segmentNo: 1 })
    expect(r.clips.map((c) => c.character)).toEqual(['小红'])
    expect(r.note).toContain('本人')
    projects.close({ path: project.path })
  })

  it('心声没有本人 10s 样本时不借用主角音色，本段不给参考音频', () => {
    const { projects, project, db, assign } = setup()
    db.prepare("DELETE FROM shot WHERE id = 'h1'").run()
    db.prepare("UPDATE shot SET line_kind = 'inner' WHERE id = 'h2'").run()
    db.prepare("DELETE FROM voice_profile WHERE character_id = '小红'").run()
    const r = assign.allocateSegment({ projectPath: project.path, segmentNo: 1 })
    expect(r.clips).toHaveLength(0)
    expect(r.missing).toContain('小红')
    expect(r.note).toContain('不借用')
    projects.close({ path: project.path })
  })

  it('旁白段（vo）用旁白音色，画面人物不占', () => {
    const { projects, project, db, src, voice, assign } = setup()
    db.prepare("UPDATE shot SET speaker = '旁白', line_kind = 'vo' WHERE id = 'h1'").run()
    db.prepare("UPDATE shot SET line_kind = 'inner' WHERE id = 'h2'").run()
    voice.add({ projectPath: project.path, character: '旁白', sourcePath: src, durationSec: 10 })
    const r = assign.allocateSegment({ projectPath: project.path, segmentNo: 1 })
    expect(r.clips.map((c) => c.character)).toEqual(['旁白'])
    expect(r.totalSec).toBe(10)
    projects.close({ path: project.path })
  })

  it('三人同框只统计开口对白：主角只有心声时给开口的配角', () => {
    const { projects, project, db, src, voice, characters, assign } = setup()
    db.prepare("UPDATE shot SET line_kind = 'inner' WHERE id = 'h1'").run()
    db.prepare("UPDATE shot SET line_kind = 'dialogue' WHERE id = 'h2'").run()
    db.prepare(
      "INSERT INTO shot (id, segment_id, no, dur_sec, visual, size, camera, line, speaker, line_kind) VALUES ('h3','s1',3,5,'c','中景','固定','车来了。','丙','dialogue')"
    ).run()
    voice.add({ projectPath: project.path, character: '小红', sourcePath: src, durationSec: 10 })
    voice.add({ projectPath: project.path, character: '丙', sourcePath: src, durationSec: 10 })
    characters.upsert({ projectPath: project.path, name: '小明', importance: 'lead' })
    characters.upsert({ projectPath: project.path, name: '小红', importance: 'support' })
    characters.upsert({ projectPath: project.path, name: '丙', importance: 'npc' })
    const r = assign.allocateSegment({ projectPath: project.path, segmentNo: 1 })
    expect(r.clips.map((c) => c.character)).toEqual(['小红'])
    expect(r.missing).toEqual(['小明', '丙'])
    projects.close({ path: project.path })
  })
})
