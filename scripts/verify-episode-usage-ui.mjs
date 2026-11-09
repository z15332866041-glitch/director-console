/**
 * 「用量页按集」真机验收（前端 UI，不调付费接口、不打包、不 commit）：
 *   1) 复用/生成真实夹具：3 集项目 + 每集占位视频 + 按集用量
 *      （视频由假 RunningHub 客户端落盘，绝不联网扣费）；
 *   2) 启动真实 Electron（out/ 构建产物）打开该项目；
 *   3) 用量页默认「本集用量」：第 01/02/03 集的调用次数与金额各不相同；
 *      切「全剧」后回到全项目口径，等于各集合计。
 *
 * 用法：pnpm --filter @dc/desktop build && node scripts/verify-episode-usage-ui.mjs
 * 证据：_tmp/episode-usage-ui.json、_tmp/episode-usage-ui-userdata/
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const appDir = join(root, 'apps', 'desktop')
const e2eDir = join(root, '_tmp', 'episode-output-e2e')
const userData = join(root, '_tmp', 'episode-usage-ui-userdata')
const evidenceFile = join(root, '_tmp', 'episode-usage-ui.json')
const port = 9489
const electron = join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe')

if (!existsSync(join(appDir, 'out', 'main', 'index.js'))) {
  console.error('[usage-ui] 缺少 out/，先跑 pnpm --filter @dc/desktop build')
  process.exit(1)
}

// 1) 夹具：没有就先跑一次真机数据验收脚本（会生成 3 集项目 + 占位视频 + 用量）
if (!existsSync(join(e2eDir, 'result.json'))) {
  const fixture = spawnSync(process.execPath, [join(root, 'scripts', 'verify-episode-output-usage.mjs')], {
    cwd: root,
    stdio: 'inherit',
    windowsHide: true
  })
  if (fixture.status !== 0) {
    console.error('[usage-ui] 夹具生成失败')
    process.exit(fixture.status ?? 1)
  }
}
const fixture = JSON.parse(readFileSync(join(e2eDir, 'result.json'), 'utf-8'))
const projectPath = fixture.projectPath
const episodes = fixture.episodes
if (!Array.isArray(episodes) || episodes.length !== 3) {
  console.error(`[usage-ui] 夹具集数异常：${String(episodes?.length)}`)
  process.exit(1)
}

// 2) 最近项目：让 UI 用「打开」按钮进真实项目
rmSync(userData, { recursive: true, force: true })
mkdirSync(userData, { recursive: true })
writeFileSync(
  join(userData, 'recent-projects.json'),
  JSON.stringify([{ id: 'fixture', name: '三集输出验收', path: projectPath, lastOpenedAt: new Date().toISOString(), missing: false }], null, 2),
  'utf-8'
)

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
const child = spawn(electron, [appDir, '--no-sandbox', `--user-data-dir=${userData}`, `--remote-debugging-port=${port}`], {
  env,
  stdio: 'ignore'
})

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
function record(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.warn(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` :: ${detail}`}`)
}

async function targetUrl() {
  for (let i = 0; i < 80; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      const page = list.find((t) => t.type === 'page')
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl
    } catch {
      /* 端口还没起 */
    }
    await sleep(500)
  }
  throw new Error('CDP target not found')
}

function cdp(ws) {
  let id = 0
  const pending = new Map()
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data)
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg)
      pending.delete(msg.id)
    }
  }
  return (method, params = {}) =>
    new Promise((resolve, reject) => {
      const mid = ++id
      pending.set(mid, (msg) => (msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)))
      ws.send(JSON.stringify({ id: mid, method, params }))
    })
}

let ws
try {
  ws = new WebSocket(await targetUrl())
  await new Promise((r, j) => {
    ws.onopen = r
    ws.onerror = () => j(new Error('ws error'))
  })
  const send = cdp(ws)
  await send('Runtime.enable')
  await sleep(1200)

  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text ?? 'evaluate failed')
    return r.result?.value
  }
  const bodyText = async () => String((await evaluate('document.body.innerText')) ?? '')
  const until = async (name, expression, timeoutMs = 20000) => {
    const started = Date.now()
    while (Date.now() - started < timeoutMs) {
      if (await evaluate(expression)) return true
      await sleep(200)
    }
    record(name, false, `等待超时：${expression}`)
    return false
  }
  const stats = async () =>
    (await evaluate(`[...document.querySelectorAll('.stat')].map((s) => ({
      k: s.querySelector('.k')?.textContent ?? '',
      v: s.querySelector('.v')?.textContent ?? ''
    }))`)) ?? []
  const usageRows = async () =>
    Number((await evaluate(`document.querySelectorAll('.table-wrap table.table tbody tr').length`)) ?? 0)
  const scopeText = async () => {
    const text = await bodyText()
    if (text.includes('全剧用量')) return 'all'
    if (text.includes('本集用量')) return 'episode'
    return 'unknown'
  }
  const clickEpisode = async (index) => {
    if (!(await evaluate(`Boolean(document.querySelector('.episode-menu'))`))) {
      await evaluate(`document.querySelector('.episode-trigger')?.click()`)
      await until('集菜单展开', `Boolean(document.querySelector('.episode-menu'))`, 8000)
    }
    await evaluate(
      `document.querySelectorAll('.episode-menu .episode-row')[${index}]?.querySelector('.episode-item')?.click()`
    )
    await until(`切到第 ${index + 1} 集`, `document.body.innerText.includes('第 ${String(index + 1).padStart(2, '0')} 集 / 共 3 集')`, 15000)
  }
  const clickButton = async (label) =>
    evaluate(`(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})
      if (!btn) return false
      btn.click()
      return true
    })()`)

  // 3) 打开真实项目
  await evaluate(`location.hash = '#/project'`)
  await until('最近项目列表出现', `document.body.innerText.includes('三集输出验收')`, 15000)
  const opened = await evaluate(`(() => {
    const rows = [...document.querySelectorAll('table.table tbody tr')]
    const row = rows.find((r) => r.innerText.includes(${JSON.stringify(projectPath)}))
    if (!row) return 'no-row'
    const btn = [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === '打开')
    if (!btn) return 'no-btn'
    btn.click()
    return 'clicked'
  })()`)
  record('最近项目可打开', opened === 'clicked', String(opened))
  await until('打开项目后出现集切换器', `document.body.innerText.includes('第 01 集 / 共 3 集')`, 25000)

  // 4) 用量页：默认本集口径
  await evaluate(`location.hash = '#/usage'`)
  await until('用量页加载', `document.body.innerText.includes('用量台账')`, 20000)
  await until('本集用量出现', `document.body.innerText.includes('本集用量')`, 15000)
  await until('第 1 集用量行数=2', `document.querySelectorAll('.table-wrap table.table tbody tr').length === 2`, 15000)
  const ep1 = { stats: await stats(), rows: await usageRows(), scope: await scopeText() }
  record('第 01 集：默认本集口径', ep1.scope === 'episode', ep1.scope)
  record('第 01 集：2 条用量、2 段', ep1.rows === 2, `rows=${ep1.rows}`)

  // 5) 切第 2 集：数据跟着换
  await clickEpisode(1)
  await until('第 2 集用量行数=1', `document.querySelectorAll('.table-wrap table.table tbody tr').length === 1`, 15000)
  const ep2 = { stats: await stats(), rows: await usageRows() }
  record('第 02 集：1 条用量（与第 1 集不同）', ep2.rows === 1, `rows=${ep2.rows}`)
  record(
    '切集后统计数值变化',
    JSON.stringify(ep1.stats) !== JSON.stringify(ep2.stats),
    `ep1=${JSON.stringify(ep1.stats)} ep2=${JSON.stringify(ep2.stats)}`
  )

  // 6) 切第 3 集：3 条
  await clickEpisode(2)
  await until('第 3 集用量行数=3', `document.querySelectorAll('.table-wrap table.table tbody tr').length === 3`, 15000)
  const ep3 = { stats: await stats(), rows: await usageRows() }
  record('第 03 集：3 条用量（三集互不相同）', ep3.rows === 3, `rows=${ep3.rows}`)
  record(
    '三集统计数值各不相同',
    new Set([JSON.stringify(ep1.stats), JSON.stringify(ep2.stats), JSON.stringify(ep3.stats)]).size === 3,
    `${JSON.stringify([ep1.stats, ep2.stats, ep3.stats])}`
  )

  // 7) 全剧口径 = 各集合计
  const clicked = await clickButton('全剧')
  record('全剧切换按钮存在', clicked === true)
  await until('全剧视角', `document.body.innerText.includes('全剧用量')`, 10000)
  await until('全剧用量行数=6', `document.querySelectorAll('.table-wrap table.table tbody tr').length === 6`, 15000)
  const all = { stats: await stats(), rows: await usageRows(), scope: await scopeText() }
  record('全剧：6 条用量（= 2+1+3）', all.rows === 6, `rows=${all.rows}`)
  record('全剧口径写作「全剧用量」', all.scope === 'all', all.scope)
  record('全剧视角出现「集」列', (await bodyText()).includes('全项目'), '')
  const expectedCost = episodes.reduce((sum, ep) => sum + ep.usageCost, 0)
  record(
    '全剧成本 = 各集合计',
    (await bodyText()).includes(String(expectedCost)),
    `期望含 ${expectedCost}`
  )

  const evidence = {
    at: new Date().toISOString(),
    projectPath,
    episodes: episodes.map((e) => ({ no: e.no, usageCount: e.usageCount, usageCost: e.usageCost })),
    ui: { ep1, ep2, ep3, all },
    results
  }
  writeFileSync(evidenceFile, JSON.stringify(evidence, null, 2), 'utf-8')
  const failed = results.filter((r) => !r.ok)
  console.warn(`\n[usage-ui] ${results.length - failed.length}/${results.length} 通过；证据：${evidenceFile}`)
  if (failed.length > 0) {
    console.error('[usage-ui] 失败：\n  - ' + failed.map((r) => `${r.name} :: ${r.detail}`).join('\n  - '))
    process.exitCode = 1
  } else {
    console.warn('[usage-ui] PASS：用量页切集显示不同数据，全剧 = 各集合计')
  }
} catch (error) {
  console.error(`[usage-ui] 异常：${String(error)}`)
  process.exitCode = 1
} finally {
  try {
    ws?.close()
  } catch {
    /* ignore */
  }
  child.kill()
  await sleep(500)
}
