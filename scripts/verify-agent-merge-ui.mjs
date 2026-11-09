/**
 * 真机验收（Electron 应用 + 本地 mock LLM，不花钱、不打包、不 commit）：
 *   A. 导入 3 集文本 → 确认弹窗多选前两集 → 合并 → 确认 → 侧栏 2 集；
 *      第 1 集正文按顺序包含两集内容（页面 + 剧本/集/第01集.md）。
 *   B. 首页助手浮窗：显示当前集；切集后新对话带当前集（mock LLM 从系统提示里读集号），
 *      工具调用（extract_script）落在当前集，不会写回默认第 1 集。
 *
 * 用法：pnpm --filter @dc/desktop build && node scripts/verify-agent-merge-ui.mjs
 * 证据：_tmp/agent-merge-ui.json、_tmp/agent-merge-app/、_tmp/agent-merge-userdata/
 */
import { spawn } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const appDir = join(root, 'apps', 'desktop')
const tempRoot = join(root, '_tmp', 'agent-merge-app')
const tempApp = join(tempRoot, 'nested', 'app')
const userData = join(root, '_tmp', 'agent-merge-userdata')
const evidenceFile = join(root, '_tmp', 'agent-merge-ui.json')
const port = 9487
const projectPath = join(root, '_tmp', 'agent-merge-project')

const electron = join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe')
if (!existsSync(join(appDir, 'out', 'main', 'index.js'))) {
  console.error('[agent-merge] 缺少 out/，先跑 pnpm --filter @dc/desktop build')
  process.exit(1)
}

const THREE_EPISODES = [
  '第1集 开端',
  '第1场 便利店门口 · 夜 · 外',
  '小明：走。',
  '第2集 对峙',
  '第1场 街道 · 夜 · 外',
  '老王：别走。',
  '第3集 结局',
  '第1场 巷口 · 夜 · 外',
  '小明：结束了。'
].join('\n')

const EXTRACTION = {
  docType: 'prose',
  setting: { era: '1990年代', country: '中国', region: '北方小城', note: '市井现实' },
  characters: [
    { name: '小明', aliases: [], appearance: '中国人，东亚面孔，20岁男性，圆脸，短发，深色外套', phases: [] }
  ],
  scenes: [{ name: '巷口', prompt: '1990年代北方小城巷口，夜色，路灯，水泥墙', timeOfDay: ['night'] }],
  props: [],
  dialogue: [{ id: 'd1', sceneIndex: 1, speaker: '小明', text: '结束了。', kind: 'dialogue' }],
  suggestions: []
}

const llmCalls = []
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

const server = createServer(async (req, res) => {
  const url = req.url ?? ''
  if (!url.endsWith('/chat/completions')) {
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{}')
    return
  }
  const body = JSON.parse((await readBody(req)).toString('utf8'))
  const system = body.messages?.find((m) => m.role === 'system')?.content ?? ''
  const userText = [...(body.messages ?? [])].reverse().find((m) => m.role === 'user')?.content ?? ''
  const episodeNo = Number(/当前集：第 (\d+) 集/.exec(system)?.[1] ?? 0)
  llmCalls.push({ kind: system.includes('导演台的执行助手') ? 'agent' : 'other', episodeNo, user: userText.slice(0, 80) })

  let content = '{}'
  if (system.includes('导演台的执行助手')) {
    // 只按「用户这次说」分支，避免命中历史对话里的旧问题
    const said = /用户这次说：([\s\S]*)$/.exec(userText)?.[1] ?? userText
    if (said.includes('当前第几集')) {
      content = JSON.stringify({ reply: `当前第 ${episodeNo} 集`, proposal: null, plan: null })
    } else if (said.includes('抽取')) {
      content = JSON.stringify({
        reply: '可以，先抽取这一集',
        proposal: { tool: 'extract_script', args: {}, reason: '本集已导入剧本' },
        plan: null
      })
    } else {
      content = JSON.stringify({ reply: '收到', proposal: null, plan: null })
    }
  } else if (system.includes('短剧剧本结构化助手')) {
    content = JSON.stringify(EXTRACTION)
  }
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(
    JSON.stringify({
      choices: [{ message: { role: 'assistant', content } }],
      usage: { prompt_tokens: 10, completion_tokens: 10 }
    })
  )
})

// 1) 验收专用 app：复制 out/ + templates，只替换内置测试剧本为 3 集版（不改仓库模板）
rmSync(tempRoot, { recursive: true, force: true })
mkdirSync(tempApp, { recursive: true })
cpSync(join(appDir, 'out'), join(tempApp, 'out'), { recursive: true })
cpSync(join(root, 'templates'), join(tempApp, 'templates'), { recursive: true })
writeFileSync(join(tempApp, 'templates', '测试剧本-导演台.md'), THREE_EPISODES, 'utf-8')
writeFileSync(
  join(tempApp, 'package.json'),
  JSON.stringify({ name: 'dc-agent-merge-verify', version: '0.0.0', main: 'out/main/index.js' }, null, 2),
  'utf-8'
)
symlinkSync(join(appDir, 'node_modules'), join(tempApp, 'node_modules'), 'junction')
symlinkSync(join(root, 'node_modules'), join(tempRoot, 'node_modules'), 'junction')

// 2) 新项目目录 + 最近项目（UI 用「打开」进项目）
rmSync(projectPath, { recursive: true, force: true })
rmSync(userData, { recursive: true, force: true })
mkdirSync(userData, { recursive: true })

const results = []
function record(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.warn(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` :: ${detail}`}`)
}

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
const child = spawn(
  electron,
  [tempApp, '--no-sandbox', `--user-data-dir=${userData}`, `--remote-debugging-port=${port}`],
  { env, stdio: 'ignore' }
)

async function findTarget() {
  const deadline = Date.now() + 40000
  while (Date.now() < deadline) {
    try {
      const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())
      const page = list.find((item) => item.type === 'page' && item.webSocketDebuggerUrl)
      if (page) return page.webSocketDebuggerUrl
    } catch {
      // 应用还在启动
    }
    await sleep(300)
  }
  throw new Error('等待 Electron 调试端口超时')
}

let ws
try {
  ws = new WebSocket(await findTarget())
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = () => reject(new Error('CDP 连接失败'))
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
  const invoke = (expr) => evaluate(`(async () => { ${expr} })()`)
  async function waitFor(expr, label, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs
    let last
    while (Date.now() < deadline) {
      last = await evaluate(expr)
      if (last) return last
      await sleep(120)
    }
    throw new Error(`等待超时：${label}（最后值：${JSON.stringify(last)?.slice(0, 300)}）`)
  }
  const bodyText = async () => String((await evaluate('document.body.innerText')) ?? '')

  // 3) mock LLM 配置 + 新建项目（走 UI，保证 App 状态里真的有 project）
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
  await evaluate(`location.hash = '#/project'`)
  await waitFor(`document.body.innerText.includes('新建项目')`, '项目管理页', 15000)
  await evaluate(`
    (() => {
      const set = (el, value) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(el, value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
      }
      set(document.querySelector('input[placeholder="项目名"]'), '助手分集合并验收')
      set(document.querySelector('input[placeholder="项目目录（绝对路径）"]'), ${JSON.stringify(projectPath)})
      return true
    })()
  `)
  await evaluate(
    `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '新建项目').click()`
  )
  await waitFor(`document.body.innerText.includes('第 01 集 / 共 1 集')`, '新项目进入剧本页', 20000)

  // 4) 导入 3 集 → 多选前两集 → 合并
  await evaluate(
    `[...document.querySelectorAll('button')].find((b) => b.textContent.includes('载入内置测试剧本')).click()`
  )
  await waitFor(
    `document.querySelector('.modal')?.innerText.includes('确认导入分集') === true`,
    '导入确认弹窗',
    20000
  )
  const rowCount = () => evaluate(`document.querySelectorAll('.import-episode-row').length`)
  record('导入 3 集文本后弹出确认（3 行）', (await rowCount()) === 3, `rows=${await rowCount()}`)
  const charsBefore = await evaluate(
    `[...document.querySelectorAll('.import-episode-chars')].map((el) => Number(el.textContent.replace(/[^0-9]/g, '')))`
  )
  record('确认弹窗有勾选框', (await evaluate(`document.querySelectorAll('.import-episode-check').length`)) === 3)
  // 勾选前两集（React 受控 checkbox：click 会触发 change）
  await evaluate(`document.querySelectorAll('.import-episode-check')[0].click()`)
  await evaluate(`document.querySelectorAll('.import-episode-check')[1].click()`)
  await waitFor(
    `[...document.querySelectorAll('.import-episodes-tools button')].some((b) => b.textContent.includes('合并所选集（2）') && !b.disabled)`,
    '合并按钮可用（2）',
    8000
  )
  await evaluate(
    `[...document.querySelectorAll('.import-episodes-tools button')].find((b) => b.textContent.includes('合并所选集')).click()`
  )
  await waitFor(`document.querySelectorAll('.import-episode-row').length === 2`, '合并后 2 行', 8000)
  const mergedRows = await evaluate(`
    [...document.querySelectorAll('.import-episode-row')].map((row) => ({
      no: row.querySelector('.import-episode-no').textContent,
      title: row.querySelector('input').value,
      chars: Number(row.querySelector('.import-episode-chars').textContent.replace(/[^0-9]/g, ''))
    }))
  `)
  record(
    '合并后剩 2 行且集号为 01 / 03',
    mergedRows.length === 2 && mergedRows[0].no.includes('01') && mergedRows[1].no.includes('03'),
    JSON.stringify(mergedRows)
  )
  const expectedChars = Number(charsBefore[0]) + Number(charsBefore[1]) + 2
  record(
    '合并后字数 = 两集字数 + 两个换行（不截断）',
    Number(mergedRows[0].chars) === expectedChars,
    `got=${mergedRows[0].chars} expect=${expectedChars}`
  )
  // 标题可编辑
  await evaluate(`
    (() => {
      const input = document.querySelectorAll('.import-episode-row input')[0]
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, '合并前两集')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      return input.value
    })()
  `)
  record('合并后标题可编辑', (await evaluate(`document.querySelectorAll('.import-episode-row input')[0].value`)) === '合并前两集')

  await evaluate(`document.querySelector('.modal .modal-foot .btn-primary').click()`)
  await waitFor(`document.body.innerText.includes('第 01 集 / 共 2 集')`, '确认后侧栏 2 集', 20000)
  record('确认后侧栏 2 集', (await bodyText()).includes('第 01 集 / 共 2 集'))

  // 5) 第 1 集正文含两集内容（页面 + 落盘文件）
  await waitFor(`document.body.innerText.includes('便利店门口')`, '第 1 集正文加载', 20000)
  const ep1Body = await bodyText()
  record('第 1 集正文含第 1 集内容', ep1Body.includes('便利店门口'))
  record('第 1 集正文含第 2 集内容（合并进来）', ep1Body.includes('街道'))
  const mergedFile = join(projectPath, '剧本', '集', '第01集.md')
  const mergedText = existsSync(mergedFile) ? readFileSync(mergedFile, 'utf-8') : ''
  record(
    '合并落盘文件按顺序含两集正文',
    mergedText.includes('便利店门口') &&
      mergedText.includes('街道') &&
      mergedText.indexOf('便利店门口') < mergedText.indexOf('街道'),
    `len=${mergedText.length}`
  )
  record('合并落盘字数与弹窗一致', mergedText.length === Number(mergedRows[0].chars), `file=${mergedText.length}`)

  // 6) 切到第二集（第 03 集）：正文只含第 3 集
  const openMenu = async () => {
    if ((await evaluate(`Boolean(document.querySelector('.episode-menu'))`)) !== true) {
      await evaluate(`document.querySelector('.episode-trigger').click()`)
    }
    await waitFor(`Boolean(document.querySelector('.episode-menu'))`, '集菜单展开', 8000)
  }
  await openMenu()
  const menuRows = await evaluate(`document.querySelectorAll('.episode-menu .episode-row').length`)
  record('侧栏集菜单 2 集', Number(menuRows) === 2, `rows=${menuRows}`)
  await evaluate(`document.querySelectorAll('.episode-menu .episode-row')[1].querySelector('.episode-item').click()`)
  await waitFor(`document.body.innerText.includes('第 03 集 / 共 2 集')`, '切到第 03 集', 15000)
  await waitFor(`document.body.innerText.includes('巷口')`, '第 03 集正文加载', 15000)
  const ep3Body = await bodyText()
  record(
    '第 03 集正文只含本集内容',
    ep3Body.includes('巷口') && !ep3Body.includes('便利店门口') && !ep3Body.includes('街道'),
    ep3Body.slice(0, 160)
  )

  // 7) 助手浮窗：显示当前集 → 问「当前第几集」→ 切集再问 → 工具调用写当前集
  await evaluate(`document.querySelector('.agent-dock-fab').click()`)
  await waitFor(`Boolean(document.querySelector('#agent-dock-panel'))`, '助手浮窗打开', 8000)
  const dockEpisode = async () =>
    String((await evaluate(`document.querySelector('.agent-dock-episode')?.textContent ?? ''`)) ?? '').trim()
  record('浮窗显示当前集（第 03 集）', (await dockEpisode()) === '第 03 集', `chip=${await dockEpisode()}`)

  const askDock = async (text) => {
    await evaluate(`
      (() => {
        const input = document.querySelector('.agent-dock-input')
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
        setter.call(input, ${JSON.stringify(text)})
        input.dispatchEvent(new Event('input', { bubbles: true }))
        return input.value
      })()
    `)
    await evaluate(`document.querySelector('.agent-dock-send').click()`)
  }
  const lastBubble = async () =>
    String((await evaluate(`[...document.querySelectorAll('.agent-dock-bubble.assistant')].pop()?.textContent ?? ''`)) ?? '')

  await askDock('当前第几集')
  await waitFor(
    `[...document.querySelectorAll('.agent-dock-bubble.assistant')].some((el) => el.textContent.includes('当前第 3 集'))`,
    '浮窗回答当前第 3 集',
    20000
  )
  record('浮窗回答当前第 3 集（系统提示带当前集）', (await lastBubble()).includes('当前第 3 集'), await lastBubble())

  // 切到第 1 集再问一次：新对话应带第 1 集
  await openMenu()
  await evaluate(`document.querySelectorAll('.episode-menu .episode-row')[0].querySelector('.episode-item').click()`)
  await waitFor(`document.body.innerText.includes('第 01 集 / 共 2 集')`, '切回第 01 集', 15000)
  await waitFor(`document.querySelector('.agent-dock-episode')?.textContent.includes('第 01 集') === true`, '浮窗跟随切集', 10000)
  record('浮窗跟随切集显示第 01 集', (await dockEpisode()) === '第 01 集', `chip=${await dockEpisode()}`)
  await askDock('当前第几集')
  await waitFor(
    `[...document.querySelectorAll('.agent-dock-bubble.assistant')].some((el) => el.textContent.includes('当前第 1 集'))`,
    '切集后回答当前第 1 集',
    20000
  )
  record('切集后新对话回答当前第 1 集', (await lastBubble()).includes('当前第 1 集'), await lastBubble())

  // 回到第 03 集：让工具调用写第 3 集，再验证第 1 集没被写
  await openMenu()
  await evaluate(`document.querySelectorAll('.episode-menu .episode-row')[1].querySelector('.episode-item').click()`)
  await waitFor(`document.body.innerText.includes('第 03 集 / 共 2 集')`, '再切回第 03 集', 15000)
  await askDock('抽取这一集')
  await waitFor(`Boolean(document.querySelector('.agent-dock-card'))`, '助手给出执行建议', 20000)
  const cardText = String((await evaluate(`document.querySelector('.agent-dock-card')?.innerText ?? ''`)) ?? '')
  record('助手建议执行 extract_script', cardText.includes('extract_script'), cardText.slice(0, 120))
  await evaluate(
    `[...document.querySelectorAll('.agent-dock-card button')].find((b) => b.textContent.includes('执行这一步')).click()`
  )
  await waitFor(
    `[...document.querySelectorAll('.agent-dock-bubble.assistant')].some((el) => el.textContent.includes('抽取完成'))`,
    '工具执行完成',
    20000
  )
  record('工具执行成功', (await lastBubble()).includes('抽取完成'), await lastBubble())

  // 8) 验证写库落在第 3 集，第 1 集没有 extraction
  const dbState = await invoke(`
    const list = await window.dc.episode.list({ projectPath: ${JSON.stringify(projectPath)} });
    if (!list.ok) throw new Error('episode.list: ' + JSON.stringify(list.error));
    const out = [];
    for (const ep of list.data) {
      const doc = await window.dc.script.get({ projectPath: ${JSON.stringify(projectPath)}, episodeId: ep.id });
      out.push({ no: ep.no, title: ep.title, hasExtraction: Boolean(doc.ok && doc.data && doc.data.structured && doc.data.structured.extraction) });
    }
    return out;
  `)
  const ep3Row = dbState.find((e) => e.no === 3)
  const ep1Row = dbState.find((e) => e.no === 1)
  record('工具调用写入第 3 集（extraction 落库）', ep3Row?.hasExtraction === true, JSON.stringify(dbState))
  record('工具调用没有写回第 1 集', ep1Row?.hasExtraction === false, JSON.stringify(dbState))

  // 9) mock LLM 收到的集号：第 3 集两次、第 1 集一次
  const agentCalls = llmCalls.filter((c) => c.kind === 'agent')
  record(
    '助手对话请求带当前集号',
    agentCalls.some((c) => c.episodeNo === 3) && agentCalls.some((c) => c.episodeNo === 1),
    JSON.stringify(agentCalls)
  )

  writeFileSync(
    evidenceFile,
    JSON.stringify(
      { projectPath, mergedRows, expectedChars, mergedFileLength: mergedText.length, dbState, llmCalls, results },
      null,
      2
    ),
    'utf-8'
  )
  const failed = results.filter((r) => !r.ok).length
  console.warn(failed === 0 ? 'AGENT MERGE UI OK' : `AGENT MERGE UI FAILED (${failed})`)
  process.exitCode = failed === 0 ? 0 : 1
} catch (e) {
  console.error(`[agent-merge] ${e instanceof Error ? e.message : String(e)}`)
  try {
    writeFileSync(evidenceFile, JSON.stringify({ projectPath, results, llmCalls }, null, 2), 'utf-8')
  } catch {
    /* ignore */
  }
  process.exitCode = 1
} finally {
  try {
    ws?.close()
  } catch {
    /* ignore */
  }
  child.kill()
  server.close()
  await sleep(400)
}
