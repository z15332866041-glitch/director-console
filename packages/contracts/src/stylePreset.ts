import { z } from 'zod'

/**
 * 全剧风格：导入剧本后先确认，只在生图链路注入（人设图 / 场景图 / 道具图）。
 * 不进入视频提示词正文。
 */
export const StoryStyleSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  prompt: z.string().min(1),
  referencePath: z.string().optional()
})
export type StoryStyle = z.infer<typeof StoryStyleSchema>

export interface StylePreset {
  id: string
  label: string
  /** 一段中文风格提示词：光线/色调/质感/镜头语言，不写具体人物 */
  prompt: string
}

export const STYLE_PRESETS: readonly StylePreset[] = [
  {
    id: 'realistic',
    label: '真人写实',
    prompt: '全剧风格：真人写实摄影，自然光与真实肤质，克制调色，浅景深电影镜头，细节清晰，不要插画感。'
  },
  {
    id: 'ancient-soft',
    label: '古偶柔光',
    prompt: '全剧风格：古装偶像剧柔光，低对比柔焦，暖金与青灰配色，细腻发丝与丝绸质感，唯美氛围。'
  },
  {
    id: 'korean-idol',
    label: '韩系高颜值',
    prompt: '全剧风格：韩系偶像剧质感，干净通透的肤色，柔和冷调，浅景深，现代时尚造型，画面高级干净。'
  },
  {
    id: 'modern-cn',
    label: '国产现代剧',
    prompt: '全剧风格：国产都市剧写实质感，生活化光线，真实家居与街景，自然色彩，不过度磨皮。'
  },
  {
    id: 'film-grain',
    label: '电影胶片',
    prompt: '全剧风格：电影胶片质感，轻微颗粒，低饱和暖褐色调，宽银幕构图，真实光影层次。'
  },
  {
    id: '2d-comic',
    label: '2D 国漫',
    prompt: '全剧风格：2D 国漫插画，干净线稿与平涂上色，柔和阴影，统一色彩设定，人物边缘清晰。'
  },
  {
    id: '3d-fantasy',
    label: '3D 中国奇幻',
    prompt: '全剧风格：3D 中国奇幻动画，柔和体积光，材质细腻，国风造型，画面干净通透。'
  },
  {
    id: '3d-real',
    label: '3D 写实',
    prompt: '全剧风格：3D 写实渲染，PBR 材质，真实皮肤与布料，柔和棚拍光，细节清晰。'
  }
]

export function findStylePreset(id: string): StylePreset | undefined {
  return STYLE_PRESETS.find((preset) => preset.id === id)
}

/** 生图时拼在提示词最前面的风格前缀；没有风格返回空串。 */
export function stylePrefix(style?: StoryStyle | null): string {
  const text = (style?.prompt ?? '').trim()
  return text ? `${text}` : ''
}
