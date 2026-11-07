import { existsSync, mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { createMinimaxAudio } from '@dc/adapters'
import { createProjectService } from './projectService'
import { createCharacterService } from './characterService'
import { createVoiceService } from './voiceService'
import { createVoiceDesignService } from './voiceDesignService'

const KEY = process.env['DC_MINIMAX_KEY'] ?? ''
const FFPROBE = process.env['DC_FFPROBE'] ?? 'ffprobe'
const BASE = process.env['DC_MINIMAX_BASE'] ?? 'https://api.minimax.io/v1'

/**
 * 真实联调（opt-in，默认跳过）：
 *   DC_MINIMAX_KEY=... DC_MINIMAX_BASE=https://api.minimaxi.com/v1 \
 *   pnpm vitest run src/main/services/voiceDesignLive.test.ts --testTimeout=240000
 * 会真实调用一次 voice_design（只产生试听文本费），生成 1 个候选并用 ffprobe 量时长。
 */
describe.skipIf(!KEY)('live:minimax voice design', () => {
  it('generates one candidate for 保安', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dc-voice-live-'))
    const projects = createProjectService({ recentFile: join(root, 'recent.json') })
    const project = projects.create({ name: '夜巡', path: join(root, 'proj') }).project
    const characters = createCharacterService({ getDb: (p) => projects.getDb(p) })
    characters.upsert({
      projectPath: project.path,
      name: '保安',
      importance: 'npc',
      appearance: '中国人，东亚面孔，五十二岁男性，方脸，花白短发，深蓝保安制服，身材偏瘦'
    })
    const design = createVoiceDesignService({
      getDb: (p) => projects.getDb(p),
      voice: createVoiceService({ getDb: (p) => projects.getDb(p) }),
      getAudio: () => createMinimaxAudio({ apiKey: KEY, baseUrl: BASE }),
      minIntervalMs: 3000
    })
    const proposal = design.propose({ projectPath: project.path, characterId: '保安' })
    const candidates = await design.design({
      projectPath: project.path,
      characterId: '保安',
      prompt: proposal.prompt,
      previewText: proposal.previewText,
      count: 1
    })
    const candidate = candidates[0]!
    const abs = join(project.path, candidate.trialPath!)
    expect(existsSync(abs)).toBe(true)
    const bytes = statSync(abs).size
    const probe = spawnSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', abs], {
      encoding: 'utf-8'
    })
    let durationSec = Number.NaN
    try {
      durationSec = Number((JSON.parse(probe.stdout) as { format?: { duration?: string } }).format?.duration)
    } catch {
      /* 保留 NaN，下面会打印 ffprobe 错误 */
    }
    process.stderr.write(
      `LIVE_RESULT ${JSON.stringify({
        projectPath: project.path,
        file: abs,
        bytes,
        durationSec,
        voiceId: candidate.voiceId,
        candidateId: candidate.id,
        provider: 'minimax-intl',
        promptLen: Array.from(proposal.prompt).length,
        previewLen: Array.from(proposal.previewText).length,
        estimatedSec: proposal.estimatedSec,
        prompt: proposal.prompt,
        previewText: proposal.previewText,
        brief: proposal.brief,
        ffprobeStderr: probe.stderr?.slice(0, 200)
      })}\n`
    )
    expect(candidate.voiceId.length).toBeGreaterThan(0)
    expect(bytes).toBeGreaterThan(1000)
    expect(durationSec).toBeGreaterThan(8)
    expect(durationSec).toBeLessThanOrEqual(15)
  }, 240_000)
})
