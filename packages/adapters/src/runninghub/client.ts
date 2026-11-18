import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { appError, err, ok } from '@dc/contracts'
import type { Result } from '@dc/contracts'

export interface RunningHubRawEvent {
  /** 调用阶段，如 createTask / status / outputs / upload */
  step: string
  path: string
  httpStatus: number
  /** 上游原始响应体（已解析；HTTP 错误时为响应文本）。调用方负责脱敏与截断。 */
  body: unknown
}

export interface RunningHubOptions {
  baseUrl: string
  apiKey: string
  headers?: Record<string, string>
  fetchImpl?: typeof fetch
  /** 每次上游响应的原始 body 回调：用于把 code/msg/failedReason/taskId 落到日志，避免失败时只剩「任务失败」四个字。 */
  onRaw?: (event: RunningHubRawEvent) => void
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
  /** 失败时上游原始码/消息（供落库与排障） */
  code?: string | number
  msg?: string
  /** 失败时 /task/openapi/outputs 的完整原始 body */
  raw?: unknown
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

  async function call<T>(path: string, init: RequestInit, step = path): Promise<Result<T>> {
    try {
      const res = await fetchImpl(`${base}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${opts.apiKey}`, ...extraHeaders, ...(init.headers ?? {}) }
      })
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        opts.onRaw?.({ step, path, httpStatus: res.status, body: text })
        if (res.status === 401 || res.status === 403) {
          return err(appError('auth', 'AUTH', `RunningHub 鉴权失败（${res.status}）`))
        }
        if (res.status === 429) return err(appError('queue', 'RATE_LIMIT', 'RunningHub 限流'))
        return err(appError('run', 'PROVIDER_ERROR', `RunningHub 请求失败（${res.status}）`, { cause: text.slice(0, 2000) }))
      }
      const body = (await res.json()) as ApiEnvelope<T>
      opts.onRaw?.({ step, path, httpStatus: res.status, body })
      if (body.code !== undefined && body.code !== 0) {
        return err(appError('run', 'PROVIDER_ERROR', `RunningHub 返回错误码 ${body.code}：${body.msg ?? ''}`.trim(), { cause: JSON.stringify(body).slice(0, 4000) }))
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
      }, 'createTask').then((r) => {
        if (!r.ok) return r
        const d = r.data as unknown as { taskId?: string; errorCode?: string; errorMessage?: string; status?: string; failedReason?: unknown }
        if (d.taskId) return ok(d.taskId)
        const code = String(d.errorCode ?? '')
        const msg = String(d.errorMessage ?? '')
        const raw = JSON.stringify(d).slice(0, 4000)
        if (code === '380' || code === '803' || /workflow not exist|node_info_mismatch|invalid url/i.test(msg)) {
          return err(
            appError('validate', 'NODE_INFO_MISMATCH', `工作流不存在或节点映射不一致（${code || 'UNKNOWN'}）：${msg || '请重新体检工作流'}`, { cause: raw })
          )
        }
        if (code === '421' || /queue limit/i.test(msg)) {
          return err(appError('queue', 'RATE_LIMIT', `RunningHub 并发已满：${msg || '稍后重试'}`, { cause: raw }))
        }
        return err(appError('run', 'PROVIDER_ERROR', `RunningHub 返回错误 ${code || 'UNKNOWN'}：${msg || '未知错误'}`, { cause: raw }))
      })
    },

    async queryTask(taskId) {
      const statusRes = await call<string>('/task/openapi/status', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ apiKey: opts.apiKey, taskId })
      }, 'status')
      if (!statusRes.ok) return statusRes
      const raw = String(statusRes.data ?? '').toUpperCase()
      const status: RunningHubTask['status'] =
        raw === 'SUCCESS' || raw === 'SUCCEEDED' ? 'succeeded' : raw === 'FAILED' || raw === 'ERROR' ? 'failed' : raw === 'RUNNING' ? 'running' : 'queued'
      if (status === 'failed') {
        // 失败详情可能在：data.failedReason / 顶层 failedReason / code+msg / errorMessages / 数组元素。
        // 之前只读 data.failedReason，导致平台真实报错被吞掉，UI 只剩「任务失败」四个字。
        let body: {
          code?: number | string
          msg?: string
          errorMessages?: unknown
          failedReason?: { exception_type?: string; exception_message?: string; traceback?: string }
          data?: unknown
        } | undefined
        let httpStatus = 0
        try {
          const res = await fetchImpl(`${base}/task/openapi/outputs`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...extraHeaders },
            body: JSON.stringify({ apiKey: opts.apiKey, taskId })
          })
          httpStatus = res.status
          body = (await res.json()) as typeof body
        } catch {
          body = undefined
        }
        opts.onRaw?.({ step: 'outputs(failed)', path: '/task/openapi/outputs', httpStatus, body })
        const data = body?.data as { failedReason?: { exception_type?: string; exception_message?: string; traceback?: string } } | undefined
        const fr = data?.failedReason ?? body?.failedReason
        const text = `${fr?.exception_type ?? ''} ${fr?.exception_message ?? ''} ${fr?.traceback ?? ''} ${body?.msg ?? ''} ${JSON.stringify(body?.errorMessages ?? '')}`
        if (/OutOfMemory|显存不足|CUDA out of memory/i.test(text)) {
          return ok({ taskId, status: 'failed', error: 'OOM', code: body?.code, msg: body?.msg, raw: body })
        }
        const detail =
          fr?.exception_message?.slice(0, 300) ??
          (body?.msg && body.msg !== 'success' ? body.msg : undefined) ??
          (body?.code !== undefined && body.code !== 0 ? `code=${body.code} ${body.msg ?? ''}`.trim() : undefined) ??
          (body?.errorMessages ? JSON.stringify(body.errorMessages).slice(0, 300) : undefined)
        return ok({
          taskId,
          status: 'failed',
          error: detail ?? '任务失败',
          code: body?.code,
          msg: body?.msg,
          raw: body
        })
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
          // 把 taskId + 上游原始码/消息/失败详情一起带出去，让上层能落库到 generation.raw_error
          const diagnostic = JSON.stringify({
            taskId,
            error: r.data.error,
            code: r.data.code,
            msg: r.data.msg,
            raw: r.data.raw
          }).slice(0, 4000)
          if (r.data.error === 'OOM') {
            return err(appError('run', 'OOM', '显存不足（OOM）：请减少参考图、降低分辨率或缩短时长；不会自动降级', { cause: diagnostic }))
          }
          return err(appError('run', 'PROVIDER_ERROR', r.data.error ?? 'RunningHub 生成失败', { cause: diagnostic }))
        }
        await new Promise((resolve) => setTimeout(resolve, interval))
      }
      return err(appError('run', 'TIMEOUT', 'RunningHub 轮询超时', { retryable: true }))
    }
  }
}
