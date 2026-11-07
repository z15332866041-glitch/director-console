import { afterEach, describe, expect, it } from 'vitest'
import type { Episode } from '@dc/contracts'
import {
  episodeNoLabel,
  episodeStorageKey,
  episodeSwitchLabel,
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
