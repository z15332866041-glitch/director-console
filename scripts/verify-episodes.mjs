/**
 * 「一部剧多集」第一阶段真机验收（不花钱、不打包、不 commit 主仓）：
 *   1) 用 vitest 跑真实服务层：建真实项目目录 + 真实 .director/app.db；
 *   2) 导入含 3 集标记的测试文本（先预览、再确认）；
 *   3) 用 node:sqlite 直接打开 DB 文件，核对 episode / script_doc 各 3 条。
 *
 * 用法：node scripts/verify-episodes.mjs
 * 证据：_tmp/episode-e2e/（真实项目与 DB）+ _tmp/episode-import-e2e.json
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const appDir = join(root, 'apps', 'desktop')
const vitestEntry = join(appDir, 'node_modules', 'vitest', 'vitest.mjs')
const e2eDir = join(root, '_tmp', 'episode-e2e')
const evidenceFile = join(root, '_tmp', 'episode-import-e2e.json')

rmSync(e2eDir, { recursive: true, force: true })
mkdirSync(dirname(e2eDir), { recursive: true })

const run = spawnSync(
  process.execPath,
  [
    vitestEntry,
    'run',
    'src/main/services/episodeImportE2E.test.ts',
    '--testTimeout=60000',
    '--maxWorkers=1'
  ],
  {
    cwd: appDir,
    env: { ...process.env, DC_EPISODE_E2E_DIR: e2eDir },
    stdio: 'inherit',
    windowsHide: true
  }
)
if (run.status !== 0) {
  console.error(`[verify-episodes] 导入流程测试失败，exit=${String(run.status)}`)
  process.exit(run.status ?? 1)
}

const resultFile = join(e2eDir, 'result.json')
if (!existsSync(resultFile)) {
  console.error(`[verify-episodes] 缺少结果文件：${resultFile}`)
  process.exit(1)
}
const result = JSON.parse(readFileSync(resultFile, 'utf-8'))
const dbPath = result.dbPath

const db = new DatabaseSync(dbPath)
const episodes = db
  .prepare('SELECT id, project_id, no, title, status, source_path FROM episode ORDER BY no')
  .all()
const docs = db
  .prepare('SELECT id, project_id, episode_id, src_path, structured FROM script_doc ORDER BY rowid')
  .all()
const version = db.prepare('PRAGMA user_version').get()
db.close()

const docByEpisode = new Map(docs.map((d) => [d.episode_id, d]))
const failures = []
// 第一阶段验收时是 10；第二阶段 v11 重建了 segment 唯一键，开库会升到 11
if (version.user_version !== 11) failures.push(`user_version=${String(version.user_version)}，期望 11`)
if (episodes.length !== 3) failures.push(`episode 条数=${episodes.length}，期望 3`)
if (docs.length !== 3) failures.push(`script_doc 条数=${docs.length}，期望 3`)
for (const ep of episodes) {
  if (!docByEpisode.has(ep.id)) failures.push(`第 ${ep.no} 集缺少 script_doc`)
}

const evidence = {
  at: new Date().toISOString(),
  dbPath,
  userVersion: version.user_version,
  episodes: episodes.map((ep) => {
    const doc = docByEpisode.get(ep.id)
    let chars = 0
    if (doc?.structured) {
      try {
        chars = JSON.parse(doc.structured).stats?.chars ?? 0
      } catch {
        chars = 0
      }
    }
    return { no: ep.no, title: ep.title, status: ep.status, episodeId: ep.id, chars }
  }),
  scriptDocs: docs.map((d) => ({ id: d.id, episodeId: d.episode_id, hasStructured: d.structured !== null })),
  failures
}
mkdirSync(join(root, '_tmp'), { recursive: true })
writeFileSync(evidenceFile, JSON.stringify(evidence, null, 2), 'utf-8')

console.error('\n[verify-episodes] 真机 DB 核对：')
console.error(`  DB: ${dbPath}（user_version=${String(version.user_version)}）`)
for (const ep of evidence.episodes) {
  console.error(`  第 ${ep.no} 集「${ep.title}」status=${ep.status} chars=${ep.chars} episode_id=${ep.episodeId}`)
}
console.error(`  script_doc: ${evidence.scriptDocs.length} 条（每集一份：${String(docs.length === 3)}）`)
console.error(`  证据：${evidenceFile}`)

if (failures.length > 0) {
  console.error('[verify-episodes] 失败：\n  - ' + failures.join('\n  - '))
  process.exit(1)
}
console.error('[verify-episodes] PASS：3 条 episode + 3 条 script_doc')
