import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createRunningHubClient } from './client'

const base = { apiKey: 'k', baseUrl: 'https://mock.local' }
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

describe('runninghub client', () => {
  it('uploads a file and returns fileName', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-rh-'))
    const f = join(dir, 'a.png')
    writeFileSync(f, Buffer.from([1]))
    let formHasFile = false
    const c = createRunningHubClient({
      ...base,
      fetchImpl: (async (_u: string, init?: RequestInit) => {
        formHasFile = init?.body instanceof FormData
        return json({ code: 0, data: { fileName: 'api/abc.png' } })
      }) as unknown as typeof fetch
    })
    const r = await c.upload(f)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.data).toBe('api/abc.png')
    expect(formHasFile).toBe(true)
  })

  it('creates a task with nodeInfoList', async () => {
    let sent: Record<string, unknown> = {}
    const c = createRunningHubClient({
      ...base,
      fetchImpl: (async (_u: string, init?: RequestInit) => {
        sent = JSON.parse(String(init?.body))
        return json({ taskId: 't1' })
      }) as unknown as typeof fetch
    })
    const r = await c.createTask({
      workflowId: 'w',
      nodeInfoList: [{ nodeId: '3', fieldName: 'text', fieldValue: 'hi' }]
    })
    expect(r.ok).toBe(true)
    expect((sent['nodeInfoList'] as unknown[]).length).toBe(1)
  })

  it('maps api error codes', async () => {
    const c = createRunningHubClient({
      ...base,
      fetchImpl: (async () => json({ code: 40001, msg: 'bad workflow' })) as unknown as typeof fetch
    })
    const r = await c.createTask({ workflowId: 'w', nodeInfoList: [] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.message).toContain('bad workflow')
  })

  it('maps missing workflow to NODE_INFO_MISMATCH', async () => {
    const c = createRunningHubClient({
      ...base,
      fetchImpl: (async () => json({ taskId: '', errorCode: '380', errorMessage: 'workflow not exists' })) as unknown as typeof fetch
    })
    const r = await c.createTask({ workflowId: 'nope', nodeInfoList: [] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.code).toBe('NODE_INFO_MISMATCH')
  })

  it('maps queue limit to RATE_LIMIT', async () => {
    const c = createRunningHubClient({
      ...base,
      fetchImpl: (async () => json({ taskId: '', errorCode: '421', errorMessage: 'API 并发数已达上线' })) as unknown as typeof fetch
    })
    const r = await c.createTask({ workflowId: 'w', nodeInfoList: [] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.code).toBe('RATE_LIMIT')
  })

  it('maps failed OOM to error marker', async () => {
    let n = 0
    const c = createRunningHubClient({
      ...base,
      fetchImpl: (async () => {
        n++
        if (n === 1) return json({ code: 0, data: 'FAILED' })
        return json({ code: 805, msg: 'APIKEY_TASK_STATUS_ERROR', data: { failedReason: { exception_type: 'torch.OutOfMemoryError', exception_message: '显存不足' } } })
      }) as unknown as typeof fetch
    })
    const r = await c.waitFor('t', { intervalMs: 1, timeoutMs: 1000 })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.code).toBe('OOM')
  })

  it('失败时保留上游原始码/消息，不再退化成「任务失败」', async () => {
    let n = 0
    const rawEvents: unknown[] = []
    const c = createRunningHubClient({
      ...base,
      onRaw: (e) => rawEvents.push(e),
      fetchImpl: (async () => {
        n++
        if (n === 1) return json({ code: 0, data: 'FAILED' })
        // 平台把真实原因放在顶层 code/msg，而 data 里没有 failedReason（旧实现会吞掉）
        return json({ code: 812, msg: '节点执行失败：LoadAudio 文件缺失', data: null })
      }) as unknown as typeof fetch
    })
    const r = await c.waitFor('task-xyz', { intervalMs: 1, timeoutMs: 1000 })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error.code).toBe('PROVIDER_ERROR')
      expect(r.error.message).toContain('LoadAudio')
      expect(r.error.cause).toContain('task-xyz')
      expect(r.error.cause).toContain('812')
    }
    expect(rawEvents.length).toBeGreaterThanOrEqual(2)
  })

  it('createTask 失败时把原始响应放进 cause', async () => {
    const c = createRunningHubClient({
      ...base,
      fetchImpl: (async () => json({ taskId: '', status: 'FAILED', errorCode: '900', errorMessage: '工作流校验未通过', failedReason: { exception_message: 'node 33 length invalid' } })) as unknown as typeof fetch
    })
    const r = await c.createTask({ workflowId: 'w', nodeInfoList: [] })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error.message).toContain('900')
      expect(r.error.cause).toContain('node 33 length invalid')
    }
  })

  it('polls until success and reads outputs', async () => {
    let n = 0
    const c = createRunningHubClient({
      ...base,
      fetchImpl: (async (u: string) => {
        if (String(u).includes('/task/openapi/status')) {
          n++
          return json({ code: 0, data: n < 2 ? 'RUNNING' : 'SUCCESS' })
        }
        if (String(u).includes('/task/openapi/outputs')) {
          return json({ code: 0, data: [{ fileUrl: 'x.mp4', fileType: 'mp4', consumeCoins: 104 }] })
        }
        return json({ code: 0 })
      }) as unknown as typeof fetch
    })
    const r = await c.waitFor('t', { intervalMs: 1, timeoutMs: 1000 })
    if (!r.ok) console.error('OOM_TEST_RESULT', JSON.stringify(r))
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.data.fileUrl).toBe('x.mp4')
      expect(r.data.costCoins).toBe(104)
    }
  })

  it('uses the configured baseUrl and custom headers', async () => {
    const urls: string[] = []
    let extra = ''
    const c = createRunningHubClient({
      apiKey: 'k',
      baseUrl: 'https://mock.local',
      headers: { 'x-extra': 'yes' },
      fetchImpl: (async (u: string, init?: RequestInit) => {
        urls.push(String(u))
        extra = new Headers(init?.headers).get('x-extra') ?? ''
        return json({ code: 0, data: 'SUCCESS' })
      }) as unknown as typeof fetch
    })
    const r = await c.queryTask('t')
    expect(r.ok).toBe(true)
    expect(urls[0]).toBe('https://mock.local/task/openapi/status')
    expect(urls[1]).toBe('https://mock.local/task/openapi/outputs')
    expect(extra).toBe('yes')
  })
})
