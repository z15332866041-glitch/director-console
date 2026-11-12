import { describe, expect, it } from 'vitest'
import {
  episodeDirTag,
  generationSegmentDir,
  generationShotDir,
  generationShotVideoFile,
  generationVideoFile,
  legacySegmentDir,
  videoVersionFromName
} from './generationPaths'

describe('generationPaths（按集输出目录）', () => {
  it('集/段目录两位补零', () => {
    expect(episodeDirTag(1)).toBe('第01集')
    expect(episodeDirTag(12)).toBe('第12集')
    expect(episodeDirTag(123)).toBe('第123集')
  })

  it('视频落在 生成/第NN集/段NN/段NN-Vx.mp4', () => {
    expect(generationSegmentDir(1, 1)).toBe('生成/第01集/段01')
    expect(generationSegmentDir(2, 13)).toBe('生成/第02集/段13')
    expect(generationVideoFile(1, 1, 1)).toBe('生成/第01集/段01/段01-V1.mp4')
    expect(generationVideoFile(3, 2, 7)).toBe('生成/第03集/段02/段02-V7.mp4')
  })

  it('分镜镜头落在 生成/第NN集/分镜/段SS-镜X-Vn.mp4', () => {
    expect(generationShotDir(1)).toBe('生成/第01集/分镜')
    expect(generationShotVideoFile(1, 2, 2, 1)).toBe('生成/第01集/分镜/段02-镜2-V1.mp4')
    expect(generationShotVideoFile(12, 13, 4, 3)).toBe('生成/第12集/分镜/段13-镜4-V3.mp4')
  })

  it('旧扁平目录只作为只读兜底', () => {
    expect(legacySegmentDir(1)).toBe('生成/段01')
    expect(legacySegmentDir(12)).toBe('生成/段12')
    // 新旧路径一定不同：新写入不会覆盖旧项目里已有的文件
    expect(generationSegmentDir(1, 1)).not.toBe(legacySegmentDir(1))
  })

  it('从文件名解析版本号，非成片文件返回 null', () => {
    expect(videoVersionFromName('段01-V1.mp4')).toBe(1)
    expect(videoVersionFromName('段12-V30.webm')).toBe(30)
    expect(videoVersionFromName('段01-V2.MOV')).toBe(2)
    expect(videoVersionFromName('段01.mp4')).toBeNull()
    expect(videoVersionFromName('封面.png')).toBeNull()
  })
})
