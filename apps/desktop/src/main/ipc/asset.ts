import { BrowserWindow, dialog } from 'electron'
import type { OpenDialogOptions } from 'electron'
import { z } from 'zod'
import { IPC, appError } from '@dc/contracts'
import { register } from './register'
import { withDialogGate } from './dialogGate'
import type { AssetKind, AssetService } from '../services/assetService'
import { MAX_IMAGE_REFERENCES } from '../services/imageService'
import type { ImageGenProvider, ImageService } from '../services/imageService'
import type { AssetImageGenerationService } from '../services/assetImageGeneration'
import type { AssetPhaseService } from '../services/assetPhaseService'
import type { SceneViewsService } from '../services/assetSceneViews'

const project = z.object({ projectPath: z.string().min(1) })
/** 生图只用于用量台账归属：不传（或传空）= 无集上下文，账目落到全项目口径 */
const episodeId = z.string().min(1).optional()
const imageKind = z.enum(['generated', 'character', 'scene', 'prop'])
const imageReferences = z.array(z.string().min(1)).max(MAX_IMAGE_REFERENCES).optional()
/** 用户显式覆盖画幅/分辨率；不传就按 imageService 的默认（场景走项目比例、2K） */
const imageRatio = z
  .string()
  .regex(/^\d{1,2}:\d{1,2}$/, '比例格式应为 16:9 这样的形式')
  .optional()
const imageSize = z.enum(['1K', '2K', '4K']).optional()

const IMAGE_FILTERS: OpenDialogOptions['filters'] = [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]

async function showImageDialog(options: OpenDialogOptions): Promise<string[]> {
  // 只允许一个系统框：叠加的框会被挡住/抢焦点，表现为鼠标旁一直闪忙碌圈
  return withDialogGate(async () => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    if (win) win.focus()
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return r.canceled ? [] : r.filePaths
  })
}

/** 选一张本地图片（取消返回 null）。上传图片/绑定人设图共用同一套过滤器。 */
async function pickImageFile(): Promise<string | null> {
  const picked = await showImageDialog({ properties: ['openFile'], filters: IMAGE_FILTERS })
  return picked[0] ?? null
}

export function registerAssetChannels(
  svc: AssetService,
  images: ImageService,
  getProvider: () => ImageGenProvider,
  assetImages: AssetImageGenerationService,
  assetPhases: AssetPhaseService,
  sceneViews: SceneViewsService
): void {
  register(IPC.asset.list, project, ({ projectPath }) => svc.list({ projectPath }))
  register(
    IPC.asset.upsert,
    project.extend({
      kind: z.enum(['character', 'scene', 'prop']),
      name: z.string().min(1),
      filePath: z.string().optional()
    }),
    async ({ projectPath, kind, name, filePath }) => {
      let file = filePath
      if (!file) {
        const picked = await showImageDialog({ properties: ['openFile'], filters: IMAGE_FILTERS })
        file = picked[0]
        if (!file) throw appError('validate', 'VALIDATION', '未选择图片')
      }
      return svc.upsert({ projectPath, kind: kind as AssetKind, name, filePath: file })
    }
  )
  // 只选图不落库：给生图面板/角色卡当显式参考图用（返回绝对路径）
  register(IPC.asset.pick, z.object({ multiple: z.boolean().optional() }), async ({ multiple }) => {
    return showImageDialog({
      properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: IMAGE_FILTERS
    })
  })
  // 资产图片管理：删除（软移除，磁盘文件保留）/ 设为标准图 / 手动上传
  register(
    IPC.asset.removeImage,
    project.extend({ assetId: z.string().min(1), path: z.string().min(1) }),
    (input) => svc.removeImage(input)
  )
  register(
    IPC.asset.setMainImage,
    project.extend({ assetId: z.string().min(1), path: z.string().min(1) }),
    (input) => svc.setMainImage(input)
  )
  register(
    IPC.asset.uploadImage,
    project.extend({ assetId: z.string().min(1), sourcePath: z.string().min(1).optional() }),
    async ({ projectPath, assetId, sourcePath }) => {
      // 不传 sourcePath 时由主进程弹系统选图框（渲染层不需要拿到文件路径）
      const file = sourcePath ?? (await pickImageFile())
      if (!file) throw appError('validate', 'VALIDATION', '未选择图片')
      return svc.uploadImage({ projectPath, assetId, sourcePath: file })
    }
  )
  register(
    IPC.asset.bind,
    project.extend({
      segmentNo: z.number().int().positive(),
      episodeId: z.string().min(1).optional(),
      assetIds: z.array(z.string())
    }),
    (input) => svc.bind(input)
  )
  register(IPC.asset.gap, project, ({ projectPath }) => svc.gap({ projectPath }))
  // 段级手动参考图覆盖（dc:segment:*）：保存后完全覆盖自动解析；空数组 = 恢复自动
  const refOverrideItem = z.object({
    assetId: z.string().min(1),
    name: z.string(),
    path: z.string().min(1),
    phaseId: z.string().min(1).optional()
  })
  register(
    IPC.segment.setRefOverride,
    project.extend({
      segmentNo: z.number().int().positive(),
      episodeId: z.string().min(1).optional(),
      refs: z.array(refOverrideItem).max(64)
    }),
    (input) => svc.setRefOverride(input)
  )
  register(
    IPC.segment.clearRefOverride,
    project.extend({ segmentNo: z.number().int().positive(), episodeId: z.string().min(1).optional() }),
    (input) => svc.clearRefOverride(input)
  )
  register(
    IPC.asset.manifest,
    project.extend({
      segmentNo: z.number().int().positive(),
      episodeId: z.string().min(1).optional(),
      profileId: z.string().optional(),
      phaseHints: z
        .array(z.object({ assetName: z.string().min(1), phaseId: z.string().min(1) }))
        .optional()
    }),
    (input) => svc.manifest(input)
  )
  register(IPC.asset.consistency, project, ({ projectPath }) => svc.consistency({ projectPath }))
  register(
    IPC.asset.generate,
    project.extend({
      prompt: z.string().min(1),
      segmentNo: z.number().int().positive().optional(),
      references: imageReferences,
      kind: imageKind.optional(),
      name: z.string().min(1).optional(),
      ratio: imageRatio,
      size: imageSize,
      episodeId
    }),
    (input) => images.generate({ ...input, provider: getProvider() })
  )
  register(
    IPC.asset.updatePrompt,
    project.extend({ assetId: z.string().min(1), prompt: z.string() }),
    (input) => svc.setPrompt(input)
  )
  // 角色/场景阶段图：根阶段文生图，子阶段以父阶段最新图为参考图；父阶段没图会拒绝并提示
  const phaseInput = project.extend({
    kind: z.enum(['character', 'scene']),
    name: z.string().min(1),
    references: imageReferences,
    ratio: imageRatio,
    size: imageSize,
    episodeId
  })
  register(IPC.asset.generatePhase, phaseInput.extend({ phaseId: z.string().min(1) }), (input) =>
    assetPhases.generatePhase({ ...input, provider: getProvider() })
  )
  // 批量一键生成：按阶段树串行（先根后子），失败不中断；进度通过 dc:event:progress 推给渲染层
  // 场景四视图（备用）：主图复用现有场景图，另生成对向/俯视/45° 三张，锁空间关系
  register(
    IPC.asset.generateSceneViews,
    project.extend({ name: z.string().min(1), episodeId }),
    ({ projectPath, name, episodeId }) =>
      sceneViews.generate({
        projectPath,
        name,
        provider: getProvider(),
        ...(episodeId ? { episodeId } : {})
      })
  )
  register(
    IPC.asset.generatePhaseTree,
    phaseInput,
    ({ projectPath, kind, name, references, ratio, size, episodeId }) => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      return assetPhases.generateTree({
        projectPath,
        kind,
        name,
        ...(references ? { references } : {}),
        ...(ratio ? { ratio } : {}),
        ...(size ? { size } : {}),
        ...(episodeId ? { episodeId } : {}),
        provider: getProvider(),
        onProgress: (progress) => {
          win?.webContents.send(IPC.event.progress, { scope: 'assetPhases', ...progress })
        }
      })
    }
  )
  // 手动阶段树保存（加/改名/改提示词/删除/设封面）：有子阶段时拒绝删除
  register(
    IPC.asset.savePhases,
    project.extend({
      assetId: z.string().min(1),
      phases: z
        .array(
          z.object({
            id: z.string().min(1),
            name: z.string().min(1),
            parentId: z.string().min(1).optional(),
            prompt: z.string(),
            trigger: z.string().optional()
          })
        )
        .max(200),
      coverPhaseId: z.string().nullable().optional()
    }),
    (input) => assetPhases.savePhases(input)
  )
  // 一键生成缺失场景/物品图：串行、失败不中断；进度通过 dc:event:progress 推给渲染层
  register(
    IPC.asset.generateMissing,
    project.extend({ episodeId, ratio: imageRatio, size: imageSize }),
    ({ projectPath, episodeId, ratio, size }) => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      return assetImages.generateMissing({
        projectPath,
        ...(ratio ? { ratio } : {}),
        ...(size ? { size } : {}),
        ...(episodeId ? { episodeId } : {}),
        provider: getProvider(),
        onProgress: (progress) => {
          win?.webContents.send(IPC.event.progress, { scope: 'assetImages', ...progress })
        }
      })
    }
  )
}
