import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ensureSkeleton } from './workspaceService'

describe('workspace', () => {
  it('creates skeleton idempotently', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-ws-'))
    ensureSkeleton(dir)
    ensureSkeleton(dir)
    expect(existsSync(join(dir, '剧本'))).toBe(true)
    expect(existsSync(join(dir, '视频素材输出', '_历史版本'))).toBe(true)
    expect(existsSync(join(dir, '.director', 'logs'))).toBe(true)
    expect(existsSync(join(dir, '报告', '媒体清单.json'))).toBe(true)
  })

  it('creates no version-control artifacts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-ws-'))
    ensureSkeleton(dir)
    expect(existsSync(join(dir, '.git'))).toBe(false)
    expect(existsSync(join(dir, '.gitignore'))).toBe(false)
  })

  it('does not overwrite user files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-ws-'))
    ensureSkeleton(dir)
    writeFileSync(join(dir, '报告', '媒体清单.json'), '[{"user":true}]', 'utf-8')
    ensureSkeleton(dir)
    expect(readFileSync(join(dir, '报告', '媒体清单.json'), 'utf-8')).toBe('[{"user":true}]')
  })

  it('reports PATH_NOT_WRITABLE when the directory cannot be created', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-ws-'))
    // 用一个普通文件当「父目录」：建子目录必然失败
    const blocker = join(dir, 'blocked')
    writeFileSync(blocker, 'x', 'utf-8')
    let code: string | undefined
    try {
      ensureSkeleton(join(blocker, 'proj'))
    } catch (e) {
      code = (e as { code?: string }).code
    }
    expect(code).toBe('PATH_NOT_WRITABLE')
  })
})
