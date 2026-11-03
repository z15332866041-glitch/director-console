import type { Result } from './result'
import type { WorkflowCapability } from './domain'

export type TaskState = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'

export interface VideoRequest {
  workflowProfileId?: string
  prompt: string
  images: string[]
  audioRefs?: string[]
  width: number
  height: number
  lengthFrames: number
  overrides?: Record<string, unknown>
  seed?: number
}

export interface VideoArtifact {
  path: string
  provider: string
  taskId: string
  elapsedMs?: number
}

export interface ProviderStatus {
  id: string
  ready: boolean
  quota?: { used: number; cap?: number }
}

export interface VideoProvider {
  id: string
  capability: Pick<WorkflowCapability, 'maxImages' | 'supportedSizes' | 'audioRefMax'>
  probe(): Promise<Result<ProviderStatus>>
  submit(req: VideoRequest): Promise<Result<{ taskId: string }>>
  poll(taskId: string): Promise<Result<{ state: TaskState; progress?: number }>>
  fetch(taskId: string): Promise<Result<VideoArtifact>>
  cancel?(taskId: string): Promise<Result<void>>
}
