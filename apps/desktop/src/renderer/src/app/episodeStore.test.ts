import { afterEach, describe, expect, it } from 'vitest'
import type { Episode } from '@dc/contracts'
import {
  episodeNoLabel,
  episodeStorageKey,
  episodeSwitchLabel,
  importRowConflicts,
  mergeImportRows,
  moveEpisodeIds,
  nextEpisodeNo,
  patchImportRowTitle,
  pickEpisodeId,
  readRememberedEpisodeId,
  rememberEpisodeId,
  removeImportRow,
  shouldRememberEpisode,
  toEpisodeImportPayload
} from './episodeStore'

function episode(no: number, id = `e${no}`): Episode {
  return {
    id,
    projectId: 'p1',
    no,
    title: `第 ${no} 集`,
    status: 'pending',
    sourcePath: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  }
}

class MemoryStorage {
  private map = new Map<string, string>()
  getItem(key: string): string | null {
    return this.map.get(key) ?? null
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value)
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
  clear(): void {
    this.map.clear()
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null
  }
  get length(): number {
    return this.map.size
  }
}

function installStorage(): MemoryStorage {
  const storage = new MemoryStorage()
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true })
  return storage
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'localStorage')
})

describe('episodeStore', () => {
  it('scopes remembered episode by project path', () => {
    installStorage()
    expect(episodeStorageKey('D:/剧/A')).toBe('dc-episode:D:/剧/A')
    rememberEpisodeId('D:/剧/A', 'e2')
    rememberEpisodeId('D:/剧/B', 'e3')
    expect(readRememberedEpisodeId('D:/剧/A')).toBe('e2')
    expect(readRememberedEpisodeId('D:/剧/B')).toBe('e3')
    expect(readRememberedEpisodeId('D:/剧/C')).toBeNull()
  })

  it('restores the remembered episode and falls back to episode 1', () => {
    const list = [episode(1), episode(2), episode(3)]
    expect(pickEpisodeId(list, 'e2')).toBe('e2')
    // 记的集被删了 → 第 1 集
    expect(pickEpisodeId(list, 'gone')).toBe('e1')
    // 未排序输入也按集号取最小
    expect(pickEpisodeId([episode(3), episode(1), episode(2)], null)).toBe('e1')
    expect(pickEpisodeId([], 'e1')).toBeNull()
  })

  it('formats the switcher label with two-digit episode number', () => {
    expect(episodeNoLabel(3)).toBe('03')
    expect(episodeNoLabel(60)).toBe('60')
    expect(episodeSwitchLabel(episode(3), 60)).toBe('第 03 集 / 共 60 集')
    expect(episodeSwitchLabel(null, 60)).toBe('')
  })

  it('moves an episode up/down and refuses to leave the list', () => {
    const ids = ['a', 'b', 'c']
    expect(moveEpisodeIds(ids, 1, -1)).toEqual(['b', 'a', 'c'])
    expect(moveEpisodeIds(ids, 1, 1)).toEqual(['a', 'c', 'b'])
    expect(moveEpisodeIds(ids, 0, -1)).toBeNull()
    expect(moveEpisodeIds(ids, 2, 1)).toBeNull()
    expect(moveEpisodeIds(ids, 9, 1)).toBeNull()
  })

  it('starts a new episode after the current max number', () => {
    expect(nextEpisodeNo([])).toBe(1)
    expect(nextEpisodeNo([episode(1), episode(7), episode(3)])).toBe(8)
  })

  it('remembers an episode only when the list already belongs to the current project', () => {
    const list = [episode(1), episode(2)]
    expect(
      shouldRememberEpisode({
        projectPath: 'A',
        episodesPath: 'A',
        currentEpisodeId: 'e2',
        episodes: list
      })
    ).toBe(true)
    // 切项目的那一次渲染：集列表还是上一个项目的 → 不能写，否则覆盖新项目记忆
    expect(
      shouldRememberEpisode({
        projectPath: 'B',
        episodesPath: 'A',
        currentEpisodeId: 'e2',
        episodes: list
      })
    ).toBe(false)
    // 当前集不在列表里（已被删）→ 不写
    expect(
      shouldRememberEpisode({
        projectPath: 'A',
        episodesPath: 'A',
        currentEpisodeId: 'gone',
        episodes: list
      })
    ).toBe(false)
    expect(
      shouldRememberEpisode({ projectPath: '', episodesPath: '', currentEpisodeId: 'e1', episodes: list })
    ).toBe(false)
  })

  it('normalizes import rows before confirm', () => {
    const rows = [
      { no: 1, title: ' 开端 ', chars: 10, text: '正文一' },
      { no: 2, title: '   ', chars: 4, text: '正文二' },
      { no: 3, title: '空集', chars: 0, text: '   ' }
    ]
    expect(toEpisodeImportPayload(rows)).toEqual([
      { no: 1, title: '开端', text: '正文一' },
      { no: 2, title: '第 2 集', text: '正文二' }
    ])
    // 原数组不被改动
    expect(rows[0]?.title).toBe(' 开端 ')
  })

  it('edits and removes import preview rows by episode number', () => {
    const rows = [
      { no: 1, title: '一', chars: 3, text: 'a' },
      { no: 2, title: '二', chars: 3, text: 'b' }
    ]
    expect(patchImportRowTitle(rows, 2, '新的第二集')[1]?.title).toBe('新的第二集')
    expect(removeImportRow(rows, 1).map((r) => r.no)).toEqual([2])
  })
})

describe('episodeStore 合并导入预览', () => {
  const rows = [
    { no: 1, title: '开端', chars: 6, text: '正文一' },
    { no: 2, title: '对峙', chars: 6, text: '正文二' },
    { no: 3, title: '结局', chars: 6, text: '正文三' }
  ]

  it('合并 2 集：集号取第一个，正文按顺序用空行拼接，字数重算', () => {
    const merged = mergeImportRows(rows, [1, 2])
    expect(merged).toHaveLength(2)
    expect(merged.map((r) => r.no)).toEqual([1, 3])
    expect(merged[0]?.title).toBe('开端')
    expect(merged[0]?.text).toBe('正文一\n\n正文二')
    expect(merged[0]?.chars).toBe('正文一\n\n正文二'.length)
    // 未选中的集原样保留，原数组不被改动
    expect(merged[1]).toEqual(rows[2])
    expect(rows).toHaveLength(3)
  })

  it('合并非相邻集时保留中间未选中的集', () => {
    const merged = mergeImportRows(rows, [1, 3])
    expect(merged.map((r) => r.no)).toEqual([1, 2])
    expect(merged[0]?.text).toBe('正文一\n\n正文三')
    expect(merged[1]?.title).toBe('对峙')
  })

  it('选中顺序不影响结果：始终按预览顺序拼接', () => {
    const merged = mergeImportRows(rows, [2, 1])
    expect(merged[0]?.no).toBe(1)
    expect(merged[0]?.text).toBe('正文一\n\n正文二')
  })

  it('少于 2 集不合并（按钮禁用时的兜底）', () => {
    expect(mergeImportRows(rows, [1])).toBe(rows)
    expect(mergeImportRows(rows, [])).toBe(rows)
    expect(mergeImportRows(rows, [1, 9])).toBe(rows)
  })

  it('合并后重复集号能被检出（确认前拦截）', () => {
    expect(importRowConflicts(rows)).toEqual([])
    const bad = [rows[0]!, { ...rows[1]!, no: 1 }]
    expect(importRowConflicts(bad)).toEqual([1])
  })

  it('合并后的正文超长不截断', () => {
    const longText = '长'.repeat(120000)
    const merged = mergeImportRows(
      [
        { no: 1, title: '一', chars: longText.length, text: longText },
        { no: 2, title: '二', chars: longText.length, text: longText }
      ],
      [1, 2]
    )
    expect(merged[0]?.text.length).toBe(longText.length * 2 + 2)
    expect(merged[0]?.chars).toBe(merged[0]?.text.length)
  })
})
