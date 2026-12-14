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
    const c = createRunningHubClient({
      ...base,
      fetchImpl: (async () =>
        json({
          taskId: 't',
          status: 'FAILED',
          errorCode: '805',
          errorMessage: 'APIKEY_TASK_STATUS_ERROR',
          failedReason: { exception_type: 'torch.OutOfMemoryError', exception_message: '显存不足' }
        })) as unknown as typeof fetch
    })
    const r = await c.waitFor('t', { intervalMs: 1, timeoutMs: 1000 })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.code).toBe('OOM')
  })

  it('失败时保留上游原始码/消息，不再退化成「任务失败」', async () => {
    const rawEvents: unknown[] = []
    const c = createRunningHubClient({
      ...base,
      onRaw: (e) => rawEvents.push(e),
      fetchImpl: (async () =>
        json({
          taskId: 'task-xyz',
          status: 'FAILED',
          errorCode: '812',
          errorMessage: '节点执行失败：LoadAudio 文件缺失',
          failedReason: { exception_message: 'LoadAudio 文件缺失' }
        })) as unknown as typeof fetch
    })
    const r = await c.waitFor('task-xyz', { intervalMs: 1, timeoutMs: 1000 })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error.code).toBe('PROVIDER_ERROR')
      expect(r.error.message).toContain('LoadAudio')
      expect(r.error.cause).toContain('task-xyz')
      expect(r.error.cause).toContain('812')
    }
    expect(rawEvents.length).toBeGreaterThanOrEqual(1)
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

  it('polls v2 task until success and reads results', async () => {
    let n = 0
    const urls: string[] = []
    const c = createRunningHubClient({
      ...base,
      fetchImpl: (async (u: string) => {
        urls.push(String(u))
        n++
        return json({
          taskId: 't',
          status: n < 2 ? 'RUNNING' : 'SUCCESS',
          results: n < 2 ? null : [{ fileUrl: 'x.mp4', fileType: 'mp4', consumeCoins: 104 }]
        })
      }) as unknown as typeof fetch
    })
    const r = await c.waitFor('t', { intervalMs: 1, timeoutMs: 1000 })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.data.fileUrl).toBe('x.mp4')
      expect(r.data.costCoins).toBe(104)
    }
    expect(urls[0]).toBe('https://mock.local/openapi/v2/query')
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
        return json({ taskId: 't', status: 'SUCCESS', results: [{ fileUrl: 'z.mp4', fileType: 'mp4' }] })
      }) as unknown as typeof fetch
    })
    const r = await c.queryTask('t')
    expect(r.ok).toBe(true)
    expect(urls[0]).toBe('https://mock.local/openapi/v2/query')
    expect(extra).toBe('yes')
  })

  it('v2/query 不存在时回退旧的状态/产物接口', async () => {
    const urls: string[] = []
    const c = createRunningHubClient({
      ...base,
      fetchImpl: (async (u: string) => {
        urls.push(String(u))
        if (String(u).includes('/openapi/v2/query')) {
          return json({ taskId: '', status: '', errorCode: '1001', errorMessage: 'Invalid URL' })
        }
        if (String(u).includes('/task/openapi/status')) return json({ code: 0, data: 'SUCCESS' })
        return json({ code: 0, data: [{ fileUrl: 'y.mp4', fileType: 'mp4', consumeCoins: 5 }] })
      }) as unknown as typeof fetch
    })
    const r = await c.queryTask('t')
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.data.fileUrl).toBe('y.mp4')
      expect(r.data.costCoins).toBe(5)
    }
    expect(urls).toContain('https://mock.local/task/openapi/status')
  })

  it('传入 workflow 或 plus 档位时走 /task/openapi/create 并透传 instanceType', async () => {
    let url = ''
    let body: Record<string, unknown> = {}
    const c = createRunningHubClient({
      ...base,
      fetchImpl: (async (u: string, init?: RequestInit) => {
        url = String(u)
        body = JSON.parse(String(init?.body))
        return json({ code: 0, msg: 'success', data: { taskId: 'v1-task-99' } })
      }) as unknown as typeof fetch
    })
    const r = await c.createTask({
      workflowId: '2130224483133906946',
      nodeInfoList: [],
      workflow: '{"33":{"class_type":"MiniMaxH3ReferenceToVideo","inputs":{}}}',
      instanceType: 'plus'
    })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.data).toBe('v1-task-99')
    expect(url).toBe('https://mock.local/task/openapi/create')
    expect(body['apiKey']).toBe('k')
    expect(body['workflowId']).toBe('2130224483133906946')
    expect(body['instanceType']).toBe('plus')
    expect(typeof body['workflow']).toBe('string')
    expect(body['nodeInfoList']).toBeUndefined()
  })

  it('v2/query 兼容 outputType 和 usage.chargedPoint', async () => {
    const c = createRunningHubClient({
      ...base,
      fetchImpl: (async () =>
        json({
          taskId: 't-pt',
          status: 'SUCCESS',
          results: [{ url: 'https://cdn.example/out.mp4', outputType: 'mp4' }],
          usage: { consumeCoins: null, chargedPoint: '52.44' }
        })) as unknown as typeof fetch
    })
    const r = await c.queryTask('t-pt')
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.data.fileUrl).toBe('https://cdn.example/out.mp4')
      expect(r.data.costCoins).toBe(52.44)
    }
  })

  it('waitFor 遇到瞬时网络断连 / 502 / 429 时绝不退出，而是继续轮询同一个 taskId 直到拿到视频', async () => {
    let v2Calls = 0
    const c = createRunningHubClient({
      ...base,
      fetchImpl: (async (u: string) => {
        if (String(u).includes('/task/openapi/status')) {
          throw new Error('fetch failed: status fallback also down')
        }
        v2Calls++
        if (v2Calls === 1) return json({ taskId: 't-flaky', status: 'RUNNING' })
        if (v2Calls === 2) throw new Error('fetch failed: socket hang up')
        if (v2Calls === 3) return new Response('bad gateway', { status: 502 })
        if (v2Calls === 4) return new Response('rate limit', { status: 429 })
        return json({
          taskId: 't-flaky',
          status: 'SUCCESS',
          results: [{ url: 'https://cdn.example/recovered.mp4', outputType: 'mp4' }]
        })
      }) as unknown as typeof fetch
    })
    const r = await c.waitFor('t-flaky', { intervalMs: 1, timeoutMs: 5000 })
    expect(r.ok).toBe(true)
    expect(v2Calls).toBe(5)
    if (r.ok) {
      expect(r.data.status).toBe('succeeded')
      expect(r.data.fileUrl).toBe('https://cdn.example/recovered.mp4')
    }
  })

  it('waitFor 超时返回 retryable: false，防止上层对同一段重复提交扣两次费', async () => {
    const c = createRunningHubClient({
      ...base,
      fetchImpl: (async () => json({ taskId: 't-slow', status: 'RUNNING' })) as unknown as typeof fetch
    })
    const r = await c.waitFor('t-slow', { intervalMs: 1, timeoutMs: 5 })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error.code).toBe('TIMEOUT')
      expect(r.error.retryable).toBe(false)
    }
  })
})
