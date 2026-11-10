import { describe, expect, it } from 'vitest'
import {
  batchEntryDisabled,
  canReviewSegment,
  forcedRenderScope,
  renderScopeAllowed,
  shouldAutoReview
} from './selfLearnWall'

describe('selfLearnWall', () => {
  it('开启时批量入口一律禁用，关闭时恢复', () => {
    expect(batchEntryDisabled(true)).toBe(true)
    expect(batchEntryDisabled(false)).toBe(false)
  })

  it('开启时生成范围锁指定段', () => {
    expect(forcedRenderScope(true, 'all')).toBe('segment')
    expect(forcedRenderScope(true, 'page')).toBe('segment')
    expect(forcedRenderScope(false, 'all')).toBe('all')
    expect(renderScopeAllowed(true, 'segment')).toBe(true)
    expect(renderScopeAllowed(true, 'page')).toBe(false)
    expect(renderScopeAllowed(true, 'all')).toBe(false)
    expect(renderScopeAllowed(false, 'all')).toBe(true)
  })

  it('只有单段任务成功完成才自动复盘', () => {
    expect(shouldAutoReview({ enabled: true, queuedCount: 1, processed: 1 })).toBe(true)
    expect(shouldAutoReview({ enabled: false, queuedCount: 1, processed: 1 })).toBe(false)
    expect(shouldAutoReview({ enabled: true, queuedCount: 2, processed: 2 })).toBe(false)
    expect(shouldAutoReview({ enabled: true, queuedCount: 1, processed: 0 })).toBe(false)
  })

  it('缺成片或缺提示词时不做复盘', () => {
    expect(canReviewSegment({ enabled: true, file: 'a.mp4', prompt: '提示词' })).toBe(true)
    expect(canReviewSegment({ enabled: true, file: null, prompt: '提示词' })).toBe(false)
    expect(canReviewSegment({ enabled: true, file: 'a.mp4', prompt: '  ' })).toBe(false)
    expect(canReviewSegment({ enabled: false, file: 'a.mp4', prompt: '提示词' })).toBe(false)
  })
})
