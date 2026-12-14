export type PromptStyleId = 'minimax-h3' | 'minimax-h3-infoflow' | 'seedance-2.0' | 'seedance-2.5' | 'neutral'

export type RefSyntax = 'at-image' | 'image-number' | 'none'

export interface StyleSection {
  key: string
  label: string
  required: boolean
  hint?: string
}

export interface PromptStyle {
  id: PromptStyleId
  displayName: string
  provider: string
  model: string
  officialDocUrl?: string
  version: string
  refSyntax: RefSyntax
  dialoguePolicy: 'in-prompt' | 'silent'
  audioRef: 'supported' | 'workflow-dependent' | 'none'
  sections: StyleSection[]
  templateBody: string
  constraints: string[]
}

export interface PromptStyleValidation {
  styleId: PromptStyleId
  ok: boolean
  missingSections: string[]
  warnings: string[]
}

export const BUILTIN_PROMPT_STYLES: Record<PromptStyleId, PromptStyle> = {
  'minimax-h3': {
    id: 'minimax-h3',
    displayName: 'MiniMax H3（六段式）',
    provider: 'runninghub',
    model: 'MiniMax-H3',
    officialDocUrl: 'https://platform.minimax.cn/docs/guides/video-generation',
    version: '2026-11-v2',
    refSyntax: 'at-image',
    dialoguePolicy: 'in-prompt',
    audioRef: 'workflow-dependent',
    sections: [
      { key: 'materials', label: '素材定义', required: true },
      { key: 'preserve', label: '保留关系', required: true },
      { key: 'timeline', label: '分镜时间轴', required: true },
      { key: 'dialogue', label: '台词', required: false },
      { key: 'ambience', label: '环境声', required: false },
      { key: 'music', label: '配乐', required: false }
    ],
    templateBody: '',
    constraints: ['参考图用 <Picture N> 精准绑定角色/场景/道具', '对白按真实情绪与语气驱动，不写死平静', '纯实拍无字画面，避免字幕反向触发词']
  },
  'minimax-h3-infoflow': {
    id: 'minimax-h3-infoflow',
    displayName: 'MiniMax H3（信息流推销专用）',
    provider: 'runninghub',
    model: 'MiniMax-H3',
    officialDocUrl: 'https://platform.minimax.cn/docs/guides/video-generation',
    version: '2026-11',
    refSyntax: 'at-image',
    dialoguePolicy: 'in-prompt',
    audioRef: 'workflow-dependent',
    sections: [
      { key: 'materials', label: '素材定义', required: true },
      { key: 'preserve', label: '保留关系', required: true },
      { key: 'timeline', label: '分镜时间轴', required: true },
      { key: 'dialogue', label: '台词', required: false },
      { key: 'ambience', label: '环境声', required: false },
      { key: 'music', label: '配乐', required: false }
    ],
    templateBody: '',
    constraints: ['信息流主播直视镜头推销表现，面部表情饱满', '对白高能量快节奏推销语气，重音砸在钩子/卖点/价格/催单', '紧切镜零留白，纯实拍无字画面']
  },
  'seedance-2.0': {
    id: 'seedance-2.0',
    displayName: 'Seedance 2.0（分节式）',
    provider: 'seedance',
    model: 'Seedance 2.0',
    officialDocUrl: 'https://docs.volcengine.com/docs/ark/seedance-2-5-prompt-guide',
    version: '2026-10',
    refSyntax: 'image-number',
    dialoguePolicy: 'in-prompt',
    audioRef: 'supported',
    sections: [
      { key: 'materials', label: '参考素材映射', required: true },
      { key: 'shot', label: '镜头与画面', required: true },
      { key: 'action', label: '动作与表演', required: true },
      { key: 'audio', label: '音频与字幕约束', required: true }
    ],
    templateBody: '',
    constraints: ['参考图用“图片1/图片2”指代', '台词只用本段说话人', '画面禁字幕']
  },
  'seedance-2.5': {
    id: 'seedance-2.5',
    displayName: 'Seedance 2.5（分节式 + 视频约束）',
    provider: 'seedance',
    model: 'Seedance 2.5',
    officialDocUrl: 'https://docs.volcengine.com/docs/ark/seedance-2-5-prompt-guide',
    version: '2026-10',
    refSyntax: 'image-number',
    dialoguePolicy: 'in-prompt',
    audioRef: 'supported',
    sections: [
      { key: 'materials', label: '参考素材映射', required: true },
      { key: 'shot', label: '镜头与画面', required: true },
      { key: 'action', label: '动作与表演', required: true },
      { key: 'audio', label: '音频与字幕约束', required: true },
      { key: 'constraints', label: '【视频约束】', required: true }
    ],
    templateBody: '',
    constraints: ['单段 ≤30s，参考素材 ≤50', '台词只生成人声音频、禁止背景音乐', '画面禁字幕']
  },
  neutral: {
    id: 'neutral',
    displayName: '无倾向通用格式',
    provider: 'generic',
    model: 'generic',
    version: '1',
    refSyntax: 'none',
    dialoguePolicy: 'in-prompt',
    audioRef: 'none',
    sections: [
      { key: 'subject', label: '主体', required: true },
      { key: 'action', label: '动作', required: true },
      { key: 'scene', label: '场景', required: true },
      { key: 'camera', label: '镜头', required: true },
      { key: 'light', label: '光线', required: true },
      { key: 'style', label: '风格', required: true }
    ],
    templateBody: '',
    constraints: ['不绑定任何厂商语法', '未选择风格时使用']
  }
}

export function validatePromptStyle(
  style: PromptStyle,
  text: string
): PromptStyleValidation {
  const missing = style.sections
    .filter((s) => s.required)
    .filter((s) => !text.includes(s.label))
    .map((s) => s.key)
  const warnings: string[] = []
  if (style.refSyntax === 'at-image' && text.includes('@图片') === false) {
    warnings.push('未发现 @图片N 引用，请确认参考图指代')
  }
  if (style.dialoguePolicy === 'silent' && text.includes('台词')) {
    warnings.push('该风格不应包含台词')
  }
  return { styleId: style.id, ok: missing.length === 0, missingSections: missing, warnings }
}

