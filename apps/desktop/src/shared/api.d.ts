export interface DcResult<T> {
  ok: true
  data: T
}
export interface DcError {
  ok: false
  error: { stage: string; code: string; message: string; hints?: string[]; retryable: boolean }
}
export type DcResultOrError<T> = DcResult<T> | DcError

export interface DcApi {
  app: {
    getVersion(): Promise<DcResultOrError<string>>
    isDev(): Promise<DcResultOrError<boolean>>
  }
}

declare global {
  interface Window {
    dc: DcApi
  }
}

export {}
