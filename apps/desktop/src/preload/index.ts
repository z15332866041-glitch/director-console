import { contextBridge, ipcRenderer } from 'electron'
import type { IpcRendererEvent } from 'electron'
import { IPC } from '@dc/contracts/channels'

type DcResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { stage: string; code: string; message: string; hints?: string[]; retryable: boolean } }

async function invoke<T>(channel: string, ...args: unknown[]): Promise<DcResult<T>> {
  try {
    return (await ipcRenderer.invoke(channel, ...args)) as DcResult<T>
  } catch (e) {
    return {
      ok: false,
      error: {
        stage: 'local',
        code: 'NOT_FOUND',
        message: e instanceof Error ? e.message : String(e),
        retryable: false
      }
    }
  }
}

const api = {
  app: {
    getVersion: (): Promise<DcResult<string>> => invoke(IPC.app.version),
    isDev: (): Promise<DcResult<boolean>> => invoke(IPC.app.isDev),
    openExternal: (input: { url: string }): Promise<DcResult<void>> => invoke(IPC.app.openExternal, input),
    /** 在资源管理器里定位文件；传目录则直接打开该目录 */
    revealPath: (input: { projectPath: string; relPath: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.app.revealPath, input)
  },
  project: {
    create: (input: { name: string; path: string; aspect?: string; fps?: number }): Promise<DcResult<unknown>> =>
      invoke(IPC.project.create, input),
    open: (input: { path: string }): Promise<DcResult<unknown>> => invoke(IPC.project.open, input),
    close: (input: { path: string }): Promise<DcResult<void>> => invoke(IPC.project.close, input),
    listRecent: (): Promise<DcResult<unknown>> => invoke(IPC.project.listRecent),
    pickDirectory: (): Promise<DcResult<string>> => invoke(IPC.project.pickDirectory)
  },
  episode: {
    list: (input: { projectPath: string }): Promise<DcResult<unknown>> => invoke(IPC.episode.list, input),
    create: (input: {
      projectPath: string
      title?: string
      no?: number
      sourcePath?: string
    }): Promise<DcResult<unknown>> => invoke(IPC.episode.create, input),
    rename: (input: { projectPath: string; id: string; title: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.episode.rename, input),
    remove: (input: { projectPath: string; id: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.episode.remove, input),
    reorder: (input: { projectPath: string; ids: string[] }): Promise<DcResult<unknown>> =>
      invoke(IPC.episode.reorder, input),
    setStatus: (input: {
      projectPath: string
      id: string
      status: 'pending' | 'scripted' | 'storyboarded' | 'done'
    }): Promise<DcResult<unknown>> => invoke(IPC.episode.setStatus, input)
  },
  approval: {
    list: (input: { projectPath: string; episodeId?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.approval.list, input),
    submit: (input: {
      projectPath: string
      episodeId?: string
      segmentNo: number
      verdict: 'pass' | 'reject'
      note?: string
    }): Promise<DcResult<unknown>> => invoke(IPC.approval.submit, input),
    batchPass: (input: { projectPath: string; episodeId?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.approval.batchPass, input)
  },
  export: {
    deliverables: (input: { projectPath: string }): Promise<DcResult<unknown>> => invoke(IPC.export.deliverables, input)
  },
  report: {
    generate: (input: { projectPath: string; episodeId?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.report.generate, input),
    get: (input: { projectPath: string; episodeId?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.report.get, input)
  },
  character: {
    list: (input: { projectPath: string }): Promise<DcResult<unknown>> => invoke(IPC.character.list, input),
    upsert: (input: {
      projectPath: string
      name: string
      importance?: string
      aliases?: string[]
      appearance?: string
      notes?: string
    }): Promise<DcResult<unknown>> => invoke(IPC.character.upsert, input),
    setImportance: (input: { projectPath: string; name: string; importance: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.character.setImportance, input),
    setNarrator: (input: { projectPath: string; useLead: boolean }): Promise<DcResult<unknown>> =>
      invoke(IPC.character.setNarrator, input),
    generateViews: (input: {
      projectPath: string
      name: string
      variant: 'sheet'
      references?: string[]
      episodeId?: string
    }): Promise<DcResult<unknown>> => invoke(IPC.character.generateViews, input),
    remove: (input: { projectPath: string; id: string }): Promise<DcResult<unknown>> => invoke(IPC.character.remove, input)
  },
  storySetting: {
    get: (input: { projectPath: string }): Promise<DcResult<unknown>> => invoke(IPC.storySetting.get, input),
    set: (input: { projectPath: string; setting: Record<string, string | undefined> }): Promise<DcResult<unknown>> =>
      invoke(IPC.storySetting.set, input),
    styleGet: (input: { projectPath: string }): Promise<DcResult<unknown>> => invoke(IPC.storySetting.styleGet, input),
    styleSet: (input: { projectPath: string; style: Record<string, unknown> }): Promise<DcResult<unknown>> =>
      invoke(IPC.storySetting.styleSet, input)
  },
  agent: {
    chat: (input: { projectPath: string; message: string; episodeId?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.agent.chat, input),
    execute: (input: {
      projectPath: string
      tool: string
      args: Record<string, unknown>
      episodeId?: string
    }): Promise<DcResult<unknown>> => invoke(IPC.agent.execute, input),
    runPlan: (input: {
      projectPath: string
      steps: { tool: string; args: Record<string, unknown>; reason?: string }[]
      runId?: string
      episodeId?: string
    }): Promise<DcResult<unknown>> => invoke(IPC.agent.runPlan, input),
    paidAuth: (input: { projectPath: string }): Promise<DcResult<unknown>> => invoke(IPC.agent.paidAuth, input),
    grantPaid: (input: { projectPath: string; mode: 'once' | 'times' | 'always'; times?: number }): Promise<DcResult<unknown>> =>
      invoke(IPC.agent.grantPaid, input),
    history: (input: { projectPath: string }): Promise<DcResult<unknown>> => invoke(IPC.agent.history, input)
  },
  diagnostics: {
    run: (input: { projectPath?: string }): Promise<DcResult<unknown>> => invoke(IPC.diagnostics.run, input),
    export: (input: { projectPath?: string }): Promise<DcResult<unknown>> => invoke(IPC.diagnostics.export, input)
  },
  voice: {
    list: (input: { projectPath: string }): Promise<DcResult<unknown>> => invoke(IPC.voice.list, input),
    pick: (input: { multiple?: boolean }): Promise<DcResult<string[]>> => invoke(IPC.voice.pick, input),
    add: (input: {
      projectPath: string
      character: string
      sourcePath: string
      durationSec: number
      isLead?: boolean
      priority?: number
      notes?: string
    }): Promise<DcResult<unknown>> => invoke(IPC.voice.add, input),
    update: (input: { projectPath: string; id: string; isLead?: boolean; priority?: number; notes?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.voice.update, input),
    remove: (input: { projectPath: string; id: string }): Promise<DcResult<unknown>> => invoke(IPC.voice.remove, input),
    allocate: (input: {
      projectPath: string
      segmentNo: number
      episodeId?: string
      target?: 'h3' | 'seedance-2.0' | 'seedance-2.5'
      profileId?: string
    }): Promise<DcResult<unknown>> => invoke(IPC.voice.allocate, input),
    allocateAll: (input: { projectPath: string; target?: 'h3' | 'seedance-2.0' | 'seedance-2.5'; profileId?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.voice.allocateAll, input),
    exportAudio: (input: { projectPath: string; target?: 'h3' | 'seedance-2.0' | 'seedance-2.5' }): Promise<DcResult<unknown>> =>
      invoke(IPC.voice.exportAudio, input),
    designPropose: (input: { projectPath: string; characterId: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.voice.designPropose, input),
    design: (input: {
      projectPath: string
      characterId: string
      prompt: string
      previewText: string
      count?: number
      episodeId?: string
    }): Promise<DcResult<unknown>> => invoke(IPC.voice.design, input),
    designAdopt: (input: { projectPath: string; candidateId: string; durationSec: number }): Promise<DcResult<unknown>> =>
      invoke(IPC.voice.designAdopt, input),
    designDiscard: (input: { projectPath: string; candidateId: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.voice.designDiscard, input),
    designList: (input: { projectPath: string; characterId?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.voice.designList, input),
    designPrune: (input: { projectPath: string }): Promise<DcResult<unknown>> => invoke(IPC.voice.designPrune, input)
  },
  usage: {
    list: (input: {
      projectPath: string
      episodeId?: string
      kind?: 'llm' | 'image' | 'video' | 'voice'
      from?: string
      to?: string
      limit?: number
    }): Promise<DcResult<unknown>> => invoke(IPC.usage.list, input),
    summary: (input: { projectPath: string; episodeId?: string; from?: string; to?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.usage.summary, input)
  },
  qc: {
    ocrCheck: (input: { projectPath: string; json: string }): Promise<DcResult<unknown>> => invoke(IPC.qc.ocrCheck, input),
    ocrImage: (input: { projectPath: string; imagePath: string }): Promise<DcResult<unknown>> => invoke(IPC.qc.ocrImage, input),
    ocrVideo: (input: { projectPath: string; videoPath: string; fps?: number }): Promise<DcResult<unknown>> =>
      invoke(IPC.qc.ocrVideo, input),
    faceCompare: (input: { projectPath: string; a: string; b: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.qc.faceCompare, input),
    faceCheck: (input: { projectPath: string; json: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.qc.faceCheck, input),
    setVlm: (input: { projectPath: string; enabled: boolean; costPerCheck?: number }): Promise<DcResult<unknown>> =>
      invoke(IPC.qc.setVlm, input),
    vlmCheck: (input: { projectPath: string; images: string[] }): Promise<DcResult<unknown>> =>
      invoke(IPC.qc.vlmCheck, input)
  },
  engine: {
    ping: (): Promise<DcResult<unknown>> => invoke(IPC.engine.ping)
  },
  audit: {
    list: (input: { projectPath: string; action?: string; limit?: number }): Promise<DcResult<unknown>> =>
      invoke(IPC.audit.list, input)
  },
  preflight: {
    check: (input: {
      projectPath: string
      episodeId?: string
      segmentFrom?: number
      segmentTo?: number
      profileId?: string
    }): Promise<DcResult<unknown>> => invoke(IPC.generation.preflight, input)
  },
  cost: {
    summary: (input: { projectPath: string; episodeId?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.cost.summary, input),
    setEstimate: (input: { projectPath: string; perTask?: number; budget?: number }): Promise<DcResult<unknown>> =>
      invoke(IPC.cost.setEstimate, input),
    dashboard: (input: { projectPath: string; episodeId?: string; topN?: number }): Promise<DcResult<unknown>> =>
      invoke(IPC.cost.dashboard, input)
  },
  batch: {
    create: (input: {
      projectPath: string
      episodeId?: string
      segmentFrom: number
      segmentTo: number
      profileId?: string
    }): Promise<DcResult<unknown>> => invoke(IPC.batch.create, input),
    list: (input: { projectPath: string }): Promise<DcResult<unknown>> => invoke(IPC.batch.list, input),
    pause: (input: { projectPath: string; id: string }): Promise<DcResult<unknown>> => invoke(IPC.batch.pause, input),
    resume: (input: { projectPath: string; id: string }): Promise<DcResult<unknown>> => invoke(IPC.batch.resume, input)
  },
  generation: {
    list: (input: { projectPath: string; episodeId?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.generation.list, input),
    start: (input: {
      projectPath: string
      episodeId?: string
      segmentNo: number
      prompt: string
      profileId?: string
    }): Promise<DcResult<unknown>> => invoke(IPC.generation.start, input),
    /** 重跑前判断提示词是否改过（和上一版成片用的那份比） */
    promptDrift: (input: {
      projectPath: string
      episodeId?: string
      segmentNo: number
    }): Promise<DcResult<unknown>> => invoke(IPC.generation.promptDrift, input),
    /** 分镜图单镜头生成：参考图 = 已确认分镜图 → 手选资产 */
    startShot: (input: {
      projectPath: string
      shotId: string
      prompt?: string
      profileId?: string
    }): Promise<DcResult<unknown>> => invoke(IPC.generation.startShot, input),
    cancel: (input: { projectPath: string; id: string }): Promise<DcResult<void>> => invoke(IPC.generation.cancel, input),
    retry: (input: { projectPath: string; id: string }): Promise<DcResult<void>> => invoke(IPC.generation.retry, input),
    run: (input: { projectPath: string; episodeId?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.generation.run, input),
    rerun: (input: { projectPath: string; id: string }): Promise<DcResult<unknown>> => invoke(IPC.generation.rerun, input),
    recover: (input: { projectPath: string }): Promise<DcResult<unknown>> => invoke(IPC.generation.recover, input),
    versions: (input: { projectPath: string; episodeId?: string; segmentNo: number }): Promise<DcResult<unknown>> =>
      invoke(IPC.generation.versions, input),
    openPath: (input: { projectPath: string; relPath: string }): Promise<DcResult<void>> =>
      invoke(IPC.generation.openPath, input)
  },
  workflow: {
    list: (input: { projectPath: string }): Promise<DcResult<unknown>> => invoke(IPC.workflow.list, input),
    import: (input: { projectPath: string; name: string; workflowId: string; graphJson: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.workflow.import, input),
    importPath: (input: { projectPath: string; name: string; workflowId: string; filePath: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.workflow.importPath, input),
    importRemote: (input: { projectPath: string; name: string; workflowId: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.workflow.importRemote, input),
    update: (input: { projectPath: string; id: string; slots: unknown[] }): Promise<DcResult<unknown>> =>
      invoke(IPC.workflow.update, input),
    setCapability: (input: {
      projectPath: string
      id: string
      capability: { maxImages?: number; maxAudioClips?: number; maxAudioSeconds?: number }
    }): Promise<DcResult<unknown>> => invoke(IPC.workflow.setCapability, input)
  },
  asset: {
    list: (input: { projectPath: string }): Promise<DcResult<unknown>> => invoke(IPC.asset.list, input),
    upsert: (input: { projectPath: string; kind: string; name: string; filePath?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.asset.upsert, input),
    bind: (input: {
      projectPath: string
      segmentNo: number
      episodeId?: string
      assetIds: string[]
    }): Promise<DcResult<unknown>> => invoke(IPC.asset.bind, input),
    gap: (input: { projectPath: string }): Promise<DcResult<unknown>> => invoke(IPC.asset.gap, input),
    pick: (input: { multiple?: boolean }): Promise<DcResult<unknown>> => invoke(IPC.asset.pick, input),
    removeImage: (input: { projectPath: string; assetId: string; path: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.asset.removeImage, input),
    setMainImage: (input: { projectPath: string; assetId: string; path: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.asset.setMainImage, input),
    uploadImage: (input: {
      projectPath: string
      assetId: string
      /** 不传时由主进程弹系统选图框 */
      sourcePath?: string
    }): Promise<DcResult<unknown>> => invoke(IPC.asset.uploadImage, input),
    generate: (input: {
      projectPath: string
      prompt: string
      segmentNo?: number
      references?: string[]
      kind?: 'generated' | 'character' | 'scene' | 'prop'
      name?: string
      ratio?: string
      size?: '1K' | '2K' | '4K'
      episodeId?: string
    }): Promise<DcResult<unknown>> => invoke(IPC.asset.generate, input),
    generateMissing: (input: {
      projectPath: string
      episodeId?: string
      ratio?: string
      size?: '1K' | '2K' | '4K'
    }): Promise<DcResult<unknown>> => invoke(IPC.asset.generateMissing, input),
    generatePhase: (input: {
      projectPath: string
      kind: 'character' | 'scene'
      name: string
      phaseId: string
      references?: string[]
      ratio?: string
      size?: '1K' | '2K' | '4K'
      episodeId?: string
    }): Promise<DcResult<unknown>> => invoke(IPC.asset.generatePhase, input),
    generatePhaseTree: (input: {
      projectPath: string
      kind: 'character' | 'scene'
      name: string
      references?: string[]
      ratio?: string
      size?: '1K' | '2K' | '4K'
      episodeId?: string
    }): Promise<DcResult<unknown>> => invoke(IPC.asset.generatePhaseTree, input),
    generateSceneViews: (input: { projectPath: string; name: string; episodeId?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.asset.generateSceneViews, input),
    savePhases: (input: {
      projectPath: string
      assetId: string
      phases: { id: string; name: string; parentId?: string; prompt: string; trigger?: string }[]
      coverPhaseId?: string | null
    }): Promise<DcResult<unknown>> => invoke(IPC.asset.savePhases, input),
    updatePrompt: (input: { projectPath: string; assetId: string; prompt: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.asset.updatePrompt, input),
    onProgress: (handler: (payload: unknown) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, payload: unknown): void => handler(payload)
      ipcRenderer.on(IPC.event.progress, listener)
      return () => {
        ipcRenderer.removeListener(IPC.event.progress, listener)
      }
    },
    manifest: (input: {
      projectPath: string
      segmentNo: number
      episodeId?: string
      profileId?: string
      phaseHints?: { assetName: string; phaseId: string }[]
    }): Promise<DcResult<unknown>> => invoke(IPC.asset.manifest, input),
    consistency: (input: { projectPath: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.asset.consistency, input)
  },
  segment: {
    /** 段级手动参考图覆盖：保存后完全覆盖自动解析；空数组 = 恢复自动 */
    setRefOverride: (input: {
      projectPath: string
      segmentNo: number
      episodeId?: string
      refs: { assetId: string; name: string; path: string; phaseId?: string }[]
    }): Promise<DcResult<unknown>> => invoke(IPC.segment.setRefOverride, input),
    clearRefOverride: (input: {
      projectPath: string
      segmentNo: number
      episodeId?: string
    }): Promise<DcResult<unknown>> => invoke(IPC.segment.clearRefOverride, input)
  },
  selfLearn: {
    getState: (input: { projectPath: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.selfLearn.getState, input),
    setEnabled: (input: { projectPath: string; enabled: boolean }): Promise<DcResult<unknown>> =>
      invoke(IPC.selfLearn.setEnabled, input),
    review: (input: {
      projectPath: string
      episodeId?: string
      segmentNo: number
      videoPath: string
      prompt: string
      durationSec?: number
    }): Promise<DcResult<unknown>> => invoke(IPC.selfLearn.review, input),
    apply: (input: {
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
    }): Promise<DcResult<unknown>> => invoke(IPC.selfLearn.apply, input)
  },
  prompt: {
    styles: (): Promise<DcResult<unknown>> => invoke(IPC.prompt.styles),
    render: (input: { projectPath: string; episodeId?: string; styleId: string; no?: number }): Promise<DcResult<unknown>> =>
      invoke(IPC.prompt.render, input),
    list: (input: { projectPath: string; episodeId?: string }): Promise<DcResult<unknown>> => invoke(IPC.prompt.list, input),
    save: (input: { projectPath: string; episodeId?: string; no: number; text: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.prompt.save, input),
    deleteRev: (input: { projectPath: string; episodeId?: string; no: number; rev: number }): Promise<DcResult<unknown>> =>
      invoke(IPC.prompt.deleteRev, input),
    diff: (input: { projectPath: string; episodeId?: string; no: number }): Promise<DcResult<unknown>> =>
      invoke(IPC.prompt.diff, input),
    consistency: (input: { projectPath: string; episodeId?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.prompt.consistency, input),
    exportDraft: (input: { projectPath: string; episodeId?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.prompt.exportDraft, input),
    chatEdit: (input: {
      projectPath: string
      episodeId?: string
      no: number
      instruction: string
    }): Promise<DcResult<unknown>> => invoke(IPC.prompt.chatEdit, input),
    setLevel: (input: {
      projectPath: string
      episodeId?: string
      level: 'simple' | 'emotion' | 'detailed' | null
      no?: number
    }): Promise<DcResult<unknown>> => invoke(IPC.prompt.setLevel, input),
    setGenre: (input: {
      projectPath: string
      episodeId?: string
      no: number
      genre: 'drama' | 'action'
    }): Promise<DcResult<unknown>> => invoke(IPC.prompt.setGenre, input),
    aiRerunPreview: (input: {
      projectPath: string
      episodeId?: string
      no: number
      issue: string
      desired?: string
      shotNo?: number | null
      atSec?: number | null
    }): Promise<DcResult<unknown>> => invoke(IPC.prompt.aiRerunPreview, input),
    commitRerun: (input: {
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
    }): Promise<DcResult<unknown>> => invoke(IPC.prompt.commitRerun, input),
    recordRerun: (input: {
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
    }): Promise<DcResult<unknown>> => invoke(IPC.prompt.recordRerun, input),
    feedbackList: (input: { projectPath: string; episodeId?: string; limit?: number }): Promise<DcResult<unknown>> =>
      invoke(IPC.prompt.feedbackList, input)
  },
  storyboard: {
    generate: (input: {
      projectPath: string
      episodeId?: string
      mode: 'all' | 'batch'
      sceneFrom?: number
      sceneTo?: number
      durationPreset?: '60s' | '120_180s' | 'unlimited'
    }): Promise<DcResult<unknown>> => invoke(IPC.storyboard.generate, input),
    get: (input: { projectPath: string; episodeId?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.storyboard.get, input),
    save: (input: { projectPath: string; episodeId?: string; shots: unknown[] }): Promise<DcResult<unknown>> =>
      invoke(IPC.storyboard.save, input),
    validate: (input: { projectPath: string; episodeId?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.storyboard.validate, input),
    lock: (input: { projectPath: string; episodeId?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.storyboard.lock, input)
  },
  storyboardFrame: {
    get: (input: { projectPath: string; shotId: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.storyboardFrame.get, input),
    setEnabled: (input: { projectPath: string; shotId: string; enabled: boolean }): Promise<DcResult<unknown>> =>
      invoke(IPC.storyboardFrame.setEnabled, input),
    savePrompt: (input: { projectPath: string; shotId: string; prompt: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.storyboardFrame.savePrompt, input),
    setRefs: (input: { projectPath: string; shotId: string; assetIds: string[] }): Promise<DcResult<unknown>> =>
      invoke(IPC.storyboardFrame.setRefs, input),
    draftPrompt: (input: { projectPath: string; shotId: string; idea: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.storyboardFrame.draftPrompt, input),
    generate: (input: { projectPath: string; shotId: string; count: number }): Promise<DcResult<unknown>> =>
      invoke(IPC.storyboardFrame.generate, input),
    pick: (input: { projectPath: string; shotId: string; path: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.storyboardFrame.pick, input),
    apply: (input: { projectPath: string; shotId: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.storyboardFrame.apply, input),
    listEnabled: (input: { projectPath: string; episodeId?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.storyboardFrame.listEnabled, input)
  },
  script: {
    import: (input: { projectPath: string; episodeId?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.script.import, input),
    importPath: (input: {
      projectPath: string
      sourcePath: string
      confirm?: boolean
      episodeId?: string
    }): Promise<DcResult<unknown>> => invoke(IPC.script.importPath, input),
    importEpisodesConfirm: (input: {
      projectPath: string
      episodes: { no: number; title: string; text: string }[]
      sourcePath?: string
      encoding?: string
    }): Promise<DcResult<unknown>> => invoke(IPC.script.importEpisodesConfirm, input),
    autoSplit: (input: {
      projectPath: string
      episodeId?: string
      durationPreset?: '60s' | '120_180s' | 'unlimited'
    }): Promise<DcResult<unknown>> => invoke(IPC.script.autoSplit, input),
    seedDemo: (input: { projectPath: string; episodeId?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.script.seedDemo, input),
    get: (input: { projectPath: string; episodeId?: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.script.get, input),
    extract: (input: {
      projectPath: string
      episodeId?: string
      paceMode?: 'drama' | 'infoflow'
      durationPreset?: '60s' | '120_180s' | 'unlimited'
    }): Promise<DcResult<unknown>> => invoke(IPC.script.extract, input),
    reconcile: (input: { projectPath: string; transcript: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.script.reconcile, input),
    transcribe: (input: { projectPath: string; mediaPath: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.script.transcribe, input),
    saveExtraction: (input: { projectPath: string; episodeId?: string; extraction: unknown }): Promise<DcResult<unknown>> =>
      invoke(IPC.script.saveExtraction, input)
  },
  settings: {
    listKeys: (): Promise<DcResult<unknown>> => invoke(IPC.settings.listKeys),
    setKey: (input: { provider: string; key: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.settings.setKey, input),
    deleteKey: (input: { provider: string }): Promise<DcResult<void>> =>
      invoke(IPC.settings.deleteKey, input),
    testKey: (input: { provider: string }): Promise<DcResult<unknown>> =>
      invoke(IPC.settings.testKey, input),
    getLlm: (): Promise<DcResult<unknown>> => invoke(IPC.settings.getLlm),
    setLlm: (input: {
      provider?: string
      baseUrl?: string
      model?: string
      vlmModel?: string
      headers?: Record<string, string>
      proxy?: string
      imageProvider?: string
      imageModel?: string
      imageBaseUrl?: string
      imageHeaders?: Record<string, string>
      imageKeyProvider?: string
      videoProvider?: string
      videoBaseUrl?: string
      videoHeaders?: Record<string, string>
      videoKeyProvider?: string
      videoInstanceType?: 'default' | 'plus' | 'ultra'
      videoDynamicPruneSlots?: boolean
      audioProvider?: string
      audioBaseUrl?: string
    }): Promise<DcResult<unknown>> => invoke(IPC.settings.setLlm, input),
    llmPresets: (): Promise<DcResult<unknown>> => invoke(IPC.settings.llmPresets),
    providerCatalog: (): Promise<DcResult<unknown>> => invoke(IPC.settings.providerCatalog)
  }
}

contextBridge.exposeInMainWorld('dc', Object.freeze(api))
