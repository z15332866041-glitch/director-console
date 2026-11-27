export type ErrorStage =
  | 'auth'
  | 'validate'
  | 'submit'
  | 'queue'
  | 'run'
  | 'download'
  | 'local'

export type ErrorCode =
  | 'AUTH'
  | 'VALIDATION'
  | 'OOM'
  | 'QUEUE_FULL'
  | 'NODE_INFO_MISMATCH'
  | 'TASK_NOT_FOUND'
  | 'RATE_LIMIT'
  | 'TIMEOUT'
  | 'NOT_FOUND'
  | 'NO_ASSET_MATCH'
  | 'GRANT_DENIED'
  | 'PROVIDER_CAPABILITY'
  | 'NO_WORKFLOW_PROFILE'
  | 'MISSING_SCENE'
  | 'MISSING_REF_FILE'
  | 'OVERRIDE_INVALID'
  | 'ENGINE_UNAVAILABLE'
  | 'NOT_IMPLEMENTED'
  | 'PATH_NOT_WRITABLE'
  | 'PROJECT_EXISTS'
  | 'PROJECT_NOT_FOUND'
  | 'DB_MIGRATION_FAILED'
  | 'DB_CORRUPTED'
  | 'GIT_UNAVAILABLE'
  | 'PROVIDER_ERROR'
  | 'SECRET_STORAGE_UNAVAILABLE'
  | 'SECRET_CORRUPTED'
  | 'UNEXPECTED'

export interface AppError {
  stage: ErrorStage
  code: ErrorCode
  message: string
  hints?: string[]
  retryable: boolean
  cause?: string
}

export const ERROR_HINTS: Record<ErrorCode, string[]> = {
  AUTH: ['检查 API Key 是否有效', '确认密钥未被吊销或过期'],
  VALIDATION: ['检查输入格式', '查看工单/文档中的字段要求'],
  OOM: ['减少参考图数量', '降低分辨率', '缩短单段时长'],
  QUEUE_FULL: ['稍后重试', '降低并发数', '换用备用工作流'],
  NODE_INFO_MISMATCH: ['重新体检该工作流', '确认 workflowId 与节点映射一致'],
  TASK_NOT_FOUND: ['检查 taskId 是否过期', '重新提交任务'],
  RATE_LIMIT: ['降低请求频率', '稍后重试'],
  TIMEOUT: ['检查网络', '延长超时阈值', '稍后重试'],
  NOT_FOUND: ['确认路径/资源存在'],
  NO_ASSET_MATCH: ['在资产库补充别名', '手动指定资产'],
  GRANT_DENIED: ['先创建单次或批次授权', '检查预算上限与有效期'],
  PROVIDER_CAPABILITY: ['换用支持该能力的供应商', '减少请求参数'],
  NO_WORKFLOW_PROFILE: ['到「生成」页底部「工作流档案与导入」导入工作流', '或打开一个已配置档案的项目'],
  MISSING_SCENE: ['到资产页生成或绑定该场景的场景图', '分镜页确认每段场景'],
  MISSING_REF_FILE: ['重新选图（原图文件已被删除）', '到资产页重新生成该图'],
  OVERRIDE_INVALID: ['到提示词页重新选手动参考图', '确认所选资产仍有图片'],
  ENGINE_UNAVAILABLE: ['检查 Python sidecar 是否安装完整', '查看日志'],
  NOT_IMPLEMENTED: ['该能力尚未实现，查看里程碑'],
  PATH_NOT_WRITABLE: ['换一个有写权限的目录', '检查目录是否被占用'],
  PROJECT_EXISTS: ['换一个项目名或目录', '直接打开已有项目'],
  PROJECT_NOT_FOUND: ['确认项目目录包含 .director/app.db', '重新创建项目'],
  DB_MIGRATION_FAILED: ['恢复 app.db.bak', '导出诊断包反馈'],
  DB_CORRUPTED: ['从备份恢复', '重新创建项目'],
  GIT_UNAVAILABLE: ['安装 Git 并加入 PATH', '关闭自动提交后继续'],
  PROVIDER_ERROR: ['检查模型名与请求参数', '稍后重试或换供应商'],
  SECRET_STORAGE_UNAVAILABLE: ['确认系统支持 DPAPI（Windows 用户登录态）', '不要改用明文保存'],
  SECRET_CORRUPTED: ['删除 secrets.json 后重新填写密钥'],
  UNEXPECTED: ['导出诊断包并反馈']
}

const RETRYABLE: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'QUEUE_FULL',
  'RATE_LIMIT',
  'TIMEOUT'
])

export function appError(
  stage: ErrorStage,
  code: ErrorCode,
  message: string,
  extra?: Partial<Pick<AppError, 'hints' | 'retryable' | 'cause'>>
): AppError {
  return {
    stage,
    code,
    message,
    hints: extra?.hints ?? ERROR_HINTS[code],
    retryable: extra?.retryable ?? RETRYABLE.has(code),
    ...(extra?.cause === undefined ? {} : { cause: extra.cause })
  }
}

export function isAppError(value: unknown): value is AppError {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return (
    typeof v['stage'] === 'string' &&
    typeof v['code'] === 'string' &&
    typeof v['message'] === 'string' &&
    typeof v['retryable'] === 'boolean'
  )
}

export function toAppError(err: unknown): AppError {
  if (isAppError(err)) return err
  if (err instanceof Error) {
    return appError('local', 'UNEXPECTED', err.message, { cause: err.stack })
  }
  return appError('local', 'UNEXPECTED', String(err))
}
