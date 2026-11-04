/* eslint-disable no-console */
/**
 * 跨机一致性指纹脚本
 *
 * 用法（在另一台 Windows 机器上）：
 *   node cross-machine-check.mjs --exe "D:\\path\\DirectorConsole.exe" --out "B-report.json"
 *
 * 可选：--exe 省略时尝试 release/win-unpacked/DirectorConsole.exe
 * 不读取任何 API Key；只用本地解析与打包资源做指纹。
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { Buffer } from 'node:buffer'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : fallback
}
const exe = resolve(arg('--exe', join(here, '..', 'release', 'win-unpacked', 'DirectorConsole.exe')))
const outFile = resolve(arg('--out', 'cross-machine-report.json'))
const fixtures = [join(here, 'fixtures'), join(here, 'cross-machine-fixtures')].find((d) => existsSync(d)) ?? join(here, 'cross-machine-fixtures')
const work = join(here, '..', '.cross-machine-work')
const port = 9460

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
const hashFile = (p) => sha256(readFileSync(p))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function resourceHashes() {
  const res = join(dirname(exe), 'resources')
  const targets = ['app.asar', 'asr/transcribe.py', 'sidecar/index.js', 'templates/silence-2s.wav']
  const out = {}
  for (const rel of targets) {
    const p = join(res, rel)
    try {
      out[rel] = hashFile(p)
    } catch {
      out[rel] = 'MISSING'
    }
  }
  return out
}

rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })
const ud = join(work, 'userdata')
mkdirSync(ud, { recursive: true })
const projectPath = join(work, 'proj')
mkdirSync(projectPath, { recursive: true })

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(exe, ['--no-sandbox', `--user-data-dir=${ud}`, `--remote-debugging-port=${port}`], { env, stdio: 'ignore' })

let ws
for (let i = 0; i < 120; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    const page = list.find((t) => t.type === 'page')
    if (page?.webSocketDebuggerUrl) { ws = new WebSocket(page.webSocketDebuggerUrl); break }
  } catch {}
  await sleep(500)
}
if (!ws) { child.kill(); throw new Error('CDP 未就绪：请确认 exe 路径正确且没有被安全软件拦截') }
await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('ws error')) })
let id = 0
const pending = new Map()
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
const send = (method, params = {}) => new Promise((res, rej) => { const mid = ++id; pending.set(mid, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result))); ws.send(JSON.stringify({ id: mid, method, params })) })
const evaluate = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text)
  return r.result?.value
}
await send('Runtime.enable')
await sleep(1500)

const created = await evaluate(`window.dc.project.create({ name: '跨机指纹', path: ${JSON.stringify(projectPath.replace(/\\/g, '/'))} })`)
if (!created.ok) throw new Error('project.create failed: ' + JSON.stringify(created.error))
const projectId = created.data.project.id
await evaluate(`window.dc.project.open({ path: ${JSON.stringify(projectPath.replace(/\\/g, '/'))} })`)

const parsed = {}
for (const fmt of ['txt', 'md', 'docx']) {
  const r = await evaluate(`window.dc.script.importPath({ projectPath: ${JSON.stringify(projectPath.replace(/\\/g, '/'))}, sourcePath: ${JSON.stringify(join(fixtures, '剧本.' + fmt).replace(/\\/g, '/'))} })`)
  parsed[fmt] = r.ok
    ? {
        kind: r.data.doc.kind,
        chars: (r.data.doc.structured.raw ?? '').length,
        lines: (r.data.doc.structured.raw ?? '').split(/\r?\n/).filter(Boolean).length,
        rawSha: sha256(Buffer.from(r.data.doc.structured.raw ?? '', 'utf8'))
      }
    : { error: r.error?.message ?? 'unknown' }
}

// 段/镜/提示词 → 报告/导出（不上模型，不花钱）
const db = new DatabaseSync(join(projectPath, '.director', 'app.db'))
db.prepare('INSERT INTO segment (id, project_id, no, requested_sec, frames, actual_sec, content_sec, "cast", status, current_version) VALUES (?, ?, 1, 5, 124, 5.17, 4.17, ?, \'locked\', 0)').run('seg1', projectId, JSON.stringify(['ref1']))
db.prepare("INSERT INTO shot (id, segment_id, no, dur_sec, size, camera, visual, line, speaker) VALUES ('hit1','seg1',1,5.17,'中景','固定','人物面对镜头说话','今天天气真好。','林小雨')").run()
db.prepare("INSERT INTO prompt_rev (id, segment_id, rev, text, skill_id, style_id, created_by) VALUES ('pr1','seg1',1,'人物面对镜头说话，写实风格。','h3','neutral','cross-machine')").run()
db.close()

const report = await evaluate(`window.dc.report.generate({ projectPath: ${JSON.stringify(projectPath.replace(/\\/g, '/'))} })`)
const exp = await evaluate(`window.dc.export.deliverables({ projectPath: ${JSON.stringify(projectPath.replace(/\\/g, '/'))} })`)
const manifest = JSON.parse(readFileSync(join(projectPath, '报告', 'manifest.json'), 'utf8'))

const fingerprint = {
  at: new Date().toISOString(),
  exe,
  exeSize: statSync(exe).size,
  resources: resourceHashes(),
  parsed,
  counts: report.data?.counts ?? null,
  exportCounts: exp.data?.counts ?? null,
  manifestKeys: Object.keys(manifest).sort(),
  sidecar: await evaluate('window.dc.diagnostics.sidecarPing ? window.dc.diagnostics.sidecarPing() : null').catch(() => null)
}
fingerprint.fingerprint = sha256(Buffer.from(JSON.stringify({ resources: fingerprint.resources, parsed: fingerprint.parsed, counts: fingerprint.counts, manifestKeys: fingerprint.manifestKeys })))

writeFileSync(outFile, JSON.stringify(fingerprint, null, 2))
console.log(JSON.stringify({ ok: true, out: outFile, fingerprint: fingerprint.fingerprint.slice(0, 16), exeSize: fingerprint.exeSize }, null, 2))

ws.close()
child.kill()
await sleep(800)
rmSync(work, { recursive: true, force: true })
