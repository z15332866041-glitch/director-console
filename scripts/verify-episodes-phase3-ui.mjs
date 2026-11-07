/**
 * 「一部剧多集」第三阶段真机验收（前端 UI，不调付费接口、不打包、不 commit）：
 *   1) 用 vitest 建真实项目：3 集文本 → 确认导入 → 每集抽取 + 分镜 + 提示词；
 *   2) 启动真实 Electron（打包后的 out/，不是 dev server），指向真实项目；
 *   3) 侧栏集切换器：显示「第 02 集 / 共 3 集」，切集后剧本 / 分镜 / 提示词 / 生成 / 审批 / 报告
 *      显示对应集数据；
 *   4) 新建 / 重命名 / 删除集可用；删到最后一集时后端拒绝并提示；
 *   5) 报告页按集显示并导出（报告/第NN集-生产报告.md）。
 *
 * 用法：pnpm --filter @dc/desktop build && node scripts/verify-episodes-phase3-ui.mjs
 * 证据：_tmp/episode-phase3-ui.json、_tmp/episode-ui-fixture/、_tmp/episode-ui-userdata/
 */
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const appDir = join(root, 'apps', 'desktop')
const fixtureDir = join(root, '_tmp', 'episode-ui-fixture')
const userData = join(root, '_tmp', 'episode-ui-userdata')
const tempRoot = join(root, '_tmp', 'episode-ui-app')
// 三层目录：appPath/../../templates 落到 tempRoot/templates（不存在），
// 让 findDemoTemplate 回落到 appPath/templates，从而用验收专用的 3 集模板。
const tempApp = join(tempRoot, 'nested', 'app')
const evidenceFile = join(root, '_tmp', 'episode-phase3-ui.json')
const port = 9483

const electron = join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe')
if (!existsSync(join(appDir, 'out', 'main', 'index.js'))) {
  console.error('[phase3-ui] 缺少 out/，先跑 pnpm --filter @dc/desktop build')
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

// 1) 真实项目 + 真实 SQLite：3 集导入、逐集分镜与提示词
rmSync(fixtureDir, { recursive: true, force: true })
const fixtureRun = spawnSync(
  process.execPath,
  [
    join(appDir, 'node_modules', 'vitest', 'vitest.mjs'),
    'run',
    'src/main/services/episodeStoryboardE2E.test.ts',
    '--testTimeout=60000',
    '--maxWorkers=1'
  ],
  { cwd: appDir, env: { ...process.env, DC_EPISODE_E2E_DIR: fixtureDir }, stdio: 'inherit', windowsHide: true }
)
if (fixtureRun.status !== 0) {
  console.error('[phase3-ui] 夹具生成失败')
  process.exit(fixtureRun.status ?? 1)
}
const fixture = JSON.parse(readFileSync(join(fixtureDir, 'result.json'), 'utf-8'))
const projectPath = fixture.projectPath
const episodes = fixture.episodes
if (!Array.isArray(episodes) || episodes.length !== 3) {
  console.error(`[phase3-ui] 夹具集数异常：${String(episodes?.length)}`)
  process.exit(1)
}

// 2) 验收专用 app 目录：复制 out/ 与 templates/，只替换内置测试剧本为 3 集版；
//    绝不改仓库里的 templates 文件。
rmSync(tempRoot, { recursive: true, force: true })
mkdirSync(tempApp, { recursive: true })
cpSync(join(appDir, 'out'), join(tempApp, 'out'), { recursive: true })
cpSync(join(root, 'templates'), join(tempApp, 'templates'), { recursive: true })
writeFileSync(join(tempApp, 'templates', '测试剧本-导演台.md'), THREE_EPISODES, 'utf-8')
writeFileSync(
  join(tempApp, 'package.json'),
  JSON.stringify({ name: 'dc-episode-ui-verify', version: '0.0.0', main: 'out/main/index.js' }, null, 2),
  'utf-8'
)
symlinkSync(join(appDir, 'node_modules'), join(tempApp, 'node_modules'), 'junction')
// pnpm 的包符号链接是相对 ../../../node_modules/.pnpm 写的：把 tempRoot/node_modules
// 指回仓库根 node_modules，链接在临时 app 里才解析得到
symlinkSync(join(root, 'node_modules'), join(tempRoot, 'node_modules'), 'junction')

// 3) 最近项目：让 UI 直接用「打开」按钮进真实项目
rmSync(userData, { recursive: true, force: true })
mkdirSync(userData, { recursive: true })
writeFileSync(
  join(userData, 'recent-projects.json'),
  JSON.stringify(
    [
      {
        id: 'fixture',
        name: '一部剧多集-UI',
        path: projectPath,
        lastOpenedAt: new Date().toISOString(),
        missing: false
      }
    ],
    null,
    2
  ),
  'utf-8'
)

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
const child = spawn(
  electron,
  [tempApp, '--no-sandbox', `--user-data-dir=${userData}`, `--remote-debugging-port=${port}`],
  { env, stdio: 'ignore' }
)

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
let send
try {
  ws = new WebSocket(await targetUrl())
  await new Promise((r, j) => {
    ws.onopen = r
    ws.onerror = () => j(new Error('ws error'))
  })
  send = cdp(ws)
  await send('Runtime.enable')
  await sleep(1200)

  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true
    })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text ?? 'evaluate failed')
    return r.result?.value
  }
  const bodyText = async () => String((await evaluate('document.body.innerText')) ?? '')
  async function until(name, expression, timeoutMs = 15000) {
    const started = Date.now()
    while (Date.now() - started < timeoutMs) {
      if (await evaluate(expression)) return true
      await sleep(200)
    }
    record(name, false, `等待超时：${expression}`)
    return false
  }
  const menuOpen = async () =>
    (await evaluate(`Boolean(document.querySelector('.episode-menu'))`)) === true
  async function ensureMenu() {
    if (!(await menuOpen())) await evaluate(`document.querySelector('.episode-trigger').click()`)
    await until('集菜单展开', `Boolean(document.querySelector('.episode-menu'))`)
  }
  const rowCount = async () =>
    Number((await evaluate(`document.querySelectorAll('.episode-menu .episode-row').length`)) ?? 0)

  // 3) 打开真实项目
  await evaluate(`location.hash = '#/project'`)
  await until('最近项目列表出现', `document.body.innerText.includes('一部剧多集-UI')`, 15000)
  await evaluate(`(() => {
    const rows = [...document.querySelectorAll('table.table tbody tr')]
    const row = rows.find((r) => r.innerText.includes(${JSON.stringify(projectPath)}))
    if (!row) return 'no-row'
    const btn = [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === '打开')
    if (!btn) return 'no-btn'
    btn.click()
    return 'clicked'
  })()`)
  await until('打开项目后进入剧本页', `document.body.innerText.includes('第 01 集 / 共 3 集')`, 20000)
  record('侧栏显示「第 01 集 / 共 3 集」', (await bodyText()).includes('第 01 集 / 共 3 集'))

  // 4) 第 1 集剧本内容
  await until('第 1 集剧本内容', `document.body.innerText.includes('便利店门口')`, 15000)
  record('第 1 集剧本显示本集场景', (await bodyText()).includes('便利店门口'))

  // 5) 切到第 2 集：剧本 / 分镜 / 提示词 / 生成 / 审批都跟着换
  await ensureMenu()
  record('集菜单列出 3 集', (await rowCount()) === 3, `rows=${await rowCount()}`)
  await evaluate(
    `document.querySelectorAll('.episode-menu .episode-row')[1].querySelector('.episode-item').click()`
  )
  await until('切到第 2 集', `document.body.innerText.includes('第 02 集 / 共 3 集')`, 15000)
  await until('第 2 集剧本内容', `document.body.innerText.includes('街道')`, 15000)
  const script2 = await bodyText()
  record('第 2 集剧本不再显示第 1 集场景', !script2.includes('便利店门口'), script2.slice(0, 200))

  const remembered = await evaluate(
    `localStorage.getItem(${JSON.stringify(`dc-episode:${projectPath}`)})`
  )
  record('按项目记住当前集（localStorage）', remembered === episodes[1].id, `got=${String(remembered)}`)

  await evaluate(`location.hash = '#/storyboard'`)
  await until('第 2 集分镜页', `document.body.innerText.includes('街道') && document.body.innerText.includes('第 02 集 / 共 3 集')`, 20000)
  const board2 = await bodyText()
  record('第 2 集分镜显示本集场景', board2.includes('街道') && !board2.includes('便利店门口'), board2.slice(0, 200))

  await evaluate(`location.hash = '#/prompt'`)
  await until('第 2 集提示词页', `document.body.innerText.includes('第 02 集 / 共 3 集')`, 20000)
  await until('第 2 集提示词加载', `document.body.innerText.includes('镜头1')`, 20000)
  record('第 2 集提示词显示本集内容', (await bodyText()).includes('镜头1'))

  await evaluate(`location.hash = '#/generate'`)
  await until('第 2 集生成页', `document.body.innerText.includes('第 02 集 / 共 3 集') && document.body.innerText.includes('段 01')`, 20000)
  record('第 2 集生成页显示本集段', (await bodyText()).includes('段 01'))

  await evaluate(`location.hash = '#/approval'`)
  await until('第 2 集审批页', `document.body.innerText.includes('第 02 集 / 共 3 集')`, 20000)
  record('第 2 集审批页进入', (await bodyText()).includes('第 02 集 / 共 3 集'))

  // 6) 报告：显示当前集，并按集导出
  await evaluate(`location.hash = '#/report'`)
  await until('报告页显示当前集', `document.body.innerText.includes('第 02 集')`, 20000)
  record('报告页显示当前集', (await bodyText()).includes('第 02 集'))
  await evaluate(`(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '生成报告')
    if (btn) btn.click()
    return Boolean(btn)
  })()`)
  const reportFile = join(projectPath, '报告', '第02集-生产报告.md')
  await until('GUI 生成第 2 集报告', `document.body.innerText.includes('第 2 集「第2集 对峙」')`, 20000)
  record('第 2 集报告文件落盘', existsSync(reportFile), reportFile)
  const expectedSegments = episodes[1].segments.length
  record(
    '第 2 集报告只含本集分段',
    existsSync(reportFile) && readFileSync(reportFile, 'utf-8').includes(`| 分段 | ${expectedSegments} |`),
    `expect=${expectedSegments}`
  )

  // 7) 新建 / 重命名 / 删除；删到最后一集被拒绝
  await evaluate(`location.hash = '#/script'`)
  await until('回到剧本页', `Boolean(document.querySelector('.episode-trigger'))`, 15000)
  await ensureMenu()
  await evaluate(`document.querySelector('.episode-menu-head button').click()`)
  await until('新建集并切过去', `document.body.innerText.includes('第 04 集 / 共 4 集')`, 15000)
  record('新建集', (await bodyText()).includes('第 04 集 / 共 4 集'))

  await ensureMenu()
  await evaluate(`document.querySelector('.episode-row.active .episode-act[title="重命名"]').click()`)
  await until('重命名输入框出现', `Boolean(document.querySelector('.episode-rename'))`)
  await evaluate(`(() => {
    const input = document.querySelector('.episode-rename')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(input, '新集标题')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    return true
  })()`)
  await until(
    '重命名保存',
    `[...document.querySelectorAll('.episode-row.active .episode-title')].some((el) => el.textContent.includes('新集标题'))`,
    15000
  )
  record('重命名集', (await bodyText()).includes('新集标题'))

  // 排序：把第 1 行下移一格，再移回去
  await ensureMenu()
  await until(
    '排序按钮可用',
    `!document.querySelector('.episode-menu .episode-row .episode-act[title="下移"]').disabled`,
    8000
  )
  const beforeTitles = await evaluate(
    `[...document.querySelectorAll('.episode-menu .episode-row .episode-title')].map((el) => el.textContent)`
  )
  await evaluate(
    `document.querySelector('.episode-menu .episode-row .episode-act[title="下移"]').click()`
  )
  const movedDown = await until(
    '排序下移生效',
    `[...document.querySelectorAll('.episode-menu .episode-row .episode-title')].map((el) => el.textContent)[1] === ${JSON.stringify(beforeTitles[0])}`,
    15000
  )
  record('集排序（下移）', movedDown)
  await until(
    '上移按钮可用',
    `!document.querySelectorAll('.episode-menu .episode-row')[1].querySelector('.episode-act[title="上移"]').disabled`,
    8000
  )
  await evaluate(
    `document.querySelectorAll('.episode-menu .episode-row')[1].querySelector('.episode-act[title="上移"]').click()`
  )
  const movedBack = await until(
    '排序上移还原',
    `[...document.querySelectorAll('.episode-menu .episode-row .episode-title')].map((el) => el.textContent)[0] === ${JSON.stringify(beforeTitles[0])}`,
    15000
  )
  record('集排序（上移还原）', movedBack)

  let guard = 0
  while ((await rowCount()) > 1 && guard < 8) {
    guard++
    await ensureMenu()
    const before = await rowCount()
    await evaluate(`(() => {
      const rows = [...document.querySelectorAll('.episode-menu .episode-row')]
      rows[rows.length - 1].querySelector('.episode-act[title="删除本集"]').click()
      return true
    })()`)
    await until('删除确认弹窗', `Boolean(document.querySelector('.modal .btn-danger'))`)
    await evaluate(`document.querySelector('.modal .btn-danger').click()`)
    await until(`删除后剩 ${before - 1} 集`, `document.querySelectorAll('.episode-menu .episode-row').length === ${before - 1}`)
  }
  record('删除集（删到只剩 1 集）', (await rowCount()) === 1, `rows=${await rowCount()}`)

  await ensureMenu()
  await evaluate(`document.querySelector('.episode-menu .episode-row .episode-act[title="删除本集"]').click()`)
  await until('最后一集删除确认', `Boolean(document.querySelector('.modal .btn-danger'))`)
  await evaluate(`document.querySelector('.modal .btn-danger').click()`)
  const rejected = await until(
    '删除最后一集被拒绝',
    `document.body.innerText.includes('至少保留一集')`,
    8000
  )
  record('删除最后一集报错', rejected, (await bodyText()).slice(-200))

  // 8) 导入 3 集 → 弹确认（可改标题）→ 确认后侧栏可切 3 集
  const importProject = join(root, '_tmp', 'episode-ui-import-project')
  rmSync(importProject, { recursive: true, force: true })
  await evaluate(`location.hash = '#/project'`)
  await until('项目管理页', `document.body.innerText.includes('新建项目')`, 15000)
  await evaluate(`(() => {
    const set = (el, value) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    set(document.querySelector('input[placeholder="项目名"]'), '导入三集验收')
    set(document.querySelector('input[placeholder="项目目录（绝对路径）"]'), ${JSON.stringify(importProject)})
    return true
  })()`)
  await evaluate(
    `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '新建项目').click()`
  )
  await until('新项目进入剧本页', `document.body.innerText.includes('第 01 集 / 共 1 集')`, 20000)
  await evaluate(
    `[...document.querySelectorAll('button')].find((b) => b.textContent.includes('载入内置测试剧本')).click()`
  )
  await until(
    '导入确认弹窗',
    `document.querySelector('.modal')?.innerText.includes('确认导入分集') === true`,
    20000
  )
  const importRows = Number((await evaluate(`document.querySelectorAll('.import-episode-row').length`)) ?? 0)
  record('导入 3 集文本后弹出确认（3 行）', importRows === 3, `rows=${importRows}`)
  // 取消不写库：仍然是 1 集
  await evaluate(`document.querySelector('.modal .modal-foot .btn-ghost').click()`)
  await until('取消后弹窗关闭', `!document.querySelector('.modal')`, 8000)
  record('取消导入不写库（仍 1 集）', (await bodyText()).includes('第 01 集 / 共 1 集'))
  // 再导入一次并真正确认
  await evaluate(
    `[...document.querySelectorAll('button')].find((b) => b.textContent.includes('载入内置测试剧本')).click()`
  )
  await until(
    '再次弹出导入确认',
    `document.querySelector('.modal')?.innerText.includes('确认导入分集') === true`,
    20000
  )
  const modalText = String((await evaluate(`document.querySelector('.modal')?.innerText`)) ?? '')
  const importTitles = await evaluate(
    `[...document.querySelectorAll('.import-episode-row input')].map((el) => el.value)`
  )
  record(
    '确认弹窗列出集号/标题/字数',
    modalText.includes('第 02 集') &&
      modalText.includes('字') &&
      Array.isArray(importTitles) &&
      importTitles.some((t) => String(t).includes('对峙')),
    `${modalText.slice(0, 100)} | titles=${JSON.stringify(importTitles)}`
  )
  await evaluate(`(() => {
    const input = document.querySelectorAll('.import-episode-row input')[1]
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(input, '改名后的第二集')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return input.value
  })()`)
  await evaluate(`document.querySelector('.modal .modal-foot .btn-primary').click()`)
  await until('确认后侧栏 3 集', `document.body.innerText.includes('第 01 集 / 共 3 集')`, 20000)
  record('确认导入后侧栏可切 3 集', (await bodyText()).includes('第 01 集 / 共 3 集'))
  await ensureMenu()
  const importedTitles = await evaluate(
    `[...document.querySelectorAll('.episode-menu .episode-title')].map((el) => el.textContent)`
  )
  record(
    '确认弹窗里改过的标题已落库',
    Array.isArray(importedTitles) && importedTitles.includes('改名后的第二集'),
    JSON.stringify(importedTitles)
  )
  await evaluate(
    `document.querySelectorAll('.episode-menu .episode-row')[1].querySelector('.episode-item').click()`
  )
  await until(
    '导入后第 2 集剧本可读',
    `document.body.innerText.includes('第 02 集 / 共 3 集') && document.body.innerText.includes('街道')`,
    20000
  )
  record('导入后第 2 集剧本按集读取', (await bodyText()).includes('街道'))

  // 9) 切项目：各项目记住自己的当前集
  await evaluate(`location.hash = '#/project'`)
  await until('回到项目管理', `document.body.innerText.includes('导入三集验收')`, 15000)
  await evaluate(`(() => {
    const rows = [...document.querySelectorAll('table.table tbody tr')]
    const row = rows.find((r) => r.innerText.includes(${JSON.stringify(projectPath)}))
    const btn = row && [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === '打开')
    if (btn) btn.click()
    return Boolean(btn)
  })()`)
  await until('切回夹具项目（1 集）', `document.body.innerText.includes('第 01 集 / 共 1 集')`, 20000)
  await evaluate(`location.hash = '#/project'`)
  await until('回到项目管理', `document.body.innerText.includes('导入三集验收')`, 15000)
  await evaluate(`(() => {
    const rows = [...document.querySelectorAll('table.table tbody tr')]
    const row = rows.find((r) => r.innerText.includes(${JSON.stringify(importProject)}))
    const btn = row && [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === '打开')
    if (btn) btn.click()
    return Boolean(btn)
  })()`)
  const restored = await until(
    '切回导入项目恢复第 2 集',
    `document.body.innerText.includes('第 02 集 / 共 3 集')`,
    20000
  )
  record('切换项目后恢复各自当前集', restored, (await bodyText()).slice(0, 120))

  writeFileSync(
    evidenceFile,
    JSON.stringify(
      {
        projectPath,
        importProject,
        episodes: episodes.map((e) => ({ id: e.id, no: e.no, title: e.title, scene: e.scene, segments: e.segments.length })),
        reportFile,
        results
      },
      null,
      2
    ),
    'utf-8'
  )
  const failed = results.filter((r) => !r.ok).length
  console.warn(failed === 0 ? 'EPISODE UI OK' : `EPISODE UI FAILED (${failed})`)
  process.exitCode = failed === 0 ? 0 : 1
} catch (e) {
  console.error(`[phase3-ui] ${e instanceof Error ? e.message : String(e)}`)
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
