import { describe, expect, it } from 'vitest'
import { homeGaps, missingVoiceNames, progressOf, recentTasks, summarizeTasks, taskStateLabel } from './homeDashboard'
import type { HomeTaskLike } from './homeDashboard'

describe('progressOf', () => {
  it('按通过段数算百分比', () => {
    expect(progressOf(15, 39)).toEqual({ pct: 38.5, text: '15 / 39 段', sub: '通过率 38.5%' })
    expect(progressOf(0, 39).pct).toBe(0)
    expect(progressOf(39, 39).pct).toBe(100)
  })

  it('空项目不出现 NaN', () => {
    expect(progressOf(0, 0)).toEqual({ pct: 0, text: '0 段', sub: '还没有分段' })
  })

  it('通过数大于总段数时按 100% 显示', () => {
    expect(progressOf(5, 3).pct).toBe(100)
  })
})

describe('recentTasks', () => {
  const tasks: HomeTaskLike[] = [
    { segmentNo: 1, version: 1, state: 'done' },
    { segmentNo: 2, version: 1, state: 'done' },
    { segmentNo: 3, version: 1, state: 'failed' },
    { segmentNo: 4, version: 1, state: 'running' },
    { segmentNo: 5, version: 1, state: 'queued' },
    { segmentNo: 6, version: 1, state: 'failed' }
  ]

  it('取最后 5 条并倒序（最新的在最上）', () => {
    expect(recentTasks(tasks).map((t) => t.segmentNo)).toEqual([6, 5, 4, 3, 2])
  })

  it('任务不足 5 条时全给，空列表不报错', () => {
    expect(recentTasks(tasks.slice(0, 2)).map((t) => t.segmentNo)).toEqual([2, 1])
    expect(recentTasks([])).toEqual([])
  })
})

describe('taskStateLabel', () => {
  it('状态中文与徽标色', () => {
    expect(taskStateLabel('done')).toEqual({ label: '成功', badge: 'b-ok' })
    expect(taskStateLabel('failed')).toEqual({ label: '失败', badge: 'b-bad' })
    expect(taskStateLabel('running')).toEqual({ label: '生成中', badge: 'b-run' })
    expect(taskStateLabel('queued')).toEqual({ label: '排队中', badge: 'b-run' })
    expect(taskStateLabel('weird')).toEqual({ label: 'weird', badge: 'b-idle' })
  })
})

describe('missingVoiceNames', () => {
  it('只算非 NPC 且没有 ≥10s 样本的角色', () => {
    expect(
      missingVoiceNames([
        { name: '李雷', importance: 'lead', samples: [{ durationSec: 10 }] },
        { name: '韩梅梅', importance: 'lead', samples: [{ durationSec: 5 }] },
        { name: '王芳', importance: 'support', samples: [] },
        { name: '路人甲', importance: 'npc', samples: [] }
      ])
    ).toEqual(['韩梅梅', '王芳'])
  })
})

describe('homeGaps', () => {
  it('四项缺口的文案与 ok 状态', () => {
    const gaps = homeGaps({
      missingKeys: ['agnes'],
      model: 'gpt-4o-mini',
      gapSegments: 7,
      missingVoices: ['韩梅梅', '王芳']
    })
    expect(gaps.map((g) => g.key)).toEqual(['keys', 'model', 'images', 'voices'])
    expect(gaps.map((g) => g.ok)).toEqual([false, true, false, false])
    expect(gaps[0]?.value).toBe('缺 1 个')
    expect(gaps[1]?.value).toBe('gpt-4o-mini')
    expect(gaps[2]?.value).toBe('7 段')
    expect(gaps[3]?.value).toBe('2 个角色')
    expect(gaps[0]?.href).toBe('#/settings')
  })

  it('全齐时 ok 全为 true', () => {
    const gaps = homeGaps({ missingKeys: [], model: 'm', gapSegments: 0, missingVoices: [] })
    expect(gaps.every((g) => g.ok)).toBe(true)
  })

  it('模型为空算缺口', () => {
    expect(homeGaps({ missingKeys: [], model: '  ', gapSegments: 0, missingVoices: [] })[1]?.ok).toBe(false)
  })
})

describe('summarizeTasks', () => {
  it('按状态汇总', () => {
    expect(
      summarizeTasks([
        { segmentNo: 1, version: 1, state: 'done' },
        { segmentNo: 2, version: 1, state: 'done' },
        { segmentNo: 3, version: 1, state: 'failed' },
        { segmentNo: 4, version: 1, state: 'queued' }
      ])
    ).toEqual({ total: 4, done: 2, failed: 1, running: 1 })
  })
})
