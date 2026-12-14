/**
 * 真机验收（mock LLM + mock 生图，不花钱）：
 * 剧本 → 分镜（LLM 一次性评估：段1 武戏 / 段2 文戏）→ 渲染提示词（档位/武戏规则注入）
 * → 生成页单段重跑 → 重跑反馈对话框 → AI 改提示词（只展示改动句）→ 确认 → 新版本
 * → 直接重抽（不改提示词）→ 校验 rerun_feedback 落库。
 *
 * 用法：node scripts/verify-rerun-feedback.mjs
 * 证据：_tmp/rerun-feedback-e2e.json + _tmp/rerun-feedback-dialog.png + _tmp/rerun-feedback-diff.png
 */
import { spawn } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const appDir = join(root, 'apps', 'desktop')
const electron = join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe')
const evidenceFile = join(root, '_tmp', 'rerun-feedback-e2e.json')
const dialogPng = join(root, '_tmp', 'rerun-feedback-dialog.png')
const diffPng = join(root, '_tmp', 'rerun-feedback-diff.png')
const promptPagePng = join(root, '_tmp', 'rerun-feedback-prompt-page.png')

const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const EXTRACTION = {
  docType: 'prose',
  setting: { era: '1990年代', country: '中国', region: '北方小城', note: '市井现实' },
  characters: [
    { name: '李雷', aliases: [], appearance: '中国人，东亚面孔，40岁男性，方脸，短寸头，深灰夹克' },
    { name: '韩梅梅', aliases: [], appearance: '中国人，东亚面孔，35岁女性，鹅蛋脸，马尾，红毛衣' }
  ],
  scenes: [
    { name: '客厅', prompt: '1990年代中国北方小城客厅，白天，窗光，木沙发', timeOfDay: ['day'] },
    { name: '巷口', prompt: '1990年代中国北方小城巷口，白天，阴天，水泥墙', timeOfDay: ['day'] }
  ],
  props: [],
  dialogue: [{ id: 'd1', sceneIndex: 2, speaker: '韩梅梅', text: '别打了。', kind: 'dialogue' }],
  suggestions: []
}

const STORYBOARD = {
  shots: [
    {
      sceneIndex: 1,
      size: '中景',
      camera: '手持跟拍',
      visual: '李雷冲上去近身扭打，一拳砸在韩梅梅肩上',
      durSec: 10
    },
    {
      sceneIndex: 2,
      size: '近景',
      camera: '固定',
      visual: '巷口两人停下，韩梅梅抬手挡住',
      line: '别打了。',
      speaker: '韩梅梅',
      kind: 'dialogue',
      durSec: 10
    }
  ],
  notes: []
}

const calls = { llm: [], genre: 0, rerunEdit: 0, mockErrors: [] }

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function editPrompt(original) {
  const before = '- 只写必要动作，一个动作交代清楚就收；不铺陈微表情与表演细节。'
  const after = '- 只写必要动作：抬手护住头，重心后坐，拳到接触点就收住。'
  if (original.includes(before)) return original.replace(before, after)
  // 档位不是简约时，在表演档位段后补一句，保持其余正文原样
  return original.replace('【表演档位】', '【表演档位】\n- 补一句：抬手护住头，拳到接触点就收住。\n')
}

const server = createServer(async (req, res) => {
  const body = await readBody(req)
  const url = req.url ?? ''
  if (url.endsWith('/chat/completions')) {
    const payload = JSON.parse(body.toString('utf8'))
    const system = payload.messages?.find((message) => message.role === 'system')?.content ?? ''
    const user = payload.messages?.find((message) => message.role === 'user')?.content ?? ''
    calls.llm.push({ system: system.slice(0, 30) })
    let content = '{}'
    if (system.includes('短剧剧本结构化助手')) {
      content = JSON.stringify(EXTRACTION)
    } else if (system.includes('短剧分镜师')) {
      content = JSON.stringify(STORYBOARD)
    } else if (system.includes('短剧视频提示词编辑')) {
      calls.rerunEdit++
      const original = user.slice(user.indexOf('原文：') + 3).replace(/^\n/, '')
      content = editPrompt(original)
    } else if (system.includes('剧情类型标注员')) {
      calls.genre++
      const start = user.indexOf('[')
      const end = user.lastIndexOf(']')
      const jsonText = start >= 0 && end > start ? user.slice(start, end + 1) : '[]'
      let segments = []
      try {
        segments = JSON.parse(jsonText)
      } catch {
        calls.mockErrors.push(`genre parse failed: ${user.slice(0, 500)}`)
      }
      content = JSON.stringify({
        genres: segments.map((segment) => ({
          no: segment.no,
          genre: segment.no === 1 ? 'action' : 'drama'
        }))
      })
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }))
    return
  }
  if (url.endsWith('/images/generations') || url.endsWith('/images/edits')) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: PNG_B64 }] }))
    return
  }
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end('{}')
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function main() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const baseUrl = `http://127.0.0.1:${port}/v1`

  const workRoot = mkdtempSync(join(tmpdir(), 'dc-rerun-'))
  const projectPath = join(workRoot, 'proj')
  const userData = join(workRoot, 'userdata')
  const scriptPath = join(workRoot, '剧本.txt')
  mkdirSync(userData, { recursive: true })
  writeFileSync(
    scriptPath,
    ['第1场 客厅 日', '李雷冲上去扭打。', '第2场 巷口 日', '韩梅梅：别打了。'].join('\n'),
    'utf8'
  )

  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  const child = spawn(electron, [appDir, '--no-sandbox', `--user-data-dir=${userData}`, '--remote-debugging-port=9346'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const logs = []
  child.stdout.on('data', (chunk) => logs.push(String(chunk)))
  child.stderr.on('data', (chunk) => logs.push(String(chunk)))

  const pageUrl = await waitForTarget(9346)
  const ws = new WebSocket(pageUrl)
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

  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text
      throw new Error(`页面执行失败：${detail}`)
    }
    return result.result?.value
  }

  const invoke = (expr) => evaluate(`(async () => { ${expr} })()`)

  async function waitForValue(expr, predicate, label, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs
    let last
    while (Date.now() < deadline) {
      last = await evaluate(expr)
      if (predicate(last)) return last
      await sleep(300)
    }
    throw new Error(`等待超时：${label}（最后值：${JSON.stringify(last)?.slice(0, 400)}）`)
  }

  async function screenshot(file) {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, Buffer.from(shot.data, 'base64'))
  }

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

  const created = await evaluate(`(async () => {
    location.hash = '#/project';
    await new Promise((resolve) => setTimeout(resolve, 500));
    const inputs = [...document.querySelectorAll('input')];
    const nameInput = inputs.find((input) => input.placeholder === '项目名');
    const pathInput = inputs.find((input) => input.placeholder === '项目目录（绝对路径）');
    if (!nameInput || !pathInput) throw new Error('找不到项目表单');
    const setValue = (input, value) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    setValue(nameInput, '重跑反馈验收');
    setValue(pathInput, ${JSON.stringify(projectPath)});
    await new Promise((resolve) => setTimeout(resolve, 100));
    const button = [...document.querySelectorAll('button')].find((node) => node.textContent?.trim() === '新建项目');
    if (!button) throw new Error('找不到新建项目按钮');
    button.click();
    for (let i = 0; i < 40; i++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (location.hash === '#/script') break;
    }
    return location.hash;
  })()`)

  const pipeline = await invoke(`
    const projectPath = ${JSON.stringify(projectPath)};
    const imported = await window.dc.script.importPath({ projectPath, sourcePath: ${JSON.stringify(scriptPath)} });
    if (!imported.ok) throw new Error('script.importPath: ' + JSON.stringify(imported.error));
    const extracted = await window.dc.script.extract({ projectPath });
    if (!extracted.ok) throw new Error('script.extract: ' + JSON.stringify(extracted.error));
    const board = await window.dc.storyboard.generate({ projectPath, mode: 'all' });
    if (!board.ok) throw new Error('storyboard.generate: ' + JSON.stringify(board.error));
    const view = await window.dc.storyboard.get({ projectPath });
    if (!view.ok) throw new Error('storyboard.get: ' + JSON.stringify(view.error));
    const rendered = await window.dc.prompt.render({ projectPath, styleId: 'minimax-h3' });
    if (!rendered.ok) throw new Error('prompt.render: ' + JSON.stringify(rendered.error));
    const prompts = await window.dc.prompt.list({ projectPath });
    if (!prompts.ok) throw new Error('prompt.list: ' + JSON.stringify(prompts.error));
    const first = await window.dc.generation.start({
      projectPath,
      segmentNo: 1,
      prompt: prompts.data[0].text
    });
    if (!first.ok) throw new Error('generation.start: ' + JSON.stringify(first.error));
    return {
      genres: view.data.segments.map((segment) => ({ no: segment.no, genre: segment.genre })),
      prompts: prompts.data.map((item) => ({
        no: item.no,
        rev: item.rev,
        text: item.text,
        genre: item.genre,
        effectiveLevel: item.effectiveLevel,
        projectLevel: item.projectLevel
      })),
      notes: board.data.notes
    };
  `)

  // 提示词页：档位与文戏/武戏控件可见
  await evaluate(`location.hash = '#/prompt'`)
  await sleep(1200)
  const promptUi = await evaluate(`(() => {
    const text = document.body.innerText;
    return {
      hasProjectLevel: text.includes('项目默认档位'),
      hasGenreChips: text.includes('文戏') && text.includes('武戏'),
      hasRerender: text.includes('重渲染本段')
    };
  })()`)
  await screenshot(promptPagePng)

  // 生成页：已经有任务，点卡片「重跑」→ 弹反馈对话框
  await evaluate(`location.hash = '#/generate'`)
  await sleep(1200)
  await waitForValue(
    `(() => {
      const cards = [...document.querySelectorAll('.card')];
      const card = cards.find((node) => node.textContent?.includes('段 01'));
      if (!card) return { found: false };
      const button = [...card.querySelectorAll('button')].find((node) => node.textContent?.trim() === '重跑');
      if (!button) return { found: true, hasButton: false };
      button.click();
      return { found: true, hasButton: true };
    })()`,
    (value) => value && value.hasButton === true,
    '生成页重跑按钮'
  )

  await waitForValue(
    `(() => {
      const modal = document.querySelector('.modal');
      if (!modal) return null;
      return { text: modal.innerText };
    })()`,
    (value) => value && value.text.includes('重跑反馈'),
    '重跑反馈对话框',
    10000
  )
  const dialogText = await evaluate(`document.querySelector('.modal')?.innerText ?? ''`)
  await screenshot(dialogPng)

  // 选「动作太小」+ 写希望改成 → AI 改提示词
  await evaluate(`(() => {
    const modal = document.querySelector('.modal');
    if (!modal) throw new Error('对话框不见了');
    const chip = [...modal.querySelectorAll('button')].find((node) => node.textContent?.trim() === '动作太小');
    if (!chip) throw new Error('找不到动作太小 chip');
    chip.click();
    const textarea = modal.querySelector('textarea');
    if (!textarea) throw new Error('找不到希望改成输入框');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(textarea, '动作再实一点，别只摆姿势');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`)
  await sleep(400)
  await evaluate(`(() => {
    const modal = document.querySelector('.modal');
    const ai = [...modal.querySelectorAll('button')].find((node) => node.textContent?.includes('AI 改提示词后重跑'));
    if (!ai) throw new Error('找不到 AI 改写按钮');
    ai.click();
    return true;
  })()`)

  const preview = await waitForValue(
    `(() => {
      const modal = document.querySelector('.modal');
      if (!modal) return { text: '' };
      const diff = modal.querySelector('.vis-diff');
      return { hasDiff: Boolean(diff), text: diff?.innerText ?? '', body: modal.innerText };
    })()`,
    (value) => value && value.hasDiff === true,
    'AI 改动 diff',
    20000
  )
  await screenshot(diffPng)

  await evaluate(`(async () => {
    const modal = document.querySelector('.modal');
    if (!modal) throw new Error('对话框不见了');
    const confirm = [...modal.querySelectorAll('button')].find((node) => node.textContent?.includes('确认并重跑'));
    if (!confirm) throw new Error('找不到确认并重跑');
    confirm.click();
    return true;
  })()`)

  // 等模态关闭 + 新版本入队
  await waitForValue(
    `(async () => {
      const projectPath = ${JSON.stringify(projectPath)};
      const gen = await window.dc.generation.list({ projectPath });
      const prompts = await window.dc.prompt.list({ projectPath });
      return {
        modal: Boolean(document.querySelector('.modal')),
        tasks: gen.ok ? gen.data.length : -1,
        rev: prompts.ok ? prompts.data[0]?.rev : -1
      };
    })()`,
    (value) => value && value.modal === false && value.tasks >= 2 && value.rev >= 2,
    'AI 确认后新版本',
    25000
  )

  const afterAi = await invoke(`
    const projectPath = ${JSON.stringify(projectPath)};
    const gen = await window.dc.generation.list({ projectPath });
    const prompts = await window.dc.prompt.list({ projectPath });
    if (!gen.ok) throw new Error('generation.list: ' + JSON.stringify(gen.error));
    if (!prompts.ok) throw new Error('prompt.list: ' + JSON.stringify(prompts.error));
    return {
      tasks: gen.data.map((task) => ({ id: task.id, segmentNo: task.segmentNo, version: task.version, prompt: task.request?.prompt ?? null })),
      prompt: prompts.data[0]
    };
  `)

  // 直接重抽：提示词不变
  await sleep(800)
  await evaluate(`(() => {
    const cards = [...document.querySelectorAll('.card')];
    const card = cards.find((node) => node.textContent?.includes('段 01'));
    if (!card) throw new Error('找不到段 01 卡片');
    const button = [...card.querySelectorAll('button')].find((node) => node.textContent?.trim() === '重跑');
    if (!button) throw new Error('找不到重跑按钮');
    button.click();
    return true;
  })()`)
  await waitForValue(
    `(() => {
      const modal = document.querySelector('.modal');
      return modal ? modal.innerText : '';
    })()`,
    (value) => typeof value === 'string' && value.includes('重跑反馈'),
    '第二次重跑对话框',
    10000
  )
  await evaluate(`(() => {
    const modal = document.querySelector('.modal');
    const chip = [...modal.querySelectorAll('button')].find((node) => node.textContent?.trim() === '情绪不对');
    if (!chip) throw new Error('找不到情绪不对 chip');
    chip.click();
    return true;
  })()`)
  await sleep(400)
  await evaluate(`(() => {
    const modal = document.querySelector('.modal');
    const direct = [...modal.querySelectorAll('button')].find((node) => node.textContent?.includes('不改提示词'));
    if (!direct) throw new Error('找不到直接重抽按钮');
    direct.click();
    return true;
  })()`)

  await waitForValue(
    `(async () => {
      const projectPath = ${JSON.stringify(projectPath)};
      const gen = await window.dc.generation.list({ projectPath });
      return {
        modal: Boolean(document.querySelector('.modal')),
        tasks: gen.ok ? gen.data.length : -1
      };
    })()`,
    (value) => value && value.modal === false && value.tasks >= 3,
    '直接重抽后新任务',
    20000
  )

  const afterDirect = await invoke(`
    const projectPath = ${JSON.stringify(projectPath)};
    const gen = await window.dc.generation.list({ projectPath });
    const prompts = await window.dc.prompt.list({ projectPath });
    if (!gen.ok) throw new Error('generation.list: ' + JSON.stringify(gen.error));
    if (!prompts.ok) throw new Error('prompt.list: ' + JSON.stringify(prompts.error));
    return {
      tasks: gen.data.map((task) => ({ segmentNo: task.segmentNo, version: task.version, prompt: task.request?.prompt ?? null })),
      prompt: prompts.data[0]
    };
  `)

  ws.close()
  child.kill()
  await new Promise((resolve) => {
    if (child.exitCode !== null) return resolve()
    child.once('exit', resolve)
    setTimeout(() => resolve(), 5000)
  })
  server.close()

  const db = new DatabaseSync(join(projectPath, '.director', 'app.db'))
  const feedback = db
    .prepare('SELECT * FROM rerun_feedback ORDER BY created_at')
    .all()
    .map((row) => ({ ...row }))
  const generationRows = db
    .prepare("SELECT g.version, g.request FROM generation g JOIN segment s ON s.id = g.segment_id WHERE s.no = 1 ORDER BY g.version")
    .all()
    .map((row) => ({ version: Number(row.version), prompt: JSON.parse(String(row.request)).prompt }))
  db.close()

  const firstPrompt = pipeline.prompts[0]
  const secondPrompt = pipeline.prompts[1]
  const aiFeedback = feedback.find((row) => Number(row.segment_no) === 1 && Number(row.accepted) === 1)
  const directFeedback = feedback.find((row) => Number(row.segment_no) === 1 && Number(row.accepted) === 0)
  const aiTask = afterAi.tasks.find((task) => task.version === 2)
  const directTask = afterDirect.tasks.find((task) => task.version === 3)

  const checks = {
    twoSegments: pipeline.genres.length === 2,
    genreEvaluated: pipeline.genres[0]?.genre === 'action' && pipeline.genres[1]?.genre === 'drama',
    genreNotesReturned: Array.isArray(pipeline.notes) && pipeline.notes.some((note) => note.includes('剧情类型已评估')),
    defaultLevel: firstPrompt?.effectiveLevel === 'simple' && firstPrompt?.projectLevel === 'simple',
    actionPromptHasFightRules: ['蓄力', '发力', '接触点', '反馈'].every((word) => firstPrompt?.text.includes(word)),
    dramaPromptClean: ['蓄力', '接触点', '声音滞后'].every((word) => !secondPrompt?.text.includes(word)),
    promptUiControls: promptUi.hasProjectLevel && promptUi.hasGenreChips && promptUi.hasRerender,
    dialogHeader: dialogText.includes('段 01') && dialogText.includes('镜头 1') && dialogText.includes('第 0.0 秒'),
    dialogIssueChips: ['脸崩', '动作太小', '情绪不对', '口型不齐', '画面脏', '其他'].every((word) => dialogText.includes(word)),
    aiCalledOnce: calls.rerunEdit === 1,
    diffOnlyChanged: preview.hasDiff && !preview.text.includes('> 来源：') && !preview.text.includes('## 素材定义'),
    diffShowsChangedSentence: preview.text.includes('抬手护住头'),
    aiTaskCreated: Boolean(aiTask && aiTask.version === 2),
    aiTaskUsesModifiedPrompt: Boolean(aiTask?.prompt && aiTask.prompt.includes('抬手护住头')),
    promptRevBumped: afterAi.prompt?.rev >= 2,
    directKeepsPrompt: afterDirect.prompt?.rev === afterAi.prompt?.rev && afterDirect.prompt?.text === afterAi.prompt?.text,
    directTaskCreated: Boolean(directTask && directTask.version === 3),
    directTaskReusesPrompt: directTask?.prompt === afterAi.prompt?.text,
    feedbackPersisted: Boolean(aiFeedback && directFeedback),
    feedbackAcceptedFlag: Number(aiFeedback?.accepted) === 1 && Number(directFeedback?.accepted) === 0,
    feedbackColumns:
      Boolean(aiFeedback) &&
      Number(aiFeedback.segment_no) === 1 &&
      Number(aiFeedback.shot_no) === 1 &&
      aiFeedback.at_sec !== null &&
      aiFeedback.genre === 'action' &&
      aiFeedback.prompt_level === 'simple' &&
      aiFeedback.issue.includes('动作太小') &&
      aiFeedback.desired.includes('动作再实一点') &&
      String(aiFeedback.prompt_before).includes('素材定义') &&
      String(aiFeedback.prompt_after).includes('抬手护住头') &&
      JSON.parse(String(aiFeedback.diff)).every((line) => line.type !== 'same'),
    feedbackDiffOnlyChanged: (() => {
      try {
        const lines = JSON.parse(String(aiFeedback?.diff ?? '[]'))
        return lines.length > 0 && lines.every((line) => line.type !== 'same')
      } catch {
        return false
      }
    })(),
    generationVersions: generationRows.length === 3 && generationRows[0].prompt !== generationRows[1].prompt
  }

  const result = {
    at: new Date().toISOString(),
    projectPath,
    created,
    pipeline: {
      genres: pipeline.genres,
      notes: pipeline.notes,
      prompts: pipeline.prompts.map((item) => ({
        no: item.no,
        rev: item.rev,
        genre: item.genre,
        effectiveLevel: item.effectiveLevel,
        hasFightRules: item.text.includes('蓄力')
      }))
    },
    ui: { promptUi, dialogText, previewText: preview.text },
    calls,
    afterAi: { tasks: afterAi.tasks.map((task) => ({ version: task.version, promptTail: task.prompt?.slice(-60) })), rev: afterAi.prompt?.rev },
    afterDirect: { tasks: afterDirect.tasks.map((task) => ({ version: task.version })), rev: afterDirect.prompt?.rev },
    feedback,
    generationRows: generationRows.map((row) => ({ version: row.version, promptTail: row.prompt?.slice(-60) })),
    screenshots: { dialogPng, diffPng, promptPagePng },
    checks,
    ok: Object.values(checks).every(Boolean)
  }
  mkdirSync(dirname(evidenceFile), { recursive: true })
  writeFileSync(evidenceFile, JSON.stringify(result, null, 2), 'utf8')

  process.stdout.write(`${JSON.stringify({ ok: result.ok, checks, feedback: feedback.map((row) => ({
    segment_no: row.segment_no,
    shot_no: row.shot_no,
    at_sec: row.at_sec,
    genre: row.genre,
    prompt_level: row.prompt_level,
    issue: row.issue,
    accepted: row.accepted
  })), preview: preview.text.slice(0, 300) }, null, 2)}\n`)

  if (!result.ok) {
    process.stdout.write(`--- app logs ---\n${logs.join('').slice(-4000)}\n`)
  }
  try {
    rmSync(workRoot, { recursive: true, force: true })
  } catch {
    // Electron 退出时可能还占着 userdata，清理失败不影响验收结果
  }
  process.exit(result.ok ? 0 : 1)
}

async function waitForTarget(port) {
  for (let i = 0; i < 80; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      const page = list.find((target) => target.type === 'page' && target.webSocketDebuggerUrl)
      if (page) return page.webSocketDebuggerUrl
    } catch {
      // 应用还没起来
    }
    await sleep(500)
  }
  throw new Error('CDP target not found（Electron 启动失败？）')
}

main().catch(async (error) => {
  console.error(`E2E FAILED: ${error instanceof Error ? error.stack : String(error)}`)
  try {
    server.close()
  } catch {
    // ignore
  }
  process.exit(1)
})
