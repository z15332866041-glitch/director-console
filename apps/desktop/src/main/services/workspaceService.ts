import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appError } from '@dc/contracts'
import { INITIAL_MEDIA_MANIFEST, PROJECT_DIRS } from './skeleton'

/**
 * 创建项目目录骨架：
 * - 按 PROJECT_DIRS 建目录（幂等）
 * - 写入「报告/媒体清单.json」占位（已存在则不动，避免覆盖用户数据）
 * 目录不可写时抛 PATH_NOT_WRITABLE，由上层提示用户换路径。
 */
export function ensureSkeleton(projectPath: string): void {
  try {
    for (const dir of PROJECT_DIRS) mkdirSync(join(projectPath, dir), { recursive: true })
    const manifest = join(projectPath, '报告', '媒体清单.json')
    if (!existsSync(manifest)) writeFileSync(manifest, INITIAL_MEDIA_MANIFEST, 'utf-8')
  } catch (e) {
    throw appError('local', 'PATH_NOT_WRITABLE', `创建项目骨架失败：${String(e)}`)
  }
}
