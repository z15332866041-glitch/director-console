import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createAsrService } from './asrService'

describe('asrService', () => {
  it('parses script json output', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-asr-'))
    const media = join(dir, 'a.wav')
    writeFileSync(media, 'x')
    process.env['DC_ASR_PYTHON'] = 'python'
    process.env['DC_ASR_MODEL'] = dir
    const svc = createAsrService({
      scriptPath: 'x',
      run: async () => ({ code: 0, stdout: 'log line\n{"ok":true,"text":"你好"}', stderr: '' })
    })
    const r = await svc.transcribe({ mediaPath: media })
    expect(r.text).toBe('你好')
    const r2 = await svc.transcribe({ mediaPath: media })
    expect(r2.text).not.toContain('<|')
    expect(r2.text).toBe('你好')
  })

  it('rejects missing file', async () => {
    const svc = createAsrService({ scriptPath: 'x', run: async () => ({ code: 0, stdout: '', stderr: '' }) })
    await expect(svc.transcribe({ mediaPath: 'nope.wav' })).rejects.toThrowError(/找不到媒体/)
  })
})
