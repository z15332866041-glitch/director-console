/**
 * 真机验收（mock LLM，不付费）：提示词页 7 个反馈的修复。
 * 用 D:\\工作\\测试 的副本验证：
 *   1) v14 迁移后每段 scene 非空，自动参考图第一张是场景图；
 *   2) 手动加 2 张后自动仍保留；3) 档位切换正文动作变化；
 *   4) 编辑正文出现 textarea；5) 重跑弹窗输入不关闭；6) 版本可删除。
 *
 * 用法：pnpm --filter @dc/desktop build && node scripts/verify-prompt-fixes.mjs
 * 证据：_tmp/prompt-fixes-e2e.json；截图：_tmp/prompt-fixes-*.png
 */
import { spawn } from 'node:child_process'
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const appDir = join(root, 'apps', 'desktop')
const electron = join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe')
const sourceProject = 'D:/工作/测试'
const work = join(root, '_tmp', 'prompt-fixes-e2e')
const projectPath = join(work, 'proj')
const userData = join(work, 'userdata')
const debugPort = 9411
const evidenceFile = join(root, '_tmp', 'prompt-fixes-e2e.json')
const shots = {
  prompt: join(root, '_tmp', 'prompt-fixes-prompt.png'),
  dialog: join(root, '_tmp', 'prompt-fixes-ref-dialog.png'),
  manual: join(root, '_tmp', 'prompt-fixes-manual.png'),
  level: join(root, '_tmp', 'prompt-fixes-level.png'),
  edit: join(root, '_tmp', 'prompt-fixes-edit.png'),
  rerun: join(root, '_tmp', 'prompt-fixes-rerun.png'),
  deleted: join(root, '_tmp', 'prompt-fixes-deleted.png')
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const calls = { rewrite: [], other: [] }

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

/** mock LLM：档位动作重写返回可区分的文本；其余返回空 JSON。 */
const server = createServer(async (req, res) => {
  const body = await readBody(req)
  const url = req.url ?? ''
  if (!url.endsWith('/chat/completions')) {
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{}')
    return
  }
  const payload = JSON.parse(body.toString('utf8'))
  const system = payload.messages?.find((message) => message.role === 'system')?.content ?? ''
  const user = payload.messages?.find((message) => message.role === 'user')?.content ?? ''
  let content = '{}'
  if (system.includes('短剧动作指导')) {
    const at = user.lastIndexOf('输入：')
    const input = JSON.parse(user.slice(at + 3).trim())
    calls.rewrite.push(input.level)
    const rewritten = input.shots.map((shot) => ({
      no: shot.no,
      visual:
        input.level === 'detailed'
          ? `先压低重心，再把${shot.visual}，最后停住呼吸收住动作`
          : `眼神一紧、呼吸一顿，${shot.visual}，手指轻轻收了一下`
    }))
    content = JSON.stringify({ shots: rewritten })
  } else {
    calls.other.push(system.slice(0, 12))
  }
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }))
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

/** 副本里的 project.path 改成副本路径，避免写回用户真实项目。 */
function prepareProject() {
  rmSync(work, { recursive: true, force: true })
  mkdirSync(work, { recursive: true })
  cpSync(sourceProject, projectPath, { recursive: true })
  const dbPath = join(projectPath, '.director', 'app.db')
  const db = new DatabaseSync(dbPath)
  db.prepare('UPDATE project SET path = ?').run(projectPath)
  db.close()
  mkdirSync(userData, { recursive: true })
  writeFileSync(
    join(userData, 'recent-projects.json'),
    JSON.stringify([{ id: 'copy', name: '测试目录副本', path: projectPath, lastOpenedAt: new Date().toISOString(), missing: false }])
  )
}

async function main() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`
  prepareProject()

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

  let ws = null
  const result = {}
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
        const detail = value.exceptionDetails.exception?.description ?? value.exceptionDetails.text
        throw new Error(`页面执行失败：${detail}`)
      }
      return value.result?.value
    }
    const invoke = (expr) => evaluate(`(async () => { ${expr} })()`)
    async function waitFor(expr, predicate, label, timeoutMs = 30000) {
      const deadline = Date.now() + timeoutMs
      let last
      while (Date.now() < deadline) {
        last = await evaluate(expr)
        if (predicate(last)) return last
        await sleep(200)
      }
      throw new Error(`等待超时：${label}（最后值：${JSON.stringify(last)?.slice(0, 500)}）`)
    }
    async function screenshot(file) {
      const shot = await send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(file, Buffer.from(shot.data, 'base64'))
    }

    // mock LLM：不碰真实供应商，不产生费用
    const settings = await invoke(`
      const cfg = await window.dc.settings.setLlm({
        provider: 'openai',
        baseUrl: ${JSON.stringify(baseUrl)},
        model: 'mock-llm'
      });
      if (!cfg.ok) throw new Error('setLlm: ' + JSON.stringify(cfg.error));
      const key = await window.dc.settings.setKey({ provider: 'openai', key: 'mock-key-12345' });
      if (!key.ok) throw new Error('setKey: ' + JSON.stringify(key.error));
      return { ok: true };
    `)
    result.settings = settings

    // 通过项目页「打开」副本，让 React 的项目状态就位
    await evaluate(`location.hash = '#/project'`)
    await sleep(800)
    await evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find((node) => node.textContent?.trim() === '打开');
      if (!button) throw new Error('找不到最近项目的打开按钮');
      button.click();
      return true;
    })()`)
    await waitFor(`location.hash`, (hash) => hash === '#/script', '打开副本进入剧本页')

    // v14 迁移结果 + 每段自动参考图
    const overview = await invoke(`
      const projectPath = ${JSON.stringify(projectPath)};
      const board = await window.dc.storyboard.get({ projectPath });
      if (!board.ok) throw new Error('storyboard.get: ' + JSON.stringify(board.error));
      const manifests = [];
      for (const seg of board.data.segments) {
        const manifest = await window.dc.asset.manifest({ projectPath, segmentNo: seg.no });
        manifests.push(manifest.ok
          ? {
              no: seg.no,
              scene: seg.scene,
              first: manifest.data.refs[0] ? { name: manifest.data.refs[0].name, source: manifest.data.refs[0].source, path: manifest.data.refs[0].path } : null,
              refs: manifest.data.refs.map((ref) => ({ name: ref.name, source: ref.source, path: ref.path, manual: ref.manual })),
              blocking: manifest.data.blocking ?? null
            }
          : { no: seg.no, scene: seg.scene, error: manifest.error });
      }
      return { segments: board.data.segments.map((seg) => ({ no: seg.no, scene: seg.scene })), manifests };
    `)
    result.overview = overview

    // 提示词页：自动参考图第一张必须是场景
    await evaluate(`location.hash = '#/prompt'`)
    await waitFor(
      `(() => {
        const card = document.querySelector('.vis-pcard');
        if (!card) return null;
        return { refs: card.querySelectorAll('.vis-refs .vis-ref.has').length, first: card.querySelector('.vis-refs .vis-ref.has')?.title ?? '' };
      })()`,
      (value) => value && value.refs > 0,
      '提示词页自动参考图'
    )
    result.autoCard = await evaluate(`(() => {
      const card = document.querySelector('.vis-pcard');
      return {
        title: card.querySelector('.vis-prefs .section-title')?.textContent ?? '',
        mode: card.querySelector('[data-ref-mode]')?.dataset.refMode ?? '',
        firstRef: card.querySelector('.vis-refs .vis-ref.has')?.title ?? '',
        refs: card.querySelectorAll('.vis-refs .vis-ref.has').length
      };
    })()`)
    await screenshot(shots.prompt)

    // 手动补充 2 张：自动结果仍在
    await evaluate(`document.querySelector('.vis-pcard [data-ref-open]').click(); true`)
    await waitFor(`(() => document.querySelector('[data-ref-override-dialog]') ? true : null)()`, (v) => v === true, '参考图弹窗')
    result.dialog = await evaluate(`(() => {
      const dialog = document.querySelector('[data-ref-override-dialog]');
      return {
        wide: dialog.closest('.modal').classList.contains('modal-wide'),
        title: dialog.closest('.modal').querySelector('.modal-head strong')?.textContent ?? '',
        cats: [...dialog.querySelectorAll('[data-ref-cat]')].map((node) => node.textContent?.trim()),
        tiles: dialog.querySelectorAll('[data-ref-tile]').length,
        gridColumns: getComputedStyle(dialog.querySelector('.ref-grid')).gridTemplateColumns,
        bodyHeight: dialog.querySelector('.ref-body')?.getBoundingClientRect().height ?? 0
      };
    })()`)
    await screenshot(shots.dialog)
    // 切到「场景」，选两张自动结果里没有的场景图（2 张补充都能真正追加）
    await evaluate(`document.querySelector('[data-ref-cat="scene"]').click(); true`)
    await waitFor(`(() => document.querySelector('.ref-grid[data-ref-group="scene"]') ? true : null)()`, (v) => v === true, '场景分类缩略图')
    const pickPaths = await evaluate(`(() => [...document.querySelectorAll('[data-ref-tile]')]
      .filter((node) => !(node.getAttribute('title') ?? '').includes('便利店门口'))
      .slice(0, 2)
      .map((node) => node.dataset.refTile))()`)
    for (const path of pickPaths) {
      await evaluate(`document.querySelector('[data-ref-tile="${path}"]').click(); true`)
    }
    result.picked = pickPaths
    result.chips = await evaluate(`[...document.querySelectorAll('[data-ref-override-dialog] .ref-chip')].map((node) => node.dataset.refRow)`)
    await screenshot(shots.manual)
    await evaluate(`document.querySelector('[data-ref-save]').click(); true`)
    await waitFor(
      `(() => { const mode = document.querySelector('[data-ref-mode]'); return mode ? mode.dataset.refMode : null; })()`,
      (mode) => mode === 'manual',
      '保存手动补充'
    )
    result.manual = await invoke(`
      const projectPath = ${JSON.stringify(projectPath)};
      const manifest = await window.dc.asset.manifest({ projectPath, segmentNo: 1 });
      if (!manifest.ok) throw new Error(JSON.stringify(manifest.error));
      return {
        first: manifest.data.refs[0] ? { name: manifest.data.refs[0].name, source: manifest.data.refs[0].source } : null,
        refs: manifest.data.refs.map((ref) => ({ name: ref.name, source: ref.source, manual: ref.manual }))
      };
    `)
    result.manualCard = await evaluate(`(() => {
      const card = document.querySelector('.vis-pcard');
      return { mode: card.querySelector('[data-ref-mode]')?.dataset.refMode ?? '', text: card.querySelector('[data-ref-mode]')?.innerText ?? '', refs: card.querySelectorAll('.vis-refs .vis-ref.has').length };
    })()`)

    // 档位切换：用第 2 段（没有段级覆盖）看正文动作变化
    const card2Text = () =>
      evaluate(`(() => document.querySelectorAll('.vis-pcard')[1]?.querySelector('.vis-ptext')?.innerText ?? '')()`)
    const beforeLevel = await card2Text()
    const selectLlm = async (level) => {
      await evaluate(`(() => {
        const select = document.querySelector('select[aria-label="项目默认提示词档位"]');
        if (!select) throw new Error('找不到项目默认档位选择');
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
        setter?.call(select, ${JSON.stringify(level)});
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`)
      const marker = level === 'detailed' ? '先压低重心' : '眼神一紧'
      await waitFor(
        `(() => {
          const busy = [...document.querySelectorAll('button')].some((node) => node.textContent?.includes('处理中'));
          const text = document.querySelectorAll('.vis-pcard')[1]?.querySelector('.vis-ptext')?.innerText ?? '';
          return { busy, text };
        })()`,
        (value) => value && !value.busy && value.text.includes(marker),
        `档位 ${level} 重渲染完成`
      )
      return card2Text()
    }
    const emotionText = await selectLlm('emotion')
    const detailedText = await selectLlm('detailed')
    const actionLine = (text) => text.split('\n').find((line) => /^\d+\.\s/.test(line) && line.includes('｜')) ?? ''
    result.levels = {
      before: actionLine(beforeLevel),
      emotion: actionLine(emotionText),
      detailed: actionLine(detailedText),
      changed: actionLine(emotionText) !== actionLine(detailedText) && actionLine(beforeLevel) !== actionLine(detailedText),
      rewrittenCalls: calls.rewrite.slice(0, 12)
    }
    await screenshot(shots.level)

    // 编辑正文：先开「对比上一版」再点编辑，仍必须出现 textarea
    await evaluate(`(() => {
      const card = document.querySelector('.vis-pcard');
      const compare = [...card.querySelectorAll('button')].find((node) => node.textContent.includes('对比'));
      compare?.click();
      return true;
    })()`)
    await sleep(300)
    await evaluate(`document.querySelector('.vis-pcard [data-prompt-edit-toggle]').click(); true`)
    const editor = await waitFor(
      `(() => {
        const card = document.querySelector('.vis-pcard');
        const textarea = card.querySelector('textarea[data-prompt-editor]');
        return textarea ? { height: textarea.getBoundingClientRect().height, value: textarea.value, diffVisible: Boolean(card.querySelector('.vis-diff')) } : null;
      })()`,
      (value) => value !== null && value.height > 120,
      '编辑正文 textarea'
    )
    await evaluate(`(() => {
      const textarea = document.querySelector('.vis-pcard textarea[data-prompt-editor]');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(textarea, textarea.value + '\\n补一行手改');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`)
    result.editor = {
      ...editor,
      afterInput: await evaluate(`document.querySelector('.vis-pcard textarea[data-prompt-editor]').value.slice(-20)`),
      stillEditor: await evaluate(`Boolean(document.querySelector('.vis-pcard textarea[data-prompt-editor]'))`)
    }
    await screenshot(shots.edit)
    await evaluate(`(() => { const card = document.querySelector('.vis-pcard'); [...card.querySelectorAll('button')].find((node) => node.textContent.trim() === '完成编辑')?.click(); return true; })()`)

    // 重跑弹窗：输入不关闭、焦点不被抢走；Esc 才关闭
    await evaluate(`(() => {
      const card = document.querySelectorAll('.vis-pcard')[1];
      [...card.querySelectorAll('button')].find((node) => node.textContent.trim() === '重渲染本段')?.click();
      return true;
    })()`)
    await waitFor(`(() => document.querySelector('.modal textarea.prompt-editor') ? true : null)()`, (v) => v === true, '重跑弹窗')
    const rerunStates = []
    for (const text of ['打斗改成两下就收', '别拖成大战']) {
      rerunStates.push(
        await invoke(`
          const textarea = document.querySelector('.modal textarea.prompt-editor');
          if (!textarea) return { open: false };
          textarea.focus();
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
          setter.call(textarea, ${JSON.stringify(text)});
          textarea.dispatchEvent(new Event('input', { bubbles: true }));
          textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
          await new Promise((resolve) => setTimeout(resolve, 150));
          return {
            open: Boolean(document.querySelector('.modal')),
            value: document.querySelector('.modal textarea.prompt-editor')?.value ?? '',
            active: document.activeElement?.tagName ?? '',
            focusHeld: document.activeElement === document.querySelector('.modal textarea.prompt-editor')
          };
        `)
      )
    }
    await screenshot(shots.rerun)
    result.rerun = rerunStates
    await evaluate(`(() => { document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()`)
    await sleep(300)
    result.rerunEscClosed = await evaluate(`Boolean(document.querySelector('.modal'))`)

    // 版本删除：选中历史版本 → 删除；当前版本不出现删除按钮
    const deleteFlow = await invoke(`
      const card = document.querySelector('.vis-pcard');
      const chips = [...card.querySelectorAll('.vis-vchip')];
      const before = chips.map((node) => node.textContent.trim());
      const current = card.querySelector('.vis-vchip.on')?.textContent.trim() ?? '';
      const target = chips.find((node) => !node.classList.contains('on') && !node.classList.contains('off'));
      if (!target) throw new Error('没有可删除的历史版本');
      target.click();
      await new Promise((resolve) => setTimeout(resolve, 150));
      const button = card.querySelector('[data-prompt-delete-rev]');
      return { before, current, target: target.textContent.trim(), hasDelete: Boolean(button), deleteLabel: button?.textContent.trim() ?? '' };
    `)
    result.deleteFlow = deleteFlow
    await waitFor(
      `(() => Boolean(document.querySelector('.vis-pcard [data-prompt-delete-rev]')))()`,
      (value) => value === true,
      '选中历史版本后出现删除按钮'
    )
    await evaluate(`document.querySelector('.vis-pcard [data-prompt-delete-rev]').click(); true`)
    await waitFor(
      `(() => { const modal = [...document.querySelectorAll('.modal')].find((node) => node.querySelector('.modal-head strong')?.textContent.includes('删除')); return modal ? modal.querySelector('.modal-head strong')?.textContent : null; })()`,
      (title) => Boolean(title),
      '删除确认弹窗'
    )
    result.deleteConfirm = await evaluate(`(() => {
      const modal = [...document.querySelectorAll('.modal')].find((node) => node.querySelector('.modal-head strong')?.textContent.includes('删除'));
      return { title: modal.querySelector('.modal-head strong')?.textContent ?? '', message: modal.querySelector('.modal-body')?.innerText ?? '' };
    })()`)
    await evaluate(`(() => {
      const modal = [...document.querySelectorAll('.modal')].find((node) => node.querySelector('.modal-head strong')?.textContent.includes('删除'));
      [...modal.querySelectorAll('button')].find((node) => node.textContent.trim() === '确认')?.click();
      return true;
    })()`)
    await sleep(1200)
    result.deleteDebug = await invoke(`
      const projectPath = ${JSON.stringify(projectPath)};
      const list = await window.dc.prompt.list({ projectPath });
      return {
        chips: [...document.querySelector('.vis-pcard').querySelectorAll('.vis-vchip')].map((node) => node.textContent.trim()),
        toasts: [...document.querySelectorAll('.toast')].map((node) => node.textContent),
        modals: [...document.querySelectorAll('.modal')].map((node) => node.querySelector('.modal-head strong')?.textContent),
        revs: list.ok ? list.data[0].revs : list.error
      };
    `)
    await waitFor(
      `(() => {
        const card = document.querySelector('.vis-pcard');
        return [...card.querySelectorAll('.vis-vchip')].map((node) => node.textContent.trim());
      })()`,
      (list) => Array.isArray(list) && !list.includes(deleteFlow.target),
      '删除后版本条更新'
    )
    result.deleteAfter = {
      chips: await evaluate(`[...document.querySelector('.vis-pcard').querySelectorAll('.vis-vchip')].map((node) => node.textContent.trim())`),
      card: await invoke(`
        const projectPath = ${JSON.stringify(projectPath)};
        const list = await window.dc.prompt.list({ projectPath });
        if (!list.ok) throw new Error(JSON.stringify(list.error));
        const first = list.data[0];
        return { rev: first.rev, revs: first.revs };
      `)
    }
    await screenshot(shots.deleted)

    const currentOnly = await invoke(`
      const list = await window.dc.prompt.list({ projectPath: ${JSON.stringify(projectPath)} });
      if (!list.ok) throw new Error(JSON.stringify(list.error));
      const first = list.data[0];
      const current = document.querySelector('.vis-pcard .vis-vchip.on')?.textContent?.trim() ?? '';
      return { current, deleteButton: Boolean(document.querySelector('.vis-pcard [data-prompt-delete-rev]')) };
    `)
    result.currentOnly = currentOnly

    result.logsTail = logs.join('').slice(-2000)
  } finally {
    try {
      ws?.close()
    } catch {
      // ignore
    }
    child.kill()
    server.close()
    writeFileSync(evidenceFile, JSON.stringify(result, null, 2))
  }

  console.log(JSON.stringify({
    auto: result.autoCard,
    scenes: result.overview?.segments,
    manifests: result.overview?.manifests?.map((item) => ({ no: item.no, scene: item.scene, first: item.first?.source, refs: item.refs?.length, blocking: item.blocking })),
    manual: result.manual,
    manualCard: result.manualCard,
    levels: {
      before: result.levels?.before?.slice(0, 80),
      emotion: result.levels?.emotion?.slice(0, 100),
      detailed: result.levels?.detailed?.slice(0, 100),
      calls: result.levels?.rewrittenCalls
    },
    editor: result.editor,
    rerun: result.rerun,
    rerunEscClosed: result.rerunEscClosed,
    deleteFlow: result.deleteFlow,
    deleteAfter: result.deleteAfter,
    currentOnly: result.currentOnly
  }, null, 2))
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
