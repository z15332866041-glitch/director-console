import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { appError, err, ok } from '@dc/contracts'
import type { Result } from '@dc/contracts'

export interface RunningHubOptions {
  baseUrl: string
  apiKey: string
  headers?: Record<string, string>
  fetchImpl?: typeof fetch
}

export interface NodeInfo {
  nodeId: string
  fieldName: string
  fieldValue: string
}

export interface RunningHubTask {
  taskId: string
  status: 'queued' | 'running' | 'succeeded' | 'failed'
  fileUrl?: string
  error?: string
  costCoins?: number
}

export interface RunningHubClient {
  upload(filePath: string): Promise<Result<string>>
  createTask(input: { workflowId: string; nodeInfoList: NodeInfo[] }): Promise<Result<string>>
  queryTask(taskId: string): Promise<Result<RunningHubTask>>
  waitFor(taskId: string, opts?: { intervalMs?: number; timeoutMs?: number }): Promise<Result<RunningHubTask>>
  /** 取消远程任务：RunningHub 取消成功后不扣费 */
  cancel(taskId: string): Promise<Result<void>>
  getWorkflowJson?(workflowId: string): Promise<Result<string>>
}

interface ApiEnvelope<T> {
  code?: number
  msg?: string
  data?: T
}

export function createRunningHubClient(opts: RunningHubOptions): RunningHubClient {
  const base = opts.baseUrl.replace(/\/+$/, '')
  const fetchImpl = opts.fetchImpl ?? fetch
  const extraHeaders = opts.headers ?? {}

  async function call<T>(path: string, init: RequestInit): Promise<Result<T>> {
    try {
      const res = await fetchImpl(`${base}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${opts.apiKey}`, ...extraHeaders, ...(init.headers ?? {}) }
      })
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          return err(appError('auth', 'AUTH', `RunningHub 鉴权失败（${res.status}）`))
        }
        if (res.status === 429) return err(appError('queue', 'RATE_LIMIT', 'RunningHub 限流'))
        return err(appError('run', 'PROVIDER_ERROR', `RunningHub 请求失败（${res.status}）`))
      }
      const body = (await res.json()) as ApiEnvelope<T>
      if (body.code !== undefined && body.code !== 0) {
        return err(appError('run', 'PROVIDER_ERROR', body.msg ?? `RunningHub 返回错误码 ${body.code}`))
      }
      return ok((body.data ?? body) as T)
    } catch (e) {
      return err(appError('run', 'TIMEOUT', `RunningHub 网络错误：${e instanceof Error ? e.message : String(e)}`, { retryable: true }))
    }
  }

  return {
    async upload(filePath) {
      const form = new FormData()
      form.append('file', new Blob([readFileSync(filePath)]), basename(filePath))
      const r = await call<{ fileName: string }>('/openapi/v2/media/upload/binary', { method: 'POST', body: form })
      return r.ok ? ok(r.data.fileName) : r
    },

    createTask({ workflowId, nodeInfoList }) {
      return call<{ taskId: string }>(`/openapi/v2/run/workflow/${encodeURIComponent(workflowId)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ nodeInfoList })
      }).then((r) => {
        if (!r.ok) return r
        const d = r.data as unknown as { taskId?: string; errorCode?: string; errorMessage?: string }
        if (d.taskId) return ok(d.taskId)
        const code = String(d.errorCode ?? '')
        const msg = String(d.errorMessage ?? '')
        if (code === '380' || code === '803' || /workflow not exist|node_info_mismatch|invalid url/i.test(msg)) {
          return err(
            appError('validate', 'NODE_INFO_MISMATCH', `工作流不存在或节点映射不一致（${code || 'UNKNOWN'}）：${msg || '请重新体检工作流'}`)
          )
        }
        if (code === '421' || /queue limit/i.test(msg)) {
          return err(appError('queue', 'RATE_LIMIT', `RunningHub 并发已满：${msg || '稍后重试'}`))
        }
        return err(appError('run', 'PROVIDER_ERROR', `RunningHub 返回错误 ${code || 'UNKNOWN'}：${msg || '未知错误'}`))
      })
    },

    async queryTask(taskId) {
      const statusRes = await call<string>('/task/openapi/status', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ apiKey: opts.apiKey, taskId })
      })
      if (!statusRes.ok) return statusRes
      const raw = String(statusRes.data ?? '').toUpperCase()
      const status: RunningHubTask['status'] =
        raw === 'SUCCESS' || raw === 'SUCCEEDED' ? 'succeeded' : raw === 'FAILED' || raw === 'ERROR' ? 'failed' : raw === 'RUNNING' ? 'running' : 'queued'
      if (status === 'failed') {
        // 失败详情在 outputs 接口里（即使 code 非 0 也带 failedReason），直接读原始 body
        let fr: { exception_type?: string; exception_message?: string; traceback?: string } | undefined
        try {
          const raw = await fetchImpl(`${base}/task/openapi/outputs`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...extraHeaders },
            body: JSON.stringify({ apiKey: opts.apiKey, taskId })
          })
          const body = (await raw.json()) as { data?: { failedReason?: typeof fr } }
          fr = body.data?.failedReason
        } catch {
          fr = undefined
        }
        const text = `${fr?.exception_type ?? ''} ${fr?.exception_message ?? ''} ${fr?.traceback ?? ''}`
        if (/OutOfMemory|显存不足|CUDA out of memory/i.test(text)) {
          return ok({ taskId, status: 'failed', error: 'OOM' })
        }
        return ok({ taskId, status: 'failed', error: fr?.exception_message?.slice(0, 300) ?? '任务失败' })
      }
      if (status !== 'succeeded') return ok({ taskId, status })
      const outRes = await call<{ fileUrl?: string; fileType?: string; consumeCoins?: string | number }[]>('/task/openapi/outputs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ apiKey: opts.apiKey, taskId })
      })
      if (!outRes.ok) return outRes
      const list = Array.isArray(outRes.data) ? outRes.data : []
      const first = list.find((x) => /mp4|video/i.test(String(x.fileType ?? ''))) ?? list[0]
      const coins = Number(first?.consumeCoins)
      return ok({
        taskId,
        status,
        ...(first?.fileUrl ? { fileUrl: first.fileUrl } : {}),
        ...(Number.isFinite(coins) && coins > 0 ? { costCoins: coins } : {})
      })
    },

    async getWorkflowJson(workflowId) {
      const r = await call<{ prompt?: string }>('/api/openapi/getJsonApiFormat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ apiKey: opts.apiKey, workflowId })
      })
      if (!r.ok) return r
      if (!r.data?.prompt) return err(appError('run', 'PROVIDER_ERROR', 'RunningHub 返回的工作流 JSON 为空'))
      return ok(r.data.prompt)
    },

    async cancel(taskId) {
      const r = await call<null>('/task/openapi/cancel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ apiKey: opts.apiKey, taskId })
      })
      return r.ok ? ok(undefined) : r
    },

    async waitFor(taskId, waitOpts) {
      const interval = waitOpts?.intervalMs ?? 3000
      const timeout = waitOpts?.timeoutMs ?? 10 * 60_000
      const started = Date.now()
      while (Date.now() - started < timeout) {
        const r = await this.queryTask(taskId)
        if (!r.ok) return r
        if (r.data.status === 'succeeded') return r
        if (r.data.status === 'failed') {
          if (r.data.error === 'OOM') {
            return err(appError('run', 'OOM', '显存不足（OOM）：请减少参考图、降低分辨率或缩短时长；不会自动降级'))
          }
          return err(appError('run', 'PROVIDER_ERROR', r.data.error ?? 'RunningHub 生成失败'))
        }
        await new Promise((resolve) => setTimeout(resolve, interval))
      }
      return err(appError('run', 'TIMEOUT', 'RunningHub 轮询超时', { retryable: true }))
    }
  }
}
