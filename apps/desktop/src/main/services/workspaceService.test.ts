import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ensureSkeleton } from './workspaceService'
import { PROJECT_GITIGNORE } from './skeleton'
import { commitAll, hasCommits, initRepo, isGitAvailable } from './workspaceService'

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

  it('writes ignore rules for media', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-ws-'))
    ensureSkeleton(dir)
    const ignore = readFileSync(join(dir, '.gitignore'), 'utf-8')
    expect(ignore).toContain('视频素材输出/')
    expect(ignore).toContain('素材/')
  })

  it('does not overwrite user files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-ws-'))
    ensureSkeleton(dir)
    writeFileSync(join(dir, '报告', '媒体清单.json'), '[{"user":true}]', 'utf-8')
    ensureSkeleton(dir)
    expect(readFileSync(join(dir, '报告', '媒体清单.json'), 'utf-8')).toBe('[{"user":true}]')
  })

  it.runIf(isGitAvailable())('init and commit', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-ws-'))
    ensureSkeleton(dir)
    initRepo(dir)
    writeFileSync(join(dir, '提示词', 'a.txt'), 'x', 'utf-8')
    commitAll(dir, '[①项目] 初始化: 骨架')
    expect(hasCommits(dir)).toBe(true)
    const log = execFileSync('git', ['log', '--oneline'], { cwd: dir, encoding: 'utf-8' })
    expect(log).toContain('[①项目] 初始化: 骨架')
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf-8' })
    expect(status.trim()).toBe('')
    expect(PROJECT_GITIGNORE).toContain('.director/app.db*')
  })
})
