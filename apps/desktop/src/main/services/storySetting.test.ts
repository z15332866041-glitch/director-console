import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import {
  STORY_SETTING_KEY,
  buildStorySettingPrompt,
  createStorySettingService,
  ethnicityConstraint,
  formatStorySetting,
  readStoredStorySetting,
  readStorySetting,
  resolveStorySetting
} from './storySetting'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-story-setting-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '小城故事', path: join(root, 'proj') }).project
  const getDb = (p: string): ReturnType<typeof projects.getDb> => projects.getDb(p)
  return { root, projects, project, getDb }
}

describe('storySetting', () => {
  it('defaults old projects without a setting to contemporary China', () => {
    const { projects, project, getDb } = setup()
    const svc = createStorySettingService({ getDb })
    expect(svc.get({ projectPath: project.path })).toMatchObject({ era: '当代', country: '中国' })
    const db = getDb(project.path)
    expect(db).not.toBeNull()
    expect(readStoredStorySetting(db!)).toEqual({})
    expect(readStorySetting(db!)).toMatchObject({ era: '当代', country: '中国' })
    expect(formatStorySetting(undefined)).toBe('当代 · 中国')
    projects.close({ path: project.path })
  })

  it('persists and reads a project-level setting, including region and note', () => {
    const { projects, project, getDb } = setup()
    const svc = createStorySettingService({ getDb })
    const saved = svc.set({
      projectPath: project.path,
      setting: { era: '1990年代', country: '中国', region: '北方小城', note: '市井现实' }
    })
    expect(saved).toEqual({ era: '1990年代', country: '中国', region: '北方小城', note: '市井现实' })
    expect(formatStorySetting(saved)).toBe('1990年代 · 中国 · 北方小城')
    expect(svc.get({ projectPath: project.path })).toEqual(saved)

    const db = getDb(project.path)!
    const row = db.prepare('SELECT value FROM setting WHERE key = ?').get(STORY_SETTING_KEY) as { value: string }
    expect(JSON.parse(row.value)).toMatchObject({ era: '1990年代', country: '中国', region: '北方小城' })

    // 更新后立即生效（后续生图会重新读 setting 表）
    svc.set({ projectPath: project.path, setting: { era: '当代', country: '中国', region: '南方县城' } })
    expect(svc.get({ projectPath: project.path })).toMatchObject({ era: '当代', region: '南方县城' })
    projects.close({ path: project.path })
  })

  it('falls back safely when the stored JSON is malformed or empty', () => {
    const { projects, project, getDb } = setup()
    const db = getDb(project.path)!
    db.prepare('INSERT INTO setting (key, value) VALUES (?, ?)').run(STORY_SETTING_KEY, '{bad json')
    expect(readStoredStorySetting(db)).toEqual({})
    expect(readStorySetting(db)).toMatchObject({ era: '当代', country: '中国' })

    db.prepare('UPDATE setting SET value = ? WHERE key = ?').run('{"era":"  ","country":""}', STORY_SETTING_KEY)
    expect(readStorySetting(db)).toMatchObject({ era: '当代', country: '中国' })
    projects.close({ path: project.path })
  })

  it('builds an ethnicity constraint and a prompt starting with the setting', () => {
    expect(resolveStorySetting({ country: '中国' })).toMatchObject({ era: '当代', country: '中国' })
    expect(ethnicityConstraint({ country: '中国' })).toBe('中国人，东亚面孔')
    const prompt = buildStorySettingPrompt({ era: '1990年代', country: '中国', region: '北方小城', note: '市井现实' })
    expect(prompt.startsWith('故事设定：1990年代 · 中国 · 北方小城。')).toBe(true)
    expect(prompt).toContain('中国人，东亚面孔')
    expect(prompt).toContain('市井现实')
    expect(prompt).toContain('严格保持该族裔')
  })
})
