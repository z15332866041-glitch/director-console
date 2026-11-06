import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createCharacterService } from './characterService'
import { createVoiceService } from './voiceService'
import { createPromptService } from './promptService'
import { createAudioAssignService } from './audioAssignService'

const templatesDir = join(process.cwd(), '..', '..', 'templates', 'styles')

/**
 * 真机链路：剧本三分类 → 分镜 line_kind → 提示词标注 → 音色分配。
 * 用真实模板、真实项目库跑一段旁白、一段主角心声、一段配角心声。
 */
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-kindflow-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '三分类真机', path: join(root, 'proj') }).project
  const db = projects.getDb(project.path)!
  const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id

  const addSegment = (id: string, no: number): void => {
    db.prepare(
      "INSERT INTO segment (id, project_id, no, requested_sec, frames, actual_sec, lead_in_sec, tail_out_sec, content_sec, status, current_version) VALUES (?, ?, ?, 15, 362, 15.083, 0.5, 0.5, 14.083, 'locked', 1)"
    ).run(id, pid, no)
  }
  const addShot = (
    id: string,
    segmentId: string,
    no: number,
    visual: string,
    line: string,
    speaker: string,
    lineKind: string
  ): void => {
    db.prepare(
      'INSERT INTO shot (id, segment_id, no, dur_sec, size, camera, visual, line, speaker, line_kind) VALUES (?, ?, ?, 5, ?, ?, ?, ?, ?, ?)'
    ).run(id, segmentId, no, '中景', '固定', visual, line, speaker, lineKind)
  }

  // 第 1 段：介绍旁白（画面人物不开口）
  addSegment('s1', 1)
  addShot('h1', 's1', 1, '便利店门口，雨棚下', '二〇二一年三月十三号，他在这家便利店借过两千一百块钱', '旁白', 'vo')
  // 第 2 段：主角心声（嘴不动）
  addSegment('s2', 2)
  addShot('h2', 's2', 1, '李明站在卷帘门前', '我不能再等了', '李明', 'inner')
  // 第 3 段：配角心声（嘴不动），但配角只有 5s 样本
  addSegment('s3', 3)
  addShot('h3', 's3', 1, '王婶低头擦柜台', '这孩子，终究还是回来了', '王婶', 'inner')

  const src = join(root, 'sample.wav')
  writeFileSync(src, 'x')
  const voice = createVoiceService({ getDb: (p) => projects.getDb(p) })
  voice.add({ projectPath: project.path, character: '旁白', sourcePath: src, durationSec: 10 })
  voice.add({ projectPath: project.path, character: '李明', sourcePath: src, durationSec: 10, isLead: true })
  voice.add({ projectPath: project.path, character: '王婶', sourcePath: src, durationSec: 5 })

  const characters = createCharacterService({ getDb: (p) => projects.getDb(p) })
  characters.upsert({ projectPath: project.path, name: '李明', importance: 'lead' })
  characters.upsert({ projectPath: project.path, name: '王婶', importance: 'support' })

  return { root, projects, project }
}

describe('台词三分类真机链路', () => {
  it('旁白 / 主角心声 / 配角心声的提示词标注与音色分配', () => {
    const { projects, project } = setup()
    const prompt = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    const rendered = prompt.render({ projectPath: project.path, styleId: 'minimax-h3' })
    const dialogueBlock = (no: number): string => {
      const text = rendered.segments.find((s) => s.no === no)?.text ?? ''
      const lines = text.split('\n')
      const start = lines.findIndex((l) => l.startsWith('- 本段台词'))
      return start >= 0 ? lines.slice(start, start + 2).join('\n') : ''
    }
    const seg1 = dialogueBlock(1)
    const seg2 = dialogueBlock(2)
    const seg3 = dialogueBlock(3)

    // 台词行（模板里的「本段台词」标题行不算，模板是通用的类型说明）
    const lineOf = (block: string, label: string): string =>
      block.split(/\r?\n/).find((l) => l.includes(label)) ?? ''
    // 旁白段：标画外、画面人物不开口，且不写口型幅度
    expect(seg1).toContain('（旁白 · 画外 · 画面人物不开口）')
    expect(lineOf(seg1, '两千一百块钱')).not.toContain('口型幅度')
    // 主角心声：标内心独白，本人不开口
    expect(seg2).toContain('（内心独白 · 画外 · 不说话不开口）')
    expect(lineOf(seg2, '我不能再等了')).not.toContain('口型幅度')
    // 配角心声：同样不开口
    expect(seg3).toContain('（内心独白 · 画外 · 不说话不开口）')
    expect(lineOf(seg3, '终究还是回来了')).not.toContain('口型幅度')

    const assign = createAudioAssignService({ getDb: (p) => projects.getDb(p) })
    const [a1, a2, a3] = assign.allocateAll({ projectPath: project.path })

    // 旁白段：走旁白音色
    expect(a1!.clips.map((c) => c.character)).toEqual(['旁白'])
    expect(a1!.totalSec).toBe(10)
    // 主角心声：用主角本人的 10s 音色
    expect(a2!.clips.map((c) => c.character)).toEqual(['李明'])
    expect(a2!.note).toContain('心声用本人')
    // 配角心声：没有本人 10s 样本 → 不分配，不借用主角/旁白
    expect(a3!.clips).toHaveLength(0)
    expect(a3!.note).toContain('不借用')
    expect(a3!.missing).toContain('王婶')

    // 打印真机结果，便于人工核对
    const report = [
      `第1段 旁白 → ${seg1.split('\n')[1]}`,
      `第2段 主角心声 → ${seg2.split('\n')[1]}`,
      `第3段 配角心声 → ${seg3.split('\n')[1]}`,
      `音色：段1 ${a1!.clips.map((c) => c.character).join('/') || '无'}｜段2 ${a2!.clips.map((c) => c.character).join('/') || '无'}｜段3 ${a3!.clips.map((c) => c.character).join('/') || '无'}（${a3!.note}）`
    ].join('\n')
    process.stdout.write(`${report}\n`)

    projects.close({ path: project.path })
  })
})
