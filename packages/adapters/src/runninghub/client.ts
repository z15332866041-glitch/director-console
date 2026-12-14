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

export type RunningHubInstanceType = 'default' | 'plus' | 'ultra'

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
  /** 直接上传内存字节流（用于无损/轻度图片压缩后上传，不修改本地原图） */
  uploadBuffer?(bytes: Buffer, fileName: string): Promise<Result<string>>
  createTask(input: {
    workflowId: string
    nodeInfoList: NodeInfo[]
    /** 完整 ComfyUI API JSON：传入时走 /task/openapi/create 覆盖云端图（用于动态裁空槽） */
    workflow?: string
    /** 算力档位：default=24G 标准 / plus=48G Plus / ultra=96G Ultra */
    instanceType?: RunningHubInstanceType
  }): Promise<Result<string>>
  queryTask(taskId: string): Promise<Result<RunningHubTask>>
  waitFor(taskId: string, opts?: { intervalMs?: number; timeoutMs?: number; signal?: AbortSignal }): Promise<Result<RunningHubTask>>
  /** 取消远程任务：RunningHub 取消成功后不扣费 */
  cancel(taskId: string): Promise<Result<void>>
  getWorkflowJson?(workflowId: string): Promise<Result<string>>
}

interface ApiEnvelope<T> {
  code?: number | string
  msg?: string
  data?: T
}

interface RhV2Task {
  taskId?: string
  status?: string
  errorCode?: string | number
  errorMessage?: string
  failedReason?: { exception_type?: string; exception_message?: string; traceback?: string }
  results?: unknown
  usage?: unknown
}

/** v2 网关把任务字段平铺在顶层；旧网关则包一层 data。两种都认。 */
function v2Dto(raw: unknown): RhV2Task {
  const o = (raw ?? {}) as Record<string, unknown>
  const inner = o['data']
  if (inner && typeof inner === 'object' && !Array.isArray(inner)) return inner as RhV2Task
  return o as RhV2Task
}

/** 取产物列表里的视频地址与扣费；v2 用 results[]（fileUrl/fileType/consumeCoins）。 */
function pickV2File(dto: RhV2Task): { fileUrl?: string; consumeCoins?: number } {
  const results = dto.results
  const list: Record<string, unknown>[] = Array.isArray(results)
    ? (results as Record<string, unknown>[])
    : results && typeof results === 'object'
      ? [results as Record<string, unknown>]
      : []
  const pick =
    list.find((x) => /mp4|video/i.test(String(x['fileType'] ?? x['outputType'] ?? ''))) ?? list[0]
  const url = pick?.['fileUrl'] ?? pick?.['url']
  const usage = (dto.usage ?? {}) as Record<string, unknown>
  const coins = Number(
    pick?.['consumeCoins'] ?? usage['coins'] ?? usage['consumeCoins'] ?? usage['chargedPoint']
  )
  return {
    ...(typeof url === 'string' && url ? { fileUrl: url } : {}),
    ...(Number.isFinite(coins) && coins > 0 ? { consumeCoins: coins } : {})
  }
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
        // 5xx（含平台自定义的 550：并发已满/网关抖动）按可重试处理，交给队列退避重试；
        // 4xx 是真错（参数/权限），直接失败。
        return err(
          appError('run', 'PROVIDER_ERROR', `RunningHub 请求失败（${res.status}）`, {
            cause: text.slice(0, 2000),
            ...(res.status >= 500 ? { retryable: true } : {})
          })
        )
      }
      const body = (await res.json()) as ApiEnvelope<T>
      opts.onRaw?.({ step, path, httpStatus: res.status, body })
      // v2 网关成功时 code 可能是空串（错误码放在 errorCode），空串不能当成失败
      if (body.code !== undefined && body.code !== null && body.code !== 0 && body.code !== '0' && body.code !== '') {
        return err(appError('run', 'PROVIDER_ERROR', `RunningHub 返回错误码 ${body.code}：${body.msg ?? ''}`.trim(), { cause: JSON.stringify(body).slice(0, 4000) }))
      }
      return ok((body.data ?? body) as T)
    } catch (e) {
      return err(appError('run', 'TIMEOUT', `RunningHub 网络错误：${e instanceof Error ? e.message : String(e)}`, { retryable: true }))
    }
  }

  async function uploadBytes(bytes: Buffer, fileName: string): Promise<Result<string>> {
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(bytes)]), fileName)
    const r = await call<{ fileName: string }>('/openapi/v2/media/upload/binary', { method: 'POST', body: form })
    return r.ok ? ok(r.data.fileName) : r
  }

  return {
    async upload(filePath) {
      return uploadBytes(readFileSync(filePath), basename(filePath))
    },

    async uploadBuffer(bytes, fileName) {
      return uploadBytes(bytes, fileName)
    },

    createTask({ workflowId, nodeInfoList, workflow, instanceType }) {
      const useV1Create = Boolean(workflow) || (Boolean(instanceType) && instanceType !== 'default')
      const path = useV1Create
        ? '/task/openapi/create'
        : `/openapi/v2/run/workflow/${encodeURIComponent(workflowId)}`
      const payload = useV1Create
        ? {
            apiKey: opts.apiKey,
            workflowId,
            ...(workflow ? { workflow } : { nodeInfoList }),
            ...(instanceType && instanceType !== 'default' ? { instanceType } : {})
          }
        : { nodeInfoList }

      return call<{ taskId?: string; errorCode?: string; errorMessage?: string; status?: string; failedReason?: unknown }>(
        path,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload)
        },
        'createTask'
      ).then((r) => {
        if (!r.ok) {
          // v1 /task/openapi/create 把 380/803/421 放在顶层 code，按同样错误码口径归类
          const cause = r.error.cause ?? ''
          if (/"code"\s*:\s*"?(380|803)"?/.test(cause) || /workflow not exist|node_info_mismatch/i.test(r.error.message)) {
            return err(appError('validate', 'NODE_INFO_MISMATCH', r.error.message, { cause }))
          }
          if (/"code"\s*:\s*"?421"?/.test(cause) || /queue limit|并发/i.test(r.error.message)) {
            return err(appError('queue', 'RATE_LIMIT', r.error.message, { cause }))
          }
          return r
        }
        const d = r.data as unknown as {
          taskId?: string | number
          errorCode?: string
          errorMessage?: string
          status?: string
          failedReason?: unknown
        }
        const taskId = d.taskId !== undefined && d.taskId !== null ? String(d.taskId).trim() : ''
        if (taskId) return ok(taskId)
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
      // v2 任务（/openapi/v2/run/workflow 提交的）只能用 /openapi/v2/query 查状态：
      // 旧的 /task/openapi/status 对 v2 任务会返回 code:0 + status:null（永远「排队中」直到超时），
      // 之前段 01 一直失败就是栽在这里。v2 不可用时再退回旧接口。
      const v2 = await call<RhV2Task>('/openapi/v2/query', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ taskId })
      }, 'status')
      if (v2.ok) {
        const dto = v2Dto(v2.data)
        const errCode = dto.errorCode === undefined || dto.errorCode === null ? '' : String(dto.errorCode)
        const errMsg = String(dto.errorMessage ?? '')
        const v2Status = String(dto.status ?? '').toUpperCase()
        const v2Failed = v2Status === 'FAILED' || v2Status === 'ERROR'
        // 任务本身失败时 errorCode 是失败码（805/812…），不是网关错误，先按失败处理
        if (!v2Failed && errCode && errCode !== '0' && errCode !== '200' && errCode !== '1001') {
          return err(
            appError('run', 'PROVIDER_ERROR', `RunningHub 返回错误 ${errCode}：${errMsg}`.trim(), {
              cause: JSON.stringify(dto).slice(0, 4000)
            })
          )
        }
        if (v2Failed) {
          const fr = dto.failedReason
          const text = `${fr?.exception_type ?? ''} ${fr?.exception_message ?? ''} ${fr?.traceback ?? ''} ${errMsg}`
          if (/OutOfMemory|显存不足|CUDA out of memory/i.test(text)) {
            return ok({ taskId, status: 'failed', error: 'OOM', msg: errMsg, raw: dto })
          }
          return ok({
            taskId,
            status: 'failed',
            error: fr?.exception_message?.slice(0, 300) ?? (errMsg && errMsg !== 'success' ? errMsg : '任务失败'),
            msg: errMsg,
            raw: dto
          })
        } else if (errCode === '1001') {
          // 老网关没有 v2/query：落到下面的旧接口
        } else if (v2Status === 'SUCCESS' || v2Status === 'SUCCEEDED') {
          const file = pickV2File(dto)
          return ok({
            taskId,
            status: 'succeeded',
            ...(file.fileUrl ? { fileUrl: file.fileUrl } : {}),
            ...(file.consumeCoins ? { costCoins: file.consumeCoins } : {})
          })
        } else if (v2Status) {
          return ok({ taskId, status: v2Status === 'RUNNING' ? 'running' : 'queued' })
        }
      }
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
      const r = await call<null>(
        '/task/openapi/cancel',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ apiKey: opts.apiKey, taskId })
        },
        'cancel'
      )
      return r.ok ? ok(undefined) : r
    },

    async waitFor(taskId, waitOpts) {
      const interval = waitOpts?.intervalMs ?? 3000
      const timeout = waitOpts?.timeoutMs ?? 10 * 60_000
      const signal = waitOpts?.signal
      const started = Date.now()
      let consecutiveErrors = 0
      let consecutiveNotFound = 0
      const sleepAbortable = (ms: number): Promise<void> =>
        new Promise<void>((resolve) => {
          if (signal?.aborted) {
            resolve()
            return
          }
          const onAbort = (): void => {
            clearTimeout(timer)
            resolve()
          }
          const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort)
            resolve()
          }, ms)
          signal?.addEventListener('abort', onAbort, { once: true })
        })

      while (Date.now() - started < timeout) {
        if (signal?.aborted) {
          return err(appError('run', 'PROVIDER_ERROR', '任务已中断', { retryable: false }))
        }
        const r = await this.queryTask(taskId)
        if (signal?.aborted) {
          return err(appError('run', 'PROVIDER_ERROR', '任务已中断', { retryable: false }))
        }
        if (!r.ok) {
          // 轮询阶段遇到瞬时网络抖动/超时/5xx/限流，绝不放弃仍在云端运行的 taskId（避免上层误判并重复提交扣两次费！）
          const isTransientNotFound = /\b1004\b|Task not found/i.test(r.error.message)
          if (r.error.retryable === true || r.error.code === 'TIMEOUT' || r.error.code === 'RATE_LIMIT') {
            consecutiveErrors++
            await sleepAbortable(Math.min(15_000, interval * Math.min(5, consecutiveErrors + 1)))
            continue
          }
          if (isTransientNotFound && consecutiveNotFound < 3) {
            consecutiveNotFound++
            await sleepAbortable(Math.min(10_000, interval * (consecutiveNotFound + 1)))
            continue
          }
          return r
        }
        consecutiveErrors = 0
        consecutiveNotFound = 0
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
        await sleepAbortable(interval)
      }
      return err(appError('run', 'TIMEOUT', 'RunningHub 轮询超时', { retryable: false }))
    }
  }
}
