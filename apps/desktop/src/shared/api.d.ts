import type {
  Episode,
  EpisodeStatus,
  KeyTestResult,
  Project,
  ProviderId,
  RecentProject,
  ScriptExtraction,
  ScriptStructured,
  SecretInfo,
  ShotBoardShotView,
  ShotBoardView,
  StorySetting
} from '@dc/contracts'

export interface DcResult<T> {
  ok: true
  data: T
}
export interface DcError {
  ok: false
  error: { stage: string; code: string; message: string; hints?: string[]; retryable: boolean }
}
export type DcResultOrError<T> = DcResult<T> | DcError

/** 供应商注册表（@dc/adapters/providers）的只读快照 */
export interface ImageProviderInfo {
  id: string
  label: string
  protocol: string
  defaultBaseUrl: string
  defaultModel: string
  models: string[]
  keyProvider: ProviderId
  keyFallbacks: ProviderId[]
}

export interface VideoProviderInfo {
  id: string
  label: string
  protocol: string
  defaultBaseUrl: string
  keyProvider: ProviderId
  keyFallbacks: ProviderId[]
}

export interface AudioProviderInfo {
  id: 'minimax-cn' | 'minimax-intl'
  label: string
  protocol: string
  region: 'cn' | 'intl'
  defaultBaseUrl: string
  baseUrlFallbacks: string[]
  keyProvider: ProviderId
  keyFallbacks: ProviderId[]
}

export interface ProviderCatalogView {
  image: ImageProviderInfo[]
  video: VideoProviderInfo[]
  audio: AudioProviderInfo[]
  keyProviders: { id: ProviderId; label: string }[]
}

export interface LlmConfigView {
  provider: ProviderId
  baseUrl: string
  model: string
  vlmModel?: string
  headers: Record<string, string>
  proxy?: string
  imageProvider: string
  imageBaseUrl: string
  imageModel: string
  imageHeaders: Record<string, string>
  imageKeyProvider?: ProviderId
  videoProvider: string
  videoBaseUrl: string
  videoHeaders: Record<string, string>
  videoKeyProvider?: ProviderId
  videoInstanceType: 'default' | 'plus' | 'ultra'
  videoDynamicPruneSlots: boolean
  audioProvider: string
  audioBaseUrl: string
}

export interface SetLlmInput {
  provider?: ProviderId
  baseUrl?: string
  model?: string
  vlmModel?: string
  headers?: Record<string, string>
  proxy?: string
  imageProvider?: string
  imageModel?: string
  imageBaseUrl?: string
  imageHeaders?: Record<string, string>
  imageKeyProvider?: ProviderId
  videoProvider?: string
  videoBaseUrl?: string
  videoHeaders?: Record<string, string>
  videoKeyProvider?: ProviderId
  videoInstanceType?: 'default' | 'plus' | 'ultra'
  videoDynamicPruneSlots?: boolean
  audioProvider?: string
  audioBaseUrl?: string
}

export interface VoiceBriefView {
  persona: string
  ageFeel: string
  gender: '男' | '女'
  pitch: string
  timbre: string[]
  resonance: string
  breath: string
  articulation: string
  accent: string
  tail: string
  emotionBase: string
  pace: string
  energy: string
  scene: string
  anchor: string
}

export interface VoiceDesignProposalView {
  characterId: string
  prompt: string
  previewText: string
  estimatedSec: number
  brief: VoiceBriefView
  source: 'stored' | 'template' | 'mixed'
}

export interface VoiceDesignCandidateView {
  id: string
  projectId: string
  characterId: string
  prompt: string
  previewText: string
  voiceId: string
  trialPath: string | null
  durationSec: number | null
  status: 'candidate' | 'adopted' | 'discarded' | 'expired'
  activatedAt: string | null
  createdAt: string
}

export interface AssetImageView {
  id: string
  kind: string
  name: string
  status: string
  /** 阶段图带 phaseId；场景四视图带 viewRole（main/reverse/top/oblique）；普通资产图两者都没有 */
  images: { path: string; sha256: string; bytes: number; phaseId?: string; viewRole?: string }[]
  /** 场景/道具提示词、夜图变体信息等 */
  features?: Record<string, unknown>
}

/** 图片管理（删除 / 设为标准图 / 上传）的返回：改完之后的完整图片列表。 */
export interface AssetImageMutationView {
  assetId: string
  images: { path: string; sha256: string; bytes: number; phaseId?: string; viewRole?: string }[]
  status: string
  /** 本次新增或移除的那张图 */
  image?: { path: string; sha256: string; bytes: number; phaseId?: string; viewRole?: string }
  /** 面向用户的说明（删除时提示「磁盘文件仍保留」） */
  message: string
}

/** 段级手动参考图覆盖项（segment.ref_override 的一项） */
export interface SegmentRefOverrideView {
  assetId: string
  name: string
  /** 项目相对路径，与 asset.images[].path 一致 */
  path: string
  /** 选的是该资产的某张阶段图 */
  phaseId?: string
}

export interface WorkflowCapabilityView {
  maxImages: number
  maxAudioClips: number
  maxAudioSeconds: number
  supportedSizes: string[]
  audioSlots: unknown[]
  imageSlots?: number
  textSlots?: number
  audioRefMax?: number
}

export interface AssetImageProgress {
  scope: 'assetImages'
  index: number
  total: number
  name: string
  kind: 'scene' | 'prop'
  variant: 'day' | 'night' | 'prop'
  status: 'generated' | 'failed'
}

export interface AssetImageGenerationSummary {
  total: number
  generated: number
  failed: number
  skipped: number
  items: {
    assetId: string
    name: string
    kind: 'scene' | 'prop'
    variant: 'day' | 'night' | 'prop'
    status: 'generated' | 'failed' | 'skipped'
    path?: string
    message?: string
  }[]
}

/** 角色/场景阶段（asset.features.phases 的一项） */
export interface AssetPhaseView {
  id: string
  name: string
  order: number
  parentId?: string
  prompt: string
  trigger?: string
}

export interface AssetPhaseGenerationResult {
  assetId: string
  kind: 'character' | 'scene'
  name: string
  phaseId: string
  phaseName: string
  parentPhaseId?: string
  parentPhaseName?: string
  path: string
  sha256: string
  references: number
  referencesUsed: string[]
}

/** 手动保存阶段树的单项（order 由主进程按树序重排） */
export interface AssetPhaseSaveInput {
  id: string
  name: string
  parentId?: string
  prompt: string
  trigger?: string
}

export interface AssetPhaseSaveResult {
  assetId: string
  phases: AssetPhaseView[]
  coverPhaseId?: string
}

export interface AssetPhaseTreeSummary {
  total: number
  generated: number
  failed: number
  skipped: number
  items: {
    phaseId: string
    phaseName: string
    status: 'generated' | 'failed' | 'skipped'
    path?: string
    message?: string
  }[]
}

export interface AssetPhaseProgress {
  scope: 'assetPhases'
  index: number
  total: number
  phaseId: string
  phaseName: string
  status: 'generated' | 'failed' | 'skipped'
}

/** 导入剧本的返回：多集文本先只给预览（needsConfirm=true），确认后才写库。 */
export interface ScriptImportResultView {
  doc: unknown
  structured: ScriptStructured
  encoding: string
  episodes: { no: number; title: string; chars: number; text: string }[]
  preview: string
  needsConfirm: boolean
}

export interface DcApi {
  app: {
    getVersion(): Promise<DcResultOrError<string>>
    isDev(): Promise<DcResultOrError<boolean>>
    openExternal(input: { url: string }): Promise<DcResultOrError<void>>
    /** 在资源管理器里定位文件；传目录则直接打开该目录 */
    revealPath(input: { projectPath: string; relPath: string }): Promise<DcResultOrError<void>>
  }
  project: {
    create(input: { name: string; path: string; aspect?: string; fps?: number }): Promise<DcResultOrError<{ project: Project; warnings: string[] }>>
    open(input: { path: string }): Promise<DcResultOrError<Project>>
    close(input: { path: string }): Promise<DcResultOrError<void>>
    listRecent(): Promise<DcResultOrError<RecentProject[]>>
    pickDirectory(): Promise<DcResultOrError<string>>
  }
  /** 一部剧多集：集的增删改排序（错误信息为中文可执行提示）。 */
  episode: {
    list(input: { projectPath: string }): Promise<DcResultOrError<Episode[]>>
    create(input: { projectPath: string; title?: string; no?: number; sourcePath?: string }): Promise<DcResultOrError<Episode>>
    rename(input: { projectPath: string; id: string; title: string }): Promise<DcResultOrError<Episode>>
    remove(input: { projectPath: string; id: string }): Promise<DcResultOrError<{ removed: string }>>
    reorder(input: { projectPath: string; ids: string[] }): Promise<DcResultOrError<Episode[]>>
    setStatus(input: { projectPath: string; id: string; status: EpisodeStatus }): Promise<DcResultOrError<Episode>>
  }
  approval: {
    list(input: { projectPath: string; episodeId?: string }): Promise<
      DcResultOrError<{ segmentNo: number; version: number; file: string | null; verdict: string | null; note: string | null; at: string | null }[]>
    >
    submit(input: {
      projectPath: string
      episodeId?: string
      segmentNo: number
      verdict: 'pass' | 'reject'
      note?: string
    }): Promise<DcResultOrError<unknown>>
    batchPass(input: { projectPath: string; episodeId?: string }): Promise<DcResultOrError<{ passed: number; skipped: number }>>
  }
  export: {
    deliverables(input: { projectPath: string }): Promise<
      DcResultOrError<{ files: string[]; counts: { segments: number; shots: number; dialogue: number } }>
    >
  }
  report: {
    generate(input: { projectPath: string; episodeId?: string }): Promise<DcResultOrError<{ mdFile: string; manifestFile: string; counts: Record<string, number> }>>
    get(input: { projectPath: string; episodeId?: string }): Promise<DcResultOrError<{ md: string | null; manifest: unknown }>>
  }
  character: {
    list(input: { projectPath: string }): Promise<DcResultOrError<unknown[]>>
    upsert(input: {
      projectPath: string
      name: string
      importance?: 'lead' | 'support' | 'npc'
      aliases?: string[]
      appearance?: string
      notes?: string
    }): Promise<DcResultOrError<unknown>>
    setImportance(input: { projectPath: string; name: string; importance: 'lead' | 'support' | 'npc' }): Promise<DcResultOrError<unknown>>
    setNarrator(input: { projectPath: string; useLead: boolean }): Promise<DcResultOrError<unknown>>
    generateViews(input: {
      projectPath: string
      name: string
      variant: 'sheet'
      references?: string[]
      episodeId?: string
    }): Promise<DcResultOrError<{ assetId: string; path: string; sha256: string; references: number; referencesUsed: string[] }>>
    remove(input: { projectPath: string; id: string }): Promise<DcResultOrError<unknown>>
  },
  storySetting: {
    get(input: { projectPath: string }): Promise<DcResultOrError<StorySetting>>
    set(input: { projectPath: string; setting: StorySetting }): Promise<DcResultOrError<StorySetting>>
    styleGet(input: { projectPath: string }): Promise<DcResultOrError<{ id: string; name: string; prompt: string; referencePath?: string } | null>>
    styleSet(input: { projectPath: string; style: { id: string; name: string; prompt: string; referencePath?: string } }): Promise<
      DcResultOrError<{ id: string; name: string; prompt: string; referencePath?: string }>
    >
  },
  agent: {
    chat(input: { projectPath: string; message: string; episodeId?: string }): Promise<DcResultOrError<{ reply: string; proposal: { tool: string; args: Record<string, unknown>; reason: string } | null; plan: { tool: string; args: Record<string, unknown>; reason: string }[] | null }>>
    execute(input: { projectPath: string; tool: string; args: Record<string, unknown>; episodeId?: string }): Promise<DcResultOrError<{ summary: string }>>
    runPlan(input: { projectPath: string; steps: { tool: string; args: Record<string, unknown>; reason?: string }[]; runId?: string; episodeId?: string }): Promise<DcResultOrError<{ runId: string; results: { index: number; total: number; tool: string; reason: string; ok: boolean; state: 'done' | 'failed' | 'skipped'; summary: string }[]; stopped: boolean; completed: boolean; summary: string }>>
    paidAuth(input: { projectPath: string }): Promise<DcResultOrError<{ mode: 'none' | 'once' | 'times' | 'always'; remaining: number }>>
    grantPaid(input: { projectPath: string; mode: 'once' | 'times' | 'always'; times?: number }): Promise<DcResultOrError<{ mode: 'none' | 'once' | 'times' | 'always'; remaining: number }>>
    history(input: { projectPath: string }): Promise<DcResultOrError<{ role: 'user' | 'assistant'; content: string; at: string }[]>>
  },
  diagnostics: {
    export(input: { projectPath?: string }): Promise<DcResultOrError<{ file: string }>>
    run(input: { projectPath?: string }): Promise<
      DcResultOrError<{ items: { name: string; ok: boolean; detail: string }[]; okCount: number; failCount: number }>
    >
  }
  voice: {
    pick(input: { multiple?: boolean }): Promise<DcResultOrError<string[]>>
    designPropose(input: { projectPath: string; characterId: string }): Promise<DcResultOrError<VoiceDesignProposalView>>
    design(input: {
      projectPath: string
      characterId: string
      prompt: string
      previewText: string
      count?: number
      episodeId?: string
    }): Promise<DcResultOrError<VoiceDesignCandidateView[]>>
    designAdopt(input: { projectPath: string; candidateId: string; durationSec: number }): Promise<
      DcResultOrError<{
        sampleId: string
        voiceId: string
        characterId: string
        trialPath: string | null
        durationSec: number
        profile: { provider: string; voiceId: string; designPrompt: string; previewText: string }
      }>
    >
    designDiscard(input: { projectPath: string; candidateId: string }): Promise<DcResultOrError<{ discarded: boolean }>>
    designList(input: { projectPath: string; characterId?: string }): Promise<DcResultOrError<VoiceDesignCandidateView[]>>
    designPrune(input: { projectPath: string }): Promise<DcResultOrError<{ removed: number }>>
    list(input: { projectPath: string }): Promise<
      DcResultOrError<{
        characters: string[]
        samples: {
          id: string
          character: string
          samplePath: string | null
          durationSec: number | null
          isLead: boolean
          priority: number
          notes: string | null
        }[]
      }>
    >
    add(input: {
      projectPath: string
      character: string
      sourcePath: string
      durationSec: number
      isLead?: boolean
      priority?: number
      notes?: string
    }): Promise<DcResultOrError<{ id: string; character: string; durationSec: number | null; isLead: boolean }>>
    update(input: { projectPath: string; id: string; isLead?: boolean; priority?: number; notes?: string }): Promise<DcResultOrError<unknown>>
    remove(input: { projectPath: string; id: string }): Promise<DcResultOrError<{ removed: boolean }>>
    allocate(input: {
      projectPath: string
      segmentNo: number
      episodeId?: string
      target?: 'h3' | 'seedance-2.0' | 'seedance-2.5'
      profileId?: string
    }): Promise<
      DcResultOrError<{
        segmentNo: number
        speakers: string[]
        clips: { character: string; path: string; durationSec: number }[]
        totalSec: number
        missing: string[]
        note: string
        target: string
        valid: boolean
        problem: string
        warnings: string[]
      }>
    >
    exportAudio(input: { projectPath: string; target?: 'h3' | 'seedance-2.0' | 'seedance-2.5' }): Promise<
      DcResultOrError<{ files: string[]; segments: number; clips: number; missingFiles: string[] }>
    >
    allocateAll(input: { projectPath: string; target?: 'h3' | 'seedance-2.0' | 'seedance-2.5'; profileId?: string }): Promise<
      DcResultOrError<
        {
          segmentNo: number
          speakers: string[]
          clips: { character: string; path: string; durationSec: number }[]
          totalSec: number
          missing: string[]
          note: string
          target: string
          valid: boolean
          problem: string
          warnings: string[]
        }[]
      >
    >
  }
  usage: {
    list(input: {
      projectPath: string
      episodeId?: string
      kind?: 'llm' | 'image' | 'video' | 'voice'
      from?: string
      to?: string
      limit?: number
    }): Promise<
      DcResultOrError<
        {
          id: string
          at: string
          kind: string
          episodeId: string | null
          provider: string | null
          model: string | null
          promptTokens: number
          completionTokens: number
          costAmount: number
          costUnit: string | null
          refId: string | null
        }[]
      >
    >
    summary(input: { projectPath: string; episodeId?: string; from?: string; to?: string }): Promise<
      DcResultOrError<{
        totals: { kind: string; count: number; promptTokens: number; completionTokens: number; cost: number }[]
        byProvider: { provider: string; count: number; cost: number }[]
      }>
    >
  }
  qc: {
    setVlm(input: { projectPath: string; enabled: boolean; costPerCheck?: number }): Promise<
      DcResultOrError<{ enabled: boolean; costPerCheck: number }>
    >
    vlmCheck(input: { projectPath: string; images: string[] }): Promise<
      DcResultOrError<{ enabled: boolean; findings: { image: string; verdict: string; reason: string }[]; cost: number }>
    >
    faceCheck(input: { projectPath: string; json: string }): Promise<
      DcResultOrError<{
        issues: { level: string; code: string; segmentNo: number; message: string }[]
        checked: number
        flagged: number
      }>
    >
    ocrVideo(input: { projectPath: string; videoPath: string; fps?: number }): Promise<DcResultOrError<{ events: { timeSec: number; text: string }[] }>>
    faceCompare(input: { projectPath: string; a: string; b: string }): Promise<DcResultOrError<{ similarity: number; same: boolean }>>
    ocrImage(input: { projectPath: string; imagePath: string }): Promise<DcResultOrError<{ text: string; items: unknown[] }>>
    ocrCheck(input: { projectPath: string; json: string }): Promise<
      DcResultOrError<{
        subtitleCount: number
        overlayCount: number
        events: { kind: string; text: string; time?: number; confidence: number }[]
      }>
    >
  }
  engine: {
    ping(): Promise<DcResultOrError<{ pong: boolean; version: string }>>
  }
  audit: {
    list(input: { projectPath: string; action?: string; limit?: number }): Promise<
      DcResultOrError<{ id: string; at: string; actor: string; action: string; target: string | null; payload: unknown }[]>
    >
  }
  preflight: {
    check(input: { projectPath: string; episodeId?: string; segmentFrom?: number; segmentTo?: number; profileId?: string }): Promise<
      DcResultOrError<{
        issues: { level: string; code: string; message: string; segmentNo?: number }[]
        errors: number
        warnings: number
        canProceed: boolean
      }>
    >
  }
  cost: {
    summary(input: { projectPath: string; episodeId?: string }): Promise<
      DcResultOrError<{
        tasks: number
        done: number
        failed: number
        totals: Record<string, number>
        perTaskEstimate: number
        budget: number
        exceeded: boolean
      }>
    >
    dashboard(input: { projectPath: string; episodeId?: string; topN?: number }): Promise<
      DcResultOrError<{
        totals: Record<string, number>
        bySegment: { no: number; amount: number; tasks: number }[]
        byProvider: { provider: string; amount: number; tasks: number }[]
        topSegments: { no: number; amount: number }[]
      }>
    >
    setEstimate(input: { projectPath: string; perTask?: number; budget?: number }): Promise<
      DcResultOrError<{
        tasks: number
        done: number
        failed: number
        totals: Record<string, number>
        perTaskEstimate: number
        budget: number
        exceeded: boolean
      }>
    >
  }
  batch: {
    create(input: { projectPath: string; episodeId?: string; segmentFrom: number; segmentTo: number; profileId?: string }): Promise<
      DcResultOrError<{ id: string; state: string; taskIds: string[]; progress: Record<string, number> }>
    >
    list(input: { projectPath: string }): Promise<
      DcResultOrError<
        {
          id: string
          state: string
          from: number
          to: number
          episodeId: string | null
          progress: { total: number; queued: number; running: number; done: number; failed: number; cancelled: number }
        }[]
      >
    >
    pause(input: { projectPath: string; id: string }): Promise<DcResultOrError<unknown>>
    resume(input: { projectPath: string; id: string }): Promise<DcResultOrError<unknown>>
  }
  generation: {
    /** 重跑前判断提示词改过没有：与上一版成片实际用的那份比 */
    promptDrift(input: { projectPath: string; episodeId?: string; segmentNo: number }): Promise<
      DcResultOrError<{ changed: boolean; hasPrevious: boolean; lastVersion: number | null; currentRev: number | null }>
    >
    list(input: { projectPath: string; episodeId?: string }): Promise<
      DcResultOrError<
        {
          id: string
          segmentNo: number
          version: number
          state: string
          provider: string
          file: string | null
          errorCode: string | null
        }[]
      >
    >
    start(input: {
      projectPath: string
      episodeId?: string
      segmentNo: number
      prompt: string
      profileId?: string
    }): Promise<DcResultOrError<unknown>>
    startShot(input: {
      projectPath: string
      shotId: string
      prompt?: string
      profileId?: string
    }): Promise<DcResultOrError<unknown>>
    cancel(input: { projectPath: string; id: string }): Promise<DcResultOrError<void>>
    retry(input: { projectPath: string; id: string }): Promise<DcResultOrError<void>>
    run(input: { projectPath: string; episodeId?: string }): Promise<
      DcResultOrError<{ processed: number; failed: number; retried?: number; cancelled: number }>
    >
    rerun(input: { projectPath: string; id: string }): Promise<DcResultOrError<{ id: string; version: number }>>
    recover(input: { projectPath: string }): Promise<DcResultOrError<{ interrupted: number }>>
    versions(input: { projectPath: string; episodeId?: string; segmentNo: number }): Promise<
      DcResultOrError<{ file: string; version: number; bytes: number }[]>
    >
    openPath(input: { projectPath: string; relPath: string }): Promise<DcResultOrError<void>>
  }
  workflow: {
    list(input: { projectPath: string }): Promise<
      DcResultOrError<
        {
          id: string
          name: string
          provider: string
          workflowId: string
          slots: { nodeId: string; classType: string; fieldName: string; mediaType: string; unit?: 'frames' | 'seconds' }[]
          summary: { text: number; image: number; audio: number }
          capability: WorkflowCapabilityView
        }[]
      >
    >
    importRemote(input: { projectPath: string; name: string; workflowId: string }): Promise<
      DcResultOrError<{ id: string; name: string; summary: { text: number; image: number; audio: number } }>
    >
    importPath(input: { projectPath: string; name: string; workflowId: string; filePath: string }): Promise<
      DcResultOrError<{ id: string; name: string; workflowId: string; summary: { text: number; image: number; audio: number } }>
    >
    import(input: { projectPath: string; name: string; workflowId: string; graphJson: string }): Promise<
      DcResultOrError<{ id: string; name: string; summary: { text: number; image: number; audio: number } }>
    >
    update(input: { projectPath: string; id: string; slots: unknown[] }): Promise<DcResultOrError<unknown>>
    setCapability(input: {
      projectPath: string
      id: string
      capability: { maxImages?: number; maxAudioClips?: number; maxAudioSeconds?: number }
    }): Promise<DcResultOrError<unknown>>
  }
  asset: {
    list(input: { projectPath: string }): Promise<DcResultOrError<AssetImageView[]>>
    upsert(input: { projectPath: string; kind: string; name: string; filePath?: string }): Promise<DcResultOrError<unknown>>
    updatePrompt(input: { projectPath: string; assetId: string; prompt: string }): Promise<DcResultOrError<AssetImageView>>
    /** 从资产移除一张图（软移除：只改登记项，磁盘文件保留）；空列表 → status=missing */
    removeImage(input: { projectPath: string; assetId: string; path: string }): Promise<
      DcResultOrError<AssetImageMutationView>
    >
    /** 设为标准图（viewRole=main 且唯一） */
    setMainImage(input: { projectPath: string; assetId: string; path: string }): Promise<
      DcResultOrError<AssetImageMutationView>
    >
    /** 手动上传一张本地图片：复制到 资产/上传/ 并设为标准图；不传 sourcePath 时主进程弹选图框 */
    uploadImage(input: { projectPath: string; assetId: string; sourcePath?: string }): Promise<
      DcResultOrError<AssetImageMutationView>
    >
    generateMissing(input: {
      projectPath: string
      episodeId?: string
      ratio?: string
      size?: '1K' | '2K' | '4K'
    }): Promise<DcResultOrError<AssetImageGenerationSummary>>
    generatePhase(input: {
      projectPath: string
      kind: 'character' | 'scene'
      name: string
      phaseId: string
      references?: string[]
      ratio?: string
      size?: '1K' | '2K' | '4K'
      episodeId?: string
    }): Promise<DcResultOrError<AssetPhaseGenerationResult>>
    generatePhaseTree(input: {
      projectPath: string
      kind: 'character' | 'scene'
      name: string
      references?: string[]
      ratio?: string
      size?: '1K' | '2K' | '4K'
      episodeId?: string
    }): Promise<DcResultOrError<AssetPhaseTreeSummary>>
    generateSceneViews(input: {
      projectPath: string
      name: string
      episodeId?: string
    }): Promise<DcResultOrError<{ assetId: string; name: string; views: { role: string; path: string }[]; warnings: string[] }>>
    savePhases(input: {
      projectPath: string
      assetId: string
      phases: AssetPhaseSaveInput[]
      coverPhaseId?: string | null
    }): Promise<DcResultOrError<AssetPhaseSaveResult>>
    onProgress(handler: (progress: AssetImageProgress | AssetPhaseProgress) => void): () => void
    pick(input: { multiple?: boolean }): Promise<DcResultOrError<string[]>>
    bind(input: { projectPath: string; segmentNo: number; episodeId?: string; assetIds: string[] }): Promise<DcResultOrError<unknown>>
    gap(input: { projectPath: string }): Promise<DcResultOrError<{ segmentNo: number; reason: string }[]>>
    generate(input: {
      projectPath: string
      prompt: string
      segmentNo?: number
      references?: string[]
      kind?: 'generated' | 'character' | 'scene' | 'prop'
      name?: string
      /** 显式覆盖画幅（如 4:3）；不传按项目/场景默认 */
      ratio?: string
      /** 显式覆盖分辨率 */
      size?: '1K' | '2K' | '4K'
      episodeId?: string
    }): Promise<
      DcResultOrError<{ assetId: string; path: string; sha256: string; references: number; referencesUsed: string[] }>
    >
    manifest(input: {
      projectPath: string
      segmentNo: number
      episodeId?: string
      profileId?: string
      /** 手动指定某资产用哪个阶段图（优先于 trigger 命中与根阶段） */
      phaseHints?: { assetName: string; phaseId: string }[]
    }): Promise<
      DcResultOrError<{
        refs: {
          order: number
          assetId: string
          name: string
          path: string
          exists: boolean
          /** 手动 / 角色:xxx / 场景:xxx / 道具:xxx */
          source: string
          manual: boolean
        }[]
        warnings: string[]
        blocking?: { code: 'MISSING_SCENE' | 'OVERRIDE_INVALID' | 'MISSING_REF_FILE'; message: string }
        capability: WorkflowCapabilityView & { profileId: string | null; profileName: string | null }
        /** 非空 = 手动覆盖模式（按此顺序生效）；空 = 自动 */
        refOverride: SegmentRefOverrideView[]
      }>
    >
    consistency(input: { projectPath: string }): Promise<
      DcResultOrError<{ issues: { level: string; code: string; message: string }[] }>
    >
  }
  segment: {
    /** 段级手动参考图覆盖：保存后完全覆盖自动解析；空数组 = 恢复自动 */
    setRefOverride(input: {
      projectPath: string
      segmentNo: number
      episodeId?: string
      refs: SegmentRefOverrideView[]
    }): Promise<DcResultOrError<{ segmentNo: number; refs: SegmentRefOverrideView[] }>>
    clearRefOverride(input: {
      projectPath: string
      segmentNo: number
      episodeId?: string
    }): Promise<DcResultOrError<{ segmentNo: number; refs: SegmentRefOverrideView[] }>>
  }
  selfLearn: {
    getState(input: { projectPath: string }): Promise<
      DcResultOrError<{ enabled: boolean; lessons: string[] }>
    >
    setEnabled(input: { projectPath: string; enabled: boolean }): Promise<
      DcResultOrError<{ enabled: boolean; lessons: string[] }>
    >
    review(input: {
      projectPath: string
      episodeId?: string
      segmentNo: number
      videoPath: string
      prompt: string
      durationSec?: number
    }): Promise<
      DcResultOrError<{
        segmentNo: number
        frames: string[]
        summary: string
        suggestions: {
          id: string
          type: 'prompt' | 'reference' | 'params' | 'rule'
          title: string
          problem: string
          fix: string
          revisedPrompt?: string
        }[]
        reportFile: string
        durationSec: number
      }>
    >
    apply(input: {
      projectPath: string
      episodeId?: string
      segmentNo: number
      suggestions: {
        id: string
        type: 'prompt' | 'reference' | 'params' | 'rule'
        title: string
        problem: string
        fix: string
        revisedPrompt?: string
      }[]
      selectedIds: string[]
      savePrompt: boolean
    }): Promise<
      DcResultOrError<{
        applied: {
          id: string
          type: 'prompt' | 'reference' | 'params' | 'rule'
          title: string
          status: 'applied' | 'manual' | 'recorded' | 'skipped'
          detail?: string
        }[]
        lessons: string[]
        newRev: number | null
        manualNotes: string[]
        recordFile: string | null
      }>
    >
  }
  prompt: {
    styles(): Promise<DcResultOrError<{ id: string; displayName: string; version: string; model?: string }[]>>
    render(input: { projectPath: string; episodeId?: string; styleId: string; no?: number }): Promise<
      DcResultOrError<{ files: string[]; segments: { no: number; text: string }[]; warnings: string[] }>
    >
    deleteRev(input: { projectPath: string; episodeId?: string; no: number; rev: number }): Promise<
      DcResultOrError<{ no: number; rev: number; text: string; revs: number[] }>
    >
    list(input: { projectPath: string; episodeId?: string }): Promise<
      DcResultOrError<
        {
          no: number
          text: string
          rev: number
          styleId: string | null
          edited: boolean
          promptLevel: 'simple' | 'emotion' | 'detailed' | null
          effectiveLevel: 'simple' | 'emotion' | 'detailed'
          projectLevel: 'simple' | 'emotion' | 'detailed'
          genre: 'drama' | 'action'
          revs: number[]
          ttsLines?: {
            shotNo: number
            startSec: number
            endSec: number
            kind: 'vo' | 'inner'
            speaker: string
            text: string
          }[]
        }[]
      >
    >
    save(input: { projectPath: string; episodeId?: string; no: number; text: string }): Promise<
      DcResultOrError<{ no: number; text: string; rev: number; styleId: string | null; edited: boolean }>
    >
    diff(input: { projectPath: string; episodeId?: string; no: number }): Promise<
      DcResultOrError<{ fromRev: number; toRev: number; lines: { type: 'same' | 'add' | 'del'; text: string }[] }>
    >
    chatEdit(input: { projectPath: string; episodeId?: string; no: number; instruction: string }): Promise<
      DcResultOrError<{ no: number; text: string; rev: number; styleId: string | null; edited: boolean }>
    >
    setLevel(input: {
      projectPath: string
      episodeId?: string
      level: 'simple' | 'emotion' | 'detailed' | null
      no?: number
    }): Promise<DcResultOrError<{ no: number | null; level: 'simple' | 'emotion' | 'detailed' | null; projectLevel: 'simple' | 'emotion' | 'detailed' }>>
    setGenre(input: { projectPath: string; episodeId?: string; no: number; genre: 'drama' | 'action' }): Promise<
      DcResultOrError<{ no: number; genre: 'drama' | 'action' }>
    >
    aiRerunPreview(input: {
      projectPath: string
      episodeId?: string
      no: number
      issue: string
      desired?: string
      shotNo?: number | null
      atSec?: number | null
    }): Promise<
      DcResultOrError<{
        no: number
        baseRev: number
        promptBefore: string
        promptAfter: string
        changed: { type: 'same' | 'add' | 'del'; text: string }[]
      }>
    >
    commitRerun(input: {
      projectPath: string
      episodeId?: string
      no: number
      issue: string
      desired?: string
      shotNo?: number | null
      atSec?: number | null
      accepted: boolean
      text?: string
      baseRev?: number
    }): Promise<DcResultOrError<{ no: number; rev: number; text: string; feedbackId: string }>>
    recordRerun(input: {
      projectPath: string
      episodeId?: string
      no: number
      issue: string
      desired?: string
      shotNo?: number | null
      atSec?: number | null
      accepted: boolean
      promptBefore: string
      promptAfter: string
    }): Promise<
      DcResultOrError<{
        id: string
        segmentNo: number
        shotNo: number | null
        atSec: number | null
        genre: string
        promptLevel: string
        issue: string
        desired: string | null
        accepted: boolean
        createdAt: string
      }>
    >
    feedbackList(input: { projectPath: string; episodeId?: string; limit?: number }): Promise<
      DcResultOrError<
        {
          id: string
          segmentNo: number
          shotNo: number | null
          atSec: number | null
          genre: string
          promptLevel: string
          issue: string
          desired: string | null
          accepted: boolean
          createdAt: string
        }[]
      >
    >
    consistency(input: { projectPath: string; episodeId?: string }): Promise<
      DcResultOrError<{
        issues: { level: string; code: string; message: string; segmentNo?: number }[]
        errors: number
        warnings: number
      }>
    >
    exportDraft(input: { projectPath: string; episodeId?: string }): Promise<DcResultOrError<{ file: string; segments: number }>>
  }
  storyboard: {
    generate(input: {
      projectPath: string
      episodeId?: string
      mode: 'all' | 'batch'
      sceneFrom?: number
      sceneTo?: number
      durationPreset?: '60s' | '120_180s' | 'unlimited'
    }): Promise<DcResultOrError<{ segments: number; shots: number; totalSec: number; notes: string[] }>>
    get(input: { projectPath: string; episodeId?: string }): Promise<DcResultOrError<{ segments: unknown[] }>>
    save(input: { projectPath: string; episodeId?: string; shots: unknown[] }): Promise<
      DcResultOrError<{ segments: number; shots: number; totalSec: number; notes: string[] }>
    >
    validate(input: { projectPath: string; episodeId?: string }): Promise<
      DcResultOrError<{
        issues: { level: 'error' | 'warn' | 'info'; code: string; message: string }[]
        errors: number
        warnings: number
      }>
    >
    lock(input: { projectPath: string; episodeId?: string }): Promise<
      DcResultOrError<{ version: number; warnings: number; issues: unknown[] }>
    >
  }
  storyboardFrame: {
    get(input: { projectPath: string; shotId: string }): Promise<DcResultOrError<ShotBoardView>>
    setEnabled(input: { projectPath: string; shotId: string; enabled: boolean }): Promise<DcResultOrError<ShotBoardView>>
    savePrompt(input: { projectPath: string; shotId: string; prompt: string }): Promise<DcResultOrError<ShotBoardView>>
    setRefs(input: { projectPath: string; shotId: string; assetIds: string[] }): Promise<DcResultOrError<ShotBoardView>>
    draftPrompt(input: { projectPath: string; shotId: string; idea: string }): Promise<
      DcResultOrError<{ prompt: string }>
    >
    generate(input: { projectPath: string; shotId: string; count: number }): Promise<DcResultOrError<ShotBoardView>>
    pick(input: { projectPath: string; shotId: string; path: string }): Promise<DcResultOrError<ShotBoardView>>
    apply(input: { projectPath: string; shotId: string }): Promise<DcResultOrError<ShotBoardView>>
    listEnabled(input: { projectPath: string; episodeId?: string }): Promise<DcResultOrError<ShotBoardShotView[]>>
  }
  script: {
    importPath(input: {
      projectPath: string
      sourcePath: string
      confirm?: boolean
      episodeId?: string
    }): Promise<DcResultOrError<ScriptImportResultView>>
    importEpisodesConfirm(input: {
      projectPath: string
      episodes: { no: number; title: string; text: string }[]
      sourcePath?: string
      encoding?: string
    }): Promise<DcResultOrError<{ episodes: { id: string; no: number; title: string; chars: number }[] }>>
    autoSplit(input: {
      projectPath: string
      episodeId?: string
      durationPreset?: '60s' | '120_180s' | 'unlimited'
    }): Promise<
      DcResultOrError<{
        episodes: { no: number; title: string; chars: number; text: string; summary?: string; hook?: string }[]
        notes: string[]
      }>
    >
    seedDemo(input: { projectPath: string; episodeId?: string }): Promise<DcResultOrError<ScriptImportResultView>>
    import(input: { projectPath: string; episodeId?: string }): Promise<DcResultOrError<ScriptImportResultView>>
    get(input: { projectPath: string; episodeId?: string }): Promise<DcResultOrError<unknown>>
    extract(input: {
      projectPath: string
      episodeId?: string
      paceMode?: 'drama' | 'infoflow'
      durationPreset?: '60s' | '120_180s' | 'unlimited'
    }): Promise<DcResultOrError<ScriptExtraction>>
    transcribe(input: { projectPath: string; mediaPath: string }): Promise<DcResultOrError<{ text: string }>>
    reconcile(input: { projectPath: string; transcript: string }): Promise<
      DcResultOrError<{
        matched: { id: string }[]
        missing: { id: string; speaker: string; text: string }[]
        mismatched: { id: string; speaker: string; text: string; candidate: string }[]
        coverage: number
      }>
    >
    saveExtraction(input: { projectPath: string; episodeId?: string; extraction: ScriptExtraction }): Promise<DcResultOrError<ScriptExtraction>>
  }
  settings: {
    listKeys(): Promise<DcResultOrError<SecretInfo[]>>
    setKey(input: { provider: ProviderId; key: string }): Promise<DcResultOrError<SecretInfo>>
    deleteKey(input: { provider: ProviderId }): Promise<DcResultOrError<void>>
    testKey(input: { provider: ProviderId }): Promise<DcResultOrError<KeyTestResult>>
    getLlm(): Promise<DcResultOrError<LlmConfigView>>
    llmPresets(): Promise<
      DcResultOrError<
        {
          id: string
          label: string
          provider: ProviderId
          baseUrl: string
          models: string[]
          notes?: string
          headers?: Record<string, string>
        }[]
      >
    >
    providerCatalog(): Promise<DcResultOrError<ProviderCatalogView>>
    setLlm(input: SetLlmInput): Promise<DcResultOrError<LlmConfigView>>
  }
}

declare global {
  interface Window {
    dc: DcApi
  }
}

export {}
