/**
 * 真机链路验收（Electron 应用 + 本地 mock LLM/生图，不花钱）：
 * 导入剧本 → 抽取角色 3 阶段（A 根 / B 子 / D 子子）→ 资产无图也能看到阶段 →
 * 串行生成 A、B、D（B 用 A 的图、D 用 B 的图作参考）→ 分镜台词命中「受伤 / 重伤」→
 * manifest 按阶段取图、phaseHints 优先、无命中回退根阶段。
 *
 * 用法：node scripts/verify-phases.mjs
 * 证据写到 _tmp/phases-e2e.json。
 */
import { spawn } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const appDir = join(root, 'apps', 'desktop')
const electron = join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe')
const evidenceFile = join(root, '_tmp', 'phases-e2e.json')

/* ---------- 每次生成返回不同内容的小 PNG，便于用 sha256 证明参考图是哪一张 ---------- */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let c = 0xffffffff
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'latin1')
  const body = Buffer.concat([typeBuf, data])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([length, body, crc])
}

function pngFor(text) {
  const digest = createHash('sha256').update(text).digest()
  const width = 8
  const height = 8
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1)
    raw[row] = 0
    for (let x = 0; x < width; x++) {
      const at = row + 1 + x * 4
      raw[at] = digest[0]
      raw[at + 1] = digest[1]
      raw[at + 2] = digest[2]
      raw[at + 3] = 255
    }
  }
  const textChunk = pngChunk('tEXt', Buffer.from(`Comment\0${text.slice(0, 180)}`, 'latin1'))
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    textChunk,
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

/* ---------- mock 剧本 / 分镜 / 抽取 ---------- */
const EXTRACTION = {
  docType: 'prose',
  setting: { era: '1990年代', country: '中国', region: '北方小城', note: '市井现实' },
  characters: [
    {
      name: '赵建飞',
      aliases: [],
      appearance: '中国人，东亚面孔，40岁男性，方脸，短寸头，深灰夹克',
      phases: [
        { name: 'A', prompt: '四十岁男性，深灰夹克，短寸头，站姿笔直' },
        { name: 'B', prompt: '左脸擦伤，夹克破口，脸色苍白', parentName: 'A', trigger: '受伤' },
        { name: 'D', prompt: '绷带缠头，血迹干涸，站立不稳', parentName: 'B', trigger: '重伤' }
      ]
    }
  ],
  scenes: [
    { name: '客厅', prompt: '1990年代北方小城客厅，木家具，暖光，水泥地', timeOfDay: ['day'] },
    {
      name: '医院走廊',
      prompt: '1990年代医院走廊，白墙，长椅，日光灯',
      timeOfDay: ['day'],
      phases: [
        { name: 'S0', prompt: '白墙，长椅整齐，日光灯' },
        { name: 'S1', prompt: '墙面破洞，长椅翻倒，灯管碎裂', parentName: 'S0', trigger: '砸' }
      ]
    },
    { name: '街头', prompt: '1990年代北方小城街头，砖墙，自行车，阴天', timeOfDay: ['day'] }
  ],
  props: [],
  dialogue: [
    { id: 'd1', sceneIndex: 1, speaker: '赵建飞', text: '你受伤了？', kind: 'dialogue' },
    { id: 'd2', sceneIndex: 2, speaker: '赵建飞', text: '我重伤倒地，别管我。', kind: 'dialogue' },
    { id: 'd3', sceneIndex: 3, speaker: '赵建飞', text: '我回来了。', kind: 'dialogue' }
  ],
  suggestions: []
}

const STORYBOARD = {
  shots: [
    { sceneIndex: 1, size: '中景', camera: '固定', visual: '赵建飞站在客厅门口', line: '你受伤了？', speaker: '赵建飞', durSec: 10 },
    { sceneIndex: 2, size: '近景', camera: '固定', visual: '赵建飞靠在医院走廊的长椅上', line: '我重伤倒地，别管我。', speaker: '赵建飞', durSec: 10 },
    { sceneIndex: 3, size: '中景', camera: '固定', visual: '赵建飞走在街头', line: '我回来了。', speaker: '赵建飞', durSec: 10 }
  ],
  notes: []
}

const calls = { llm: [], images: [] }

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function splitMultipart(buf, boundary) {
  const sep = Buffer.from(`--${boundary}`)
  const parts = []
  let index = buf.indexOf(sep)
  while (index >= 0) {
    const start = index + sep.length
    if (buf.slice(start, start + 2).toString('latin1') === '--') break
    const next = buf.indexOf(sep, start)
    if (next < 0) break
    parts.push(buf.slice(start + 2, next - 2))
    index = next
  }
  return parts
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

const server = createServer(async (req, res) => {
  const body = await readBody(req)
  const url = req.url ?? ''
  if (url.endsWith('/chat/completions')) {
    const payload = JSON.parse(body.toString('utf8'))
    const system = payload.messages?.find((message) => message.role === 'system')?.content ?? ''
    calls.llm.push({ url, system: system.slice(0, 24) })
    const content = system.includes('短剧剧本结构化助手')
      ? JSON.stringify(EXTRACTION)
      : system.includes('短剧分镜师')
        ? JSON.stringify(STORYBOARD)
        : '{}'
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }))
    return
  }
  if (url.endsWith('/images/generations')) {
    const payload = JSON.parse(body.toString('utf8'))
    const prompt = payload.prompt ?? ''
    calls.images.push({ route: 'generations', prompt, refs: 0, refHashes: [], refBytes: [] })
    await sleep(120)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: pngFor(prompt).toString('base64') }] }))
    return
  }
  if (url.endsWith('/images/edits')) {
    const contentType = req.headers['content-type'] ?? ''
    const boundary = /boundary=(?:"([^"]+)"|([^;]+))/.exec(contentType)
    let prompt = ''
    const refHashes = []
    const refBytes = []
    if (boundary) {
      for (const part of splitMultipart(body, boundary[1] ?? boundary[2])) {
        const splitAt = part.indexOf('\r\n\r\n')
        if (splitAt < 0) continue
        const headers = part.slice(0, splitAt).toString('latin1')
        const content = part.slice(splitAt + 4)
        const name = /name="([^"]+)"/.exec(headers)?.[1] ?? ''
        if (name === 'prompt') prompt = content.toString('utf8')
        if (name === 'image[]' || name === 'image') {
          refHashes.push(sha256(content))
          refBytes.push(content.length)
        }
      }
    }
    calls.images.push({ route: 'edits', prompt, refs: refHashes.length, refHashes, refBytes })
    await sleep(120)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: pngFor(prompt).toString('base64') }] }))
    return
  }
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end('{}')
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function findTarget() {
  const deadline = Date.now() + 40000
  while (Date.now() < deadline) {
    try {
      const list = await fetch('http://127.0.0.1:9346/json/list').then((response) => response.json())
      const page = list.find((item) => item.type === 'page' && item.webSocketDebuggerUrl)
      if (page) return page.webSocketDebuggerUrl
    } catch {
      // 应用还在启动
    }
    await sleep(300)
  }
  throw new Error('等待 Electron 调试端口超时')
}

async function main() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const baseUrl = `http://127.0.0.1:${port}/v1`

  const workRoot = mkdtempSync(join(tmpdir(), 'dc-e2e-phases-'))
  const projectPath = join(workRoot, 'proj')
  const userData = join(workRoot, 'userdata')
  const scriptPath = join(workRoot, '剧本.txt')
  mkdirSync(userData, { recursive: true })
  writeFileSync(
    scriptPath,
    ['第1场 客厅 日', '赵建飞：你受伤了？', '第2场 医院走廊 日', '赵建飞：我重伤倒地，别管我。', '第3场 街头 日', '赵建飞：我回来了。'].join('\n'),
    'utf8'
  )

  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  const child = spawn(electron, [appDir, '--no-sandbox', `--user-data-dir=${userData}`, '--remote-debugging-port=9346'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const logs = []
  child.stdout.on('data', (chunk) => logs.push(String(chunk)))
  child.stderr.on('data', (chunk) => logs.push(String(chunk)))

  const pageUrl = await findTarget()
  const ws = new WebSocket(pageUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = () => reject(new Error('CDP WebSocket 连接失败'))
  })
  let id = 0
  const pending = new Map()
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data)
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message)
      pending.delete(message.id)
    }
  }
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const mid = ++id
      pending.set(mid, (message) => (message.error ? reject(new Error(message.error.message)) : resolve(message.result)))
      ws.send(JSON.stringify({ id: mid, method, params }))
    })
  await send('Runtime.enable')
  await sleep(1500)

  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text
      throw new Error(`页面执行失败：${detail}`)
    }
    return result.result?.value
  }

  async function invoke(expr) {
    return evaluate(`(async () => { ${expr} })()`)
  }

  const settings = await invoke(`
    const cfg = await window.dc.settings.setLlm({
      provider: 'openai',
      baseUrl: ${JSON.stringify(baseUrl)},
      model: 'mock-llm',
      imageProvider: 'openai-images',
      imageBaseUrl: ${JSON.stringify(baseUrl)},
      imageModel: 'mock-image'
    });
    if (!cfg.ok) throw new Error('setLlm: ' + JSON.stringify(cfg.error));
    const key = await window.dc.settings.setKey({ provider: 'openai', key: 'mock-key-12345' });
    if (!key.ok) throw new Error('setKey: ' + JSON.stringify(key.error));
    return { imageProvider: cfg.data.imageProvider, imageBaseUrl: cfg.data.imageBaseUrl };
  `)

  const created = await invoke(`
    const r = await window.dc.project.create({ name: '阶段验收', path: ${JSON.stringify(projectPath)} });
    if (!r.ok) throw new Error('project.create: ' + JSON.stringify(r.error));
    return r.data.project ? { id: r.data.project.id } : { id: null };
  `)

  const imported = await invoke(`
    const r = await window.dc.script.importPath({ projectPath: ${JSON.stringify(projectPath)}, sourcePath: ${JSON.stringify(scriptPath)} });
    if (!r.ok) throw new Error('script.importPath: ' + JSON.stringify(r.error));
    return { scenes: r.data.structured.scenes.length };
  `)

  const extraction = await invoke(`
    const r = await window.dc.script.extract({ projectPath: ${JSON.stringify(projectPath)} });
    if (!r.ok) throw new Error('script.extract: ' + JSON.stringify(r.error));
    return { phases: (r.data.characters[0]?.phases ?? []).map((p) => ({ name: p.name, parentName: p.parentName, trigger: p.trigger })) };
  `)

  const assetsAfterExtract = await invoke(`
    const r = await window.dc.asset.list({ projectPath: ${JSON.stringify(projectPath)} });
    if (!r.ok) throw new Error('asset.list: ' + JSON.stringify(r.error));
    return r.data.map((a) => ({ id: a.id, kind: a.kind, name: a.name, images: a.images.length, phases: (a.features?.phases ?? []).map((p) => ({ id: p.id, name: p.name, parentId: p.parentId, prompt: p.prompt, trigger: p.trigger })) }));
  `)

  const character = assetsAfterExtract.find((asset) => asset.kind === 'character' && asset.name === '赵建飞')
  const phaseIds = {}
  for (const phase of character?.phases ?? []) phaseIds[phase.name] = phase.id
  if (!phaseIds.A || !phaseIds.B || !phaseIds.D) {
    throw new Error(`抽取后没有拿到 3 个阶段：${JSON.stringify(assetsAfterExtract)}`)
  }

  // 先生成 D：父阶段 B 没图，必须被阻塞且给中文可执行提示
  const blocked = await invoke(`
    const r = await window.dc.asset.generatePhase({ projectPath: ${JSON.stringify(projectPath)}, kind: 'character', name: '赵建飞', phaseId: ${JSON.stringify(phaseIds.D)} });
    return r.ok ? { ok: true } : { ok: false, message: r.error.message };
  `)

  const generateOne = (phaseId) =>
    invoke(`
      const r = await window.dc.asset.generatePhase({ projectPath: ${JSON.stringify(projectPath)}, kind: 'character', name: '赵建飞', phaseId: ${JSON.stringify(phaseId)} });
      if (!r.ok) throw new Error('generatePhase: ' + JSON.stringify(r.error));
      return { phaseId: r.data.phaseId, phaseName: r.data.phaseName, path: r.data.path, references: r.data.references };
    `)

  const generatedA = await generateOne(phaseIds.A)
  const generatedB = await generateOne(phaseIds.B)
  const generatedD = await generateOne(phaseIds.D)

  const assetsAfterGenerate = await invoke(`
    const r = await window.dc.asset.list({ projectPath: ${JSON.stringify(projectPath)} });
    if (!r.ok) throw new Error('asset.list: ' + JSON.stringify(r.error));
    const a = r.data.find((x) => x.kind === 'character' && x.name === '赵建飞');
    return {
      images: (a?.images ?? []).map((i) => ({ path: i.path, phaseId: i.phaseId })),
      phaseImages: a?.features?.phaseImages ?? {},
      phases: (a?.features?.phases ?? []).map((p) => ({ id: p.id, name: p.name, parentId: p.parentId }))
    };
  `)

  const storyboard = await invoke(`
    const r = await window.dc.storyboard.generate({ projectPath: ${JSON.stringify(projectPath)}, mode: 'all' });
    if (!r.ok) throw new Error('storyboard.generate: ' + JSON.stringify(r.error));
    const got = await window.dc.storyboard.get({ projectPath: ${JSON.stringify(projectPath)} });
    if (!got.ok) throw new Error('storyboard.get: ' + JSON.stringify(got.error));
    return got.data.segments.map((s) => ({ no: s.no, scene: s.scene, lines: s.shots.map((shot) => shot.line).filter(Boolean) }));
  `)

  const manifests = await invoke(`
    const out = [];
    for (const segment of ${JSON.stringify(storyboard.map((s) => s.no))}) {
      const r = await window.dc.asset.manifest({ projectPath: ${JSON.stringify(projectPath)}, segmentNo: segment });
      if (!r.ok) throw new Error('asset.manifest: ' + JSON.stringify(r.error));
      out.push({ segmentNo: segment, refs: r.data.refs.map((ref) => ({ name: ref.name, path: ref.path, source: ref.source, exists: ref.exists })), warnings: r.data.warnings });
    }
    const hinted = await window.dc.asset.manifest({ projectPath: ${JSON.stringify(projectPath)}, segmentNo: 1, phaseHints: [{ assetName: '赵建飞', phaseId: ${JSON.stringify(phaseIds.A)} }] });
    if (!hinted.ok) throw new Error('asset.manifest hint: ' + JSON.stringify(hinted.error));
    const unknown = await window.dc.asset.manifest({ projectPath: ${JSON.stringify(projectPath)}, segmentNo: 1, phaseHints: [{ assetName: '赵建飞', phaseId: 'missing-phase' }] });
    if (!unknown.ok) throw new Error('asset.manifest unknown hint: ' + JSON.stringify(unknown.error));
    return {
      base: out,
      hinted: hinted.data.refs.map((ref) => ({ name: ref.name, path: ref.path, source: ref.source })),
      unknownHint: { refs: unknown.data.refs.map((ref) => ({ name: ref.name, path: ref.path, source: ref.source })), warnings: unknown.data.warnings }
    };
  `)

  // 一键按树串行（场景 2 阶段）：先根后子、成功落图
  const sceneTree = await invoke(`
    const list = await window.dc.asset.list({ projectPath: ${JSON.stringify(projectPath)} });
    if (!list.ok) throw new Error('asset.list: ' + JSON.stringify(list.error));
    const scene = (list.data ?? []).find((a) => a.kind === 'scene' && a.name === '医院走廊');
    if (!scene) throw new Error('找不到场景资产 医院走廊');
    const r = await window.dc.asset.generatePhaseTree({ projectPath: ${JSON.stringify(projectPath)}, kind: 'scene', name: '医院走廊' });
    if (!r.ok) throw new Error('generatePhaseTree: ' + JSON.stringify(r.error));
    const after = await window.dc.asset.list({ projectPath: ${JSON.stringify(projectPath)} });
    const sceneAfter = (after.data ?? []).find((a) => a.kind === 'scene' && a.name === '医院走廊');
    return {
      phaseNames: (scene.features?.phases ?? []).map((p) => p.name),
      summary: { total: r.data.total, generated: r.data.generated, failed: r.data.failed, skipped: r.data.skipped },
      items: r.data.items.map((item) => ({ phaseName: item.phaseName, status: item.status })),
      images: (sceneAfter?.images ?? []).map((image) => ({ phaseId: image.phaseId }))
    };
  `)

  ws.close()
  child.kill()
  server.close()

  const shaOf = (relPath) => sha256(readFileSync(join(projectPath, relPath)))
  const bImage = assetsAfterGenerate.images.find((image) => image.phaseId === phaseIds.B)
  const dImage = assetsAfterGenerate.images.find((image) => image.phaseId === phaseIds.D)
  const aImage = assetsAfterGenerate.images.find((image) => image.phaseId === phaseIds.A)
  const editCalls = calls.images.filter((call) => call.route === 'edits')
  const bCall = editCalls[0]
  const dCall = editCalls[1]
  const manifestOf = (segmentNo) => manifests.base.find((entry) => entry.segmentNo === segmentNo)
  const refOf = (segmentNo, name) => manifestOf(segmentNo)?.refs.find((ref) => ref.name === name)
  const charRef = (segmentNo) => refOf(segmentNo, '赵建飞')

  const result = {
    at: new Date().toISOString(),
    baseUrl,
    settings,
    created,
    imported,
    extraction,
    assetsAfterExtract,
    blocked,
    generation: { A: generatedA, B: generatedB, D: generatedD },
    assetsAfterGenerate,
    storyboard,
    manifests,
    sceneTree,
    imageCalls: calls.images.map((call) => ({
      route: call.route,
      refs: call.refs,
      prompt: call.prompt.slice(0, 120),
      refHashes: call.refHashes
    })),
    checks: {
      phasesInExtraction: extraction.phases.map((phase) => phase.name).join(',') === 'A,B,D',
      phasesVisibleWithoutImage:
        character?.images === 0 &&
        character?.phases?.length === 3 &&
        character.phases.find((phase) => phase.name === 'B')?.parentId === phaseIds.A &&
        character.phases.find((phase) => phase.name === 'D')?.parentId === phaseIds.B,
      childBlockedBeforeParent: blocked.ok === false && /需要父阶段「B」的图作参考/.test(blocked.message ?? ''),
      rootIsTextToImage: calls.images.filter((call) => call.route === 'generations').length === 2,
      bUsesParentAImage:
        generatedB.references === 1 &&
        bCall?.refs === 1 &&
        Boolean(aImage) &&
        bCall?.refHashes?.[0] === shaOf(aImage.path) &&
        /保持父阶段「A」/.test(bCall?.prompt ?? ''),
      dUsesParentBImage:
        generatedD.references === 1 &&
        dCall?.refs === 1 &&
        Boolean(bImage) &&
        dCall?.refHashes?.[0] === shaOf(bImage.path) &&
        dCall?.refHashes?.[0] !== (aImage ? shaOf(aImage.path) : '') &&
        /保持父阶段「B」/.test(dCall?.prompt ?? ''),
      imagesTaggedWithPhaseId:
        assetsAfterGenerate.images.length === 3 &&
        assetsAfterGenerate.images.filter((image) => image.phaseId).length === 3 &&
        assetsAfterGenerate.phaseImages[phaseIds.A] === aImage?.path &&
        assetsAfterGenerate.phaseImages[phaseIds.B] === bImage?.path &&
        assetsAfterGenerate.phaseImages[phaseIds.D] === dImage?.path,
      manifestInjuredUsesB:
        charRef(1)?.source === '角色:赵建飞·B' && charRef(1)?.path === bImage?.path && charRef(1)?.exists === true,
      manifestSeriousUsesD:
        charRef(2)?.source === '角色:赵建飞·D' && charRef(2)?.path === dImage?.path && charRef(2)?.exists === true,
      manifestFallsBackToRoot:
        charRef(3)?.source === '角色:赵建飞' && charRef(3)?.path === aImage?.path,
      manualHintWins:
        manifests.hinted.find((ref) => ref.name === '赵建飞')?.path === aImage?.path &&
        manifests.hinted.find((ref) => ref.name === '赵建飞')?.source === '角色:赵建飞',
      unknownHintWarns:
        manifests.unknownHint.refs.find((ref) => ref.name === '赵建飞')?.source === '角色:赵建飞·B' &&
        manifests.unknownHint.warnings.some((warning) => warning.includes('手动指定的阶段不存在')),
      sceneTreeSerial:
        sceneTree.summary.total === 2 &&
        sceneTree.summary.generated === 2 &&
        sceneTree.summary.failed === 0 &&
        sceneTree.items.map((item) => item.phaseName).join(',') === 'S0,S1' &&
        sceneTree.images.length === 2 &&
        sceneTree.images.every((image) => Boolean(image.phaseId)),
      phasePromptsBuilt: calls.images.every((call) => call.prompt.length > 0)
    }
  }
  mkdirSync(join(root, '_tmp'), { recursive: true })
  writeFileSync(evidenceFile, JSON.stringify({ ...result, electronLogs: logs.slice(-20) }, null, 2), 'utf8')
  console.log(JSON.stringify(result.checks, null, 2))
  if (Object.values(result.checks).some((value) => value !== true)) process.exitCode = 1
}

main().catch((error) => {
  console.error('验收失败：', error)
  process.exitCode = 1
})
