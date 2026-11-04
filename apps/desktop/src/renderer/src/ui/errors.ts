/**
 * 生成/审批页的错误码 → 人话映射。
 * 错误码来源：packages/adapters/runninghub/client.ts 与 generationService（OOM / RATE_LIMIT /
 * NODE_INFO_MISMATCH / AUTH / TIMEOUT / PROVIDER_ERROR / INTERRUPTED / VALIDATION 等）。
 * 文案与《用户手册》第 10 节「常见故障」保持一致，避免页面上只看到一个裸错误码。
 */

export type ErrorTone = 'warn' | 'error'

export interface ErrorDescription {
  code: string
  /** 一句话原因，用在表格/卡片上 */
  label: string
  /** 怎么办 */
  hint: string
  tone: ErrorTone
}

const UNKNOWN: Omit<ErrorDescription, 'code'> = {
  label: '未知错误',
  hint: '查看诊断页导出的日志，确认工作流与供应商状态后重试。',
  tone: 'error'
}

const TABLE: Record<string, Omit<ErrorDescription, 'code'>> = {
  OOM: {
    label: '显存不足（OOM）',
    hint: '减少参考图 / 降低分辨率 / 缩短时长后重跑；系统不会自动降级。',
    tone: 'error'
  },
  RATE_LIMIT: {
    label: '平台并发已满',
    hint: 'RunningHub 并发满，等前面的任务跑完再重试。',
    tone: 'warn'
  },
  AUTH: {
    label: '鉴权失败',
    hint: '到「设置」检查 RunningHub 密钥是否有效。',
    tone: 'error'
  },
  NODE_INFO_MISMATCH: {
    label: '工作流映射不一致',
    hint: '工作流不存在或节点映射与档案不一致，重新拉取一次工作流 JSON。',
    tone: 'error'
  },
  PROVIDER_ERROR: {
    label: '平台返回错误',
    hint: '看下面的原始报错；必要时重新导入工作流或换档案。',
    tone: 'error'
  },
  TIMEOUT: {
    label: '请求超时',
    hint: '网络或平台轮询超时，直接重试即可。',
    tone: 'warn'
  },
  INTERRUPTED: {
    label: '任务被中断',
    hint: '应用退出或崩溃导致中断，点「重试」重新入队。',
    tone: 'warn'
  },
  VALIDATION: {
    label: '参数不合法',
    hint: '检查提示词、工作流槽位与音色样本是否匹配。',
    tone: 'error'
  },
  NOT_FOUND: {
    label: '找不到对象',
    hint: '工作流档案或分段已不存在，刷新页面后重试。',
    tone: 'error'
  },
  PROJECT_NOT_FOUND: {
    label: '项目未打开',
    hint: '回到「项目」页重新打开项目。',
    tone: 'error'
  }
}

export function describeError(code: string | null | undefined, message?: string | null): ErrorDescription {
  const key = (code ?? '').trim().toUpperCase()
  if (!key) {
    const raw = (message ?? '').trim()
    return { code: 'UNKNOWN', ...UNKNOWN, hint: raw || UNKNOWN.hint }
  }
  const hit = TABLE[key]
  if (hit) return { code: key, ...hit }
  const raw = (message ?? '').trim()
  return { code: key, ...UNKNOWN, label: key, hint: raw || UNKNOWN.hint }
}

/** 生成任务上的一行失败原因：优先平台原始报错，其次错误码对应的提示。 */
export function failureReason(code: string | null | undefined, message?: string | null): string {
  const e = describeError(code, message)
  const raw = (message ?? '').trim()
  return raw || e.hint
}
