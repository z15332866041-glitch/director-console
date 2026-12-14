export const IPC = {
  project: {
    create: 'dc:project:create',
    open: 'dc:project:open',
    close: 'dc:project:close',
    listRecent: 'dc:project:listRecent',
    pickDirectory: 'dc:project:pickDirectory'
  },
  episode: {
    list: 'dc:episode:list',
    create: 'dc:episode:create',
    rename: 'dc:episode:rename',
    remove: 'dc:episode:remove',
    reorder: 'dc:episode:reorder',
    setStatus: 'dc:episode:setStatus'
  },
  script: {
    import: 'dc:script:import',
    importPath: 'dc:script:importPath',
    importEpisodesConfirm: 'dc:script:importEpisodesConfirm',
    autoSplit: 'dc:script:autoSplit',
    seedDemo: 'dc:script:seedDemo',
    get: 'dc:script:get',
    extract: 'dc:script:extract',
    saveExtraction: 'dc:script:saveExtraction',
    reconcile: 'dc:script:reconcile',
    transcribe: 'dc:script:transcribe',
    parse: 'dc:script:parse',
    saveStructured: 'dc:script:saveStructured'
  },
  storyboard: {
    generate: 'dc:storyboard:generate',
    get: 'dc:storyboard:get',
    save: 'dc:storyboard:save',
    validate: 'dc:storyboard:validate',
    lock: 'dc:storyboard:lock'
  },
  storyboardFrame: {
    get: 'dc:storyboardFrame:get',
    setEnabled: 'dc:storyboardFrame:setEnabled',
    savePrompt: 'dc:storyboardFrame:savePrompt',
    setRefs: 'dc:storyboardFrame:setRefs',
    draftPrompt: 'dc:storyboardFrame:draftPrompt',
    generate: 'dc:storyboardFrame:generate',
    pick: 'dc:storyboardFrame:pick',
    apply: 'dc:storyboardFrame:apply',
    listEnabled: 'dc:storyboardFrame:listEnabled'
  },
  selfLearn: {
    getState: 'dc:selfLearn:getState',
    setEnabled: 'dc:selfLearn:setEnabled',
    review: 'dc:selfLearn:review',
    apply: 'dc:selfLearn:apply'
  },
  prompt: {
    render: 'dc:prompt:render',
    styles: 'dc:prompt:styles',
    list: 'dc:prompt:list',
    consistency: 'dc:prompt:consistency',
    exportDraft: 'dc:prompt:exportDraft',
    save: 'dc:prompt:save',
    deleteRev: 'dc:prompt:deleteRev',
    diff: 'dc:prompt:diff',
    chatEdit: 'dc:prompt:chatEdit',
    setLevel: 'dc:prompt:setLevel',
    setGenre: 'dc:prompt:setGenre',
    aiRerunPreview: 'dc:prompt:aiRerunPreview',
    commitRerun: 'dc:prompt:commitRerun',
    recordRerun: 'dc:prompt:recordRerun',
    feedbackList: 'dc:prompt:feedbackList'
  },
  asset: {
    list: 'dc:asset:list',
    upsert: 'dc:asset:upsert',
    match: 'dc:asset:match',
    bind: 'dc:asset:bind',
    gap: 'dc:asset:gap',
    generate: 'dc:asset:generate',
    generateMissing: 'dc:asset:generateMissing',
    generatePhase: 'dc:asset:generatePhase',
    generatePhaseTree: 'dc:asset:generatePhaseTree',
    generateSceneViews: 'dc:asset:generateSceneViews',
    savePhases: 'dc:asset:savePhases',
    updatePrompt: 'dc:asset:updatePrompt',
    pick: 'dc:asset:pick',
    removeImage: 'dc:asset:removeImage',
    setMainImage: 'dc:asset:setMainImage',
    uploadImage: 'dc:asset:uploadImage',
    manifest: 'dc:asset:manifest',
    consistency: 'dc:asset:consistency',
    exportGap: 'dc:asset:exportGap'
  },
  segment: {
    setRefOverride: 'dc:segment:setRefOverride',
    clearRefOverride: 'dc:segment:clearRefOverride'
  },
  workflow: {
    list: 'dc:workflow:list',
    import: 'dc:workflow:import',
    importPath: 'dc:workflow:importPath',
    importRemote: 'dc:workflow:importRemote',
    update: 'dc:workflow:update',
    setCapability: 'dc:workflow:setCapability'
  },
  engine: {
    ping: 'dc:engine:ping'
  },
  audit: {
    list: 'dc:audit:list'
  },
  cost: {
    summary: 'dc:cost:summary',
    setEstimate: 'dc:cost:setEstimate',
    dashboard: 'dc:cost:dashboard'
  },
  batch: {
    create: 'dc:batch:create',
    list: 'dc:batch:list',
    pause: 'dc:batch:pause',
    resume: 'dc:batch:resume'
  },
  generation: {
    preflight: 'dc:generation:preflight',
    start: 'dc:generation:start',
    startShot: 'dc:generation:startShot',
    pause: 'dc:generation:pause',
    cancel: 'dc:generation:cancel',
    list: 'dc:generation:list',
    retry: 'dc:generation:retry',
    run: 'dc:generation:run',
    rerun: 'dc:generation:rerun',
    recover: 'dc:generation:recover',
    versions: 'dc:generation:versions',
    promptDrift: 'dc:generation:promptDrift',
    openPath: 'dc:generation:openPath'
  },
  approval: {
    submit: 'dc:approval:submit',
    batch: 'dc:approval:batch',
    list: 'dc:approval:list',
    batchPass: 'dc:approval:batchPass'
  },
  export: {
    deliverables: 'dc:export:deliverables'
  },
  report: {
    generate: 'dc:report:generate',
    get: 'dc:report:get'
  },
  character: {
    list: 'dc:character:list',
    upsert: 'dc:character:upsert',
    setImportance: 'dc:character:setImportance',
    setNarrator: 'dc:character:setNarrator',
    generateViews: 'dc:character:generateViews',
    remove: 'dc:character:remove'
  },
  storySetting: {
    get: 'dc:storySetting:get',
    set: 'dc:storySetting:set',
    styleGet: 'dc:storySetting:styleGet',
    styleSet: 'dc:storySetting:styleSet'
  },
  agent: {
    chat: 'dc:agent:chat',
    execute: 'dc:agent:execute',
    runPlan: 'dc:agent:runPlan',
    paidAuth: 'dc:agent:paidAuth',
    grantPaid: 'dc:agent:grantPaid',
    history: 'dc:agent:history'
  },
  diagnostics: {
    run: 'dc:diagnostics:run',
    export: 'dc:diagnostics:export'
  },
  usage: {
    list: 'dc:usage:list',
    summary: 'dc:usage:summary'
  },
  qc: {
    run: 'dc:qc:run',
    getReport: 'dc:qc:getReport',
    ocrCheck: 'dc:qc:ocrCheck',
    ocrImage: 'dc:qc:ocrImage',
    ocrVideo: 'dc:qc:ocrVideo',
    faceCompare: 'dc:qc:faceCompare',
    faceCheck: 'dc:qc:faceCheck',
    vlmCheck: 'dc:qc:vlmCheck',
    setVlm: 'dc:qc:setVlm'
  },
  voice: {
    list: 'dc:voice:list',
    upsert: 'dc:voice:upsert',
    pick: 'dc:voice:pick',
    add: 'dc:voice:add',
    update: 'dc:voice:update',
    remove: 'dc:voice:remove',
    allocate: 'dc:voice:allocate',
    allocateAll: 'dc:voice:allocateAll',
    exportAudio: 'dc:voice:exportAudio',
    designPropose: 'dc:voice:designPropose',
    design: 'dc:voice:design',
    designAdopt: 'dc:voice:designAdopt',
    designDiscard: 'dc:voice:designDiscard',
    designList: 'dc:voice:designList',
    designPrune: 'dc:voice:designPrune'
  },
  settings: {
    listKeys: 'dc:settings:listKeys',
    setKey: 'dc:settings:setKey',
    deleteKey: 'dc:settings:deleteKey',
    testKey: 'dc:settings:testKey',
    getLlm: 'dc:settings:getLlm',
    setLlm: 'dc:settings:setLlm',
    llmPresets: 'dc:settings:llmPresets',
    providerCatalog: 'dc:settings:providerCatalog'
  },
  event: {
    progress: 'dc:event:progress',
    log: 'dc:event:log',
    grantAlert: 'dc:event:grantAlert'
  },
  app: {
    version: 'dc:app:version',
    isDev: 'dc:app:isDev',
    openExternal: 'dc:app:openExternal',
    revealPath: 'dc:app:revealPath'
  }
} as const

export type IpcChannel =
  | (typeof IPC)[keyof typeof IPC][keyof (typeof IPC)[keyof typeof IPC]]

export const ENGINE_METHODS = {
  asr: 'qc.asr',
  ocr: 'qc.ocr',
  face: 'qc.face',
  speaker: 'qc.speaker',
  mediaProbe: 'media.probe',
  health: 'health.ping'
} as const

export type EngineMethod = (typeof ENGINE_METHODS)[keyof typeof ENGINE_METHODS]
