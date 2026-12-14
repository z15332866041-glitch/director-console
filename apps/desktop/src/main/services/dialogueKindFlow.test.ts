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
      return text
    }
    const seg1 = dialogueBlock(1)
    const seg2 = dialogueBlock(2)
    const seg3 = dialogueBlock(3)

    // 终极版音画解耦 + V2 英文骨架：旁白与心声全部纯画面出片（不写 <d> 也不传 <Audio>），文案单独提取到 ttsLines 供后期 TTS
    expect(seg1).not.toContain('<d>')
    expect(seg1).not.toContain('<Audio')
    expect(seg1).toContain('Ambient sound only.')
    expect(seg1).toContain('No one speaks.')
    expect(seg2).not.toContain('<d>')
    expect(seg2).not.toContain('<Audio')
    expect(seg3).not.toContain('<d>')
    expect(seg3).not.toContain('<Audio')

    const list = prompt.list({ projectPath: project.path })
    expect(list.find((s) => s.no === 1)?.ttsLines?.[0]?.text).toContain('两千一百块钱')
    expect(list.find((s) => s.no === 2)?.ttsLines?.[0]?.text).toBe('我不能再等了')
    expect(list.find((s) => s.no === 3)?.ttsLines?.[0]?.text).toBe('这孩子，终究还是回来了')

    const assign = createAudioAssignService({ getDb: (p) => projects.getDb(p) })
    const [a1, a2, a3] = assign.allocateAll({ projectPath: project.path })

    // 三段都是旁白或心声：全部纯画面出片，不向视频模型分配参考音频
    expect(a1!.clips).toHaveLength(0)
    expect(a1!.note).toContain('TTS')
    expect(a2!.clips).toHaveLength(0)
    expect(a2!.note).toContain('TTS')
    expect(a3!.clips).toHaveLength(0)
    expect(a3!.note).toContain('TTS')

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
