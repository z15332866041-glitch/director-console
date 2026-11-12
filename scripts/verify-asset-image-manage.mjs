/**
 * 资产库图片管理真机验收（Electron 应用 + 本地 mock 生图，不花钱）：
 *   1) 资产页人物卡 → 抽屉里「生成一张」2 次，得到 2 张图；
 *   2) 点第 1 张「★ 设为标准」→ 该图 viewRole=main 且唯一；最新图（latestEntry 走 manifest）变成第 1 张；
 *   3) 点第 2 张「✕ 删除」→ 二次确认中文提示「仅从资产移除，磁盘文件保留」；删完列表只剩 1 张、状态 ready、磁盘文件还在；
 *   4) 手动上传一张本地 png → 复制到 资产/上传/、登记 sha、成为标准图（原生选图框无法在无头环境点，走同一个 IPC 的 sourcePath 分支）；
 *   5) 场景抽屉里选 4:3 + 1K 生成，抓 mock 请求体确认 ratio/size 透传；人物抽屉断言只有一个生成入口。
 *
 * 用法：pnpm --filter @dc/desktop build && node scripts/verify-asset-image-manage.mjs
 * 证据：_tmp/asset-image-manage.json
 *   6) 场景/道具走同一个图片面板（同一套组件复用）。
 *
 * 截图：_tmp/asset-image-manage-1-generated.png、asset-image-manage-2-standard.png、
 *       asset-image-manage-3-confirm.png、asset-image-manage-4-after-remove.png、
 *       asset-image-manage-5-uploaded.png、asset-image-manage-6-hover-actions.png、
 *       asset-image-manage-7-ratio-size.png、asset-image-manage-8-scene.png、
 *       asset-image-manage-9-prop.png
 *
 * 说明：原生选图框无法在无头 CDP 里点，上传用例走同一个 IPC 的 sourcePath 分支
 *      （按钮本身的 DOM 存在与可用性另有断言）。
 */
import { spawn } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const appDir = join(root, 'apps', 'desktop')
const electron = join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe')
const evidenceFile = join(root, '_tmp', 'asset-image-manage.json')
const shot = (name) => join(root, '_tmp', `asset-image-manage-${name}.png`)
const port = 9495

/* ---------- 每次生成返回内容不同的小 PNG（宽图，便于肉眼看是否被裁） ---------- */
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

/** 画一张带 4 边框 + 左右分色的图：边框完整可见 = 图片没有被裁切。 */
function pngFor(text, width = 96, height = 54) {
  const digest = createHash('sha256').update(text).digest()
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
      const border = x < 2 || y < 2 || x >= width - 2 || y >= height - 2
      const left = x < width / 2
      raw[at] = border ? 20 : left ? digest[0] : 245
      raw[at + 1] = border ? 20 : left ? digest[1] : 245
      raw[at + 2] = border ? 20 : left ? digest[2] : 245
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
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** mock 生图服务：记录每次请求的 size/ratio，返回逐次不同内容的 PNG */
const calls = { images: [] }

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

const server = createServer(async (req, res) => {
  const body = await readBody(req)
  const url = req.url ?? ''
  if (url.endsWith('/chat/completions')) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { content: '{}' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }))
    return
  }
  if (url.endsWith('/images/generations')) {
    const payload = JSON.parse(body.toString('utf8'))
    const index = calls.images.length + 1
    const bytes = pngFor(`${payload.prompt ?? ''}#${index}`)
    calls.images.push({
      route: 'generations',
      prompt: String(payload.prompt ?? '').slice(0, 120),
      size: payload.size ?? null,
      ratio: payload.ratio ?? null,
      outHash: sha256(bytes)
    })
    await sleep(250)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: bytes.toString('base64') }] }))
    return
  }
  if (url.endsWith('/images/edits')) {
    const contentType = req.headers['content-type'] ?? ''
    const boundary = /boundary=(?:"([^"]+)"|([^;]+))/.exec(contentType)
    let prompt = ''
    let size = null
    let ratio = null
    const refHashes = []
    if (boundary) {
      for (const part of splitMultipart(body, boundary[1] ?? boundary[2])) {
        const splitAt = part.indexOf('\r\n\r\n')
        if (splitAt < 0) continue
        const headers = part.slice(0, splitAt).toString('latin1')
        const content = part.slice(splitAt + 4, part.length - 2)
        const name = /name="([^"]+)"/.exec(headers)?.[1] ?? ''
        if (name === 'prompt') prompt = content.toString('utf8')
        if (name === 'size') size = content.toString('utf8')
        if (name === 'ratio') ratio = content.toString('utf8')
        if (name === 'image[]' || name === 'image') refHashes.push(sha256(content))
      }
    }
    const index = calls.images.length + 1
    const bytes = pngFor(`${prompt}#${index}`)
    calls.images.push({ route: 'edits', prompt: prompt.slice(0, 120), size, ratio, refs: refHashes.length, outHash: sha256(bytes) })
    await sleep(250)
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

const evidence = { steps: [], calls, screenshots: [] }
function record(step, data) {
  evidence.steps.push({ step, at: new Date().toISOString(), ...data })
  console.log(`[evidence] ${step}: ${JSON.stringify(data).slice(0, 240)}`)
}

async function main() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`

  const workRoot = mkdtempSync(join(tmpdir(), 'dc-e2e-asset-img-'))
  const projectPath = join(workRoot, 'proj')
  const userData = join(workRoot, 'userdata')
  const baseImage = join(workRoot, 'base-character.png')
  const uploadImage = join(workRoot, '手动上传-4x3.png')
  mkdirSync(userData, { recursive: true })
  writeFileSync(baseImage, pngFor('base-character-sheet'))
  writeFileSync(uploadImage, pngFor('manual-upload-4x3', 120, 90))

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
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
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

    async function waitFor(expr, label, timeoutMs = 25000) {
      const deadline = Date.now() + timeoutMs
      let last
      while (Date.now() < deadline) {
        last = await evaluate(expr)
        if (last) return last
        await sleep(120)
      }
      throw new Error(`等待超时：${label}（最后值：${JSON.stringify(last)?.slice(0, 400)}）`)
    }

    async function screenshot(name) {
      const data = await send('Page.captureScreenshot', { format: 'png' })
      const file = shot(name)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, Buffer.from(data.data, 'base64'))
      evidence.screenshots.push(relative(root, file).replace(/\\/g, '/'))
      return file
    }

    const click = (selector) =>
      evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)})
        if (!el) throw new Error('找不到元素 ' + ${JSON.stringify(selector)})
        el.click()
        return true
      })()`)

    const clickByText = (wrapper, text) =>
      evaluate(`(() => {
        const scope = document.querySelector(${JSON.stringify(wrapper)})
        if (!scope) throw new Error('找不到容器 ' + ${JSON.stringify(wrapper)})
        const el = [...scope.querySelectorAll('button')].find((b) => b.textContent.trim().includes(${JSON.stringify(text)}))
        if (!el) throw new Error('找不到按钮 ' + ${JSON.stringify(text)})
        el.click()
        return true
      })()`)

    /** React 受控 select：必须用原型 setter + change 事件 */
    const setSelect = (selector, value) =>
      evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)})
        if (!el) throw new Error('找不到下拉 ' + ${JSON.stringify(selector)})
        const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set
        setter.call(el, ${JSON.stringify(value)})
        el.dispatchEvent(new Event('change', { bubbles: true }))
        return el.value
      })()`)

    /* ---------- 0. 设置 mock 供应商 ---------- */
    await invoke(`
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

    /* ---------- 1. 建项目并从项目页打开 ---------- */
    await invoke(`
      const r = await window.dc.project.create({ name: '资产图片管理验收', path: ${JSON.stringify(projectPath)} });
      if (!r.ok) throw new Error('project.create: ' + JSON.stringify(r.error));
      return true;
    `)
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

    /* ---------- 2. 角色 + 空资产 + 一个镜头（给 manifest 用） ---------- */
    await invoke(`
      // 外形提示词就是角色图片面板的生成提示词（空提示词时生成按钮会被禁用）
      const c = await window.dc.character.upsert({
        projectPath: ${JSON.stringify(projectPath)},
        name: '赵建飞',
        importance: 'lead',
        appearance: '中国人，东亚面孔，40岁男性，方脸，短寸头，深灰夹克'
      });
      if (!c.ok) throw new Error('character.upsert: ' + JSON.stringify(c.error));
      const a = await window.dc.asset.upsert({ projectPath: ${JSON.stringify(projectPath)}, kind: 'character', name: '赵建飞', filePath: ${JSON.stringify(baseImage)} });
      if (!a.ok) throw new Error('asset.upsert: ' + JSON.stringify(a.error));
      // upsert 必须带图（不带会弹选图框），先落地一张再软移除成空资产，方便从 0 开始数「生成 2 张」
      const cleared = await window.dc.asset.removeImage({ projectPath: ${JSON.stringify(projectPath)}, assetId: a.data.id, path: a.data.images[0].path });
      if (!cleared.ok) throw new Error('asset.removeImage: ' + JSON.stringify(cleared.error));
      const sb = await window.dc.storyboard.save({
        projectPath: ${JSON.stringify(projectPath)},
        shots: [{ sceneIndex: 1, size: '中景', camera: '平视', visual: '赵建飞站在便利店门口', line: '你回来了。', speaker: '赵建飞', kind: 'dialogue', durSec: 3 }]
      });
      if (!sb.ok) throw new Error('storyboard.save: ' + JSON.stringify(sb.error));
      return true;
    `)
    const characterAsset = await invoke(`
      const list = await window.dc.asset.list({ projectPath: ${JSON.stringify(projectPath)} });
      if (!list.ok) throw new Error('asset.list: ' + JSON.stringify(list.error));
      const asset = list.data.find((item) => item.kind === 'character' && item.name === '赵建飞');
      return asset;
    `)
    const assetId = characterAsset.id
    record('初始资产', { assetId, images: characterAsset.images.length, status: characterAsset.status })

    /* ---------- 3. 打开人物抽屉 ---------- */
    await evaluate(`window.location.hash = '#/assets?filter=character'; true`)
    await waitFor(`Boolean(document.querySelector('[data-asset-card="赵建飞"]'))`, '人物卡出现')
    await click(`[data-asset-card="赵建飞"]`)
    await waitFor(`Boolean(document.querySelector('[data-testid="asset-img-panel"]'))`, '图片面板出现')
    await waitFor(`Boolean(document.querySelector('[data-testid="character-sheet-generate"]'))`, '生成角色设定图按钮出现')

    /* ---------- 3.5 人物只保留一个生成入口 ---------- */
    const characterToolbar = await evaluate(`
      (() => {
        const panel = document.querySelector('[data-testid="asset-img-panel"]')
        return {
          upload: Boolean(panel.querySelector('[data-testid="asset-img-upload"]')),
          duplicateGenerate: Boolean(panel.querySelector('[data-testid="asset-img-generate"]')),
          duplicateRatio: Boolean(panel.querySelector('[data-testid="asset-img-ratio"]')),
          sheetButton: Boolean(document.querySelector('[data-testid="character-sheet-generate"]'))
        }
      })()
    `)
    record('人物抽屉只有一个生成入口', characterToolbar)
    if (!characterToolbar.upload || !characterToolbar.sheetButton) throw new Error('人物抽屉缺少上传或设定图按钮')
    if (characterToolbar.duplicateGenerate || characterToolbar.duplicateRatio) {
      throw new Error('人物抽屉不应再出现第二个「生成一张」入口')
    }

    /* ---------- 4. 用「生成角色设定图」出 2 张 ---------- */
    for (let i = 1; i <= 2; i++) {
      await click(`[data-testid="character-sheet-generate"]`)
      await waitFor(
        `document.querySelectorAll('.asset-img-grid .asset-img').length === ${i}`,
        `生成第 ${i} 张`,
        40000
      )
    }
    const afterGen = await invoke(`
      const list = await window.dc.asset.list({ projectPath: ${JSON.stringify(projectPath)} });
      return list.data.find((item) => item.id === ${JSON.stringify(assetId)});
    `)
    record('生成 2 张', {
      images: afterGen.images.map((img) => ({ path: img.path, viewRole: img.viewRole ?? null })),
      status: afterGen.status
    })
    await screenshot('1-generated')

    /** manifest 里的手动 cast 参考图 = latestEntry（标准图优先，否则最后一张） */
    const manifestPath = () =>
      invoke(`
        const bind = await window.dc.asset.bind({ projectPath: ${JSON.stringify(projectPath)}, segmentNo: 1, assetIds: [${JSON.stringify(assetId)}] });
        if (!bind.ok) throw new Error('asset.bind: ' + JSON.stringify(bind.error));
        const m = await window.dc.asset.manifest({ projectPath: ${JSON.stringify(projectPath)}, segmentNo: 1 });
        if (!m.ok) throw new Error('asset.manifest: ' + JSON.stringify(m.error));
        return m.data.refs.find((ref) => ref.assetId === ${JSON.stringify(assetId)})?.path ?? null;
      `)

    const beforeStandard = await manifestPath()
    record('设为标准前 latestEntry', { path: beforeStandard, expect: afterGen.images[1].path })
    if (beforeStandard !== afterGen.images[1].path) {
      throw new Error(`设为标准前应取最后一张，实际 ${beforeStandard}`)
    }

    /* ---------- 5. 第 1 张设为标准 ---------- */
    await click(`.asset-img-grid .asset-img[data-img-index="1"] [data-img-act="set-main"]`)
    await waitFor(
      `document.querySelector('.asset-img-grid .asset-img[data-img-index="1"]')?.dataset.main === 'true'`,
      '第 1 张变成标准图'
    )
    const afterStandard = await invoke(`
      const list = await window.dc.asset.list({ projectPath: ${JSON.stringify(projectPath)} });
      return list.data.find((item) => item.id === ${JSON.stringify(assetId)});
    `)
    const mains = afterStandard.images.filter((img) => img.viewRole === 'main')
    record('第 1 张设为标准', {
      mains: mains.map((img) => img.path),
      images: afterStandard.images.map((img) => ({ path: img.path, viewRole: img.viewRole ?? null }))
    })
    if (mains.length !== 1) throw new Error(`标准图应唯一，实际 ${mains.length} 张`)
    if (mains[0].path !== afterStandard.images[0].path) throw new Error('标准图不是第 1 张')
    const standardManifest = await manifestPath()
    record('设为标准后 latestEntry', { path: standardManifest, expect: afterStandard.images[0].path })
    if (standardManifest !== afterStandard.images[0].path) throw new Error('latestEntry 没有跟着标准图走')
    await screenshot('2-standard')

    /* ---------- 6. 删除第 2 张（二次确认中文提示） ---------- */
    await click(`.asset-img-grid .asset-img[data-img-index="2"] [data-img-act="delete"]`)
    await waitFor(`Boolean(document.querySelector('.modal'))`, '删除确认弹窗')
    const confirmText = await evaluate(`document.querySelector('.modal .modal-body')?.innerText ?? ''`)
    record('删除确认文案', { text: confirmText })
    if (!confirmText.includes('仅从资产移除，磁盘文件保留')) throw new Error('确认文案缺少「磁盘文件保留」说明')
    await screenshot('3-confirm')
    await clickByText('.modal .modal-foot', '确认')
    await waitFor(`document.querySelectorAll('.asset-img-grid .asset-img').length === 1`, '删完只剩 1 张')

    const afterRemove = await invoke(`
      const list = await window.dc.asset.list({ projectPath: ${JSON.stringify(projectPath)} });
      return list.data.find((item) => item.id === ${JSON.stringify(assetId)});
    `)
    const removedPath = afterStandard.images[1].path
    record('删除第 2 张', {
      remaining: afterRemove.images.map((img) => img.path),
      status: afterRemove.status,
      removedFileStillOnDisk: existsSync(join(projectPath, removedPath))
    })
    if (afterRemove.images.length !== 1) throw new Error('删除后应只剩 1 张')
    if (afterRemove.status !== 'ready') throw new Error(`删除后状态应为 ready，实际 ${afterRemove.status}`)
    if (!existsSync(join(projectPath, removedPath))) throw new Error('软移除不应删除磁盘文件')
    await screenshot('4-after-remove')

    /* ---------- 7. 手动上传一张本地 png ---------- */
    // 原生选图框无法在无头 CDP 里点：走同一个 IPC，把选好的绝对路径直接传进去
    const uploadResult = await invoke(`
      const r = await window.dc.asset.uploadImage({
        projectPath: ${JSON.stringify(projectPath)},
        assetId: ${JSON.stringify(assetId)},
        sourcePath: ${JSON.stringify(uploadImage)}
      });
      if (!r.ok) throw new Error('uploadImage: ' + JSON.stringify(r.error));
      return r.data;
    `)
    const uploaded = uploadResult.image
    record('手动上传', {
      path: uploaded.path,
      viewRole: uploaded.viewRole ?? null,
      sha256: uploaded.sha256,
      bytes: uploaded.bytes,
      status: uploadResult.status,
      message: uploadResult.message,
      copiedExists: existsSync(join(projectPath, uploaded.path)),
      matchesSource: readFileSync(join(projectPath, uploaded.path)).equals(readFileSync(uploadImage))
    })
    if (uploaded.viewRole !== 'main') throw new Error('上传后应成为标准图')
    if (!uploaded.path.startsWith('资产/上传/character-赵建飞-')) throw new Error(`上传落盘路径不对：${uploaded.path}`)
    if (!existsSync(join(projectPath, uploaded.path))) throw new Error('上传文件没有复制到项目里')

    // 关掉抽屉再打开，确认 UI 刷新成 2 张、且上传的那张是标准图
    await evaluate(`
      (() => {
        const btn = [...document.querySelectorAll('.drawer .drawer-head button')].find((b) => b.textContent.trim() === '关闭')
        if (!btn) throw new Error('找不到抽屉关闭按钮')
        btn.click()
        return true
      })()
    `)
    await sleep(400)
    // 上传走的是 IPC（跳过了面板的 onChanged），切页面让资产页重新 load 一次再看 UI
    await evaluate(`window.location.hash = '#/script'; true`)
    await waitFor(`window.location.hash.includes('/script')`, '切到剧本页')
    await evaluate(`window.location.hash = '#/assets?filter=character'; true`)
    await waitFor(`Boolean(document.querySelector('[data-asset-card="赵建飞"]'))`, '回到资产页人物筛选')
    await click(`[data-asset-card="赵建飞"]`)
    await waitFor(`document.querySelectorAll('.asset-img-grid .asset-img').length === 2`, '重开后图片面板 2 张')
    const uiMain = await evaluate(`
      (() => {
        const tiles = [...document.querySelectorAll('.asset-img-grid .asset-img')]
        return tiles.map((tile) => ({ main: tile.dataset.main, badge: tile.querySelector('.asset-img-badge')?.textContent?.trim() ?? null }))
      })()
    `)
    record('UI 标准图角标', { tiles: uiMain })
    if (!uiMain.some((tile) => tile.main === 'true' && tile.badge === '标准')) throw new Error('UI 没显示「标准」角标')
    await screenshot('5-uploaded')

    // hover 到第 1 张图上，把「★ 设为标准 / ✕ 删除」两个 hover 按钮拍进证据
    const hoverPoint = await evaluate(`
      (() => {
        const tile = document.querySelector('.asset-img-grid .asset-img')
        const box = tile.getBoundingClientRect()
        return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) }
      })()
    `)
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...hoverPoint })
    await sleep(350)
    await screenshot('6-hover-actions')

    /* ---------- 8. 比例/分辨率透传改到场景面板验证（人物无此控件） ---------- */
    const characterStillHasRatio = await evaluate(
      `Boolean(document.querySelector('[data-testid="asset-img-ratio"]'))`
    )
    record('人物面板无比例控件', { ratio: characterStillHasRatio })
    if (characterStillHasRatio) throw new Error('人物面板不应出现比例下拉')

    /* ---------- 9. 场景资产复用同一套面板 ---------- */
    await invoke(`
      const r = await window.dc.asset.upsert({
        projectPath: ${JSON.stringify(projectPath)},
        kind: 'scene',
        name: '便利店门口',
        filePath: ${JSON.stringify(uploadImage)}
      });
      if (!r.ok) throw new Error('asset.upsert scene: ' + JSON.stringify(r.error));
      const p = await window.dc.asset.upsert({
        projectPath: ${JSON.stringify(projectPath)},
        kind: 'prop',
        name: '牛皮纸袋',
        filePath: ${JSON.stringify(uploadImage)}
      });
      if (!p.ok) throw new Error('asset.upsert prop: ' + JSON.stringify(p.error));
      const list = await window.dc.asset.list({ projectPath: ${JSON.stringify(projectPath)} });
      const scene = list.data.find((item) => item.kind === 'scene' && item.name === '便利店门口');
      const s1 = await window.dc.asset.updatePrompt({ projectPath: ${JSON.stringify(projectPath)}, assetId: scene.id, prompt: '夜晚便利店门口，卷帘门紧闭，暖黄招牌灯，地面积水反光，无人' });
      if (!s1.ok) throw new Error('asset.updatePrompt scene: ' + JSON.stringify(s1.error));
      const prop = list.data.find((item) => item.kind === 'prop' && item.name === '牛皮纸袋');
      const s2 = await window.dc.asset.updatePrompt({ projectPath: ${JSON.stringify(projectPath)}, assetId: prop.id, prompt: '一个空的牛皮纸袋，袋口打开，纯色浅灰背景，产品图' });
      if (!s2.ok) throw new Error('asset.updatePrompt prop: ' + JSON.stringify(s2.error));
      return true;
    `)
    for (const [filter, name, shotName] of [
      ['scene', '便利店门口', '8-scene'],
      ['prop', '牛皮纸袋', '9-prop']
    ]) {
      await evaluate(`window.location.hash = '#/script'; true`)
      await waitFor(`window.location.hash.includes('/script')`, '切到剧本页')
      await evaluate(`window.location.hash = '#/assets?filter=${filter}'; true`)
      await waitFor(`Boolean(document.querySelector('[data-asset-card="${name}"]'))`, `${name} 资产卡出现`)
      await click(`[data-asset-card="${name}"]`)
      await waitFor(`Boolean(document.querySelector('[data-testid="asset-img-panel"]'))`, `${name} 图片面板出现`)
      const hasTools = await evaluate(`
        (() => {
          const panel = document.querySelector('[data-testid="asset-img-panel"]')
          return {
            upload: Boolean(panel.querySelector('[data-testid="asset-img-upload"]')),
            ratio: Boolean(panel.querySelector('[data-testid="asset-img-ratio"]')),
            size: Boolean(panel.querySelector('[data-testid="asset-img-size"]')),
            generate: Boolean(panel.querySelector('[data-testid="asset-img-generate"]')),
            tiles: panel.querySelectorAll('.asset-img').length
          }
        })()
      `)
      record(`${filter} 抽屉面板`, hasTools)
      if (!hasTools.upload || !hasTools.ratio || !hasTools.size || !hasTools.generate || hasTools.tiles !== 1) {
        throw new Error(`${filter} 抽屉缺少图片管理能力`)
      }
      const hoverProp = await evaluate(`
        (() => {
          const tile = document.querySelector('.asset-img-grid .asset-img')
          const box = tile.getBoundingClientRect()
          return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) }
        })()
      `)
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...hoverProp })
      await sleep(300)
      await screenshot(shotName)
      if (filter === 'scene') {
        const sceneCallsBefore = calls.images.length
        await setSelect('[data-testid="asset-img-ratio"]', '4:3')
        await setSelect('[data-testid="asset-img-size"]', '1K')
        await click(`[data-testid="asset-img-generate"]`)
        await waitFor(
          `document.querySelectorAll('.asset-img-grid .asset-img').length === 2`,
          '场景按 4:3 + 1K 生成',
          40000
        )
        const sceneCall = calls.images[calls.images.length - 1]
        record('比例/分辨率透传', { callsBefore: sceneCallsBefore, request: sceneCall })
        if (sceneCall.ratio !== '4:3') throw new Error(`请求 ratio 应为 4:3，实际 ${sceneCall.ratio}`)
        if (sceneCall.size !== '1K') throw new Error(`请求 size 应为 1K，实际 ${sceneCall.size}`)
        await screenshot('7-ratio-size')
      }
      await evaluate(`
        (() => {
          const btn = [...document.querySelectorAll('.drawer .drawer-head button')].find((b) => b.textContent.trim() === '关闭')
          if (btn) btn.click()
          return true
        })()
      `)
      await sleep(250)
    }

    evidence.ok = true
    evidence.projectPath = projectPath
    evidence.assetId = assetId
  } finally {
    try {
      if (ws) ws.close()
    } catch {
      // ignore
    }
    child.kill()
    server.close()
    writeFileSync(evidenceFile, JSON.stringify({ ...evidence, logs: logs.join('').slice(-2000) }, null, 2))
  }
}

main()
  .then(() => {
    console.log('验收通过')
    process.exit(0)
  })
  .catch((error) => {
    console.error('验收失败：', error instanceof Error ? error.message : error)
    if (!evidence.ok) evidence.error = error instanceof Error ? error.message : String(error)
    writeFileSync(evidenceFile, JSON.stringify({ ...evidence, logs: [] }, null, 2))
    process.exit(1)
  })
