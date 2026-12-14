import { describe, expect, it, beforeEach } from 'vitest'
import {
  bubbleFits,
  colorVar,
  generationLabel,
  generationPlan,
  resolveShotSceneRef,
  rulerTicks,
  segmentSceneNames,
  segmentSeconds,
  shotSceneName,
  speakerTone,
  statusLabel,
  trackLayout
} from './visualTimeline'
import { beforeTextFromDiff, diffStats, lineDiff, normalizeRevs, previousRev } from './promptDiff'
import { knownRevs, recallRev, rememberRev, resetRevCache } from './promptRevs'
import { characterColor, characterInitial, nameIndex, highlightText, dialogueKindLabel } from './scriptHighlight'

describe('trackLayout', () => {
  it('按 15s 容器比例排布镜头', () => {
    const blocks = trackLayout(
      [
        { no: 1, durSec: 5, visual: 'a' },
        { no: 2, durSec: 10, visual: 'b' }
      ],
      15
    )
    expect(blocks.map((b) => b.widthPct)).toEqual([33.3333, 66.6667])
    expect(blocks[0]!.leftPct).toBe(0)
    expect(blocks[1]!.leftPct).toBe(33.3333)
  })

  it('镜头总时长超过容器时按总和归一，不溢出', () => {
    const blocks = trackLayout(
      [
        { no: 1, durSec: 10, visual: 'a' },
        { no: 2, durSec: 10, visual: 'b' }
      ],
      15
    )
    expect(blocks.reduce((a, b) => a + b.widthPct, 0)).toBeCloseTo(100, 4)
    expect(blocks[0]!.widthPct).toBe(50)
  })

  it('返回字段带景别/台词/说话人，空字段归一', () => {
    const [b] = trackLayout([{ no: 3, durSec: 3, visual: 'x', size: ' 中景 ', speaker: ' 赵建飞 ', line: ' 走 ' }], 15)
    expect(b).toMatchObject({ no: 3, size: '中景', speaker: '赵建飞', line: '走', camera: '' })
  })

  it('没有镜头/时长全 0 时返回空数组（页面走空态）', () => {
    expect(trackLayout([], 15)).toEqual([])
    expect(trackLayout([{ no: 1, durSec: 0, visual: 'x' }], 15)).toEqual([])
  })
})

describe('segment helpers', () => {
  it('优先 requestedSec，缺省退回镜头总和', () => {
    expect(segmentSeconds({ no: 1, status: 'pending', version: 0, timing: { requestedSec: 15, actualSec: 0, contentSec: 14 }, shots: [] })).toBe(15)
    expect(
      segmentSeconds({
        no: 1,
        status: 'pending',
        version: 0,
        timing: { requestedSec: 0, actualSec: 0, contentSec: 0 },
        shots: [{ no: 1, durSec: 4, visual: 'a' }]
      })
    ).toBe(4)
  })

  it('刻度尺包含 0 与总时长', () => {
    expect(rulerTicks(15)).toEqual([0, 5, 10, 15])
    expect(rulerTicks(0)).toEqual([])
  })

  it('说话人取色稳定且在调色板内', () => {
    expect(speakerTone('赵建飞')).toBe(speakerTone('赵建飞'))
    expect(speakerTone('')).toBe(0)
    expect(colorVar(0)).toBe('var(--vis-c1)')
    expect(colorVar(9)).toBe('var(--vis-c2)')
  })

  it('状态文案/窄镜头气泡阈值', () => {
    expect(statusLabel('locked')).toBe('已锁版')
    expect(statusLabel('whatever')).toBe('whatever')
    expect(bubbleFits(30)).toBe(true)
    expect(bubbleFits(5)).toBe(false)
  })
})

describe('lineDiff', () => {
  it('相同文本全是 same', () => {
    expect(lineDiff('a\nb', 'a\nb')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'same', text: 'b' }
    ])
  })

  it('删增成对归为「修改」，未配对保留删/增', () => {
    const rows = lineDiff('开场\n人物走入\n镜头拉远', '开场\n人物跑入\n镜头拉远\n字幕')
    expect(rows).toEqual([
      { kind: 'same', text: '开场' },
      { kind: 'mod', text: '人物跑入', oldText: '人物走入' },
      { kind: 'same', text: '镜头拉远' },
      { kind: 'add', text: '字幕' }
    ])
    expect(diffStats(rows)).toMatchObject({ same: 2, mod: 1, add: 1, del: 0 })
  })

  it('纯删除只标红', () => {
    const rows = lineDiff('a\nb\nc', 'a\nc')
    expect(rows).toContainEqual({ kind: 'del', text: 'b' })
    expect(rows.some((r) => r.kind === 'mod')).toBe(false)
  })

  it('空文本边界', () => {
    expect(lineDiff('', '')).toEqual([])
    expect(lineDiff('', 'x')).toEqual([{ kind: 'add', text: 'x' }])
    expect(lineDiff('x', '')).toEqual([{ kind: 'del', text: 'x' }])
  })
})

describe('版本工具', () => {
  it('由服务端 diff 反推旧版正文', () => {
    const lines = [
      { type: 'same', text: '开场' },
      { type: 'del', text: '人物走入' },
      { type: 'add', text: '人物跑入' },
      { type: 'same', text: '镜头拉远' }
    ]
    expect(beforeTextFromDiff(lines)).toBe('开场\n人物走入\n镜头拉远')
  })

  it('版本号去重升序、限制范围、保留最新 max 个', () => {
    expect(normalizeRevs([1, 3, 3, 5, 0, -2], 4)).toEqual([1, 3, 4])
    expect(normalizeRevs([1, 2, 3, 4, 5, 6], 6, 3)).toEqual([4, 5, 6])
  })

  it('取所选版本的前一版', () => {
    expect(previousRev([1, 2, 3], 3)).toBe(2)
    expect(previousRev([1], 1)).toBeNull()
    expect(previousRev([], 3)).toBeNull()
  })
})

describe('promptRevs 缓存', () => {
  beforeEach(() => resetRevCache())

  it('记住/读取版本正文', () => {
    rememberRev('D:/p', 3, 1, 'v1')
    rememberRev('D:/p', 3, 2, 'v2')
    expect(recallRev('D:/p', 3, 1)).toBe('v1')
    expect(knownRevs('D:/p', 3)).toEqual([1, 2])
    expect(recallRev('D:/p', 4, 1)).toBeNull()
  })

  it('每段最多保留最近 5 版', () => {
    for (let r = 1; r <= 8; r++) rememberRev('D:/p', 1, r, `v${r}`)
    expect(knownRevs('D:/p', 1)).toEqual([4, 5, 6, 7, 8])
  })
})

describe('scriptHighlight', () => {
  const names = nameIndex([
    { name: '赵建飞', aliases: ['建飞', '赵总'] },
    { name: '张敏', aliases: [] },
    { name: '建飞', aliases: [] }
  ])

  it('长词优先、重复写法归第一个角色', () => {
    expect(names[0]).toEqual({ label: '赵建飞', index: 0 })
    expect(names.filter((n) => n.label === '建飞')).toEqual([{ label: '建飞', index: 0 }])
  })

  it('原文切片保留顺序，命中带角色序号', () => {
    const pieces = highlightText('赵建飞推门进来，建飞笑了。张敏没说话。', names)
    expect(pieces.map((p) => p.text).join('')).toBe('赵建飞推门进来，建飞笑了。张敏没说话。')
    expect(pieces.filter((p) => p.index === 0).map((p) => p.hit)).toEqual(['赵建飞', '建飞'])
    expect(pieces.find((p) => p.hit === '张敏')?.index).toBe(1)
  })

  it('没有角色时整段原样返回', () => {
    expect(highlightText('空镜', [])).toEqual([{ text: '空镜', index: null, hit: null }])
    expect(highlightText('', names)).toEqual([])
  })

  it('颜色与首字/台词类型', () => {
    expect(characterColor(0)).toContain('--vis-c1')
    expect(characterColor(8)).toContain('--vis-c1')
    expect(characterInitial('赵建飞')).toBe('赵')
    expect(characterInitial('alice')).toBe('A')
    expect(characterInitial('')).toBe('?')
    expect(dialogueKindLabel('vo')).toBe('画外')
    expect(dialogueKindLabel('action')).toBe('动作')
    expect(dialogueKindLabel('dialogue')).toBe('对白')
  })
})

describe('generationLabel', () => {
  it('内容窗 + 前后气口，封顶 15s', () => {
    expect(generationLabel(12.67)).toBe('生成 13.17s（12.67 + 前后 0.25s）')
    expect(generationLabel(20)).toBe('生成 15s（20 + 前后 0.25s，封顶 15s）')
    expect(generationLabel(0)).toBeNull()
  })

  it('帧数按 fps 四舍五入', () => {
    expect(generationPlan(12.67, 24)?.frames).toBe(316)
    expect(generationPlan(20, 24)?.frames).toBe(360)
    expect(generationPlan(12.67, 30)?.frames).toBe(395)
  })
})

describe('multi-scene segment timeline', () => {
  it('segmentSceneNames 按镜头顺序去重汇总一段内所有场景，resolveShotSceneRef 按镜头匹配对应场景图', () => {
    const sceneNames = ['山西瑞康门店门头正门外', '超市室内货架前']
    const seg = {
      no: 1,
      scene: '山西瑞康门店门头正门外',
      status: 'pending',
      version: 0,
      timing: { requestedSec: 14, actualSec: 13.7, contentSec: 12.7 },
      shots: [
        { no: 1, durSec: 5.3, visual: '门头外', sceneIndex: 1 },
        { no: 2, durSec: 3.6, visual: '货架前', sceneIndex: 2 },
        { no: 3, durSec: 3.3, visual: '切回门头外', sceneIndex: 1 }
      ]
    }
    expect(segmentSceneNames(seg, sceneNames)).toEqual(['山西瑞康门店门头正门外', '超市室内货架前'])
    expect(shotSceneName(2, sceneNames)).toBe('超市室内货架前')
    const blocks = trackLayout(seg.shots, 14)
    expect(blocks.map((b) => b.sceneIndex)).toEqual([1, 2, 1])

    const refs = [
      { name: '山西瑞康门店外', path: '资产/scene/门头.png', exists: true, source: '场景:山西瑞康门店门头正门外' },
      { name: '超市室内货架前', path: '资产/scene/货架.png', exists: true, source: '场景:超市室内货架前' },
      { name: '张菊兰', path: '资产/char/兰姐.png', exists: true, source: '角色:张菊兰' }
    ]
    expect(resolveShotSceneRef(refs, '山西瑞康门店门头正门外')?.path).toBe('资产/scene/门头.png')
    expect(resolveShotSceneRef(refs, '超市室内货架前')?.path).toBe('资产/scene/货架.png')
  })
})
