import type { ZodType } from 'zod'
import { appError, err, ok, toAppError } from '@dc/contracts'
import type { Result } from '@dc/contracts'
import { log } from '../log/logger'

export type Handler<I, O> = (input: I) => Promise<O> | O

export async function runHandler<I, O>(
  channel: string,
  schema: ZodType<I>,
  handler: Handler<I, O>,
  raw: unknown
): Promise<Result<O>> {
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
    log('warn', `ipc validation failed: ${channel}`, { detail })
    return err(appError('validate', 'VALIDATION', `参数不合法：${detail}`))
  }
  try {
    const data = await handler(parsed.data)
    return ok(data)
  } catch (e) {
    const ae = toAppError(e)
    log('error', `ipc handler failed: ${channel}`, { code: ae.code, message: ae.message })
    return err(ae)
  }
}
