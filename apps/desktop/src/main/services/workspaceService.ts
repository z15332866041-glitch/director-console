import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appError } from '@dc/contracts'
import { INITIAL_MEDIA_MANIFEST, PROJECT_DIRS, PROJECT_GITIGNORE } from './skeleton'

export function ensureSkeleton(projectPath: string): void {
  try {
    for (const dir of PROJECT_DIRS) mkdirSync(join(projectPath, dir), { recursive: true })
    const ignore = join(projectPath, '.gitignore')
    if (!existsSync(ignore)) writeFileSync(ignore, PROJECT_GITIGNORE, 'utf-8')
    const manifest = join(projectPath, '报告', '媒体清单.json')
    if (!existsSync(manifest)) writeFileSync(manifest, INITIAL_MEDIA_MANIFEST, 'utf-8')
  } catch (e) {
    throw appError('local', 'PATH_NOT_WRITABLE', `创建项目骨架失败：${String(e)}`)
  }
}

export function isGitAvailable(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function git(projectPath: string, args: string[]): string {
  try {
    return execFileSync('git', args, { cwd: projectPath, encoding: 'utf-8' })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    throw appError('local', 'GIT_UNAVAILABLE', `git ${args.join(' ')} 失败：${msg}`)
  }
}

export const GIT_MARKER = '.git'

export function initRepo(projectPath: string): void {
  if (existsSync(join(projectPath, GIT_MARKER))) return
  git(projectPath, ['init', '-b', 'main'])
  git(projectPath, ['config', 'user.name', 'Director Console'])
  git(projectPath, ['config', 'user.email', 'agent@local'])
}

export function commitAll(projectPath: string, message: string): void {
  git(projectPath, ['add', '-A'])
  const status = git(projectPath, ['status', '--porcelain'])
  if (!status.trim()) return
  git(projectPath, ['commit', '-m', message])
}

export function tag(projectPath: string, name: string): void {
  git(projectPath, ['tag', '-f', name])
}

export function hasCommits(projectPath: string): boolean {
  try {
    execFileSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: projectPath, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

export function commitMessage(phase: string, action: string, summary: string): string {
  return `[${phase}] ${action}: ${summary}`
}
