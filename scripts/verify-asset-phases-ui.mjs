/**
 * 资产库合并 + 阶段树真机验收（Electron 应用 + 本地 mock LLM/生图，不花钱）：
 *   1) #/characters 旧地址 → #/assets?filter=character，侧栏无「角色库」；
 *   2) 人物筛选显示角色卡，点开是人物抽屉 + 阶段树；
 *   3) 手动加 1 个根 + 2 个子阶段；根没图时子阶段生成按钮禁用并提示；
 *   4) 先生成根，再一键生成整棵树（串行），子阶段参考父图；
 *   5) 设某阶段为封面，卡片封面跟着变；
 *   6) 场景卡同样有阶段树。
 *
 * 用法：pnpm --filter @dc/desktop build && node scripts/verify-asset-phases-ui.mjs
 * 证据：_tmp/asset-phases-ui.json、_tmp/asset-phases-person.png、_tmp/asset-phases-scene.png
 * 截图：_tmp/asset-phases-drawer.png、_tmp/asset-phases-cards.png
 */
import { spawn } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const appDir = join(root, 'apps', 'desktop')
const electron = join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe')
const evidenceFile = join(root, '_tmp', 'asset-phases-ui.json')
const screenshotDrawer = join(root, '_tmp', 'asset-phases-drawer.png')
const screenshotCards = join(root, '_tmp', 'asset-phases-cards.png')
const screenshotScene = join(root, '_tmp', 'asset-phases-scene.png')
const port = 9491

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
  ihdr[8] = 8
  ihdr[9] = 6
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

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

/* ---------- mock 剧本 / 抽取（不带阶段，阶段全部走 UI 手动加） ---------- */
const EXTRACTION = {
  docType: 'prose',
  setting: { era: '1990年代', country: '中国', region: '北方小城', note: '市井现实' },
  characters: [
    {
      name: '赵建飞',
      aliases: [],
      appearance: '中国人，东亚面孔，40岁男性，方脸，短寸头，深灰夹克',
      phases: []
    }
  ],
  scenes: [
    { name: '客厅', prompt: '1990年代北方小城客厅，木家具，暖光，水泥地', timeOfDay: ['day'] }
  ],
  props: [],
  dialogue: [{ id: 'd1', sceneIndex: 1, speaker: '赵建飞', text: '你回来了。', kind: 'dialogue' }],
  suggestions: []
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const server = createServer(async (req, res) => {
  const body = await readBody(req)
  const url = req.url ?? ''
  if (url.endsWith('/chat/completions')) {
    const payload = JSON.parse(body.toString('utf8'))
    const system = payload.messages?.find((message) => message.role === 'system')?.content ?? ''
    calls.llm.push({ url, system: system.slice(0, 24) })
    const content = system.includes('短剧剧本结构化助手') ? JSON.stringify(EXTRACTION) : '{}'
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }))
    return
  }
  if (url.endsWith('/images/generations')) {
    const payload = JSON.parse(body.toString('utf8'))
    const prompt = payload.prompt ?? ''
    const bytes = pngFor(prompt)
    calls.images.push({ route: 'generations', prompt, refs: 0, refHashes: [], outHash: sha256(bytes) })
    await sleep(350)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: bytes.toString('base64') }] }))
    return
  }
  if (url.endsWith('/images/edits')) {
    const contentType = req.headers['content-type'] ?? ''
    const boundary = /boundary=(?:"([^"]+)"|([^;]+))/.exec(contentType)
    let prompt = ''
    const refHashes = []
    if (boundary) {
      for (const part of splitMultipart(body, boundary[1] ?? boundary[2])) {
        const splitAt = part.indexOf('\r\n\r\n')
        if (splitAt < 0) continue
        const headers = part.slice(0, splitAt).toString('latin1')
        const content = part.slice(splitAt + 4)
        const name = /name="([^"]+)"/.exec(headers)?.[1] ?? ''
        if (name === 'prompt') prompt = content.toString('utf8')
        if (name === 'image[]' || name === 'image') refHashes.push(sha256(content))
      }
    }
    const bytes = pngFor(prompt)
    calls.images.push({ route: 'edits', prompt, refs: refHashes.length, refHashes, outHash: sha256(bytes) })
    await sleep(350)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: bytes.toString('base64') }] }))
    return
  }
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end('{}')
})

async function findTarget() {
  const deadline = Date.now() + 40000
  while (Date.now() < deadline) {
    try {
      const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json())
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
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`

  const workRoot = mkdtempSync(join(tmpdir(), 'dc-e2e-asset-phases-'))
  const projectPath = join(workRoot, 'proj')
  const userData = join(workRoot, 'userdata')
  const scriptPath = join(workRoot, '剧本.txt')
  const baseImage = join(workRoot, 'base.png')
  mkdirSync(userData, { recursive: true })
  writeFileSync(baseImage, pngFor('base-character-sheet'))
  writeFileSync(scriptPath, ['第1场 客厅 日', '赵建飞：你回来了。'].join('\n'), 'utf8')

  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  const child = spawn(electron, [appDir, '--no-sandbox', `--user-data-dir=${userData}`, `--remote-debugging-port=${port}`], {
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const logs = []
  child.stdout.on('data', (chunk) => logs.push(String(chunk)))
  child.stderr.on('data', (chunk) => logs.push(String(chunk)))

  let ws = null
  try {
    const pageUrl = await findTarget()
    ws = new WebSocket(pageUrl)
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
    await send('Page.enable')
    await sleep(1500)

    async function evaluate(expression) {
      const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (result.exceptionDetails) {
        const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text
        throw new Error(`页面执行失败：${detail}`)
      }
      return result.result?.value
    }

    const invoke = (expr) => evaluate(`(async () => { ${expr} })()`)

    async function waitFor(expr, label, timeoutMs = 20000) {
      const deadline = Date.now() + timeoutMs
      let last
      while (Date.now() < deadline) {
        last = await evaluate(expr)
        if (last) return last
        await sleep(120)
      }
      throw new Error(`等待超时：${label}（最后值：${JSON.stringify(last)?.slice(0, 400)}）`)
    }

    async function screenshot(file) {
      const shot = await send('Page.captureScreenshot', { format: 'png' })
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, Buffer.from(shot.data, 'base64'))
    }

    /** React 受控输入：必须用原型上的 setter + input 事件 */
    const setInput = (wrapper, selector, value) =>
      evaluate(`(() => {
        const scope = ${wrapper}
        const el = scope.querySelector(${JSON.stringify(selector)})
        if (!el) throw new Error('找不到输入框 ' + ${JSON.stringify(selector)})
        const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
        setter.call(el, ${JSON.stringify(value)})
        el.dispatchEvent(new Event('input', { bubbles: true }))
        return el.value
      })()`)

    const click = (selector) =>
      evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)})
        if (!el) throw new Error('找不到元素 ' + ${JSON.stringify(selector)})
        el.click()
        return true
      })()`)

    const clickIn = (wrapper, selector) =>
      evaluate(`(() => {
        const scope = ${wrapper}
        const el = scope.querySelector(${JSON.stringify(selector)})
        if (!el) throw new Error('找不到元素 ' + ${JSON.stringify(selector)})
        el.click()
        return true
      })()`)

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
      return true;
    `)

    await invoke(`
      const r = await window.dc.project.create({ name: '资产阶段验收', path: ${JSON.stringify(projectPath)} });
      if (!r.ok) throw new Error('project.create: ' + JSON.stringify(r.error));
      return true;
    `)
    // 通过项目管理页「打开」把项目载入 React 状态（直接调 API 不会更新 App 的 project）
    await evaluate(`window.location.hash = '#/project'; true`)
    await waitFor(
      `[...document.querySelectorAll('table.table tbody tr')].some((row) => row.innerText.includes(${JSON.stringify(projectPath)}))`,
      '最近项目出现'
    )
    await evaluate(`
      (() => {
        const row = [...document.querySelectorAll('table.table tbody tr')].find((item) => item.innerText.includes(${JSON.stringify(projectPath)}))
        const btn = [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === '打开')
        btn.click()
        return true
      })()
    `)
    await waitFor(`window.location.hash.includes('/script')`, '项目打开后进剧本页')
    await invoke(`
      const r = await window.dc.script.importPath({ projectPath: ${JSON.stringify(projectPath)}, sourcePath: ${JSON.stringify(scriptPath)} });
      if (!r.ok) throw new Error('script.importPath: ' + JSON.stringify(r.error));
      return true;
    `)
    await invoke(`
      const r = await window.dc.script.extract({ projectPath: ${JSON.stringify(projectPath)} });
      if (!r.ok) throw new Error('script.extract: ' + JSON.stringify(r.error));
      return true;
    `)
    // 角色表补一行 + 角色资产（带一张未分组图），让人物卡能被点开；阶段全在 UI 里手动加
    await invoke(`
      const c = await window.dc.character.upsert({ projectPath: ${JSON.stringify(projectPath)}, name: '赵建飞', importance: 'lead' });
      if (!c.ok) throw new Error('character.upsert: ' + JSON.stringify(c.error));
      const a = await window.dc.asset.upsert({ projectPath: ${JSON.stringify(projectPath)}, kind: 'character', name: '赵建飞', filePath: ${JSON.stringify(baseImage)} });
      if (!a.ok) throw new Error('asset.upsert: ' + JSON.stringify(a.error));
      return true;
    `)

    /* ---------- 1. 旧地址跳转 + 侧栏 ---------- */
    await evaluate(`window.location.hash = '#/characters'; true`)
    await waitFor(`window.location.hash.includes('/assets') && window.location.hash.includes('filter=character')`, '旧地址跳资产页人物筛选')
    const redirectedHash = await evaluate(`window.location.hash`)
    const sidebarText = await evaluate(`document.querySelector('.sidebar').innerText`)
    const personChipOn = await waitFor(
      `[...document.querySelectorAll('.chip.on')].some((el) => el.textContent.trim() === '人物')`,
      '人物筛选选中'
    )
    await waitFor(`Boolean(document.querySelector('[data-asset-card="赵建飞"]'))`, '人物卡出现')

    /* ---------- 2. 打开人物抽屉，手动加 1 根 + 2 子 ---------- */
    await click(`[data-asset-card="赵建飞"]`)
    await waitFor(`Boolean(document.querySelector('[data-testid="phase-section"]'))`, '人物抽屉阶段树')

    const addPhase = async (args) => {
      // args: { wrapper, name, prompt, trigger?, addChildTo? }
      if (args.addChildTo) {
        await clickIn(
          `document.querySelector('.phase-node[data-phase-name="${args.addChildTo}"] > .phase-actions')`,
          `[data-phase-action="add-child"]`
        )
      } else {
        await click(`[data-phase-action="add-root"]`)
      }
      const formSelector = args.addChildTo
        ? `.phase-node[data-phase-name="${args.addChildTo}"] > [data-phase-form="add"]`
        : `[data-phase-form="add"]`
      await waitFor(`Boolean(document.querySelector(${JSON.stringify(formSelector)}))`, `添加阶段表单：${args.name}`)
      await setInput(`document.querySelector(${JSON.stringify(formSelector)})`, '[data-phase-field="name"]', args.name)
      await setInput(`document.querySelector(${JSON.stringify(formSelector)})`, '[data-phase-field="prompt"]', args.prompt)
      if (args.trigger) {
        await setInput(`document.querySelector(${JSON.stringify(formSelector)})`, '[data-phase-field="trigger"]', args.trigger)
      }
      await clickIn(`document.querySelector(${JSON.stringify(formSelector)})`, `[data-phase-action="save-form"]`)
      await waitFor(
        `Boolean(document.querySelector('.phase-node[data-phase-name="${args.name}"]'))`,
        `阶段出现：${args.name}`
      )
    }

    await addPhase({ name: '常态', prompt: '四十岁男性，深灰夹克，短寸头，站姿笔直' })
    await addPhase({ name: '受伤', prompt: '左脸擦伤，夹克破口，脸色苍白', trigger: '受伤', addChildTo: '常态' })
    await addPhase({ name: '重伤', prompt: '绷带缠头，血迹干涸，站立不稳', trigger: '重伤', addChildTo: '常态' })
    const phaseCount = await evaluate(`document.querySelectorAll('.phase-node').length`)
    const treeShape = await evaluate(
      `[...document.querySelectorAll('.phase-node')].map((el) => ({ name: el.dataset.phaseName, parent: el.querySelector(':scope > .phase-row .phase-parent')?.textContent.trim() }))`
    )

    /* ---------- 3. 根无图 → 子阶段生成禁用 + 提示 ---------- */
    const childDisabledBeforeRoot = await evaluate(
      `document.querySelector('.phase-node[data-phase-name="受伤"] > .phase-actions [data-phase-action="generate"]').disabled`
    )
    const childBlockerText = await evaluate(
      `document.querySelector('.phase-node[data-phase-name="受伤"]').innerText`
    )

    /* ---------- 4. 先生成根，再一键整树 ---------- */
    await evaluate(
      `document.querySelector('.phase-node[data-phase-name="常态"] > .phase-actions [data-phase-action="generate"]').click(); true`
    )
    await waitFor(
      `document.querySelector('.phase-node[data-phase-name="常态"] .phase-images img') !== null`,
      '根阶段出图',
      40000
    )
    const childEnabledAfterRoot = await waitFor(
      `document.querySelector('.phase-node[data-phase-name="受伤"] > .phase-actions [data-phase-action="generate"]').disabled === false`,
      '子阶段生成按钮解禁'
    )

    let sawTreeProgress = false
    await evaluate(`document.querySelector('[data-phase-action="generate-tree"]').click(); true`)
    const deadline = Date.now() + 60000
    while (Date.now() < deadline) {
      const snapshot = await evaluate(`({
        progress: document.querySelector('[data-phase-progress]')?.textContent ?? '',
        images: [...document.querySelectorAll('.phase-node')].map((el) => el.querySelectorAll(':scope > .phase-images img').length)
      })`)
      if (snapshot.progress) sawTreeProgress = true
      if (snapshot.images.length === 3 && snapshot.images.every((count) => count > 0)) break
      await sleep(100)
    }
    const treeImages = await evaluate(
      `[...document.querySelectorAll('.phase-node')].map((el) => ({ name: el.dataset.phaseName, images: el.querySelectorAll(':scope > .phase-images img').length }))`
    )

    const assetsAfterTree = await invoke(`
      const r = await window.dc.asset.list({ projectPath: ${JSON.stringify(projectPath)} });
      if (!r.ok) throw new Error('asset.list: ' + JSON.stringify(r.error));
      const a = r.data.find((item) => item.kind === 'character' && item.name === '赵建飞');
      return {
        phases: (a?.features?.phases ?? []).map((p) => ({ id: p.id, name: p.name, parentId: p.parentId, order: p.order })),
        images: (a?.images ?? []).map((i) => ({ path: i.path, phaseId: i.phaseId })),
        phaseImages: a?.features?.phaseImages ?? {},
        coverPhaseId: a?.features?.coverPhaseId ?? null
      };
    `)
    const phaseByName = Object.fromEntries(assetsAfterTree.phases.map((phase) => [phase.name, phase]))
    const imageOfPhase = (name) => assetsAfterTree.images.filter((image) => image.phaseId === phaseByName[name]?.id).at(-1)

    /* ---------- 5. 设封面（子阶段），卡片封面跟着换 ---------- */
    await evaluate(
      `document.querySelector('.phase-node[data-phase-name="受伤"] > .phase-actions [data-phase-action="cover"]').click(); true`
    )
    await waitFor(
      `(async () => {
        const r = await window.dc.asset.list({ projectPath: ${JSON.stringify(projectPath)} });
        const a = r.ok ? r.data.find((item) => item.kind === 'character' && item.name === '赵建飞') : null;
        return a?.features?.coverPhaseId === ${JSON.stringify(String(phaseByName['受伤']?.id))};
      })()`,
      '封面阶段写入'
    )
    const coverPhaseId = await invoke(`
      const r = await window.dc.asset.list({ projectPath: ${JSON.stringify(projectPath)} });
      const a = r.data.find((item) => item.kind === 'character' && item.name === '赵建飞');
      return a.features.coverPhaseId;
    `)
    const coverTag = await evaluate(
      `document.querySelector('.phase-node[data-phase-name="受伤"] > .phase-row .phase-cover')?.textContent ?? ''`
    )

    const waitToastGone = () => waitFor(`document.querySelectorAll('.toasts .toast').length === 0`, '提示条消失', 10000)

    await waitToastGone()
    await screenshot(screenshotDrawer)
    await click(`.drawer-head button`)
    await sleep(400)
    const cardCoverSrc = await evaluate(
      `document.querySelector('[data-asset-card="赵建飞"] .asset-thumb img')?.getAttribute('src') ?? ''`
    )
    const expectedCoverPath = imageOfPhase('受伤')?.path ?? ''
    const cardCoverMatches = expectedCoverPath
      ? cardCoverSrc.includes(
          expectedCoverPath
            .split('/')
            .map((segment) => encodeURIComponent(segment))
            .join('/')
        )
      : false
    await waitToastGone()
    await screenshot(screenshotCards)

    /* ---------- 6. 场景卡同样有阶段树 ---------- */
    await evaluate(
      `[...document.querySelectorAll('.chip')].find((el) => el.textContent.trim() === '场景').click(); true`
    )
    await waitFor(`Boolean(document.querySelector('[data-asset-card="客厅"]'))`, '场景卡出现')
    await click(`[data-asset-card="客厅"]`)
    await waitFor(`Boolean(document.querySelector('.lightbox [data-testid="phase-section"]'))`, '场景阶段树')
    await click(`[data-phase-action="add-root"]`)
    await waitFor(`Boolean(document.querySelector('[data-phase-form="add"]'))`, '场景添加阶段表单')
    await setInput(`document.querySelector('[data-phase-form="add"]')`, '[data-phase-field="name"]', 'S0')
    await setInput(
      `document.querySelector('[data-phase-form="add"]')`,
      '[data-phase-field="prompt"]',
      '白墙，长椅整齐，日光灯'
    )
    await evaluate(`document.querySelector('[data-phase-form="add"] [data-phase-action="save-form"]').click(); true`)
    await waitFor(`Boolean(document.querySelector('.lightbox .phase-node[data-phase-name="S0"]'))`, '场景阶段出现')
    await waitToastGone()
    await screenshot(screenshotScene)

    const sceneAsset = await invoke(`
      const r = await window.dc.asset.list({ projectPath: ${JSON.stringify(projectPath)} });
      const a = r.data.find((item) => item.kind === 'scene' && item.name === '客厅');
      return { phases: (a?.features?.phases ?? []).map((p) => p.name) };
    `)

    /* ---------- 7. 参考图证据：子阶段 edits 的第一张参考图 = 根阶段图 ---------- */
    const editCalls = calls.images.filter((call) => call.route === 'edits')
    const rootCall = calls.images.find((call) => call.route === 'generations' && call.prompt.includes('四十岁男性'))
    const rootImage = imageOfPhase('常态')
    const treeChildCalls = editCalls.filter(
      (call) => call.prompt.includes('保持父阶段「常态」') && !call.prompt.includes('以参考图为基准，保持父阶段「受伤」')
    )
    const childRefs = treeChildCalls.map((call) => call.refHashes[0])

    const result = {
      at: new Date().toISOString(),
      settings,
      redirect: { hash: redirectedHash, sidebarHasCharacterLib: sidebarText.includes('角色库'), personChipOn },
      manualPhases: {
        count: phaseCount,
        shape: treeShape,
        childDisabledBeforeRoot,
        childBlockerText,
        childEnabledAfterRoot
      },
      generation: {
        sawTreeProgress,
        treeImages,
        phases: assetsAfterTree.phases,
        images: assetsAfterTree.images,
        editCalls: editCalls.map((call) => ({
          route: call.route,
          refs: call.refs,
          refHashes: call.refHashes,
          prompt: call.prompt.slice(0, 140)
        }))
      },
      cover: { coverPhaseId, expectedCoverPath, cardCoverSrc, cardCoverMatches, coverTag },
      scene: sceneAsset,
      checks: {
        sidebarHasNoCharacterLibrary: !sidebarText.includes('角色库'),
        legacyRouteRedirectsToAssets: redirectedHash.includes('/assets') && redirectedHash.includes('filter=character'),
        personFilterSelected: personChipOn === true,
        characterCardVisible: true,
        drawerHasPhaseSection: true,
        manualTreeAdded: phaseCount === 3 && phaseByName['常态']?.parentId === undefined,
        manualChildrenUnderRoot:
          phaseByName['受伤']?.parentId === phaseByName['常态']?.id &&
          phaseByName['重伤']?.parentId === phaseByName['常态']?.id,
        manualTreeDepth: assetsAfterTree.phases.find((phase) => phase.name === '受伤')?.order === 1,
        childGenerateDisabledBeforeRoot: childDisabledBeforeRoot === true,
        childBlockerTextShown: childBlockerText.includes('先生成父阶段「常态」'),
        childGenerateEnabledAfterRoot: childEnabledAfterRoot === true,
        treeSerialProgressVisible: sawTreeProgress,
        treeGeneratedAllPhases:
          treeImages.length === 3 && treeImages.every((item) => item.images > 0),
        imagesTaggedWithPhase:
          [imageOfPhase('常态'), imageOfPhase('受伤'), imageOfPhase('重伤')].every((image) => Boolean(image?.phaseId)),
        childReferencesParentImage:
          treeChildCalls.length === 2 &&
          Boolean(rootImage) &&
          Boolean(rootCall) &&
          childRefs.every((hash) => hash === rootCall.outHash),
        childPromptsKeepParent:
          treeChildCalls.every((call) => call.prompt.includes('保持父阶段「常态」')),
        coverSaved: coverPhaseId === phaseByName['受伤']?.id,
        coverTagVisible: coverTag === '封面',
        cardCoverUsesCoverPhase: cardCoverMatches === true,
        sceneHasPhaseTree: sceneAsset.phases.includes('S0')
      }
    }
    mkdirSync(join(root, '_tmp'), { recursive: true })
    writeFileSync(evidenceFile, JSON.stringify({ ...result, electronLogs: logs.slice(-20) }, null, 2), 'utf8')
    console.log(JSON.stringify(result.checks, null, 2))
    if (Object.values(result.checks).some((value) => value !== true)) process.exitCode = 1
  } finally {
    try {
      ws?.close()
    } catch {
      // ignore
    }
    child.kill()
    server.close()
  }
}

main().catch((error) => {
  console.error('验收失败：', error)
  process.exitCode = 1
})
