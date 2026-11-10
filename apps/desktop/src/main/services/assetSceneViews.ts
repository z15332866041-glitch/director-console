import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import type { ImageGenProvider, ImageService, SceneViewRole } from './imageService'
import { commitAll } from './workspaceService'

interface AssetRow {
  id: string
  name: string
  images: { path: string; sha256: string; bytes: number; viewRole?: string }[]
  features: Record<string, unknown>
}

export interface SceneViewsInput {
  projectPath: string
  name: string
  episodeId?: string
  provider: ImageGenProvider
}

export interface SceneViewResult {
  role: SceneViewRole
  path: string
}

export interface SceneViewsResult {
  assetId: string
  name: string
  views: SceneViewResult[]
  warnings: string[]
}

export interface SceneViewsService {
  generate(input: SceneViewsInput): Promise<SceneViewsResult>
}

interface Deps {
  getDb: (path: string) => DatabaseSync | null
  images: ImageService
}

/** 四视图定义：主视图沿用现有场景图，另外三张以主图为参考只改机位。 */
const EXTRA_VIEWS: { role: SceneViewRole; label: string; instruction: string }[] = [
  {
    role: 'reverse',
    label: '对向广角',
    instruction:
      '同一场景，从正对面 180° 回看：把原来背对镜头的一侧转到画面里，左右关系对调；陈设、材质、光线方向、地面反光保持与参考图完全一致，只改机位，不新增或移动任何物品'
  },
  {
    role: 'top',
    label: '上帝俯视',
    instruction:
      '同一场景，正上方偏高的上帝视角俯视：完整交代房间/街区的平面布局、出入口、家具与物品位置关系；保持参考图里的陈设、颜色、光线与材质，不新增或移动物品'
  },
  {
    role: 'oblique',
    label: '45°斜视',
    instruction:
      '同一场景，斜向 45° 平视：从主视图侧前方看过去，带出空间纵深与前后遮挡；保持参考图里的陈设、颜色、光线与材质，只改机位，不新增或移动物品'
  }
]

function safeName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').trim() || '场景'
}

export function createSceneViewsService(deps: Deps): SceneViewsService {
  return {
    async generate({ projectPath, name, episodeId, provider }): Promise<SceneViewsResult> {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db
        .prepare("SELECT id, name, images, features FROM asset WHERE kind = 'scene' AND name = ?")
        .get(name) as { id: string; name: string; images: string | null; features: string | null } | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', `找不到场景「${name}」`)

      const asset: AssetRow = {
        id: row.id,
        name: row.name,
        images: row.images ? (JSON.parse(row.images) as AssetRow['images']) : [],
        features: row.features ? (JSON.parse(row.features) as Record<string, unknown>) : {}
      }
      const warnings: string[] = []
      const views: SceneViewResult[] = []
      const subdir = join('场景', '四视图', safeName(name)).replace(/\\/g, '/')
      const absDir = join(projectPath, '资产', subdir)
      mkdirSync(absDir, { recursive: true })

      // 1. 主视图：优先复用已有场景图（复制进四视图目录，不再花钱重画）
      const existing = asset.images.find((img) => img.viewRole === 'main') ?? asset.images.at(-1)
      let mainPath: string
      if (existing && existsSync(join(projectPath, existing.path))) {
        const ext = extname(existing.path) || '.png'
        const target = join(absDir, `01-main${ext}`)
        writeFileSync(target, readFileSync(join(projectPath, existing.path)))
        mainPath = target.slice(projectPath.length + 1).replace(/\\/g, '/')
        views.push({ role: 'main', path: mainPath })
        // 主图副本也要登记进 asset.images，并按 main 角色标记，供手动选图/预览识别
        const bytes = readFileSync(target)
        const sha = createHash('sha256').update(bytes).digest('hex')
        const current = db.prepare('SELECT images FROM asset WHERE id = ?').get(asset.id) as { images: string | null }
        const list = current.images ? (JSON.parse(current.images) as AssetRow['images']) : []
        const next = list.filter((img) => img.path !== mainPath)
        next.push({ path: mainPath, sha256: sha, bytes: bytes.length, viewRole: 'main' })
        db.prepare('UPDATE asset SET images = ? WHERE id = ?').run(JSON.stringify(next), asset.id)
      } else {
        warnings.push('场景还没有图，先按项目画幅生成主视图')
        const made = await deps.images.generate({
          projectPath,
          provider,
          kind: 'scene',
          name,
          prompt: String(asset.features['prompt'] ?? name),
          subdir,
          viewRole: 'main',
          ...(episodeId ? { episodeId } : {})
        })
        mainPath = made.path
        views.push({ role: 'main', path: mainPath })
      }

      // 2-4. 其余三个机位：以主图为参考做图生图，只改机位
      for (const view of EXTRA_VIEWS) {
        const made = await deps.images.generate({
          projectPath,
          provider,
          kind: 'scene',
          name,
          prompt: `${String(asset.features['prompt'] ?? name)}\n【机位】${view.instruction}`,
          references: [mainPath],
          subdir,
          viewRole: view.role,
          ...(episodeId ? { episodeId } : {})
        })
        views.push({ role: view.role, path: made.path })
      }

      // 3. 把四个角色写回 features，供取图/预览按机位选择
      const latest = db.prepare('SELECT images, features FROM asset WHERE id = ?').get(asset.id) as
        | { images: string; features: string | null }
        | undefined
      const images = latest?.images ? (JSON.parse(latest.images) as AssetRow['images']) : asset.images
      const sceneViews: Record<string, string> = {}
      for (const role of ['main', 'reverse', 'top', 'oblique'] as SceneViewRole[]) {
        const hit = [...images].reverse().find((img) => img.viewRole === role)
        if (hit) sceneViews[role] = hit.path
      }
      const features = latest?.features ? (JSON.parse(latest.features) as Record<string, unknown>) : asset.features
      features['sceneViews'] = sceneViews
      db.prepare('UPDATE asset SET features = ? WHERE id = ?').run(JSON.stringify(features), asset.id)
      commitAll(projectPath, `[⑤资产] 场景四视图: ${name}（${views.length} 张）`)
      return { assetId: asset.id, name, views, warnings }
    }
  }
}
