/**
 * 「分集收尾」真机验收（不付费、不打包、不 commit）：
 *   1) 用 vitest 跑真实服务层：建真实项目目录 + 真实 .director/app.db；
 *   2) 3 集各生成占位视频（真实 RunningHub 执行器落盘逻辑，远端 HTTP 客户端是假的，不联网不扣费）；
 *   3) 用 node:sqlite 独立复核：迁移到 v13、文件落在各自 `生成/第NN集/段NN/`、互不覆盖、
 *      旧扁平目录没有被新建、usage_log 每条都带集、按集汇总与全项目汇总对得上。
 *
 * 用法：node scripts/verify-episode-output-usage.mjs
 * 证据：_tmp/episode-output-e2e/（真实项目与 DB）+ _tmp/episode-output-usage.json
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const appDir = join(root, 'apps', 'desktop')
const vitestEntry = join(appDir, 'node_modules', 'vitest', 'vitest.mjs')
const e2eDir = join(root, '_tmp', 'episode-output-e2e')
const evidenceFile = join(root, '_tmp', 'episode-output-usage.json')

rmSync(e2eDir, { recursive: true, force: true })
mkdirSync(dirname(e2eDir), { recursive: true })

const run = spawnSync(
  process.execPath,
  [
    vitestEntry,
    'run',
    'src/main/services/episodeOutputUsageE2E.test.ts',
    '--testTimeout=60000',
    '--maxWorkers=1'
  ],
  {
    cwd: appDir,
    env: { ...process.env, DC_EPISODE_OUTPUT_E2E_DIR: e2eDir },
    stdio: 'inherit',
    windowsHide: true
  }
)
if (run.status !== 0) {
  console.error(`[verify-episode-output] E2E 夹具失败，exit=${String(run.status)}`)
  process.exit(run.status ?? 1)
}

const resultFile = join(e2eDir, 'result.json')
if (!existsSync(resultFile)) {
  console.error(`[verify-episode-output] 缺少结果文件：${resultFile}`)
  process.exit(1)
}
const fixture = JSON.parse(readFileSync(resultFile, 'utf-8'))
const projectPath = fixture.projectPath
const db = new DatabaseSync(fixture.dbPath)
const version = db.prepare('PRAGMA user_version').get()?.user_version
const usageRows = db
  .prepare('SELECT id, kind, episode_id, cost_amount, cost_unit FROM usage_log ORDER BY rowid')
  .all()
const genRows = db
  .prepare(
    `SELECT s.episode_id AS episodeId, s.no AS segmentNo, g.version AS version, g.file AS file
     FROM generation g JOIN segment s ON s.id = g.segment_id WHERE g.state = 'done' ORDER BY s.episode_id, s.no`
  )
  .all()
const usagePerEpisode = db
  .prepare(
    `SELECT episode_id AS episodeId, COUNT(*) AS c, SUM(cost_amount) AS cost
     FROM usage_log WHERE kind = 'video' AND episode_id IS NOT NULL GROUP BY episode_id`
  )
  .all()
const usageAll = db
  .prepare("SELECT COUNT(*) AS c, SUM(cost_amount) AS cost FROM usage_log WHERE kind = 'video'")
  .get()
db.close()

const failures = []
const rel = (p) => relative(projectPath, p).replaceAll('\\', '/')
const listFiles = (dir) => {
  if (!existsSync(dir)) return []
  const out = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...listFiles(full))
    else out.push(full)
  }
  return out
}

// 1) 迁移版本
if (version !== 13) failures.push(`user_version=${String(version)}，期望 13（usage_log.episode_id）`)

// 2) 每集文件落在 生成/第NN集/段NN/，且互不覆盖
const episodes = Array.isArray(fixture.episodes) ? fixture.episodes : []
if (episodes.length !== 3) failures.push(`集数=${episodes.length}，期望 3`)
const generatedRoot = join(projectPath, '生成')
const allGenerated = listFiles(generatedRoot).map((f) => rel(f))
for (const ep of episodes) {
  const dirTag = `第${String(ep.no).padStart(2, '0')}集`
  for (const file of ep.files ?? []) {
    if (!file.startsWith(`生成/${dirTag}/`)) failures.push(`第 ${ep.no} 集文件不在本集目录：${file}`)
    if (!existsSync(join(projectPath, file))) failures.push(`文件缺失：${file}`)
    const row = genRows.find((g) => g.file === file)
    if (!row) failures.push(`generation 未记录该文件：${file}`)
    else if (row.episodeId !== ep.id) failures.push(`generation 集归属错：${file} → ${row.episodeId}`)
  }
}
// 每个集目录独立：生成目录数量应等于集数（没有把两集写进同一目录）
const dirs = new Set(allGenerated.map((f) => f.split('/').slice(0, 2).join('/')))
if (dirs.size !== 3) failures.push(`生成目录数量=${dirs.size}，期望 3 个按集目录（${[...dirs].join('、')}）`)
if (existsSync(join(projectPath, '生成', '段01'))) failures.push('旧扁平目录 生成/段01 不应被新建')

// 3) 用量按集
if (usageRows.length !== 6) failures.push(`usage_log 条数=${usageRows.length}，期望 6`)
if (usageRows.some((r) => !r.episode_id)) failures.push('存在没有 episode_id 的用量行（应为 0 条）')
const videoPerEpisode = new Map(usagePerEpisode.map((r) => [r.episodeId, r]))
for (const ep of episodes) {
  const row = videoPerEpisode.get(ep.id)
  if (!row) {
    failures.push(`第 ${ep.no} 集没有用量记录`)
    continue
  }
  if (Number(row.c) !== ep.usageCount) failures.push(`第 ${ep.no} 集用量条数=${row.c}，期望 ${ep.usageCount}`)
  if (Number(row.cost) !== ep.usageCost) failures.push(`第 ${ep.no} 集用量成本=${row.cost}，期望 ${ep.usageCost}`)
}
const counts = episodes.map((ep) => ep.usageCount)
if (new Set(counts).size !== counts.length) failures.push(`各集用量条数应互不相同（切集能看到不同数据）：${counts.join('/')}`)
const costSet = new Set(episodes.map((ep) => ep.usageCost))
if (costSet.size !== episodes.length) failures.push('各集用量金额应互不相同')
const sumPerEpisode = usagePerEpisode.reduce((sum, r) => sum + Number(r.c), 0)
if (Number(usageAll.c) !== sumPerEpisode) failures.push(`全项目条数 ${usageAll.c} ≠ 各集合计 ${sumPerEpisode}`)
if (Number(usageAll.cost) !== usagePerEpisode.reduce((sum, r) => sum + Number(r.cost), 0)) {
  failures.push('全项目金额 ≠ 各集合计（不传集应等于全项目口径）')
}

// 4) 报告 / 导出：成片文件清单用 DB 记录的新路径，集报告只列本集
const reportFile = join(projectPath, '报告', '第01集-生产报告.md')
const reportOk = existsSync(reportFile)
if (!reportOk) failures.push('缺少集报告：报告/第01集-生产报告.md')
const reportMd = reportOk ? readFileSync(reportFile, 'utf-8') : ''
if (reportOk) {
  if (!reportMd.includes('## 成片文件')) failures.push('集报告缺少「成片文件」清单')
  if (!reportMd.includes('生成/第01集/段01/段01-V1.mp4')) failures.push('集报告没有列出本集成片路径')
  if (!reportMd.includes('## 本集用量')) failures.push('集报告没有「本集用量」小节')
  if (reportMd.includes('生成/第02集/')) failures.push('集报告串入了别集文件')
}
const deliverableFile = join(projectPath, '交付', '成片清单.md')
const deliverableOk = existsSync(deliverableFile)
if (!deliverableOk) failures.push('缺少导出成片清单：交付/成片清单.md')
if (deliverableOk) {
  const deliverable = readFileSync(deliverableFile, 'utf-8')
  if (!deliverable.includes('| 集 | 段 | 版本 |')) failures.push('成片清单缺少「集」列')
  for (const file of episodes.flatMap((ep) => ep.files)) {
    if (!deliverable.includes(file)) failures.push(`成片清单缺少路径：${file}`)
  }
}

const evidence = {
  at: new Date().toISOString(),
  projectPath,
  dbPath: fixture.dbPath,
  userVersion: version,
  episodes: episodes.map((ep) => ({
    no: ep.no,
    segments: ep.segments,
    usageCount: ep.usageCount,
    usageCost: ep.usageCost,
    files: ep.files
  })),
  generatedFiles: allGenerated,
  generationDirs: [...dirs],
  usage: {
    rows: usageRows.length,
    withEpisode: usageRows.filter((r) => r.episode_id).length,
    perEpisode: usagePerEpisode,
    all: usageAll
  },
  report: {
    file: reportFile,
    ok: reportOk,
    hasGeneratedSection: reportMd.includes('## 成片文件'),
    hasPerEpisodeUsage: reportMd.includes('## 本集用量')
  },
  deliverable: { file: deliverableFile, ok: deliverableOk },
  failures
}
mkdirSync(join(root, '_tmp'), { recursive: true })
writeFileSync(evidenceFile, JSON.stringify(evidence, null, 2), 'utf-8')

console.error('\n[verify-episode-output] 真机核对：')
console.error(`  DB: ${fixture.dbPath}（user_version=${String(version)}）`)
for (const ep of episodes) {
  console.error(
    `  第 ${ep.no} 集：${ep.segments} 段 · ${ep.usageCount} 条用量 · ${ep.usageCost} 积分 · 文件 ${ep.files.length} 个`
  )
  for (const file of ep.files) console.error(`    - ${file}`)
}
console.error(`  生成目录：${[...dirs].join('、')}`)
console.error(`  用量：${usageRows.length} 条（带集 ${usageRows.filter((r) => r.episode_id).length} 条）`)
console.error(`  证据：${evidenceFile}`)

if (failures.length > 0) {
  console.error('[verify-episode-output] 失败：\n  - ' + failures.join('\n  - '))
  process.exit(1)
}
console.error('[verify-episode-output] PASS：3 集各自落盘 + 用量按集分开')
