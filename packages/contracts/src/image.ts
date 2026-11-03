import type { Result } from './result'

export interface ImageCapability {
  multiRef: boolean
  transparent: boolean
  maxRefImages: number
  textRendering: 'strong' | 'medium' | 'weak'
  sizes: string[]
}

export interface ImageRequest {
  kind:
    | 'character_turnaround'
    | 'character_face'
    | 'expression_sheet'
    | 'scene'
    | 'prop'
    | 'custom'
  prompt: string
  refImages?: string[]
  size?: string
  quality?: 'low' | 'medium' | 'high' | 'auto'
  transparent?: boolean
  skillId: string
  n?: number
}

export interface ImageArtifact {
  path: string
  width: number
  height: number
  provider: string
  seed?: number
}

export interface ImageProvider {
  id: string
  capability: ImageCapability
  generate(req: ImageRequest): Promise<Result<ImageArtifact[]>>
}
