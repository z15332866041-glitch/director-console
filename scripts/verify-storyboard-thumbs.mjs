/**
 * 分镜页缩略图「完整展示」真机截图证据（Electron 应用 + 本地 mock LLM，不花钱）：
 *   1) 建项目 → 导入剧本 → mock 抽取 → 存 6 个镜头（一行多镜）；
 *   2) 建一个 16:9 的场景图/人物图，让分镜缩略图有真实图片；
 *   3) 打开分镜页，量每张缩略图的盒子：宽度跟随卡片、宽高比 = 项目画幅（16:9）；
 *   4) 检查图片 object-fit=contain（不裁切）+ 轨道不横向溢出；
 *   5) 点缩略图仍然打开大图 Modal。
 *
 * 用法：pnpm --filter @dc/desktop build && node scripts/verify-storyboard-thumbs.mjs
 * 证据：_tmp/storyboard-thumbs.json
 * 截图：_tmp/storyboard-thumbs-1-timeline.png、_tmp/storyboard-thumbs-2-zoom.png
 */
import { spawn } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const appDir = join(root, 'apps', 'desktop')
const electron = join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe')
const evidenceFile = join(root, '_tmp', 'storyboard-thumbs.json')
const shotFile = (name) => join(root, '_tmp', `storyboard-thumbs-${name}.png`)
const port = 9496

/* ---------- 16:9 测试图：四边框 + 左右分色，边框完整可见即证明没有裁切 ---------- */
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

function pngFor(text, width = 160, height = 90) {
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
      const border = x < 3 || y < 3 || x >= width - 3 || y >= height - 3
      const left = x < width / 2
      raw[at] = border ? 15 : left ? digest[0] : 240
      raw[at + 1] = border ? 15 : left ? digest[1] : 200
      raw[at + 2] = border ? 15 : left ? digest[2] : 120
      raw[at + 3] = 255
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('tEXt', Buffer.from(`Comment\0${text.slice(0, 120)}`, 'latin1')),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

const EXTRACTION = {
  docType: 'prose',
  setting: { era: '1990年代', country: '中国', region: '北方小城', note: '市井现实' },
  characters: [{ name: '赵建飞', aliases: [], appearance: '中国人，东亚面孔，40岁男性，方脸，短寸头，深灰夹克', phases: [] }],
  scenes: [{ name: '客厅', prompt: '1990年代北方小城客厅，木家具，暖光，水泥地', timeOfDay: ['day'] }],
  props: [],
  dialogue: [
    { id: 'd1', sceneIndex: 1, speaker: '赵建飞', text: '你回来了。', kind: 'dialogue' },
    { id: 'd2', sceneIndex: 1, speaker: '赵建飞', text: '外面下着雨呢。', kind: 'dialogue' }
  ],
  suggestions: []
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

const calls = { llm: [], images: [] }

const server = createServer(async (req, res) => {
  const body = await readBody(req)
  const url = req.url ?? ''
  if (url.endsWith('/chat/completions')) {
    const payload = JSON.parse(body.toString('utf8'))
    const system = payload.messages?.find((message) => message.role === 'system')?.content ?? ''
    calls.llm.push({ scope: system.slice(0, 20) })
    const content = system.includes('短剧剧本结构化助手') ? JSON.stringify(EXTRACTION) : '{}'
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }))
    return
  }
  if (url.endsWith('/images/generations')) {
    const payload = JSON.parse(body.toString('utf8'))
    const index = calls.images.length + 1
    const bytes = pngFor(`${payload.prompt ?? ''}#${index}`)
    calls.images.push({ size: payload.size ?? null, ratio: payload.ratio ?? null })
    await sleep(200)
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

const evidence = { steps: [], screenshots: [] }
function record(step, data) {
  evidence.steps.push({ step, at: new Date().toISOString(), ...data })
  console.log(`[evidence] ${step}: ${JSON.stringify(data).slice(0, 260)}`)
}

async function main() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`

  const workRoot = mkdtempSync(join(tmpdir(), 'dc-e2e-storyboard-thumb-'))
  const projectPath = join(workRoot, 'proj')
  const userData = join(workRoot, 'userdata')
  const scriptPath = join(workRoot, '剧本.txt')
  const sceneImage = join(workRoot, 'scene-16x9.png')
  const characterImage = join(workRoot, 'character-16x9.png')
  mkdirSync(userData, { recursive: true })
  writeFileSync(sceneImage, pngFor('scene-16x9-landscape'))
  writeFileSync(characterImage, pngFor('character-16x9-landscape'))
  writeFileSync(scriptPath, ['第1场 客厅 日', '赵建飞：你回来了。', '赵建飞：外面下着雨呢。'].join('\n'), 'utf8')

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
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false })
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
      const file = shotFile(name)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, Buffer.from(data.data, 'base64'))
      evidence.screenshots.push(relative(root, file).replace(/\\/g, '/'))
      return file
    }

    /* ---------- 1. mock 供应商 + 项目 ---------- */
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
      const r = await window.dc.project.create({ name: '分镜缩略图验收', path: ${JSON.stringify(projectPath)} });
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

    /* ---------- 2. 导入剧本 + mock 抽取 + 存 6 个镜头 ---------- */
    await invoke(`
      const imp = await window.dc.script.importPath({ projectPath: ${JSON.stringify(projectPath)}, sourcePath: ${JSON.stringify(scriptPath)} });
      if (!imp.ok) throw new Error('script.importPath: ' + JSON.stringify(imp.error));
      const ext = await window.dc.script.extract({ projectPath: ${JSON.stringify(projectPath)} });
      if (!ext.ok) throw new Error('script.extract: ' + JSON.stringify(ext.error));
      const shots = [
        { sceneIndex: 1, size: '远景', camera: '平视', visual: '夜里的小区门口，路灯下的雨丝', durSec: 2.5 },
        { sceneIndex: 1, size: '中景', camera: '平视', visual: '赵建飞撑着旧伞走到卷帘门前', line: '你回来了。', speaker: '赵建飞', kind: 'dialogue', durSec: 2.5 },
        { sceneIndex: 1, size: '特写', camera: '平视', visual: '赵建飞的手推开卷帘门', durSec: 2.5 },
        { sceneIndex: 1, size: '中景', camera: '侧面', visual: '客厅里的旧木桌和台灯', line: '外面下着雨呢。', speaker: '赵建飞', kind: 'dialogue', durSec: 2.5 },
        { sceneIndex: 1, size: '近景', camera: '俯拍', visual: '赵建飞把湿伞靠在门边', durSec: 2.5 }
      ];
      const sb = await window.dc.storyboard.save({ projectPath: ${JSON.stringify(projectPath)}, shots });
      if (!sb.ok) throw new Error('storyboard.save: ' + JSON.stringify(sb.error));
      // 16:9 场景图 + 人物图：分镜缩略图优先用参考图
      const sceneAsset = await window.dc.asset.upsert({ projectPath: ${JSON.stringify(projectPath)}, kind: 'scene', name: '客厅', filePath: ${JSON.stringify(sceneImage)} });
      if (!sceneAsset.ok) throw new Error('asset.upsert scene: ' + JSON.stringify(sceneAsset.error));
      const charAsset = await window.dc.asset.upsert({ projectPath: ${JSON.stringify(projectPath)}, kind: 'character', name: '赵建飞', filePath: ${JSON.stringify(characterImage)} });
      if (!charAsset.ok) throw new Error('asset.upsert character: ' + JSON.stringify(charAsset.error));
      return { segments: sb.data.segments, shots: sb.data.shots };
    `)
    const board = await invoke(`
      const r = await window.dc.storyboard.get({ projectPath: ${JSON.stringify(projectPath)} });
      if (!r.ok) throw new Error('storyboard.get: ' + JSON.stringify(r.error));
      return r.data;
    `)
    record('分镜数据', {
      segments: board.segments.length,
      shots: board.segments.reduce((sum, seg) => sum + seg.shots.length, 0),
      shotsPerSegment: board.segments.map((seg) => seg.shots.length),
      projectAspect: '16:9'
    })
    const totalShots = board.segments.reduce((sum, seg) => sum + seg.shots.length, 0)
    if (totalShots !== 5) throw new Error(`应为 5 个镜头，实际 ${totalShots}`)

    /* ---------- 3. 打开分镜页，量缩略图 ---------- */
    await evaluate(`window.location.hash = '#/storyboard'; true`)
    await waitFor(`Boolean(document.querySelector('[data-testid="storyboard-track"]'))`, '分镜轨道出现')
    await waitFor(
      `document.querySelectorAll('[data-testid="storyboard-shot"] .vis-thumb img').length === 5`,
      '5 张缩略图都加载出来'
    )
    await sleep(400)

    const metrics = await evaluate(`
      (() => {
        const track = document.querySelector('[data-testid="storyboard-track"]')
        const shots = [...document.querySelectorAll('[data-testid="storyboard-shot"]')]
        const frameAspect = track.dataset.frameAspect
        return {
          frameAspect,
          track: {
            clientWidth: track.clientWidth,
            scrollWidth: track.scrollWidth,
            height: Math.round(track.getBoundingClientRect().height)
          },
          thumbs: shots.map((shot) => {
            const thumb = shot.querySelector('.vis-thumb')
            const img = thumb.querySelector('img')
            const box = thumb.getBoundingClientRect()
            const shotBox = shot.getBoundingClientRect()
            return {
              cardWidth: Math.round(shotBox.width),
              boxWidth: Math.round(box.width),
              boxHeight: Math.round(box.height),
              boxRatio: Number((box.width / box.height).toFixed(3)),
              naturalRatio: Number((img.naturalWidth / img.naturalHeight).toFixed(3)),
              objectFit: getComputedStyle(img).objectFit,
              /** 高度被 max-height 兜住（宽卡片/竖向画幅）时不再要求盒子比例 = 画幅 */
              capped: box.height >= 167,
              /** 盒子宽高比 vs 16:9（1.778），差 < 2% 即视为按项目画幅撑开 */
              aspectDelta: Number(Math.abs(box.width / box.height - 16 / 9).toFixed(3))
            }
          })
        }
      })()
    `)
    record('缩略图尺寸', metrics)

    if (metrics.frameAspect !== '16 / 9') throw new Error(`frameAspect 应为 16 / 9，实际 ${metrics.frameAspect}`)
    if (metrics.thumbs.length !== 5) throw new Error('缩略图数量不对')
    for (const thumb of metrics.thumbs) {
      if (Math.abs(thumb.boxWidth - thumb.cardWidth) > 2) throw new Error('缩略图宽度没有跟随卡片')
      if (thumb.objectFit !== 'contain') throw new Error(`object-fit 应为 contain，实际 ${thumb.objectFit}`)
      if (thumb.capped) {
        // 卡片特别宽（一格段只有一镜）时用 max-height 兜住；此时整幅图仍然 contain 完整可见
        if (thumb.boxHeight < 160 || thumb.boxHeight > 172) throw new Error(`封顶高度不对：${thumb.boxHeight}`)
      } else {
        if (thumb.aspectDelta > 0.02) throw new Error(`缩略图未按项目画幅撑开：${thumb.boxRatio}`)
        if (Math.abs(thumb.boxRatio - thumb.naturalRatio) > 0.05) throw new Error('缩略图盒子比例与原图不一致')
      }
    }
    if (metrics.track.scrollWidth > metrics.track.clientWidth + 1) throw new Error('轨道出现横向溢出')
    record('缩略图校验', {
      contained: metrics.thumbs.every((t) => t.objectFit === 'contain'),
      widthFollowsCard: metrics.thumbs.every((t) => Math.abs(t.boxWidth - t.cardWidth) <= 2),
      aspectMatchesProject: metrics.thumbs.every((t) => t.capped || t.aspectDelta <= 0.02),
      cappedCount: metrics.thumbs.filter((t) => t.capped).length,
      noHorizontalOverflow: metrics.track.scrollWidth <= metrics.track.clientWidth + 1
    })
    await screenshot('1-timeline')

    /* ---------- 4. 点缩略图仍然打开大图 Modal ---------- */
    await evaluate(`
      (() => {
        const btn = document.querySelector('[data-testid="storyboard-shot"] .vis-thumb-open')
        if (!btn) throw new Error('缩略图不可点')
        btn.click()
        return true
      })()
    `)
    await waitFor(`Boolean(document.querySelector('.shot-preview'))`, '大图 Modal 打开')
    const modalInfo = await evaluate(`
      (() => {
        const img = document.querySelector('.shot-preview')
        return { width: Math.round(img.getBoundingClientRect().width), src: img.getAttribute('src')?.slice(-28) ?? null }
      })()
    `)
    record('点击打开大图', modalInfo)
    await screenshot('2-zoom')

    evidence.ok = true
    evidence.projectPath = projectPath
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
    evidence.error = error instanceof Error ? error.message : String(error)
    writeFileSync(evidenceFile, JSON.stringify(evidence, null, 2))
    process.exit(1)
  })
