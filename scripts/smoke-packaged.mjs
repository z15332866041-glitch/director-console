import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const exe = process.env.DC_EXE ?? join(root, 'release', 'win-unpacked', 'DirectorConsole.exe')
const userData = join(root, '.userdata-packaged')
const port = 9334

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const child = spawn(exe, ['--no-sandbox', `--user-data-dir=${userData}`, `--remote-debugging-port=${port}`], {
  env,
  stdio: 'ignore'
})
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function target() {
  for (let i = 0; i < 180; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      const page = list.find((t) => t.type === 'page')
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl
    } catch {}
    await sleep(500)
  }
  throw new Error('CDP target not found')
}

const wsUrl = await target()
const ws = new WebSocket(wsUrl)
await new Promise((r, j) => {
  ws.onopen = r
  ws.onerror = () => j(new Error('ws error'))
})
let id = 0
const pending = new Map()
ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m)
    pending.delete(m.id)
  }
}
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const mid = ++id
    pending.set(mid, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)))
    ws.send(JSON.stringify({ id: mid, method, params }))
  })

await send('Runtime.enable')
await sleep(1500)
const r = await send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true })
const text = String(r.result?.value ?? '')
const ping = await send('Runtime.evaluate', { expression: 'window.dc.engine.ping()', awaitPromise: true, returnByValue: true })
console.log('sidecar ping:', JSON.stringify(ping.result?.value))
console.log(text.slice(0, 120).replace(/\n/g, ' | '))
const ok = text.includes('导演台') && !text.includes('界面出错了')
ws.close()
child.kill()
await sleep(500)
console.log(ok ? 'PACKAGED SMOKE OK' : 'PACKAGED SMOKE FAILED')
process.exit(ok ? 0 : 1)
