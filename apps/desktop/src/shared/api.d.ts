import type { KeyTestResult, Project, ProviderId, RecentProject, ScriptExtraction, ScriptStructured, SecretInfo, StorySetting } from '@dc/contracts'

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
  audioProvider: string
  audioBaseUrl: string
}

export interface SetLlmInput {
  provider?: ProviderId
  baseUrl?: string
  model?: string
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
  images: { path: string; sha256: string; bytes: number }[]
  /** 场景/道具提示词、夜图变体信息等 */
  features?: Record<string, unknown>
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

export interface DcApi {
  app: {
    getVersion(): Promise<DcResultOrError<string>>
    isDev(): Promise<DcResultOrError<boolean>>
    openExternal(input: { url: string }): Promise<DcResultOrError<void>>
  }
  project: {
    create(input: { name: string; path: string; aspect?: string; fps?: number }): Promise<DcResultOrError<{ project: Project; warnings: string[] }>>
    open(input: { path: string }): Promise<DcResultOrError<Project>>
    close(input: { path: string }): Promise<DcResultOrError<void>>
    listRecent(): Promise<DcResultOrError<RecentProject[]>>
    pickDirectory(): Promise<DcResultOrError<string>>
  }
  approval: {
    list(input: { projectPath: string }): Promise<
      DcResultOrError<{ segmentNo: number; version: number; file: string | null; verdict: string | null; note: string | null; at: string | null }[]>
    >
    submit(input: { projectPath: string; segmentNo: number; verdict: 'pass' | 'reject'; note?: string }): Promise<DcResultOrError<unknown>>
    batchPass(input: { projectPath: string }): Promise<DcResultOrError<{ passed: number; skipped: number }>>
  }
  export: {
    deliverables(input: { projectPath: string }): Promise<
      DcResultOrError<{ files: string[]; counts: { segments: number; shots: number; dialogue: number } }>
    >
  }
  report: {
    generate(input: { projectPath: string }): Promise<DcResultOrError<{ mdFile: string; manifestFile: string; counts: Record<string, number> }>>
    get(input: { projectPath: string }): Promise<DcResultOrError<{ md: string | null; manifest: unknown }>>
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
    chat(input: { projectPath: string; message: string }): Promise<DcResultOrError<{ reply: string; proposal: { tool: string; args: Record<string, unknown>; reason: string } | null; plan: { tool: string; args: Record<string, unknown>; reason: string }[] | null }>>
    execute(input: { projectPath: string; tool: string; args: Record<string, unknown> }): Promise<DcResultOrError<{ summary: string }>>
    runPlan(input: { projectPath: string; steps: { tool: string; args: Record<string, unknown>; reason?: string }[]; runId?: string }): Promise<DcResultOrError<{ runId: string; results: { index: number; total: number; tool: string; reason: string; ok: boolean; state: 'done' | 'failed' | 'skipped'; summary: string }[]; stopped: boolean; completed: boolean; summary: string }>>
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
      notes?: string
    }): Promise<DcResultOrError<{ id: string; character: string; durationSec: number | null; isLead: boolean }>>
    update(input: { projectPath: string; id: string; isLead?: boolean; priority?: number; notes?: string }): Promise<DcResultOrError<unknown>>
    remove(input: { projectPath: string; id: string }): Promise<DcResultOrError<{ removed: boolean }>>
    allocate(input: { projectPath: string; segmentNo: number; target?: 'h3' | 'seedance-2.0' | 'seedance-2.5'; profileId?: string }): Promise<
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
    list(input: { projectPath: string; kind?: 'llm' | 'image' | 'video'; from?: string; to?: string; limit?: number }): Promise<
      DcResultOrError<
        {
          id: string
          at: string
          kind: string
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
    summary(input: { projectPath: string; from?: string; to?: string }): Promise<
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
    check(input: { projectPath: string; segmentFrom?: number; segmentTo?: number; profileId?: string }): Promise<
      DcResultOrError<{
        issues: { level: string; code: string; message: string; segmentNo?: number }[]
        errors: number
        warnings: number
        canProceed: boolean
      }>
    >
  }
  cost: {
    summary(input: { projectPath: string }): Promise<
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
    dashboard(input: { projectPath: string; topN?: number }): Promise<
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
    create(input: { projectPath: string; segmentFrom: number; segmentTo: number; profileId?: string }): Promise<
      DcResultOrError<{ id: string; state: string; taskIds: string[]; progress: Record<string, number> }>
    >
    list(input: { projectPath: string }): Promise<
      DcResultOrError<
        {
          id: string
          state: string
          from: number
          to: number
          progress: { total: number; queued: number; running: number; done: number; failed: number; cancelled: number }
        }[]
      >
    >
    pause(input: { projectPath: string; id: string }): Promise<DcResultOrError<unknown>>
    resume(input: { projectPath: string; id: string }): Promise<DcResultOrError<unknown>>
  }
  generation: {
    list(input: { projectPath: string }): Promise<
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
    start(input: { projectPath: string; segmentNo: number; prompt: string; profileId?: string }): Promise<DcResultOrError<unknown>>
    cancel(input: { projectPath: string; id: string }): Promise<DcResultOrError<void>>
    retry(input: { projectPath: string; id: string }): Promise<DcResultOrError<void>>
    run(input: { projectPath: string }): Promise<
      DcResultOrError<{ processed: number; failed: number; retried?: number; cancelled: number }>
    >
    rerun(input: { projectPath: string; id: string }): Promise<DcResultOrError<{ id: string; version: number }>>
    recover(input: { projectPath: string }): Promise<DcResultOrError<{ interrupted: number }>>
    versions(input: { projectPath: string; segmentNo: number }): Promise<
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
    generateMissing(input: { projectPath: string }): Promise<DcResultOrError<AssetImageGenerationSummary>>
    onProgress(handler: (progress: AssetImageProgress) => void): () => void
    pick(input: { multiple?: boolean }): Promise<DcResultOrError<string[]>>
    bind(input: { projectPath: string; segmentNo: number; assetIds: string[] }): Promise<DcResultOrError<unknown>>
    gap(input: { projectPath: string }): Promise<DcResultOrError<{ segmentNo: number; reason: string }[]>>
    generate(input: {
      projectPath: string
      prompt: string
      segmentNo?: number
      references?: string[]
      kind?: 'generated' | 'character' | 'scene' | 'prop'
      name?: string
    }): Promise<
      DcResultOrError<{ assetId: string; path: string; sha256: string; references: number; referencesUsed: string[] }>
    >
    manifest(input: { projectPath: string; segmentNo: number; profileId?: string }): Promise<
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
        blocking?: { code: 'MISSING_SCENE'; message: string }
        capability: WorkflowCapabilityView & { profileId: string | null; profileName: string | null }
      }>
    >
    consistency(input: { projectPath: string }): Promise<
      DcResultOrError<{ issues: { level: string; code: string; message: string }[] }>
    >
  }
  prompt: {
    styles(): Promise<DcResultOrError<{ id: string; displayName: string; version: string; model?: string }[]>>
    render(input: { projectPath: string; styleId: string; no?: number }): Promise<
      DcResultOrError<{ files: string[]; segments: { no: number; text: string }[] }>
    >
    list(input: { projectPath: string }): Promise<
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
        }[]
      >
    >
    save(input: { projectPath: string; no: number; text: string }): Promise<
      DcResultOrError<{ no: number; text: string; rev: number; styleId: string | null; edited: boolean }>
    >
    diff(input: { projectPath: string; no: number }): Promise<
      DcResultOrError<{ fromRev: number; toRev: number; lines: { type: 'same' | 'add' | 'del'; text: string }[] }>
    >
    chatEdit(input: { projectPath: string; no: number; instruction: string }): Promise<
      DcResultOrError<{ no: number; text: string; rev: number; styleId: string | null; edited: boolean }>
    >
    setLevel(input: {
      projectPath: string
      level: 'simple' | 'emotion' | 'detailed' | null
      no?: number
    }): Promise<DcResultOrError<{ no: number | null; level: 'simple' | 'emotion' | 'detailed' | null; projectLevel: 'simple' | 'emotion' | 'detailed' }>>
    setGenre(input: { projectPath: string; no: number; genre: 'drama' | 'action' }): Promise<
      DcResultOrError<{ no: number; genre: 'drama' | 'action' }>
    >
    aiRerunPreview(input: {
      projectPath: string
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
    feedbackList(input: { projectPath: string; limit?: number }): Promise<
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
    consistency(input: { projectPath: string }): Promise<
      DcResultOrError<{
        issues: { level: string; code: string; message: string; segmentNo?: number }[]
        errors: number
        warnings: number
      }>
    >
    exportDraft(input: { projectPath: string }): Promise<DcResultOrError<{ file: string; segments: number }>>
  }
  storyboard: {
    generate(input: {
      projectPath: string
      mode: 'all' | 'batch'
      sceneFrom?: number
      sceneTo?: number
    }): Promise<DcResultOrError<{ segments: number; shots: number; totalSec: number; notes: string[] }>>
    get(input: { projectPath: string }): Promise<DcResultOrError<{ segments: unknown[] }>>
    save(input: { projectPath: string; shots: unknown[] }): Promise<
      DcResultOrError<{ segments: number; shots: number; totalSec: number; notes: string[] }>
    >
    validate(input: { projectPath: string }): Promise<
      DcResultOrError<{
        issues: { level: 'error' | 'warn' | 'info'; code: string; message: string }[]
        errors: number
        warnings: number
      }>
    >
    lock(input: { projectPath: string }): Promise<
      DcResultOrError<{ version: number; warnings: number; issues: unknown[] }>
    >
  }
  script: {
    importPath(input: { projectPath: string; sourcePath: string }): Promise<DcResultOrError<{ chars: number }>>
    seedDemo(input: { projectPath: string }): Promise<DcResultOrError<{ doc: unknown; structured: ScriptStructured; encoding: string }>>
    import(input: { projectPath: string }): Promise<DcResultOrError<{ doc: unknown; structured: ScriptStructured; encoding: string }>>
    get(input: { projectPath: string }): Promise<DcResultOrError<unknown>>
    extract(input: { projectPath: string }): Promise<DcResultOrError<ScriptExtraction>>
    transcribe(input: { projectPath: string; mediaPath: string }): Promise<DcResultOrError<{ text: string }>>
    reconcile(input: { projectPath: string; transcript: string }): Promise<
      DcResultOrError<{
        matched: { id: string }[]
        missing: { id: string; speaker: string; text: string }[]
        mismatched: { id: string; speaker: string; text: string; candidate: string }[]
        coverage: number
      }>
    >
    saveExtraction(input: { projectPath: string; extraction: ScriptExtraction }): Promise<DcResultOrError<ScriptExtraction>>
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
