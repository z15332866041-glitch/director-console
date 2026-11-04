import { describe, expect, it } from 'vitest'
import { describeError, failureReason } from './errors'

describe('describeError', () => {
  it('常见失败码都有人话原因和处理办法', () => {
    for (const code of ['OOM', 'RATE_LIMIT', 'NODE_INFO_MISMATCH', 'AUTH', 'TIMEOUT', 'PROVIDER_ERROR', 'INTERRUPTED']) {
      const e = describeError(code)
      expect(e.code).toBe(code)
      expect(e.label).not.toBe('未知错误')
      expect(e.hint.length).toBeGreaterThan(0)
    }
  })

  it('OOM 明确不会自动降级', () => {
    const e = describeError('oom')
    expect(e.code).toBe('OOM')
    expect(e.label).toContain('OOM')
    expect(e.hint).toContain('不会自动降级')
  })

  it('未知错误码保留原始码，不假装知道原因', () => {
    const e = describeError('SOMETHING_NEW', '平台原话')
    expect(e.code).toBe('SOMETHING_NEW')
    expect(e.label).toBe('SOMETHING_NEW')
    expect(e.hint).toBe('平台原话')
  })

  it('没有错误码时退回原始报错或通用提示', () => {
    expect(describeError(null, '原始报错').code).toBe('UNKNOWN')
    expect(describeError(null, '原始报错').hint).toBe('原始报错')
    expect(describeError('', null).hint.length).toBeGreaterThan(0)
  })
})

describe('failureReason', () => {
  it('优先展示平台原始报错', () => {
    expect(failureReason('OOM', 'torch.OutOfMemoryError: CUDA out of memory')).toContain('CUDA out of memory')
  })

  it('没有原始报错时用错误码对应的提示', () => {
    expect(failureReason('RATE_LIMIT', null)).toContain('并发')
  })
})
