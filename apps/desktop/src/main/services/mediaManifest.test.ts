import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ensureSkeleton } from './workspaceService'
import { refreshMediaManifest } from './mediaManifest'

describe('media manifest', () => {
  it('hashes media deterministically', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-media-'))
    ensureSkeleton(dir)
    writeFileSync(join(dir, '视频素材输出', '段01-V1.mp4'), 'abc', 'utf-8')
    writeFileSync(join(dir, '素材', '导入', 'a.png'), 'png', 'utf-8')
    const entries = refreshMediaManifest(dir, '2026-11-03T00:00:00.000Z')
    expect(entries).toHaveLength(2)
    expect(entries[0]?.file.startsWith('素材/') || entries[0]?.file.startsWith('视频素材输出/')).toBe(true)
    expect(entries.find((e) => e.kind === 'video')?.sha256).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    )
    expect(entries.find((e) => e.source === 'imported')?.file).toBe('素材/导入/a.png')
    const again = refreshMediaManifest(dir, '2026-11-03T00:00:00.000Z')
    expect(again).toEqual(entries)
  })
})
