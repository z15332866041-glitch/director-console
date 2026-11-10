/**
 * 自学习优化真机验收（mock VLM / mock RunningHub / 不付费）：
 *   - 项目级开关默认关、可在界面主动开；
 *   - 开启后提示词页范围锁「指定段」、生成页批量入口禁用；
 *   - 真实走 generation.start → 运行队列 → RunningHub mock 落盘视频 → 自动打开复盘；
 *   - 复盘走真实 IPC + ffmpeg 抽 5 帧 + 本地 mock VLM HTTP；
 *   - 勾选 1 条 prompt + 1 条 rule 应用：提示词出现新版本、经验落库；
 *   - 退出模式后再生成一段：不再自动复盘，经验保留。
 *
 * 用法：pnpm --filter @dc/desktop build && node scripts/verify-self-learn.mjs
 * 证据：_tmp/selflearn-e2e.json；截图：_tmp/selflearn-*.png
 */
import { execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const appDir = join(root, 'apps', 'desktop')
const electron = join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe')
const sourceProject = 'D:/工作/测试'
const work = join(root, '_tmp', 'selflearn-e2e')
const projectPath = join(work, 'proj')
const userData = join(work, 'userdata')
const mockVideo = join(work, 'mock-video.mp4')
const debugPort = 9421
const evidenceFile = join(root, '_tmp', 'selflearn-e2e.json')
const shots = {
  promptOn: join(root, '_tmp', 'selflearn-prompt-on.png'),
  review: join(root, '_tmp', 'selflearn-review.png'),
  applied: join(root, '_tmp', 'selflearn-applied.png'),
  promptOff: join(root, '_tmp', 'selflearn-prompt-off.png')
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const vlmRequests = []
const rhRequests = []

const REVIEW_JSON = {
  summary: '参考图职责写错：场景图被当成了人物 A，画面多出一个穿制服的人',
  suggestions: [
    {
      type: 'prompt',
      title: '重写参考图职责',
      problem: '@图片1 是场景图，却被当成人物 A；手电因此像枪',
      fix: '场景图只提供环境底图，人物只来自 @图片2，逐张写清职责',
      revisedPrompt:
        '【自学习修订版】\n- 参考图清单：@图片1 = 场景「便利店门口」；@图片2 = 人物「赵建飞」\n- 参考图职责：@图片1 为环境底图，不得当作人物；@图片2 为人物赵建飞，同一角色只出现一次；画面中不得新增参考图之外的人。\n\n（其余镜头与台词保持原样）'
    },
    {
      type: 'rule',
      title: '参考图职责必须逐张写死',
      problem: '职责含糊时模型会把场景当人物',
      fix: '每次写提示词必须逐张写清参考图职责，场景图只提供环境'
    },
    {
      type: 'reference',
      title: '补一张 45° 人物视图',
      problem: '人物只有正面图，侧脸容易跑偏',
      fix: '到资产页给主角补 45° 与侧面图'
    },
    {
      type: 'params',
      title: '5s 对两个动作偏短',
      problem: '当前请求时长装不下起身+回头两个动作',
      fix: '建议下一版调到 8s，但不自动改段参数'
    }
  ]
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

const server = createServer(async (req, res) => {
  const pathname = (req.url ?? '').split('?')[0]
  const body = await readBody(req)
  if (pathname === '/mock-video.mp4') {
    res.writeHead(200, { 'content-type': 'video/mp4' })
    res.end(readFileSync(mockVideo))
    return
  }
  if (pathname.endsWith('/chat/completions')) {
    let payload = {}
    try {
      payload = JSON.parse(body.toString('utf8'))
    } catch {
      payload = {}
    }
    const content = Array.isArray(payload.messages?.[0]?.content) ? payload.messages[0].content : []
    vlmRequests.push({
      images: content.filter((part) => part.type === 'image_url').length,
      textHead: String(content.find((part) => part.type === 'text')?.text ?? '').slice(0, 80)
    })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify(REVIEW_JSON) } }],
        opencode: { list_cost: 0.001 },
        usage: { prompt_tokens: 120, completion_tokens: 60 }
      })
    )
    return
  }

  // RunningHub mock：上传 / 提交 / 轮询 / 产物，全部本地免费
  rhRequests.push({ path: pathname, method: req.method })
  let data
  if (pathname === '/openapi/v2/media/upload/binary') data = { fileName: 'mock-upload.png' }
  else if (pathname.startsWith('/openapi/v2/run/workflow/')) data = { taskId: 'mock-rh-task-1' }
  else if (pathname === '/task/openapi/status') data = 'SUCCESS'
  else if (pathname === '/task/openapi/outputs') {
    data = [
      {
        fileUrl: `http://127.0.0.1:${server.address().port}/mock-video.mp4`,
        fileType: 'mp4',
        consumeCoins: '0'
      }
    ]
  } else if (pathname === '/task/openapi/cancel') data = null
  else {
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{}')
    return
  }
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ code: 0, data }))
})

async function waitForTarget(port) {
  const deadline = Date.now() + 40000
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      const page = list.find((target) => target.type === 'page' && target.webSocketDebuggerUrl)
      if (page) return page.webSocketDebuggerUrl
    } catch {
      // 应用还在启动
    }
    await sleep(300)
  }
  throw new Error('等待 Electron 调试端口超时')
}

function prepareProject() {
  rmSync(work, { recursive: true, force: true })
  mkdirSync(work, { recursive: true })
  cpSync(sourceProject, projectPath, { recursive: true })
  execFileSync(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=navy:s=320x180:d=5', '-pix_fmt', 'yuv420p', mockVideo],
    { stdio: 'ignore' }
  )
  const db = new DatabaseSync(join(projectPath, '.director', 'app.db'))
  db.prepare('UPDATE project SET path = ?').run(projectPath)
  const seg = db.prepare('SELECT id, no, episode_id FROM segment ORDER BY no LIMIT 1').get()
  const promptRow = db
    .prepare('SELECT rev, text FROM prompt_rev WHERE segment_id = ? ORDER BY rev DESC LIMIT 1')
    .get(seg.id)
  const profile = db.prepare('SELECT id, name FROM workflow_profile LIMIT 1').get()
  db.prepare('DELETE FROM generation WHERE segment_id = ?').run(seg.id)
  const upsert = db.prepare(
    'INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  )
  upsert.run('selfLearn.enabled', '1')
  upsert.run('selfLearn.lessons', '[]')
  db.close()

  mkdirSync(userData, { recursive: true })
  writeFileSync(
    join(userData, 'recent-projects.json'),
    JSON.stringify([
      { id: 'copy', name: '自学习验收副本', path: projectPath, lastOpenedAt: new Date().toISOString(), missing: false }
    ])
  )
  return {
    segmentId: seg.id,
    segmentNo: seg.no,
    episodeId: seg.episode_id,
    promptRev: promptRow.rev,
    promptText: promptRow.text,
    profileId: profile.id
  }
}

function readProjectState() {
  const db = new DatabaseSync(join(projectPath, '.director', 'app.db'))
  const seg = db.prepare('SELECT id FROM segment ORDER BY no LIMIT 1').get()
  const revs = db.prepare('SELECT rev, text FROM prompt_rev WHERE segment_id = ? ORDER BY rev').all(seg.id)
  const setting = db.prepare("SELECT value FROM setting WHERE key = 'selfLearn.lessons'").get()
  const gens = db
    .prepare('SELECT version, state, file FROM generation WHERE segment_id = ? ORDER BY version')
    .all(seg.id)
  db.close()
  return {
    revs: revs.map((row) => ({ rev: row.rev, length: row.text.length, revised: row.text.includes('自学习修订版') })),
    lessons: setting ? JSON.parse(setting.value) : [],
    generations: gens
  }
}

async function main() {
  const seeded = prepareProject()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const mockBase = `http://127.0.0.1:${server.address().port}`
  const vlmBase = `${mockBase}/v1`

  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  const child = spawn(
    electron,
    [appDir, '--no-sandbox', `--user-data-dir=${userData}`, `--remote-debugging-port=${debugPort}`],
    { env, stdio: ['ignore', 'pipe', 'pipe'] }
  )
  const logs = []
  child.stdout.on('data', (chunk) => logs.push(String(chunk)))
  child.stderr.on('data', (chunk) => logs.push(String(chunk)))

  const result = { seeded, steps: {}, checks: {} }
  let ws = null
  try {
    const pageUrl = await waitForTarget(debugPort)
    ws = new WebSocket(pageUrl)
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
    await sleep(1200)
    const evaluate = async (expression) => {
      const value = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (value.exceptionDetails) {
        throw new Error(`页面执行失败：${value.exceptionDetails.exception?.description ?? value.exceptionDetails.text}`)
      }
      return value.result?.value
    }
    const invoke = (expr) => evaluate(`(async () => { ${expr} })()`)
    async function waitFor(expr, predicate, label, timeoutMs = 45000) {
      const deadline = Date.now() + timeoutMs
      let last
      while (Date.now() < deadline) {
        last = await evaluate(expr)
        if (predicate(last)) return last
        await sleep(250)
      }
      throw new Error(`等待超时：${label}（最后值：${JSON.stringify(last)?.slice(0, 500)}）`)
    }
    async function screenshot(file) {
      const shot = await send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(file, Buffer.from(shot.data, 'base64'))
    }

    await invoke(`
      const cfg = await window.dc.settings.setLlm({
        provider: 'openai',
        baseUrl: ${JSON.stringify(vlmBase)},
        model: 'mock-selflearn-vlm',
        videoProvider: 'runninghub',
        videoBaseUrl: ${JSON.stringify(mockBase)},
        videoKeyProvider: 'runninghub'
      });
      if (!cfg.ok) throw new Error('setLlm: ' + JSON.stringify(cfg.error));
      const key = await window.dc.settings.setKey({ provider: 'openai', key: 'mock-key-12345' });
      if (!key.ok) throw new Error('setKey openai: ' + JSON.stringify(key.error));
      const rh = await window.dc.settings.setKey({ provider: 'runninghub', key: 'mock-rh-key' });
      if (!rh.ok) throw new Error('setKey runninghub: ' + JSON.stringify(rh.error));
      return true;
    `)

    // 打开副本项目
    await evaluate(`location.hash = '#/project'`)
    await sleep(700)
    await evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find((node) => node.textContent?.trim() === '打开');
      if (!button) throw new Error('找不到最近项目的打开按钮');
      button.click();
      return true;
    })()`)
    await waitFor(`location.hash`, (hash) => hash === '#/script', '打开副本进入剧本页')

    // 1) 提示词页：开关为开 + 范围锁指定段
    await evaluate(`location.hash = '#/prompt'`)
    const promptUi = await waitFor(
      `(() => {
        const sw = document.querySelector('input[aria-label="自学习优化开关"]');
        const scope = document.querySelector('select[aria-label="生成范围"]');
        if (!sw || !scope) return null;
        return {
          checked: sw.checked,
          scopeValue: scope.value,
          scopeDisabled: scope.disabled,
          lockedOptions: [...scope.options].map((o) => ({ value: o.value, disabled: o.disabled })),
          note: document.querySelector('.vis-toolbar')?.textContent ?? ''
        };
      })()`,
      (value) => value && value.checked === true,
      '提示词页自学习开关'
    )
    result.steps.promptUi = promptUi
    result.checks.promptScopeLocked = promptUi.scopeValue === 'segment' && promptUi.scopeDisabled === true
    await screenshot(shots.promptOn)

    // 2) 生成页：批量入口禁用 + 真实入队（RunningHub 指向本地 mock）
    await evaluate(`location.hash = '#/generate'`)
    await waitFor(`document.querySelectorAll('.wall .card').length`, (n) => n > 0, '生成页段卡')
    const batchUi = await evaluate(`(() => {
      const buttons = [...document.querySelectorAll('button')];
      const batch = buttons.find((b) => b.textContent?.trim() === '建批次生成');
      const banner = document.querySelector('.selflearn-banner')?.textContent ?? '';
      return { batchDisabled: batch ? batch.disabled : null, batchTitle: batch ? batch.title : '', banner };
    })()`)
    result.steps.batchUi = batchUi
    result.checks.batchEntryDisabled = batchUi.batchDisabled === true

    const enqueued = await invoke(`
      const prompts = await window.dc.prompt.list({ projectPath: ${JSON.stringify(projectPath)}, episodeId: ${JSON.stringify(seeded.episodeId)} });
      if (!prompts.ok) throw new Error('prompt.list: ' + JSON.stringify(prompts.error));
      const prompt = prompts.data.find((item) => item.no === ${seeded.segmentNo});
      if (!prompt || !prompt.text) throw new Error('第 1 段没有提示词');
      const start = await window.dc.generation.start({
        projectPath: ${JSON.stringify(projectPath)},
        episodeId: ${JSON.stringify(seeded.episodeId)},
        segmentNo: ${seeded.segmentNo},
        prompt: prompt.text,
        profileId: ${JSON.stringify(seeded.profileId)}
      });
      if (!start.ok) throw new Error('generation.start: ' + JSON.stringify(start.error));
      return { id: start.data.id, version: start.data.version };
    `)
    result.steps.enqueued = enqueued

    await evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find((node) => node.textContent?.trim() === '运行队列');
      if (!button) throw new Error('找不到运行队列按钮');
      button.click();
      return true;
    })()`)

    // 3) 生成落盘后自动打开复盘：5 帧 + 总结 + 建议
    const review = await waitFor(
      `(() => {
        const cards = [...document.querySelectorAll('.selflearn-card')];
        if (cards.length === 0) return null;
        const drawer = document.querySelector('.drawer.open');
        return {
          title: drawer?.querySelector('.drawer-head strong')?.textContent ?? '',
          frames: document.querySelectorAll('.selflearn-frames img').length,
          summary: document.querySelector('.selflearn-summary')?.textContent ?? '',
          types: cards.map((card) => card.querySelector('.tag')?.textContent?.trim() ?? ''),
          titles: cards.map((card) => card.querySelector('.selflearn-card-head strong')?.textContent ?? '')
        };
      })()`,
      (value) => value && value.frames === 5,
      '自动复盘抽屉与 5 帧'
    )
    result.steps.review = review
    result.checks.autoReviewOpened = review.title.includes('自学习复盘')
    result.checks.framesExtracted = review.frames === 5
    result.checks.suggestionsRendered = review.types.join(',') === '提示词,经验,参考图,参数'
    await sleep(500)
    await screenshot(shots.review)

    // 4) 勾选 1 条 prompt + 1 条 rule 并应用
    const selected = await evaluate(`(() => {
      let picked = 0;
      for (const card of document.querySelectorAll('.selflearn-card')) {
        const type = card.querySelector('.tag')?.textContent?.trim();
        if (type === '提示词' || type === '经验') {
          const input = card.querySelector('input[type="checkbox"]');
          if (input && !input.checked) { input.click(); picked++; }
        }
      }
      const button = [...document.querySelectorAll('button')].find((node) => node.textContent?.includes('应用选中'));
      return { picked, buttonText: button?.textContent ?? '' };
    })()`)
    result.steps.selection = selected
    await evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find((node) => node.textContent?.includes('应用选中'));
      if (!button) throw new Error('找不到应用选中按钮');
      button.click();
      return true;
    })()`)
    await waitFor(
      `document.querySelectorAll('.selflearn-card').length`,
      (n) => n === 0,
      '应用后关闭复盘抽屉'
    )
    await sleep(1000)

    const afterApply = await invoke(`
      const state = await window.dc.selfLearn.getState({ projectPath: ${JSON.stringify(projectPath)} });
      const prompts = await window.dc.prompt.list({ projectPath: ${JSON.stringify(projectPath)} });
      if (!state.ok) throw new Error('getState: ' + JSON.stringify(state.error));
      if (!prompts.ok) throw new Error('prompt.list: ' + JSON.stringify(prompts.error));
      return { state: state.data, prompt: prompts.data.find((item) => item.no === ${seeded.segmentNo}) };
    `)
    result.steps.afterApply = afterApply
    const disk = readProjectState()
    result.steps.disk = disk
    result.checks.generationDone = disk.generations.some((g) => g.state === 'done' && g.file)
    result.checks.videoFileExists = disk.generations.some((g) => g.file && existsSync(join(projectPath, g.file)))
    result.checks.promptNewRev = afterApply.prompt.rev === seeded.promptRev + 1
    result.checks.promptRevisedText = String(afterApply.prompt.text).includes('自学习修订版')
    result.checks.lessonSaved = afterApply.state.lessons.some((lesson) => lesson.includes('必须逐张写清参考图职责'))
    result.checks.referenceNotApplied = !existsSync(join(projectPath, '质检', '自学习', '段01', '人工提示.json'))
    result.checks.reportExists = existsSync(join(projectPath, '质检', '自学习', '段01', '复盘.json'))
    result.checks.applyRecordExists = existsSync(join(projectPath, '质检', '自学习', '段01', '应用记录.json'))
    const record = JSON.parse(readFileSync(join(projectPath, '质检', '自学习', '段01', '应用记录.json'), 'utf-8'))
    result.checks.onlyTwoApplied = record[0]?.applied?.length === 2
    result.steps.vlmRequests = vlmRequests
    result.steps.rhRequests = rhRequests
    result.checks.vlmSawFiveImages = vlmRequests[0]?.images === 5
    result.checks.runningHubMocked = rhRequests.some((r) => r.path.includes('/openapi/v2/run/workflow/'))
    await screenshot(shots.applied)

    // 5) 退出模式：经验保留、再生成一段不再自动复盘
    await evaluate(`location.hash = '#/prompt'`)
    await waitFor(
      `(() => {
        const sw = document.querySelector('input[aria-label="自学习优化开关"]');
        return sw ? sw.checked : null;
      })()`,
      (checked) => checked === true,
      '提示词页开关初始为开'
    )
    await evaluate(`(() => {
      const sw = document.querySelector('input[aria-label="自学习优化开关"]');
      if (!sw) throw new Error('找不到开关');
      sw.click();
      return true;
    })()`)
    const offState = await waitFor(
      `(async () => {
        const r = await window.dc.selfLearn.getState({ projectPath: ${JSON.stringify(projectPath)} });
        return r.ok ? r.data : null;
      })()`,
      (value) => value && value.enabled === false,
      '关闭自学习'
    )
    result.steps.offState = offState
    result.checks.lessonsKeptAfterOff = offState.lessons.length >= 1
    await screenshot(shots.promptOff)

    await evaluate(`location.hash = '#/generate'`)
    await waitFor(`document.querySelectorAll('.wall .card').length`, (n) => n > 0, '回到生成页')
    await sleep(900)
    const bannerAfterOff = await evaluate(`document.querySelector('.selflearn-banner') ? true : false`)
    const second = await invoke(`
      const prompts = await window.dc.prompt.list({ projectPath: ${JSON.stringify(projectPath)}, episodeId: ${JSON.stringify(seeded.episodeId)} });
      const prompt = prompts.ok ? prompts.data.find((item) => item.no === ${seeded.segmentNo}) : null;
      if (!prompt || !prompt.text) throw new Error('第 1 段没有提示词');
      const start = await window.dc.generation.start({
        projectPath: ${JSON.stringify(projectPath)},
        episodeId: ${JSON.stringify(seeded.episodeId)},
        segmentNo: ${seeded.segmentNo},
        prompt: prompt.text,
        profileId: ${JSON.stringify(seeded.profileId)}
      });
      if (!start.ok) throw new Error('second generation.start: ' + JSON.stringify(start.error));
      return { version: start.data.version };
    `)
    result.steps.secondEnqueue = second
    await evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find((node) => node.textContent?.trim() === '运行队列');
      if (!button) throw new Error('找不到运行队列按钮');
      button.click();
      return true;
    })()`)
    await waitFor(
      `(async () => {
        const r = await window.dc.generation.list({ projectPath: ${JSON.stringify(projectPath)} });
        if (!r.ok) return 0;
        return r.data.filter((task) => task.state === 'done').length;
      })()`,
      (n) => n >= 2,
      '退出模式后第二段生成完成'
    )
    await sleep(1800)
    const afterOffRun = await evaluate(`({
      reviewCards: document.querySelectorAll('.selflearn-card').length,
      reviewSummary: document.querySelector('.selflearn-summary')?.textContent ?? '',
      banner: document.querySelector('.selflearn-banner') ? true : false
    })`)
    result.steps.afterOffRun = afterOffRun
    result.checks.noBannerAfterOff = bannerAfterOff === false
    result.checks.noAutoReviewAfterOff = afterOffRun.reviewCards === 0 && afterOffRun.reviewSummary === ''

    result.ok = Object.values(result.checks).every(Boolean)
    writeFileSync(evidenceFile, JSON.stringify(result, null, 2))
    console.log(JSON.stringify({ ok: result.ok, checks: result.checks, steps: result.steps }, null, 2))
    if (!result.ok) throw new Error('自学习真机验收存在失败项，见 ' + evidenceFile)
  } catch (e) {
    result.error = e instanceof Error ? e.message : String(e)
    result.logs = logs.join('').slice(-6000)
    writeFileSync(evidenceFile, JSON.stringify(result, null, 2))
    console.error(result.error)
    console.error(result.logs)
    process.exitCode = 1
  } finally {
    try {
      ws?.close()
    } catch {
      // ignore
    }
    child.kill()
    server.close()
  }
}

await main()
