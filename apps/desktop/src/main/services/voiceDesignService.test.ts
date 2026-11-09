import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createMinimaxAudio } from '@dc/adapters'
import type { MinimaxAudioClient } from '@dc/adapters'
import { createProjectService } from './projectService'
import { createCharacterService } from './characterService'
import { createVoiceService } from './voiceService'
import { createVoiceDesignService } from './voiceDesignService'

const NOW = Date.parse('2026-06-01T00:00:00Z')
const OLD = new Date(NOW - 31 * 24 * 60 * 60 * 1000).toISOString()

function fakeAudio(ids = ['ttv-voice-1', 'ttv-voice-2', 'ttv-voice-3']): MinimaxAudioClient {
  let i = 0
  return {
    designVoice: vi.fn(async () => ({
      voiceId: ids[i++] ?? `ttv-voice-${i}`,
      // ID3 头 → 落盘扩展名 mp3
      audio: Buffer.from(`ID3-fake-audio-${i}`)
    }))
  }
}

function setup(opts: { audio?: MinimaxAudioClient; now?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dc-voicedesign-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '夜巡', path: join(root, 'proj') }).project
  const db = projects.getDb(project.path)
  if (!db) throw new Error('no db')
  const characters = createCharacterService({ getDb: (p) => projects.getDb(p) })
  characters.upsert({
    projectPath: project.path,
    name: '保安',
    importance: 'npc',
    appearance: '中国人，东亚面孔，五十岁男性，圆脸，秃顶，蓝色制服'
  })
  const audio = opts.audio ?? fakeAudio()
  const voice = createVoiceService({ getDb: (p) => projects.getDb(p) })
  const design = createVoiceDesignService({
    getDb: (p) => projects.getDb(p),
    voice,
    getAudio: () => audio,
    minIntervalMs: 0,
    sleep: async () => {},
    now: () => opts.now ?? NOW
  })
  return { root, projects, project, db, characters, audio, voice, design }
}

describe('voiceDesignService propose', () => {
  it('builds a six-dimension prompt and a 46–56 char preview from the local template', () => {
    const { projects, project, characters, design } = setup()
    for (const [name, appearance] of [
      ['保安', '五十二岁男性，圆脸，秃顶，蓝色制服'],
      ['小明', '30 岁男性，方脸，短寸头'],
      ['王姐', '28 岁女性，长发，白大褂'],
      ['旁白', '']
    ] as const) {
      characters.upsert({ projectPath: project.path, name, appearance })
      const proposal = design.propose({ projectPath: project.path, characterId: name })
      const promptLen = Array.from(proposal.prompt).length
      const previewLen = Array.from(proposal.previewText).length
      expect(promptLen, `${name} prompt`).toBeGreaterThanOrEqual(80)
      expect(promptLen, `${name} prompt`).toBeLessThanOrEqual(120)
      expect(previewLen, `${name} preview`).toBeGreaterThanOrEqual(46)
      expect(previewLen, `${name} preview`).toBeLessThanOrEqual(56)
      expect(proposal.estimatedSec).toBeGreaterThan(8)
      expect(proposal.estimatedSec).toBeLessThan(14)
      expect(proposal.source).toBe('template')
      expect(proposal.brief.persona.length).toBeGreaterThan(0)
      expect(proposal.brief.pitch.length).toBeGreaterThan(0)
      expect(proposal.brief.timbre.length).toBeGreaterThan(0)
    }
    // 中文数字年龄也要能认出来（五十二岁 → 五十上下）
    expect(design.propose({ projectPath: project.path, characterId: '保安' }).brief.ageFeel).toBe('五十上下')
    // 同性别主角/配角至少在音高与语速两维拉开
    characters.upsert({ projectPath: project.path, name: '队长', importance: 'lead', appearance: '38 岁男性，刑警' })
    characters.upsert({ projectPath: project.path, name: '小警', importance: 'support', appearance: '26 岁男性，警员' })
    const lead = design.propose({ projectPath: project.path, characterId: '队长' })
    const support = design.propose({ projectPath: project.path, characterId: '小警' })
    expect(lead.brief.pitch).not.toBe(support.brief.pitch)
    expect(lead.brief.pace).not.toBe(support.brief.pace)
    projects.close({ path: project.path })
  })

  it('prefers the prompt/preview stored on the character card (manual edits)', () => {
    const { projects, project, db, design } = setup()
    db.prepare('UPDATE character SET voice_prompt = ?, voice_preview = ? WHERE name = ?').run(
      '手改的音色描述',
      '手改的试听文本',
      '保安'
    )
    const proposal = design.propose({ projectPath: project.path, characterId: '保安' })
    expect(proposal.prompt).toBe('手改的音色描述')
    expect(proposal.previewText).toBe('手改的试听文本')
    expect(proposal.source).toBe('stored')
    projects.close({ path: project.path })
  })
})

describe('voiceDesignService design', () => {
  it('designs candidates serially and stores audio + rows', async () => {
    const audio = fakeAudio()
    const { projects, project, db, design } = setup({ audio })
    const candidates = await design.design({
      projectPath: project.path,
      characterId: '保安',
      prompt: '五十岁男性，保安，中高音，沙哑颗粒，胸腔共鸣厚，咬字干脆，克制，语速中等，用于短句现场对白，不要播音腔。',
      previewText: '我叫保安，五十岁，西关人。在城南分局干了九年。你说，这日子到底图个啥？',
      count: 2
    })
    expect(candidates).toHaveLength(2)
    expect(audio.designVoice).toHaveBeenCalledTimes(2)
    for (const candidate of candidates) {
      expect(candidate.status).toBe('candidate')
      expect(candidate.voiceId).toMatch(/^ttv-voice-/)
      expect(candidate.trialPath).toBeTruthy()
      expect(candidate.trialPath!.endsWith('.mp3')).toBe(true)
      expect(existsSync(join(project.path, candidate.trialPath!))).toBe(true)
    }
    const rows = db.prepare('SELECT * FROM voice_design_candidate ORDER BY created_at').all() as Record<string, unknown>[]
    expect(rows).toHaveLength(2)
    expect(String(rows[0]!['prompt'])).toContain('五十岁男性')
    projects.close({ path: project.path })
  })

  it('sanitizes unsafe character names in the candidate filename', async () => {
    const { projects, project, characters, design } = setup()
    characters.upsert({ projectPath: project.path, name: '保安/门卫:*?', appearance: '50 岁男性' })
    const [candidate] = await design.design({
      projectPath: project.path,
      characterId: '保安/门卫:*?',
      prompt: '五十岁男性保安，中高音，沙哑颗粒，胸腔共鸣厚，咬字干脆，克制，语速中等，用于现场对白，不要播音腔。',
      previewText: '我叫门卫，五十岁，西关人。在城南分局干了九年。你说，这日子到底图个啥？',
      count: 1
    })
    const fileName = candidate!.trialPath!.split(/[/\\]/).pop()!
    expect(fileName).not.toMatch(/[:*?"<>|]/)
    expect(candidate!.trialPath).toContain('资产')
    const files = readdirSync(join(project.path, '资产', '音色', '候选'))
    expect(files).toHaveLength(1)
    expect(files[0]).not.toContain(':')
    projects.close({ path: project.path })
  })
})

describe('voiceDesignService adopt', () => {
  it('adopts once: voice.add called once, profile filled, siblings discarded, zero TTS', async () => {
    const audio = fakeAudio()
    const { projects, project, db, voice, design } = setup({ audio })
    const candidates = await design.design({
      projectPath: project.path,
      characterId: '保安',
      prompt: '五十岁男性，保安，中高音，沙哑颗粒，胸腔共鸣厚，咬字干脆，克制，语速中等，用于现场对白，不要播音腔。',
      previewText: '我叫保安，五十岁，西关人。在城南分局干了九年。你说，这日子到底图个啥？',
      count: 2
    })
    const addSpy = vi.spyOn(voice, 'add')
    const designBefore = vi.mocked(audio.designVoice).mock.calls.length

    const result = design.adopt({ projectPath: project.path, candidateId: candidates[0]!.id, durationSec: 10 })
    expect(addSpy).toHaveBeenCalledTimes(1)
    expect(addSpy.mock.calls[0]![0]).toMatchObject({ character: '保安', durationSec: 10 })
    // adopt 不触发任何音色请求（零 TTS / 零二次设计）
    expect(vi.mocked(audio.designVoice).mock.calls.length).toBe(designBefore)

    const samples = voice.list({ projectPath: project.path }).samples
    expect(samples).toHaveLength(1)
    expect(result.sampleId).toBe(samples[0]!.id)
    expect(result.voiceId).toBe(candidates[0]!.voiceId)

    const profile = db.prepare('SELECT * FROM voice_profile WHERE id = ?').get(result.sampleId) as Record<string, unknown>
    expect(profile['provider']).toBe('minimax')
    expect(profile['voice_id']).toBe(candidates[0]!.voiceId)
    expect(String(profile['design_prompt'])).toContain('五十岁男性')
    expect(String(profile['preview_text'])).toContain('我叫保安')

    const adopted = db.prepare('SELECT status, duration_s FROM voice_design_candidate WHERE id = ?').get(candidates[0]!.id) as {
      status: string
      duration_s: number
    }
    expect(adopted.status).toBe('adopted')
    expect(Number(adopted.duration_s)).toBe(10)
    const sibling = db.prepare('SELECT status FROM voice_design_candidate WHERE id = ?').get(candidates[1]!.id) as {
      status: string
    }
    expect(sibling.status).toBe('discarded')
    expect(existsSync(join(project.path, '资产', '音色'))).toBe(true)
    projects.close({ path: project.path })
  })

  it('never makes a network call on adopt (zero TTS)', async () => {
    const fetchSpy = vi.fn()
    const { projects, project, design } = setup({ audio: fakeAudio() })
    const [candidate] = await design.design({
      projectPath: project.path,
      characterId: '保安',
      prompt: '五十岁男性，保安，中高音，沙哑颗粒，胸腔共鸣厚，咬字干脆，克制，语速中等，用于现场对白，不要播音腔。',
      previewText: '我叫保安，五十岁，西关人。在城南分局干了九年。你说，这日子到底图个啥？',
      count: 1
    })
    // 换成一个真实适配器（假 fetch）：adopt 期间必须一次都不发请求
    const realAudio = createMinimaxAudio({
      apiKey: 'k',
      baseUrl: 'https://api.minimax.io/v1',
      fetchImpl: fetchSpy as unknown as typeof fetch
    })
    const adoptOnly = createVoiceDesignService({
      getDb: (p) => projects.getDb(p),
      voice: createVoiceService({ getDb: (p) => projects.getDb(p) }),
      getAudio: () => realAudio,
      minIntervalMs: 0,
      now: () => NOW
    })
    adoptOnly.adopt({ projectPath: project.path, candidateId: candidate!.id, durationSec: 10 })
    expect(fetchSpy).not.toHaveBeenCalled()
    projects.close({ path: project.path })
  })

  it('rejects durations outside (2, 15] and never calls voice.add', async () => {
    const { projects, project, voice, design } = setup()
    const [candidate] = await design.design({
      projectPath: project.path,
      characterId: '保安',
      prompt: '五十岁男性，保安，中高音，沙哑颗粒，胸腔共鸣厚，咬字干脆，克制，语速中等，用于现场对白，不要播音腔。',
      previewText: '我叫保安，五十岁，西关人。在城南分局干了九年。你说，这日子到底图个啥？',
      count: 1
    })
    const addSpy = vi.spyOn(voice, 'add')
    expect(() => design.adopt({ projectPath: project.path, candidateId: candidate!.id, durationSec: 2 })).toThrowError(/2–15/)
    expect(() => design.adopt({ projectPath: project.path, candidateId: candidate!.id, durationSec: 16 })).toThrowError(/2–15/)
    expect(addSpy).not.toHaveBeenCalled()
    projects.close({ path: project.path })
  })
})

describe('voiceDesignService prune / discard', () => {
  it('prunes only non-adopted candidates and keeps adopted audio', async () => {
    const { projects, project, db, design } = setup()
    const dir = join(project.path, '资产', '音色', '候选')
    mkdirSync(dir, { recursive: true })
    const mk = (name: string): string => {
      writeFileSync(join(dir, name), 'x')
      return join('资产', '音色', '候选', name)
    }
    const insert = (id: string, status: string, createdAt: string, file: string): void => {
      db.prepare(
        'INSERT INTO voice_design_candidate (id, project_id, character_id, prompt, preview_text, voice_id, trial_path, duration_s, status, activated_at, created_at) VALUES (?, (SELECT id FROM project LIMIT 1), ?, ?, ?, ?, ?, NULL, ?, NULL, ?)'
      ).run(id, '保安', 'p', 't', 'v', file, status, createdAt)
    }
    const adoptedFile = mk('adopted.mp3')
    const oldFile = mk('old.mp3')
    const freshFile = mk('fresh.mp3')
    insert('adopted', 'adopted', OLD, adoptedFile)
    insert('old-candidate', 'candidate', OLD, oldFile)
    insert('fresh-candidate', 'candidate', new Date(NOW).toISOString(), freshFile)

    expect(design.prune({ projectPath: project.path }).removed).toBe(1)
    const left = db.prepare('SELECT id FROM voice_design_candidate').all() as { id: string }[]
    expect(left.map((r) => r.id).sort()).toEqual(['adopted', 'fresh-candidate'])
    expect(existsSync(join(project.path, adoptedFile))).toBe(true)
    expect(existsSync(join(project.path, freshFile))).toBe(true)
    expect(existsSync(join(project.path, oldFile))).toBe(false)
    projects.close({ path: project.path })
  })

  it('discards a candidate and refuses to discard an adopted one', async () => {
    const { projects, project, db, design } = setup()
    const candidates = await design.design({
      projectPath: project.path,
      characterId: '保安',
      prompt: '五十岁男性，保安，中高音，沙哑颗粒，胸腔共鸣厚，咬字干脆，克制，语速中等，用于现场对白，不要播音腔。',
      previewText: '我叫保安，五十岁，西关人。在城南分局干了九年。你说，这日子到底图个啥？',
      count: 2
    })
    expect(design.discard({ projectPath: project.path, candidateId: candidates[0]!.id }).discarded).toBe(true)
    const row = db.prepare('SELECT status FROM voice_design_candidate WHERE id = ?').get(candidates[0]!.id) as { status: string }
    expect(row.status).toBe('discarded')
    design.adopt({ projectPath: project.path, candidateId: candidates[1]!.id, durationSec: 10 })
    expect(() => design.discard({ projectPath: project.path, candidateId: candidates[1]!.id })).toThrowError(/已采用/)
    projects.close({ path: project.path })
  })
})
