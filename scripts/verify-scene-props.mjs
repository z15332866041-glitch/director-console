/**
 * 真机链路验收（Electron 应用 + 本地 mock LLM/生图，不花钱）：
 * 导入剧本 → 抽取（2 场景 + 2 道具，其中 1 个夜场景）→ 资产页点「一键生成缺失场景/物品图」
 * → 校验 2 张场景基准图 + 1 张夜图（带基准参考）+ 2 张物品图 → 分镜后看 manifest 夜图优先。
 *
 * 用法：node scripts/verify-scene-props.mjs
 * 证据写到 _tmp/scene-props-e2e.json。
 */
import { spawn } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const appDir = join(root, 'apps', 'desktop')
const electron = join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe')
const evidenceFile = join(root, '_tmp', 'scene-props-e2e.json')

const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const EXTRACTION = {
  docType: 'prose',
  setting: { era: '1990年代', country: '中国', region: '北方小城', note: '市井现实' },
  characters: [
    { name: '赵建飞', aliases: [], appearance: '中国人，东亚面孔，40岁男性，方脸，短寸头，深灰夹克' },
    { name: '张敏', aliases: [], appearance: '中国人，东亚面孔，35岁女性，鹅蛋脸，马尾，红毛衣' }
  ],
  scenes: [
    {
      name: '客厅',
      prompt: '1990年代中国北方小城客厅，白天，窗光，木沙发，掉漆茶几，水泥地，老式挂钟',
      timeOfDay: ['night']
    },
    {
      name: '巷口',
      prompt: '1990年代中国北方小城巷口，白天，阴天，水泥墙，自行车棚，砖地',
      timeOfDay: ['day']
    }
  ],
  props: [
    { name: '搪瓷缸', prompt: '白底蓝边搪瓷缸，掉瓷，印花模糊，1990年代', scene: '客厅' },
    { name: '油纸伞', prompt: '深棕色油纸伞，竹骨，旧，伞面有补丁', scene: '巷口' }
  ],
  dialogue: [{ id: 'd1', sceneIndex: 1, speaker: '赵建飞', text: '我回来了。', kind: 'dialogue' }],
  suggestions: []
}

const STORYBOARD = {
  shots: [
    { sceneIndex: 1, size: '中景', camera: '固定', visual: '赵建飞推门走进客厅，站在茶几旁', line: '我回来了。', speaker: '赵建飞', durSec: 10 },
    { sceneIndex: 2, size: '远景', camera: '固定', visual: '巷口空镜，雨后的砖地', durSec: 10 }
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
    calls.images.push({ route: 'generations', prompt: payload.prompt ?? '', refs: 0 })
    await sleep(250)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: PNG_B64 }] }))
    return
  }
  if (url.endsWith('/images/edits')) {
    const text = body.toString('utf8')
    const prompt = /name="prompt"\r?\n\r?\n([\s\S]*?)\r?\n--/.exec(text)?.[1] ?? ''
    const refs = (text.match(/name="image\[\]"/g) ?? []).length
    calls.images.push({ route: 'edits', prompt, refs })
    await sleep(250)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: PNG_B64 }] }))
    return
  }
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end('{}')
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function main() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const baseUrl = `http://127.0.0.1:${port}/v1`

  const workRoot = mkdtempSync(join(tmpdir(), 'dc-e2e-scene-'))
  const projectPath = join(workRoot, 'proj')
  const userData = join(workRoot, 'userdata')
  const scriptPath = join(workRoot, '剧本.txt')
  mkdirSync(userData, { recursive: true })
  writeFileSync(
    scriptPath,
    ['第1场 客厅 夜', '赵建飞：我回来了。', '第2场 巷口 日', '（空镜）他撑着油纸伞走远。', '桌上放着一个搪瓷缸。'].join('\n'),
    'utf8'
  )

  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  const child = spawn(electron, [appDir, '--no-sandbox', `--user-data-dir=${userData}`, '--remote-debugging-port=9345'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const logs = []
  child.stdout.on('data', (chunk) => logs.push(String(chunk)))
  child.stderr.on('data', (chunk) => logs.push(String(chunk)))

  const pageUrl = await waitForTarget()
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
  await sleep(1200)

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

  const created = await evaluate(`(async () => {
    location.hash = '#/project';
    await new Promise((resolve) => setTimeout(resolve, 400));
    const inputs = [...document.querySelectorAll('input')];
    const nameInput = inputs.find((input) => input.placeholder === '项目名');
    const pathInput = inputs.find((input) => input.placeholder === '项目目录（绝对路径）');
    if (!nameInput || !pathInput) throw new Error('找不到项目表单');
    const setValue = (input, value) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    setValue(nameInput, '场景道具验收');
    setValue(pathInput, ${JSON.stringify(projectPath)});
    await new Promise((resolve) => setTimeout(resolve, 100));
    const button = [...document.querySelectorAll('button')].find((node) => node.textContent?.trim() === '新建项目');
    if (!button) throw new Error('找不到新建项目按钮');
    button.click();
    for (let i = 0; i < 40; i++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (location.hash === '#/script') break;
    }
    return { hash: location.hash, path: ${JSON.stringify(projectPath)} };
  })()`)

  const imported = await invoke(`
    const r = await window.dc.script.importPath({ projectPath: ${JSON.stringify(projectPath)}, sourcePath: ${JSON.stringify(scriptPath)} });
    if (!r.ok) throw new Error('script.importPath: ' + JSON.stringify(r.error));
    return { scenes: r.data.structured.scenes.length };
  `)

  const extraction = await invoke(`
    const r = await window.dc.script.extract({ projectPath: ${JSON.stringify(projectPath)} });
    if (!r.ok) throw new Error('script.extract: ' + JSON.stringify(r.error));
    return {
      scenes: r.data.scenes.map((s) => ({ name: s.name, prompt: s.prompt, timeOfDay: s.timeOfDay })),
      props: (r.data.props ?? []).map((p) => ({ name: p.name, prompt: p.prompt, scene: p.scene }))
    };
  `)

  const afterExtract = await invoke(`
    const r = await window.dc.asset.list({ projectPath: ${JSON.stringify(projectPath)} });
    if (!r.ok) throw new Error('asset.list: ' + JSON.stringify(r.error));
    return r.data.map((a) => ({ id: a.id, kind: a.kind, name: a.name, images: a.images.length, prompt: a.features?.prompt, variant: a.features?.variant, baseAssetId: a.features?.baseAssetId }));
  `)

  const storyboard = await invoke(`
    const r = await window.dc.storyboard.generate({ projectPath: ${JSON.stringify(projectPath)}, mode: 'all' });
    if (!r.ok) throw new Error('storyboard.generate: ' + JSON.stringify(r.error));
    const got = await window.dc.storyboard.get({ projectPath: ${JSON.stringify(projectPath)} });
    if (!got.ok) throw new Error('storyboard.get: ' + JSON.stringify(got.error));
    return got.data.segments.map((s) => ({ no: s.no, scene: s.scene }));
  `)

  // 真机 UI：进入资产页，点「一键生成缺失场景/物品图」
  await evaluate(`location.hash = '#/assets'`)
  await sleep(600)
  const uiBefore = await evaluate(`document.body.innerText`)
  const buttonFound = uiBefore.includes('一键生成缺失场景/物品图')
  await evaluate(`(() => {
    const buttons = [...document.querySelectorAll('button')];
    const target = buttons.find((button) => button.textContent?.includes('一键生成缺失场景/物品图'));
    if (!target) throw new Error('找不到一键生成按钮');
    target.click();
    return true;
  })()`)

  let generatedText = ''
  let sawProgress = false
  for (let i = 0; i < 200; i++) {
    await sleep(300)
    generatedText = await evaluate(`document.body.innerText`)
    if (generatedText.includes('一键生成中')) sawProgress = true
    if (generatedText.includes('一键生成结果')) break
  }

  const afterGenerate = await invoke(`
    const r = await window.dc.asset.list({ projectPath: ${JSON.stringify(projectPath)} });
    if (!r.ok) throw new Error('asset.list: ' + JSON.stringify(r.error));
    return r.data.map((a) => ({ id: a.id, kind: a.kind, name: a.name, images: a.images.length, prompt: a.features?.prompt, variant: a.features?.variant, baseAssetId: a.features?.baseAssetId }));
  `)

  const manifests = await invoke(`
    const out = [];
    for (const segment of ${JSON.stringify(storyboard)}.map((s) => s.no)) {
      const r = await window.dc.asset.manifest({ projectPath: ${JSON.stringify(projectPath)}, segmentNo: segment });
      if (!r.ok) throw new Error('asset.manifest: ' + JSON.stringify(r.error));
      out.push({ segmentNo: segment, refs: r.data.refs.map((ref) => ({ name: ref.name, source: ref.source, exists: ref.exists })) });
    }
    return out;
  `)

  // UI：点开场景卡片，确认提示词 textarea 可见且有内容
  const promptUi = await evaluate(`(async () => {
    const cards = [...document.querySelectorAll('.asset-card')];
    const card = cards.find((node) => node.textContent?.includes('客厅·夜')) ?? cards.find((node) => node.textContent?.includes('客厅'));
    if (!card) return { found: false };
    card.click();
    await new Promise((resolve) => setTimeout(resolve, 400));
    const textarea = document.querySelector('textarea[aria-label="提示词"]');
    return { found: true, hasTextarea: Boolean(textarea), valueLength: textarea?.value?.length ?? 0 };
  })()`)

  ws.close()
  child.kill()
  server.close()

  const sceneAssets = afterExtract.filter((asset) => asset.kind === 'scene')
  const nightAsset = sceneAssets.find((asset) => asset.name === '客厅·夜')
  const baseAsset = sceneAssets.find((asset) => asset.name === '客厅')
  const editCalls = calls.images.filter((call) => call.route === 'edits')
  const generationCalls = calls.images.filter((call) => call.route === 'generations')
  const structuredJson = JSON.parse(readFileSync(join(projectPath, '剧本', '结构化.json'), 'utf8'))
  const generatedScenes = afterGenerate.filter((asset) => asset.kind === 'scene' && asset.images > 0)
  const generatedProps = afterGenerate.filter((asset) => asset.kind === 'prop' && asset.images > 0)
  const result = {
    at: new Date().toISOString(),
    baseUrl,
    settings,
    created,
    imported,
    extraction,
    storyboard,
    assetsAfterExtract: afterExtract,
    structuredJson: { scenePrompt: structuredJson.extraction?.scenes?.[0]?.prompt, props: structuredJson.extraction?.props?.length },
    assetsAfterGenerate: afterGenerate,
    ui: { buttonFound, sawProgress, summaryShown: generatedText.includes('一键生成结果'), promptUi },
    imageCalls: calls.images,
    manifest: manifests,
    checks: {
      twoScenes: extraction.scenes.length === 2,
      twoProps: extraction.props.length === 2,
      structuredJsonHasPrompts: Boolean(
        structuredJson.extraction?.scenes?.[0]?.prompt && structuredJson.extraction?.props?.length === 2
      ),
      scenePrompt: extraction.scenes.every((scene) => Boolean(scene.prompt)),
      nightAssetCreated: Boolean(nightAsset && baseAsset && nightAsset.baseAssetId === baseAsset.id),
      generatedBaseScenes: generatedScenes.filter((asset) => asset.name !== '客厅·夜').length === 2,
      generatedNightWithBaseRef: Boolean(
        generatedScenes.some((asset) => asset.name === '客厅·夜') &&
          editCalls.length === 1 &&
          editCalls[0].refs >= 1 &&
          editCalls[0].prompt.includes('只把时间改为夜晚')
      ),
      generatedProps: generatedProps.length === 2,
      // 2 张场景基准 + 2 张物品走文生图；夜图 1 张走 img2img（edits）
      generationRoutes: generationCalls.length === 4 && editCalls.length === 1,
      nightManifestPreferred: manifests[0]?.refs.some((ref) => ref.name === '客厅·夜'),
      dayManifestUsesBase: manifests[1]?.refs.some((ref) => ref.name === '巷口'),
      uiButton: buttonFound,
      uiProgress: sawProgress,
      uiPromptEditor: promptUi.hasTextarea && promptUi.valueLength > 0
    }
  }
  result.ok = Object.values(result.checks).every(Boolean)
  mkdirSync(dirname(evidenceFile), { recursive: true })
  writeFileSync(evidenceFile, JSON.stringify(result, null, 2), 'utf8')
  process.stdout.write(`${JSON.stringify({ ok: result.ok, checks: result.checks, imageCalls: calls.images, manifest: manifests, promptUi }, null, 2)}
`)
  if (!result.ok) {
    process.stdout.write(`--- app logs ---
${logs.join('').slice(-3000)}
`)
  }
  try {
    rmSync(workRoot, { recursive: true, force: true })
  } catch {
    // Electron 退出时可能还占着 userdata，清理失败不影响验收结果
  }
  process.exit(result.ok ? 0 : 1)
}

async function waitForTarget() {
  for (let i = 0; i < 80; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:9345/json/list')).json()
      const page = list.find((target) => target.type === 'page' && target.webSocketDebuggerUrl)
      if (page) return page.webSocketDebuggerUrl
    } catch {
      // 应用还没起来
    }
    await sleep(500)
  }
  throw new Error('CDP target not found（Electron 启动失败？）')
}

main().catch(async (error) => {
  console.error(`E2E FAILED: ${error instanceof Error ? error.stack : String(error)}`)
  try {
    server.close()
  } catch {
    // ignore
  }
  process.exit(1)
})
