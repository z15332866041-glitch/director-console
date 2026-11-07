/**
 * 「一部剧多集」第二阶段真机验收（不花钱、不打包、不 commit 主仓）：
 *   1) 用 vitest 跑真实服务层：建真实项目目录 + 真实 .director/app.db；
 *   2) 3 集文本先预览、再确认落库 3 集；
 *   3) 每集分别抽取 + 生成分镜 + 渲染提示词；
 *   4) 用 node:sqlite 直接打开 DB 文件核对：v11 版本、每集段号从 1 开始、
 *      跨集同号段共存、episode_id 全部有值、shot / prompt_rev 挂在正确的段上。
 *
 * 用法：node scripts/verify-episodes-phase2.mjs
 * 证据：_tmp/episode-e2e-phase2/（真实项目与 DB）+ _tmp/episode-phase2.json
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const appDir = join(root, 'apps', 'desktop')
const vitestEntry = join(appDir, 'node_modules', 'vitest', 'vitest.mjs')
const e2eDir = join(root, '_tmp', 'episode-e2e-phase2')
const evidenceFile = join(root, '_tmp', 'episode-phase2.json')

rmSync(e2eDir, { recursive: true, force: true })
mkdirSync(dirname(e2eDir), { recursive: true })

const run = spawnSync(
  process.execPath,
  [
    vitestEntry,
    'run',
    'src/main/services/episodeStoryboardE2E.test.ts',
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
  console.error(`[verify-episodes-phase2] 分镜流程测试失败，exit=${String(run.status)}`)
  process.exit(run.status ?? 1)
}

const resultFile = join(e2eDir, 'result.json')
if (!existsSync(resultFile)) {
  console.error(`[verify-episodes-phase2] 缺少结果文件：${resultFile}`)
  process.exit(1)
}
const result = JSON.parse(readFileSync(resultFile, 'utf-8'))
const dbPath = result.dbPath

const db = new DatabaseSync(dbPath)
const version = db.prepare('PRAGMA user_version').get()
const episodes = db.prepare('SELECT id, project_id, no, title, status, source_path FROM episode ORDER BY no').all()
const docs = db
  .prepare('SELECT episode_id, structured FROM script_doc WHERE structured IS NOT NULL')
  .all()
const segments = db
  .prepare('SELECT id, episode_id, no, scene, status FROM segment ORDER BY episode_id, no')
  .all()
const shots = db
  .prepare('SELECT s.segment_id, COUNT(*) AS c FROM shot s GROUP BY s.segment_id')
  .all()
const revs = db
  .prepare('SELECT segment_id, COUNT(*) AS c FROM prompt_rev GROUP BY segment_id')
  .all()
const fkViolations = db.prepare('PRAGMA foreign_key_check').all()
db.close()

const shotCount = new Map(shots.map((r) => [r.segment_id, r.c]))
const revCount = new Map(revs.map((r) => [r.segment_id, r.c]))
const docEpisodes = new Set(docs.map((d) => d.episode_id))
const failures = []

if (version.user_version !== 11) failures.push(`user_version=${String(version.user_version)}，期望 11`)
if (episodes.length !== 3) failures.push(`episode 条数=${episodes.length}，期望 3`)
if (docs.length !== 3) failures.push(`script_doc 条数=${docs.length}，期望 3`)
for (const ep of episodes) {
  if (!docEpisodes.has(ep.id)) failures.push(`第 ${ep.no} 集缺少结构化剧本`)
}

const byEpisode = new Map()
for (const seg of segments) {
  if (!seg.episode_id) failures.push(`段 ${seg.id} 没有 episode_id`)
  const list = byEpisode.get(seg.episode_id) ?? []
  list.push(seg)
  byEpisode.set(seg.episode_id, list)
}
for (const ep of episodes) {
  const list = (byEpisode.get(ep.id) ?? []).sort((a, b) => a.no - b.no)
  if (list.length === 0) {
    failures.push(`第 ${ep.no} 集没有分镜段`)
    continue
  }
  const expected = list.map((_, i) => i + 1)
  if (JSON.stringify(list.map((s) => s.no)) !== JSON.stringify(expected)) {
    failures.push(`第 ${ep.no} 集段号=${list.map((s) => s.no).join(',')}，期望从 1 连续`)
  }
  for (const seg of list) {
    if ((shotCount.get(seg.id) ?? 0) === 0) failures.push(`第 ${ep.no} 集第 ${seg.no} 段没有镜头`)
    if ((revCount.get(seg.id) ?? 0) === 0) failures.push(`第 ${ep.no} 集第 ${seg.no} 段没有提示词版本`)
  }
  const expectedScene = result.episodes.find((e) => e.id === ep.id)?.scene
  const badScene = list.filter((s) => s.scene !== expectedScene)
  if (expectedScene && badScene.length > 0) {
    failures.push(`第 ${ep.no} 集场景=${badScene.map((s) => s.scene).join(',')}，期望 ${expectedScene}`)
  }
}
// 跨集同号段必须共存：每个 (episode_id,no) 唯一
const keys = new Set(segments.map((s) => `${s.episode_id}:${s.no}`))
if (keys.size !== segments.length) failures.push('存在同一集内重复段号')
const noOnes = segments.filter((s) => s.no === 1)
if (noOnes.length !== episodes.length) {
  failures.push(`段号为 1 的段有 ${noOnes.length} 个，期望每集一个（共 ${episodes.length}）`)
}
if (fkViolations.length > 0) failures.push(`外键自检失败：${JSON.stringify(fkViolations.slice(0, 3))}`)

for (const ep of result.episodes) {
  if (!ep.promptFiles) failures.push(`第 ${ep.no} 集没有渲染提示词文件`)
}

const evidence = {
  at: new Date().toISOString(),
  dbPath,
  userVersion: version.user_version,
  episodes: episodes.map((ep) => ({
    no: ep.no,
    title: ep.title,
    status: ep.status,
    segments: (byEpisode.get(ep.id) ?? []).map((s) => ({
      no: s.no,
      scene: s.scene,
      status: s.status,
      shots: shotCount.get(s.id) ?? 0,
      promptRevs: revCount.get(s.id) ?? 0
    }))
  })),
  failures
}
writeFileSync(evidenceFile, JSON.stringify(evidence, null, 2), 'utf-8')

if (failures.length > 0) {
  console.error('[verify-episodes-phase2] 验收失败：')
  for (const f of failures) console.error(`  - ${f}`)
  process.exit(1)
}
console.log('[verify-episodes-phase2] 通过：3 集确认落库，每集分镜段号从 1 开始且互不冲突')
for (const ep of evidence.episodes) {
  console.log(
    `  第 ${ep.no} 集《${ep.title}》：段 ${ep.segments.map((s) => `${s.no}(${s.scene},${s.shots}镜)`).join(' / ')}`
  )
}
console.log(`  证据：${evidenceFile}`)
