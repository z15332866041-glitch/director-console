import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const appDir = join(root, 'apps', 'desktop')
const electron = join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe')
const userData = join(root, '.userdata-smoke')
const port = 9333

const ROUTES = ['home', 'project', 'script', 'storyboard', 'prompt', 'characters', 'assets', 'generate', 'approval', 'report', 'settings']
const EXPECT = {
  home: '导演台',
  project: '项目',
  script: '剧本',
  storyboard: '分镜',
  prompt: '提示词',
  characters: '角色库',
  assets: '资产',
  generate: '生成',
  approval: '审批',
  report: '报告',
  settings: '供应商密钥'
}

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL

const child = spawn(electron, [appDir, '--no-sandbox', `--user-data-dir=${userData}`, `--remote-debugging-port=${port}`], {
  env,
  stdio: 'ignore'
})

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function target() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      const page = list.find((t) => t.type === 'page')
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl
    } catch {}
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

const wsUrl = await target()
const ws = new WebSocket(wsUrl)
await new Promise((r, j) => {
  ws.onopen = r
  ws.onerror = () => j(new Error('ws error'))
})
const send = cdp(ws)
await send('Runtime.enable')
await sleep(1200)

let failed = 0
for (const route of ROUTES) {
  await send('Runtime.evaluate', { expression: `location.hash = '#/${route}'` })
  await sleep(250)
  const r = await send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true })
  const text = String(r.result?.value ?? '')
  const ok = text.includes(EXPECT[route])
  console.log(`${ok ? 'PASS' : 'FAIL'} ${route} :: ${ok ? '' : text.slice(0, 120).replace(/\n/g, ' ')}`)
  if (!ok) failed++
}

ws.close()
child.kill()
await sleep(500)
console.log(failed === 0 ? 'SMOKE OK' : `SMOKE FAILED (${failed})`)
process.exit(failed === 0 ? 0 : 1)
