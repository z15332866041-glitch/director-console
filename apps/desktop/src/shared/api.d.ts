import type { Project, RecentProject } from '@dc/contracts'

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
  project: {
    create(input: { name: string; path: string; aspect?: string; fps?: number }): Promise<DcResultOrError<{ project: Project; warnings: string[] }>>
    open(input: { path: string }): Promise<DcResultOrError<Project>>
    close(input: { path: string }): Promise<DcResultOrError<void>>
    listRecent(): Promise<DcResultOrError<RecentProject[]>>
  }
}

declare global {
  interface Window {
    dc: DcApi
  }
}

export {}
