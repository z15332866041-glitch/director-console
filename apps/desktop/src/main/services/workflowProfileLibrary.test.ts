import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { MIGRATIONS } from '../db/schema'
import { createWorkflowProfileLibrary } from './workflowProfileLibrary'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = OFF')
  for (const m of MIGRATIONS) {
    if (typeof m.sql === 'string') db.exec(m.sql)
  }
  return db
}

const PROFILE = {
  name: 'h3-9img',
  provider: 'runninghub',
  workflowId: '2117137894283505665',
  sourceGraph: '{"2":{"class_type":"LoadImage"}}',
  neededSlots: '{"text":1,"image":9,"audio":3}',
  slotPolicy: 'derive',
  mapping: '[{"nodeId":"2","classType":"LoadImage","mediaType":"image"}]',
  capability: '{"maxImages":9,"maxAudioClips":3,"maxAudioSeconds":15}'
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'dc-wflib-'))
  const lib = createWorkflowProfileLibrary({ filePath: join(dir, 'workflow-profiles.json') })
  return { dir, lib }
}

describe('用户级默认工作流档案库', () => {
  it('导入一次后写进库，新建项目自动带上（不用再导一次）', () => {
    const { dir, lib } = setup()
    lib.save(PROFILE)
    expect(existsSync(join(dir, 'workflow-profiles.json'))).toBe(true)
    expect(lib.list().map((p) => p.workflowId)).toEqual([PROFILE.workflowId])

    const fresh = makeDb()
    expect(lib.seedProject(fresh)).toBe(1)
    const row = fresh.prepare('SELECT name, workflow_id, capability FROM workflow_profile').get() as {
      name: string
      workflow_id: string
      capability: string
    }
    expect(row.name).toBe('h3-9img')
    expect(row.workflow_id).toBe(PROFILE.workflowId)
    expect(row.capability).toContain('"maxImages":9')
    fresh.close()
  })

  it('项目里已有档案时不再播种，避免重复', () => {
    const { lib } = setup()
    lib.save(PROFILE)
    const db = makeDb()
    db.prepare(
      "INSERT INTO workflow_profile (id, name, provider, workflow_id, slot_policy) VALUES ('x', '自有档案', 'runninghub', 'w1', 'derive')"
    ).run()
    expect(lib.seedProject(db)).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM workflow_profile').get()).toMatchObject({ c: 1 })
    db.close()
  })

  it('打开有档案的项目时同步进库（第一个项目教会库），同一个 workflowId 不重复', () => {
    const { lib } = setup()
    const db = makeDb()
    db.prepare(
      `INSERT INTO workflow_profile (id, name, provider, workflow_id, source_graph, slot_policy, mapping, capability)
       VALUES ('p1', 'h3-9img', 'runninghub', ?, ?, 'derive', ?, ?)`
    ).run(PROFILE.workflowId, PROFILE.sourceGraph, PROFILE.mapping, PROFILE.capability)
    expect(lib.syncFromProject(db)).toBe(1)
    expect(lib.list()).toHaveLength(1)
    // 再同步一次：内容没变，不重复写入
    expect(lib.syncFromProject(db)).toBe(0)
    expect(lib.list()).toHaveLength(1)
    db.close()
  })

  it('同 workflowId 再次导入时覆盖库里那条，不堆重复', () => {
    const { lib } = setup()
    lib.save(PROFILE)
    lib.save({ ...PROFILE, name: 'h3-9img 改名' })
    expect(lib.list()).toHaveLength(1)
    expect(lib.list()[0]!.name).toBe('h3-9img 改名')
  })

  it('库文件损坏时按空库处理，不抛错', () => {
    const { dir, lib } = setup()
    writeFileSync(join(dir, 'workflow-profiles.json'), '{not json', 'utf-8')
    expect(lib.list()).toEqual([])
    expect(() => lib.save(PROFILE)).not.toThrow()
    expect(lib.list()).toHaveLength(1)
    expect(JSON.parse(readFileSync(join(dir, 'workflow-profiles.json'), 'utf-8'))).toBeTruthy()
  })
})
