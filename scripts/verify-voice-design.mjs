/**
 * 音色设计 UI 真机验收（Electron + 本地 mock MiniMax，不花钱）：
 *   设置页「音色设计」只读测试 → 音色页「生成参考音」→ 抽屉预填 prompt/试听文本
 *   → mock 串行返回 3 个候选（10s WAV）→ 测出实际时长 → 采用 1 条 → 卡片刷新为 10s 音色。
 *   第二段：让 mock 连续失败一次（限流 1002 ×3 次重试），验证「重试失败项」只补失败那条。
 *
 * 用法：node scripts/verify-voice-design.mjs（需先 pnpm --filter @dc/desktop build）
 * 证据写到 _tmp/voice-design-e2e.json，截图写到 _tmp/voice-design-*.png。
 */
import { spawn } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const appDir = join(root, 'apps', 'desktop')
const electron = join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe')
const evidenceFile = join(root, '_tmp', 'voice-design-e2e.json')
const screenshotCandidates = join(root, '_tmp', 'voice-design-candidates.png')
const screenshotAdopted = join(root, '_tmp', 'voice-design-adopted.png')
const screenshotRetry = join(root, '_tmp', 'voice-design-retry.png')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 10s / 8kHz / 8bit 单声道静音 WAV：适配器按文件头认成 wav，渲染进程 loadedmetadata 量出 10s。 */
function makeWav(seconds = 10, sampleRate = 8000) {
  const dataSize = seconds * sampleRate
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20) // PCM
  buf.writeUInt16LE(1, 22) // mono
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate, 28)
  buf.writeUInt16LE(1, 32)
  buf.writeUInt16LE(8, 34)
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(dataSize, 40)
  buf.fill(128, 44)
  return buf
}

const WAV_HEX = makeWav(10).toString('hex')

const calls = []
let designSeq = 0
/** 接下来多少次 voice_design 请求要回限流（适配器自身会重试 2 次，所以设 3 才会让一次 UI 生成失败）。 */
let forceFailAttempts = 0

// 失败时也要能收拾掉 Electron / WebSocket，避免进程挂住
let childRef = null
let wsRef = null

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
  if (url.endsWith('/voice_design')) {
    let payload = {}
    try {
      payload = JSON.parse(body.toString('utf8'))
    } catch {
      /* keep {} */
    }
    calls.push({
      at: new Date().toISOString(),
      promptChars: Array.from(String(payload.prompt ?? '')).length,
      previewChars: Array.from(String(payload.preview_text ?? '')).length
    })
    if (forceFailAttempts > 0) {
      forceFailAttempts--
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ base_resp: { status_code: 1002, status_msg: 'mock rate limit' } }))
      return
    }
    designSeq++
    await sleep(150)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        voice_id: `ttv-mock-${designSeq}`,
        trial_audio: WAV_HEX,
        base_resp: { status_code: 0 }
      })
    )
    return
  }
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end('{}')
})

async function main() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const baseUrl = `http://127.0.0.1:${port}/v1`

  const workRoot = mkdtempSync(join(tmpdir(), 'dc-e2e-voice-'))
  const projectPath = join(workRoot, 'proj')
  const userData = join(workRoot, 'userdata')
  mkdirSync(userData, { recursive: true })

  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  const child = spawn(
    electron,
    [appDir, '--no-sandbox', `--user-data-dir=${userData}`, '--remote-debugging-port=9351'],
    { env, stdio: ['ignore', 'pipe', 'pipe'] }
  )
  const logs = []
  child.stdout.on('data', (chunk) => logs.push(String(chunk)))
  child.stderr.on('data', (chunk) => logs.push(String(chunk)))
  childRef = child

  const pageUrl = await waitForTarget()
  const ws = new WebSocket(pageUrl)
  wsRef = ws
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

  async function invoke(body) {
    return evaluate(`(async () => { ${body} })()`)
  }

  async function waitFor(expression, label, timeoutMs = 60000) {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const value = await evaluate(expression)
      if (value) return value
      if (Date.now() > deadline) throw new Error(`等待超时：${label}`)
      await sleep(250)
    }
  }

  async function screenshot(file) {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(file, Buffer.from(shot.data, 'base64'))
  }

  const clickButton = (scope, text) =>
    evaluate(`(() => {
      const scope = ${scope};
      if (!scope) throw new Error('找不到点击范围');
      const button = [...scope.querySelectorAll('button')].find((node) => node.textContent?.trim() === ${JSON.stringify(text)});
      if (!button) throw new Error('找不到按钮：' + ${JSON.stringify(text)});
      if (button.disabled) throw new Error('按钮被禁用：' + ${JSON.stringify(text)});
      button.click();
      return true;
    })()`)

  /* ---------- 1. 设置：音色设计供应商/地址/Key ---------- */

  const settingsConfig = await invoke(`
    const saved = await window.dc.settings.setLlm({ audioProvider: 'minimax-cn', audioBaseUrl: ${JSON.stringify(baseUrl)} });
    if (!saved.ok) throw new Error('setLlm: ' + JSON.stringify(saved.error));
    const key = await window.dc.settings.setKey({ provider: 'minimax', key: 'mock-minimax-key-0001' });
    if (!key.ok) throw new Error('setKey: ' + JSON.stringify(key.error));
    return { audioProvider: saved.data.audioProvider, audioBaseUrl: saved.data.audioBaseUrl };
  `)

  await evaluate(`location.hash = '#/settings'`)
  await sleep(800)
  const settingsUi = await evaluate(`(() => {
    const provider = document.querySelector('#audio-provider');
    const base = document.querySelector('#audio-base');
    const key = document.querySelector('#audio-key');
    const title = [...document.querySelectorAll('h2')].map((node) => node.textContent?.trim());
    return {
      hasBlock: title.includes('音色设计'),
      provider: provider?.value ?? null,
      providerText: provider ? [...provider.options].map((option) => option.textContent?.trim()) : [],
      base: base?.value ?? null,
      hasKeyInput: Boolean(key),
      keyPlaceholder: key?.placeholder ?? null
    };
  })()`)
  const settingsBeforeTest = await evaluate(`document.body.innerText`)
  await clickButton(`document.querySelector('.settings-block[aria-labelledby="settings-audio-title"]')`, '测试连通性')
  const settingsTestText = await waitFor(
    `(() => {
      const block = document.querySelector('.settings-block[aria-labelledby="settings-audio-title"]');
      const status = block?.querySelector('.settings-status');
      return status?.textContent?.trim() || null;
    })()`,
    '设置页只读连通性提示'
  )

  if (!settingsUi.hasBlock) throw new Error('设置页没有「音色设计」块')
  if (settingsUi.provider !== 'minimax-cn') throw new Error(`供应商未回显：${settingsUi.provider}`)
  if (settingsUi.base !== baseUrl) throw new Error(`接口地址未回显：${settingsUi.base}`)
  if (!settingsTestText.includes('已保存')) throw new Error(`连通性提示异常：${settingsTestText}`)

  /* ---------- 2. 建项目 + 两个主角角色 ---------- */

  const created = await evaluate(`(async () => {
    location.hash = '#/project';
    await new Promise((resolve) => setTimeout(resolve, 500));
    const inputs = [...document.querySelectorAll('input')];
    const nameInput = inputs.find((input) => input.placeholder === '项目名');
    const pathInput = inputs.find((input) => input.placeholder === '项目目录（绝对路径）');
    if (!nameInput || !pathInput) throw new Error('找不到项目表单');
    const setValue = (input, value) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    setValue(nameInput, '音色设计验收');
    setValue(pathInput, ${JSON.stringify(projectPath)});
    await new Promise((resolve) => setTimeout(resolve, 100));
    const button = [...document.querySelectorAll('button')].find((node) => node.textContent?.trim() === '新建项目');
    if (!button) throw new Error('找不到新建项目按钮');
    button.click();
    for (let i = 0; i < 60; i++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (location.hash === '#/script') break;
    }
    return { hash: location.hash };
  })()`)
  if (created.hash !== '#/script') throw new Error(`建项目后没进剧本页：${created.hash}`)

  const characters = await invoke(`
    const lead = await window.dc.character.upsert({
      projectPath: ${JSON.stringify(projectPath)},
      name: '赵建飞',
      importance: 'lead',
      appearance: '中国人，东亚面孔，40岁男性，方脸，短寸头，沙哑嗓，深灰夹克'
    });
    if (!lead.ok) throw new Error('character.upsert 赵建飞: ' + JSON.stringify(lead.error));
    const second = await window.dc.character.upsert({
      projectPath: ${JSON.stringify(projectPath)},
      name: '张敏',
      importance: 'lead',
      appearance: '中国人，东亚面孔，35岁女性，鹅蛋脸，马尾，红毛衣'
    });
    if (!second.ok) throw new Error('character.upsert 张敏: ' + JSON.stringify(second.error));
    return { names: ['赵建飞', '张敏'] };
  `)

  /* ---------- 3. 赵建飞：生成 3 候选 → 采用 1 条 ---------- */

  await evaluate(`location.hash = '#/voice'`)
  await sleep(900)
  const voicePageText = await evaluate(`document.body.innerText`)
  if (!voicePageText.includes('生成参考音')) throw new Error('音色页没有「生成参考音」按钮')

  await evaluate(`(() => {
    const card = [...document.querySelectorAll('.voice-card')].find((node) => node.textContent?.includes('赵建飞'));
    if (!card) throw new Error('找不到赵建飞卡片');
    const button = [...card.querySelectorAll('button')].find((node) => node.textContent?.trim() === '生成参考音');
    if (!button) throw new Error('找不到生成参考音按钮');
    button.click();
    return true;
  })()`)

  const proposal = await waitFor(
    `(() => {
      const drawer = document.querySelector('.drawer.open');
      if (!drawer) return null;
      const prompt = drawer.querySelector('textarea[aria-label="音色描述"]');
      const preview = drawer.querySelector('textarea[aria-label="试听文本"]');
      if (!prompt || !preview || !prompt.value || !preview.value) return null;
      return {
        title: drawer.querySelector('.drawer-head strong')?.textContent?.trim() ?? '',
        prompt: prompt.value,
        preview: preview.value,
        text: drawer.innerText
      };
    })()`,
    '抽屉显示 prompt / 试听文本'
  )
  if (!proposal.title.includes('赵建飞')) throw new Error(`抽屉标题异常：${proposal.title}`)
  if (!proposal.text.includes('预计')) throw new Error('抽屉没有预计时长')
  if (proposal.preview.length < 10 || proposal.preview.length > 63) {
    throw new Error(`预填试听文本字数异常：${proposal.preview.length}`)
  }

  await clickButton(`document.querySelector('.drawer.open')`, '生成 3 个候选')

  const candidates = await waitFor(
    `(() => {
      const drawer = document.querySelector('.drawer.open');
      if (!drawer) return null;
      const rows = [...drawer.querySelectorAll('.design-candidate')];
      if (rows.length < 3) return null;
      const durations = rows.map((row) => {
        const match = /(\\d+(?:\\.\\d+)?)s/.exec(row.innerText);
        return match ? Number(match[1]) : null;
      });
      if (durations.some((value) => value === null)) return null;
      return { count: rows.length, durations, text: drawer.innerText };
    })()`,
    '3 个候选并测出实际时长',
    120000
  )
  if (candidates.durations.some((value) => Math.abs(value - 10) > 0.2)) {
    throw new Error(`候选时长不是 mock 的 10s：${candidates.durations.join(',')}`)
  }
  await screenshot(screenshotCandidates)

  const designCallsHappy = calls.length
  if (designCallsHappy !== 3) throw new Error(`赵建飞应调用 3 次 voice_design，实际 ${designCallsHappy}`)

  await evaluate(`(() => {
    const drawer = document.querySelector('.drawer.open');
    const first = drawer.querySelector('.design-candidate');
    const button = [...first.querySelectorAll('button')].find((node) => node.textContent?.trim() === '采用');
    if (!button) throw new Error('找不到采用按钮');
    if (button.disabled) throw new Error('采用按钮还是禁用：' + first.innerText);
    button.click();
    return true;
  })()`)

  const adoptedCard = await waitFor(
    `(() => {
      if (document.querySelector('.drawer.open')) return null;
      const card = [...document.querySelectorAll('.voice-card')].find((node) => node.textContent?.includes('赵建飞'));
      if (!card) return null;
      return card.textContent.includes('10s 音色') ? card.innerText : null;
    })()`,
    '采用后卡片刷新为 10s 音色'
  )
  await screenshot(screenshotAdopted)

  const afterAdopt = await invoke(`
    const voices = await window.dc.voice.list({ projectPath: ${JSON.stringify(projectPath)} });
    if (!voices.ok) throw new Error('voice.list: ' + JSON.stringify(voices.error));
    const candidates = await window.dc.voice.designList({ projectPath: ${JSON.stringify(projectPath)} });
    if (!candidates.ok) throw new Error('designList: ' + JSON.stringify(candidates.error));
    return {
      samples: voices.data.samples.map((sample) => ({ character: sample.character, durationSec: sample.durationSec, notes: sample.notes })),
      candidates: candidates.data.map((candidate) => ({ characterId: candidate.characterId, status: candidate.status, durationSec: candidate.durationSec }))
    };
  `)

  const zhaoSample = afterAdopt.samples.find((sample) => sample.character === '赵建飞')
  if (!zhaoSample || Number(zhaoSample.durationSec) !== 10) {
    throw new Error(`赵建飞样本没入库或时长不对：${JSON.stringify(afterAdopt.samples)}`)
  }
  const zhaoSiblings = afterAdopt.candidates.filter((candidate) => candidate.characterId === '赵建飞')
  const adoptedCount = zhaoSiblings.filter((candidate) => candidate.status === 'adopted').length
  if (adoptedCount !== 1) throw new Error(`赵建飞 adopted 候选数异常：${adoptedCount}`)
  if (zhaoSiblings.filter((candidate) => candidate.status === 'discarded').length !== 2) {
    throw new Error('同角色其余候选没有被作废')
  }

  /* ---------- 4. 张敏：一次限流失败 → 重试只补失败那条 ---------- */

  forceFailAttempts = 3
  const callsBeforeRetryPhase = calls.length

  await evaluate(`(() => {
    const card = [...document.querySelectorAll('.voice-card')].find((node) => node.textContent?.includes('张敏'));
    if (!card) throw new Error('找不到张敏卡片');
    const button = [...card.querySelectorAll('button')].find((node) => node.textContent?.trim() === '生成参考音');
    if (!button) throw new Error('找不到生成参考音按钮');
    button.click();
    return true;
  })()`)

  await waitFor(
    `(() => {
      const drawer = document.querySelector('.drawer.open');
      if (!drawer) return null;
      const prompt = drawer.querySelector('textarea[aria-label="音色描述"]');
      return prompt && prompt.value ? true : null;
    })()`,
    '张敏抽屉预填'
  )
  await clickButton(`document.querySelector('.drawer.open')`, '生成 3 个候选')

  const partial = await waitFor(
    `(() => {
      const drawer = document.querySelector('.drawer.open');
      if (!drawer) return null;
      const rows = [...drawer.querySelectorAll('.design-candidate')];
      const failed = drawer.querySelectorAll('.issue-warn').length;
      const retry = [...drawer.querySelectorAll('button')].find((node) => node.textContent?.includes('重试失败项'));
      if (rows.length !== 2 || failed < 1 || !retry) return null;
      return { rows: rows.length, failedLines: failed, retryLabel: retry.textContent.trim(), text: drawer.innerText };
    })()`,
    '2 成功 + 1 失败并出现重试失败项',
    120000
  )
  if (!partial.retryLabel.includes('1')) throw new Error(`重试按钮数量不对：${partial.retryLabel}`)

  const callsAtFailure = calls.length
  await screenshot(screenshotRetry)

  await clickButton(`document.querySelector('.drawer.open')`, partial.retryLabel)

  const retried = await waitFor(
    `(() => {
      const drawer = document.querySelector('.drawer.open');
      if (!drawer) return null;
      const rows = [...drawer.querySelectorAll('.design-candidate')];
      const retry = [...drawer.querySelectorAll('button')].find((node) => node.textContent?.includes('重试失败项'));
      if (rows.length !== 3 || retry) return null;
      return { rows: rows.length, text: drawer.innerText };
    })()`,
    '重试后补齐 3 个候选且重试按钮消失',
    120000
  )
  const callsAfterRetry = calls.length
  if (callsAfterRetry - callsAtFailure !== 1) {
    throw new Error(`重试应只发 1 次 voice_design，实际 ${callsAfterRetry - callsAtFailure} 次`)
  }
  if (callsAtFailure - callsBeforeRetryPhase !== 5) {
    throw new Error(
      `张敏首轮应发 5 次请求（1 条失败 = 3 次限流重试 + 2 条成功），实际 ${callsAtFailure - callsBeforeRetryPhase}`
    )
  }

  // 丢弃一条，确认只影响这一条
  await evaluate(`(() => {
    const drawer = document.querySelector('.drawer.open');
    const rows = [...drawer.querySelectorAll('.design-candidate')];
    const last = rows[rows.length - 1];
    const button = [...last.querySelectorAll('button')].find((node) => node.textContent?.trim() === '丢弃');
    if (!button) throw new Error('找不到丢弃按钮');
    button.click();
    return true;
  })()`)
  const afterDiscard = await waitFor(
    `(() => {
      const drawer = document.querySelector('.drawer.open');
      const rows = drawer ? [...drawer.querySelectorAll('.design-candidate')] : [];
      return rows.length === 2 ? rows.length : null;
    })()`,
    '丢弃后剩 2 条候选'
  )

  await clickButton(`document.querySelector('.drawer.open .drawer-head')`, '关闭')
  await waitFor(`!document.querySelector('.drawer.open')`, '抽屉关闭')

  const zhangCandidates = await invoke(`
    const r = await window.dc.voice.designList({ projectPath: ${JSON.stringify(projectPath)}, characterId: '张敏' });
    if (!r.ok) throw new Error('designList: ' + JSON.stringify(r.error));
    return r.data.map((candidate) => candidate.status);
  `)
  if (zhangCandidates.length !== 3) throw new Error(`张敏候选数异常：${zhangCandidates.length}`)
  if (zhangCandidates.filter((status) => status === 'candidate').length !== 2) {
    throw new Error(`张敏候选状态异常：${zhangCandidates.join(',')}`)
  }

  ws.close()
  child.kill()
  server.close()

  const evidence = {
    baseUrl,
    settingsConfig,
    settingsUi,
    settingsTestText,
    settingsBeforeTestLength: settingsBeforeTest.length,
    projectPath,
    characters,
    proposal: {
      title: proposal.title,
      promptChars: Array.from(proposal.prompt).length,
      previewChars: Array.from(proposal.preview).length,
      previewText: proposal.preview,
      estimateLine: proposal.text.split('\n').find((line) => line.includes('预计')) ?? ''
    },
    happyPath: {
      designCalls: designCallsHappy,
      candidates: candidates.count,
      durations: candidates.durations,
      adoptedCardText: adoptedCard,
      sample: zhaoSample,
      candidatesAfterAdopt: zhaoSiblings
    },
    retryPath: {
      firstRoundRequests: callsAtFailure - callsBeforeRetryPhase,
      firstRoundRows: partial.rows,
      retryLabel: partial.retryLabel,
      retryRequests: callsAfterRetry - callsAtFailure,
      rowsAfterRetry: retried.rows,
      rowsAfterDiscard: afterDiscard,
      statuses: zhangCandidates
    },
    screenshots: { candidates: screenshotCandidates, adopted: screenshotAdopted, retry: screenshotRetry },
    logsTail: logs.join('').slice(-3000)
  }
  mkdirSync(dirname(evidenceFile), { recursive: true })
  writeFileSync(evidenceFile, JSON.stringify(evidence, null, 2), 'utf8')

  // Windows 上 Electron 的 userData 句柄释放有延迟，清理失败不影响验收结论
  await sleep(800)
  try {
    rmSync(workRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  } catch (error) {
    console.warn('临时目录清理失败（可忽略）：', error?.message ?? error)
  }
  process.stdout.write(
    `VOICE DESIGN E2E OK\n${JSON.stringify({ adoptedCard, durations: candidates.durations, retry: partial.retryLabel }, null, 2)}\n`
  )
}

async function waitForTarget() {
  for (let i = 0; i < 120; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:9351/json/list')).json()
      const page = list.find((target) => target.type === 'page' && target.webSocketDebuggerUrl)
      if (page) return page.webSocketDebuggerUrl
    } catch {
      /* 还没起来 */
    }
    await sleep(500)
  }
  throw new Error('CDP target not found（Electron 启动失败？）')
}

main().catch((error) => {
  console.error('VOICE DESIGN E2E FAILED:', error?.message ?? error)
  try {
    wsRef?.close()
  } catch {
    /* ignore */
  }
  try {
    childRef?.kill()
  } catch {
    /* ignore */
  }
  try {
    server.close()
  } catch {
    /* ignore */
  }
  setTimeout(() => process.exit(1), 300)
})
