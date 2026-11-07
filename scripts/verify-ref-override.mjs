/**
 * 真机验收（mock LLM，不花钱）：提示词页「手动参考图」覆盖自动结果。
 *   1) 自动模式：第 1 段 manifest 正好 2 张（场景「客厅」→ 角色「赵建飞」）；
 *   2) 弹窗里按 道具 → 场景 → 角色 顺序手动选 3 张并保存：
 *      卡片显示「手动（3 张）」，manifest 正好 3 张且顺序与选择一致；
 *   3) 单段入队使用覆盖结果（generation.request.references = 3 张、顺序一致）；
 *   4) 「恢复自动」清空覆盖，manifest 回到 2 张；
 *   5) 场景门禁：手动列表缺场景 → 生成被拒绝并提示手动补场景；
 *   6) 路径不存在：手动图文件被删 → 生成被拒绝并提示重新选图。
 *
 * 用法：pnpm --filter @dc/desktop build && node scripts/verify-ref-override.mjs
 * 证据：_tmp/ref-override-e2e.json；截图：_tmp/ref-override-prompt.png、_tmp/ref-override-dialog.png、_tmp/ref-override-manual.png
 */
import { spawn } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const appDir = join(root, 'apps', 'desktop')
const electron = join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe')
const evidenceFile = join(root, '_tmp', 'ref-override-e2e.json')
const promptPng = join(root, '_tmp', 'ref-override-prompt.png')
const dialogPng = join(root, '_tmp', 'ref-override-dialog.png')
const manualPng = join(root, '_tmp', 'ref-override-manual.png')
const debugPort = 9352

/* ---------- 每次生成返回内容不同的小 PNG，避免不同资产共用同一文件 ---------- */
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
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

const EXTRACTION = {
  docType: 'prose',
  setting: { era: '1990年代', country: '中国', region: '北方小城', note: '市井现实' },
  characters: [{ name: '赵建飞', aliases: [], appearance: '中国人，东亚面孔，40岁男性，方脸，短寸头，深灰夹克' }],
  scenes: [{ name: '客厅', prompt: '1990年代中国北方小城客厅，白天，窗光，木沙发', timeOfDay: ['day'] }],
  props: [],
  dialogue: [{ id: 'd1', sceneIndex: 1, speaker: '赵建飞', text: '我回来了。', kind: 'dialogue' }],
  suggestions: []
}

const STORYBOARD = {
  shots: [
    {
      sceneIndex: 1,
      size: '中景',
      camera: '固定',
      visual: '赵建飞推门走进客厅，站在茶几旁',
      line: '我回来了。',
      speaker: '赵建飞',
      durSec: 10
    }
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
  if (url.endsWith('/images/generations') || url.endsWith('/images/edits')) {
    let prompt = url
    try {
      const parsed = JSON.parse(body.toString('utf8'))
      if (parsed && typeof parsed.prompt === 'string') prompt = parsed.prompt
    } catch {
      // edits 是 multipart：用 URL + 长度区分，避免同一文件
      prompt = `${url}|${body.length}`
    }
    const bytes = pngFor(prompt)
    calls.images.push(url.endsWith('/edits') ? 'edits' : 'generations')
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: bytes.toString('base64') }] }))
    return
  }
  if (!url.endsWith('/chat/completions')) {
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{}')
    return
  }
  const payload = JSON.parse(body.toString('utf8'))
  const system = payload.messages?.find((message) => message.role === 'system')?.content ?? ''
  calls.llm.push({ system: system.slice(0, 20) })
  let content = '{}'
  if (system.includes('短剧剧本结构化助手')) content = JSON.stringify(EXTRACTION)
  else if (system.includes('短剧分镜师')) content = JSON.stringify(STORYBOARD)
  else if (system.includes('剧情类型标注员')) {
    const start = payload.messages.find((m) => m.role === 'user')?.content?.indexOf('[') ?? -1
    const user = payload.messages.find((m) => m.role === 'user')?.content ?? ''
    const end = user.lastIndexOf(']')
    let segments = []
    if (start >= 0 && end > start) {
      try {
        segments = JSON.parse(user.slice(start, end + 1))
      } catch {
        segments = []
      }
    }
    content = JSON.stringify({ genres: segments.map((segment) => ({ no: segment.no, genre: 'drama' })) })
  }
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }))
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitForTarget(port) {
  const deadline = Date.now() + 40000
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      const page = list.find((target) => target.type === 'page' && target.webSocketDebuggerUrl)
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

  const workRoot = mkdtempSync(join(tmpdir(), 'dc-ref-override-e2e-'))
  const projectPath = join(workRoot, 'proj')
  const userData = join(workRoot, 'userdata')
  const scriptPath = join(workRoot, '剧本.txt')
  mkdirSync(userData, { recursive: true })
  writeFileSync(scriptPath, ['第1场 客厅 日', '赵建飞：我回来了。'].join('\n'), 'utf8')

  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  const child = spawn(
    electron,
    [appDir, '--no-sandbox', `--user-data-dir=${userData}`, `--remote-debugging-port=${debugPort}`],
    { env, stdio: ['ignore', 'pipe', 'pipe'] }
  )
  const logs = []
  child.stdout.on('data', (chunk) => logs.push(String(chunk)))
  child.stderr.on('data', (chunk) => logs.push(String(chunk)))

  let ws = null
  try {
    const pageUrl = await waitForTarget(debugPort)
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
    await sleep(1200)

    async function evaluate(expression) {
      const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (result.exceptionDetails) {
        const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text
        throw new Error(`页面执行失败：${detail}`)
      }
      return result.result?.value
    }

    const invoke = (expr) => evaluate(`(async () => { ${expr} })()`)

    async function waitFor(expr, predicate, label, timeoutMs = 20000) {
      const deadline = Date.now() + timeoutMs
      let last
      while (Date.now() < deadline) {
        last = await evaluate(expr)
        if (predicate(last)) return last
        await sleep(150)
      }
      throw new Error(`等待超时：${label}（最后值：${JSON.stringify(last)?.slice(0, 400)}）`)
    }

    async function screenshot(file) {
      const shot = await send('Page.captureScreenshot', { format: 'png' })
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, Buffer.from(shot.data, 'base64'))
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
      return { ok: true };
    `)

    // 通过项目页新建项目，让 React 的 project 状态就位（直接调 API 不会更新页面）
    const created = await evaluate(`(async () => {
      location.hash = '#/project';
      await new Promise((resolve) => setTimeout(resolve, 600));
      const inputs = [...document.querySelectorAll('input')];
      const nameInput = inputs.find((input) => input.placeholder === '项目名');
      const pathInput = inputs.find((input) => input.placeholder === '项目目录（绝对路径）');
      if (!nameInput || !pathInput) throw new Error('找不到项目表单');
      const setValue = (input, value) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setValue(nameInput, '手动参考图验收');
      setValue(pathInput, ${JSON.stringify(projectPath)});
      await new Promise((resolve) => setTimeout(resolve, 100));
      const button = [...document.querySelectorAll('button')].find((node) => node.textContent?.trim() === '新建项目');
      if (!button) throw new Error('找不到新建项目按钮');
      button.click();
      for (let i = 0; i < 40; i++) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        if (location.hash === '#/script') break;
      }
      return location.hash;
    })()`)

    const pipeline = await invoke(`
      const projectPath = ${JSON.stringify(projectPath)};
      const imported = await window.dc.script.importPath({ projectPath, sourcePath: ${JSON.stringify(scriptPath)} });
      if (!imported.ok) throw new Error('script.importPath: ' + JSON.stringify(imported.error));
      const extracted = await window.dc.script.extract({ projectPath });
      if (!extracted.ok) throw new Error('script.extract: ' + JSON.stringify(extracted.error));
      const board = await window.dc.storyboard.generate({ projectPath, mode: 'all' });
      if (!board.ok) throw new Error('storyboard.generate: ' + JSON.stringify(board.error));
      const view = await window.dc.storyboard.get({ projectPath });
      if (!view.ok) throw new Error('storyboard.get: ' + JSON.stringify(view.error));
      const rendered = await window.dc.prompt.render({ projectPath, styleId: 'minimax-h3' });
      if (!rendered.ok) throw new Error('prompt.render: ' + JSON.stringify(rendered.error));
      const prompts = await window.dc.prompt.list({ projectPath });
      if (!prompts.ok) throw new Error('prompt.list: ' + JSON.stringify(prompts.error));
      // 资产图走 mock 生图（真实链路：asset.generate → 图像供应商）：场景/角色参与自动解析；
      // 道具只手动选（提示词里不出现，自动不会带）
      const assetSpecs = [
        ['scene', '客厅', '1990年代中国北方小城客厅，白天，窗光，木沙发'],
        ['character', '赵建飞', '中国人，东亚面孔，40岁男性，方脸，短寸头，深灰夹克，角色设定图'],
        ['prop', '搪瓷缸', '白底蓝边搪瓷缸，掉瓷，印花模糊']
      ];
      for (const [kind, name, prompt] of assetSpecs) {
        const gen = await window.dc.asset.generate({ projectPath, prompt, kind, name });
        if (!gen.ok) throw new Error('asset.generate ' + name + ': ' + JSON.stringify(gen.error));
      }
      const assets = await window.dc.asset.list({ projectPath });
      if (!assets.ok) throw new Error('asset.list: ' + JSON.stringify(assets.error));
      const pathOf = {};
      for (const asset of assets.data) {
        const image = asset.images[asset.images.length - 1];
        if (image) pathOf[asset.name] = image.path;
      }
      const auto = await window.dc.asset.manifest({ projectPath, segmentNo: 1 });
      if (!auto.ok) throw new Error('asset.manifest: ' + JSON.stringify(auto.error));
      return {
        segments: view.data.segments.map((segment) => ({ no: segment.no, scene: segment.scene })),
        shots: board.data.shots,
        prompts: prompts.data.map((item) => ({ no: item.no, rev: item.rev, text: item.text })),
        pathOf,
        auto: { refs: auto.data.refs.map((ref) => ({ name: ref.name, path: ref.path, source: ref.source })), override: auto.data.refOverride }
      };
    `)

    // 提示词页：自动模式 2 张
    await evaluate(`location.hash = '#/prompt'`)
    await waitFor(
      `(() => {
        const mode = document.querySelector('[data-ref-mode]');
        if (!mode) return null;
        const title = document.querySelector('.vis-prefs .section-title')?.textContent ?? '';
        return { mode: mode.dataset.refMode, text: mode.innerText, title };
      })()`,
      (value) => value && value.mode === 'auto',
      '提示词页段卡（自动模式）'
    )
    const autoCard = await evaluate(`(() => {
      const mode = document.querySelector('[data-ref-mode]');
      return {
        mode: mode.dataset.refMode,
        text: mode.innerText,
        refs: document.querySelectorAll('.vis-refs .vis-ref.has').length,
        title: document.querySelector('.vis-prefs .section-title')?.textContent ?? ''
      };
    })()`)
    await screenshot(promptPng)

    // 打开手动参考图弹窗，按 道具 → 场景 → 角色 顺序选 3 张
    await evaluate(`document.querySelector('[data-ref-open]').click(); true`)
    await waitFor(
      `(() => {
        const modal = document.querySelector('.modal');
        const dialog = document.querySelector('[data-ref-override-dialog]');
        if (!modal || !dialog) return null;
        return { title: modal.querySelector('.modal-head strong')?.textContent ?? '', text: dialog.innerText };
      })()`,
      (value) => value && value.title.includes('第 1 段 · 手动参考图'),
      '手动参考图弹窗'
    )
    const dialogGroups = await evaluate(
      `[...document.querySelectorAll('[data-ref-group]')].map((el) => ({ kind: el.dataset.refGroup, text: el.querySelector('h4')?.textContent ?? '' }))`
    )
    const order = ['搪瓷缸', '客厅', '赵建飞']
    for (const name of order) {
      const path = pipeline.pathOf[name]
      await evaluate(`document.querySelector('[data-ref-tile="${path}"]').click(); true`)
    }
    const selectedText = await evaluate(`document.querySelector('[data-ref-override-dialog] .ref-selected-head')?.textContent ?? ''`)
    await screenshot(dialogPng)
    await evaluate(`document.querySelector('[data-ref-save]').click(); true`)
    await waitFor(
      `(() => {
        const mode = document.querySelector('[data-ref-mode]');
        if (!mode || mode.dataset.refMode !== 'manual') return null;
        return { mode: mode.dataset.refMode, text: mode.innerText };
      })()`,
      (value) => value !== null,
      '保存后卡片切到手动模式'
    )

    const afterSave = await invoke(`
      const projectPath = ${JSON.stringify(projectPath)};
      const manifest = await window.dc.asset.manifest({ projectPath, segmentNo: 1 });
      if (!manifest.ok) throw new Error('asset.manifest: ' + JSON.stringify(manifest.error));
      const prompts = await window.dc.prompt.list({ projectPath });
      const prompt = prompts.ok ? prompts.data[0].text : '';
      const started = await window.dc.generation.start({ projectPath, segmentNo: 1, prompt });
      let taskRefs = null;
      if (started.ok) {
        const list = await window.dc.generation.list({ projectPath });
        const task = list.ok ? list.data.find((item) => item.id === started.data.id) : null;
        taskRefs = task?.request?.references ?? null;
        await window.dc.generation.cancel({ projectPath, id: started.data.id });
      }
      return {
        refs: manifest.data.refs.map((ref) => ({ name: ref.name, path: ref.path, source: ref.source, order: ref.order })),
        override: manifest.data.refOverride,
        blocking: manifest.data.blocking ?? null,
        taskRefs,
        startError: started.ok ? null : started.error
      };
    `)

    const manualCard = await evaluate(`(() => {
      const mode = document.querySelector('[data-ref-mode]');
      return { mode: mode.dataset.refMode, text: mode.innerText, refs: document.querySelectorAll('.vis-refs .vis-ref.has').length };
    })()`)
    await screenshot(manualPng)

    // 恢复自动：回到 2 张
    await evaluate(`document.querySelector('[data-ref-reset]').click(); true`)
    await waitFor(
      `(() => {
        const mode = document.querySelector('[data-ref-mode]');
        return mode && mode.dataset.refMode === 'auto' ? { text: mode.innerText } : null;
      })()`,
      (value) => value !== null,
      '恢复自动后卡片切回自动模式'
    )
    const afterReset = await invoke(`
      const projectPath = ${JSON.stringify(projectPath)};
      const manifest = await window.dc.asset.manifest({ projectPath, segmentNo: 1 });
      if (!manifest.ok) throw new Error('asset.manifest: ' + JSON.stringify(manifest.error));
      return {
        refs: manifest.data.refs.map((ref) => ({ name: ref.name, path: ref.path, source: ref.source })),
        override: manifest.data.refOverride,
        blocking: manifest.data.blocking ?? null
      };
    `)

    // 场景门禁：手动列表缺场景 → 生成被拒绝
    const gate = await invoke(`
      const projectPath = ${JSON.stringify(projectPath)};
      const pathOf = ${JSON.stringify(pipeline.pathOf)};
      const scene = { assetId: 'x', name: '客厅', path: pathOf['客厅'] };
      const char = { assetId: 'y', name: '赵建飞', path: pathOf['赵建飞'] };
      const assets = await window.dc.asset.list({ projectPath });
      const byName = Object.fromEntries(assets.data.map((asset) => [asset.name, asset.id]));
      const saved = await window.dc.segment.setRefOverride({
        projectPath,
        segmentNo: 1,
        refs: [{ assetId: byName['赵建飞'], name: '赵建飞', path: pathOf['赵建飞'] }]
      });
      if (!saved.ok) throw new Error('setRefOverride: ' + JSON.stringify(saved.error));
      const manifest = await window.dc.asset.manifest({ projectPath, segmentNo: 1 });
      const prompts = await window.dc.prompt.list({ projectPath });
      const prompt = prompts.ok ? prompts.data[0].text : '';
      const started = await window.dc.generation.start({ projectPath, segmentNo: 1, prompt });
      return {
        refs: manifest.data.refs.map((ref) => ref.name),
        blocking: manifest.data.blocking ?? null,
        startOk: started.ok,
        startError: started.ok ? null : started.error,
        sceneItem: scene,
        charItem: char
      };
    `)

    // 路径不存在：手动图文件被删 → 生成被拒绝并提示重新选图
    const missing = await invoke(`
      const projectPath = ${JSON.stringify(projectPath)};
      const pathOf = ${JSON.stringify(pipeline.pathOf)};
      const assets = await window.dc.asset.list({ projectPath });
      const byName = Object.fromEntries(assets.data.map((asset) => [asset.name, asset.id]));
      const saved = await window.dc.segment.setRefOverride({
        projectPath,
        segmentNo: 1,
        refs: [
          { assetId: byName['客厅'], name: '客厅', path: pathOf['客厅'] },
          { assetId: byName['赵建飞'], name: '赵建飞', path: pathOf['赵建飞'] }
        ]
      });
      if (!saved.ok) throw new Error('setRefOverride: ' + JSON.stringify(saved.error));
      return { saved: saved.data.refs.map((ref) => ref.name) };
    `)
    rmSync(join(projectPath, pipeline.pathOf['赵建飞']))
    const missingGate = await invoke(`
      const projectPath = ${JSON.stringify(projectPath)};
      const prompts = await window.dc.prompt.list({ projectPath });
      const prompt = prompts.ok ? prompts.data[0].text : '';
      const started = await window.dc.generation.start({ projectPath, segmentNo: 1, prompt });
      const manifest = await window.dc.asset.manifest({ projectPath, segmentNo: 1 });
      await window.dc.segment.clearRefOverride({ projectPath, segmentNo: 1 });
      return {
        startOk: started.ok,
        startError: started.ok ? null : started.error,
        blocking: manifest.ok ? (manifest.data.blocking ?? null) : null
      };
    `)

    const paths = order.map((name) => pipeline.pathOf[name])
    const checks = {
      autoManifestTwoRefs: pipeline.auto.refs.length === 2,
      autoOrderSceneThenCharacter:
        pipeline.auto.refs[0]?.name === '客厅' && pipeline.auto.refs[1]?.name === '赵建飞',
      autoCardMode: autoCard.mode === 'auto' && autoCard.text.includes('自动') && autoCard.refs === 2,
      dialogGroupsThree: dialogGroups.map((group) => group.text).join(',') === '人物,场景,道具',
      dialogSelectedThree: selectedText.includes('已选 3/9'),
      manualCardMode: manualCard.mode === 'manual' && manualCard.text.includes('手动（3 张）') && manualCard.refs === 3,
      manualManifestThree: afterSave.refs.length === 3,
      manualOrderKept: afterSave.refs.map((ref) => ref.path).join('|') === paths.join('|'),
      manualSourceTag: afterSave.refs.every((ref) => ref.source === '手动'),
      manualOverrideStored: afterSave.override.length === 3,
      enqueueUsesOverride:
        afterSave.startError === null && (afterSave.taskRefs ?? []).join('|') === paths.join('|'),
      resetToAuto: afterReset.override.length === 0 && afterReset.refs.length === 2,
      resetOrderSceneThenCharacter:
        afterReset.refs[0]?.name === '客厅' && afterReset.refs[1]?.name === '赵建飞',
      gateBlocksWithoutScene:
        gate.startOk === false &&
        gate.startError?.code === 'MISSING_SCENE' &&
        gate.blocking?.code === 'MISSING_SCENE' &&
        gate.blocking?.message.includes('手动补选场景'),
      gateMessageMentionsScene: gate.blocking?.message.includes('客厅') === true,
      missingFileBlocked:
        missingGate.startOk === false &&
        missingGate.startError?.code === 'MISSING_REF_FILE' &&
        missingGate.blocking?.code === 'MISSING_REF_FILE' &&
        missingGate.blocking?.message.includes('请重新选图')
    }

    const result = {
      at: new Date().toISOString(),
      projectPath,
      created,
      settings,
      segments: pipeline.segments,
      prompts: pipeline.prompts.map((item) => ({ no: item.no, rev: item.rev, chars: item.text.length })),
      auto: { manifest: pipeline.auto, card: autoCard },
      manual: {
        dialogGroups,
        selectedText,
        card: manualCard,
        manifest: afterSave,
        enqueueRefs: afterSave.taskRefs
      },
      reset: { card: 'auto', manifest: afterReset },
      gate,
      missingFile: missing,
      missingGate,
      checks,
      llmCalls: calls.llm
    }
    mkdirSync(join(root, '_tmp'), { recursive: true })
    writeFileSync(evidenceFile, JSON.stringify({ ...result, electronLogs: logs.slice(-20) }, null, 2), 'utf8')
    console.log(JSON.stringify(checks, null, 2))
    if (Object.values(checks).some((value) => value !== true)) process.exitCode = 1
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
