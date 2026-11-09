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

/** 风格分类：真人 / 2D / 3D；收藏是用户自己的分组，不写进预设 */
export type StyleCategory = 'live' | '2d' | '3d'

export interface StylePreset {
  id: string
  label: string
  category: StyleCategory
  /** 一段中文风格提示词：光线/色调/质感/镜头语言，不写具体人物 */
  prompt: string
}

export const STYLE_CATEGORIES: { id: StyleCategory; label: string }[] = [
  { id: 'live', label: '真人' },
  { id: '2d', label: '2D' },
  { id: '3d', label: '3D' }
]

export const STYLE_PRESETS: readonly StylePreset[] = [
  { id: 's01', label: '古偶柔光滤镜风', category: 'live', prompt: '古装偶像剧柔光滤镜，低对比柔焦，暖金与青灰配色，丝绸与发丝细腻质感，唯美氛围' },
  { id: 's02', label: '韩系高颜值偶像剧风', category: 'live', prompt: '韩系偶像剧质感，干净通透肤色，柔和冷调，浅景深，现代时尚造型，画面高级干净' },
  { id: 's03', label: '国产高颜值现代偶像风', category: 'live', prompt: '国产现代偶像剧画风，明亮干净的城市光线，精致妆容与服装，中景构图，色彩清爽' },
  { id: 's04', label: '日系高颜值恋爱剧风', category: 'live', prompt: '日系恋爱剧质感，淡雅低饱和，柔白高光，自然柔光，清新通透，轻微过曝' },
  { id: 's05', label: '美式高颜值偶像剧风', category: 'live', prompt: '美式青春偶像剧质感，明快饱和，硬朗轮廓光，洛杉矶阳光感，时尚造型，画面干净' },
  { id: 's06', label: '精品古装偶像剧风', category: 'live', prompt: '精品古装剧电影质感，写实布料与金属细节，庄重对称构图，柔和侧光，低饱和古雅色调' },
  { id: 's07', label: '国漫二次元常用风格', category: '2d', prompt: '国漫二次元画风，干净线稿，平涂上色，柔和双层阴影，统一色彩设定，人物边缘清晰' },
  { id: 's08', label: '半写实精致CG渲染', category: '3d', prompt: '半写实CG渲染，精细皮肤与布料材质，柔和棚拍光，次表面散射，细节清晰，干净背景' },
  { id: 's09', label: '千禧年代国产剧风', category: 'live', prompt: '千禧年代国产剧质感，轻微录像带噪点，朴素布景与灯光，暖黄偏绿的年代色调，写实生活氛围' },
  { id: 's10', label: '美式复古好莱坞', category: 'live', prompt: '美式复古好莱坞电影质感，暖金色调，经典三点布光，胶片颗粒，宽银幕构图，年代服装' },
  { id: 's11', label: '韩剧都市柔光', category: 'live', prompt: '韩剧都市柔光，通透冷白肤色，柔和顶光与窗光，浅景深，克制调色，都市室内现代陈设' },
  { id: 's12', label: '国漫3D高清渲染风', category: '3d', prompt: '国漫3D高清渲染，细腻布料与发丝，柔和体积光，国风造型，干净通透，材质层次分明' },
  { id: 's13', label: '国产都市写实风', category: 'live', prompt: '国产都市写实，生活化自然光，真实家居与街景，自然肤色不过度磨皮，克制饱和，纪实质感' },
  { id: 's14', label: '日本昭和动漫风', category: '2d', prompt: '日本昭和年代动漫风，复古赛璐璐上色，偏黄旧胶片色，粗颗粒阴影，手绘线条，怀旧色调' },
  { id: 's15', label: '黑白水墨国画风格', category: '2d', prompt: '黑白水墨国画，宣纸质地，浓淡墨色晕染，大量留白，毛笔笔锋，意境留白构图' },
  { id: 's16', label: '中式志怪电影感', category: 'live', prompt: '中式志怪电影感，昏暗低照度，青绿与烛火色，雾气弥漫，冷峻写实光影，压抑氛围' },
  { id: 's17', label: '年代乡土生活剧', category: 'live', prompt: '年代乡土生活剧质感，土黄与灰褐色调，简陋室内陈设，自然侧光，朴素衣着，纪实氛围' },
  { id: 's18', label: '东方写意武侠江湖电影风格', category: 'live', prompt: '东方写意武侠电影，山雾与竹林，飘逸衣袂，冷青色调，长焦压缩空间，写意留白' },
  { id: 's19', label: '欧美超现实游戏CG渲染风格', category: '3d', prompt: '欧美超现实游戏CG渲染，强烈对比布光，金属与皮革材质高光，宏大场景，画面张力强' },
  { id: 's20', label: '歌剧魅影喜剧复古风', category: 'live', prompt: '复古舞台剧质感，剧院红与金色，戏剧化聚光，华丽服装，舞台幕布背景，夸张表演感' },
  { id: 's21', label: '复古Y2K潮流风', category: 'live', prompt: 'Y2K千禧潮流风，金属反光与荧光色，高饱和，闪光灯直打，塑料质感配饰，潮流街头感' },
  { id: 's22', label: '邵氏武侠电影风', category: 'live', prompt: '邵氏武侠电影风，浓烈高饱和色块，硬朗打光，布景式内景，胶片颗粒，招式定格感' },
  { id: 's23', label: '复古DV质感风', category: 'live', prompt: '复古DV家庭录像质感，低分辨率噪点，轻微色彩溢出，自动曝光漂移，真实生活场景' },
  { id: 's24', label: '美式成人卡通角色3D渲染', category: '3d', prompt: '美式成人向3D卡通渲染，夸张五官比例，厚重皮肤质感，强轮廓光，暗调画面，成人动画气质' },
  { id: 's25', label: '美式同人动漫艺术风', category: '2d', prompt: '美式同人动漫插画，粗线稿，高饱和平涂，夸张表情，动态构图，漫画分镜感' },
  { id: 's26', label: '中国神话描金风格', category: '3d', prompt: '中国神话描金风格，金色描边与祥云纹样，浓重红金配色，神性光环，立体浮雕质感' },
  { id: 's27', label: '美式黑暗插画风格', category: '2d', prompt: '美式黑暗插画，粗重墨线与大块暗调，高对比光斑，阴郁氛围，手绘厚重质感' },
  { id: 's28', label: '复古哥特暗黑漫画', category: '2d', prompt: '复古哥特暗黑漫画，细密排线，冷灰与暗红，高耸建筑与尖顶，阴冷光影，压抑氛围' },
  { id: 's29', label: '黑白漫画书风格', category: '2d', prompt: '黑白漫画书风格，网点纸纹理，清晰墨线，强对比阴影，分镜格子感，印刷质感' },
  { id: 's30', label: '暗黑奇幻原画概念美术', category: '2d', prompt: '暗黑奇幻概念原画，厚涂笔触，冷蓝与暗紫，雾气与废墟，史诗构图，电影概念设计感' },
  { id: 's31', label: '皮克斯3D卡通渲染风', category: '3d', prompt: '皮克斯风格3D卡通渲染，圆润造型，柔和全局光照，明亮饱和配色，细腻布料，亲和力强' },
  { id: 's32', label: '欧美扁平儿童插画风', category: '2d', prompt: '欧美扁平儿童插画，纯色块与圆润形状，无阴影或极简阴影，明亮柔和配色，简洁构图' },
  { id: 's33', label: '复古蒸汽波插画风格', category: '2d', prompt: '复古蒸汽波插画，粉紫渐变与网格线，复古电脑图形，太阳与棕榈剪影，霓虹光晕，迷幻复古' },
  { id: 's34', label: '3D美式卡通游戏美术', category: '3d', prompt: '3D美式卡通游戏美术，厚实材质与夸张造型，硬朗边缘光，饱和配色，游戏内渲染质感' },
  { id: 's35', label: '高清3D真实渲染风格', category: '3d', prompt: '高清3D真实渲染，物理准确材质，真实皮肤毛孔，柔和棚拍光，浅景深，产品级细节' },
  { id: 's36', label: '简洁插画风格', category: '2d', prompt: '简洁扁平插画，极简线条与色块，大面积留白，柔和低饱和配色，现代设计感' },
  { id: 's37', label: '国产悬疑冷调风格', category: 'live', prompt: '国产悬疑冷调，青蓝灰低饱和，硬质冷光，高对比阴影，大量夜景与雨，压抑质感' },
  { id: 's38', label: '3D西方卡通风格的绘制', category: '3d', prompt: '3D西方卡通风格，夸张比例与圆滑造型，明快色彩，柔和描边，动画电影质感' },
  { id: 's39', label: '高品质动画渲染风格', category: '3d', prompt: '高品质动画渲染，细腻材质与柔和体积光，饱和而不刺眼，干净背景，电影级构图' },
  { id: 's40', label: '王家卫港夜迷离电影风', category: 'live', prompt: '港夜迷离电影风，浓郁霓虹与绿红交织，慢门光斑，烟雾与雨气，浅景深，情绪化构图' },
  { id: 's41', label: '美式复古影视风格', category: 'live', prompt: '美式复古影视质感，暖褐与橙红色调，胶片颗粒，硬朗侧光，年代道具与服装' },
  { id: 's42', label: '美国游戏概念艺术风格', category: '2d', prompt: '美式游戏概念艺术，厚涂光影，史诗场景规模，冷暖对撞，笔触明确，概念设计感' },
  { id: 's43', label: 'JOJO日系漫画风格', category: '2d', prompt: 'JOJO式日系漫画风格，粗犷墨线，强对比阴影，夸张肌肉与姿态，拟声字感的动势，高饱和撞色' },
  { id: 's44', label: '黑白水墨风格', category: '2d', prompt: '黑白水墨，大面积留白，墨色浓淡层次，笔锋飞白，极简构图，东方意境' },
  { id: 's45', label: '现实悬疑冷调风格', category: 'live', prompt: '现实悬疑冷调，灰蓝低饱和，冷静写实布光，真实家居与街景，克制构图，压迫感' },
  { id: 's46', label: '复古波普艺术风格', category: '2d', prompt: '复古波普艺术，高饱和撞色，粗黑轮廓，网点与色块拼接，平面化构图，海报感' },
  { id: 's47', label: '90年代写实电影风格', category: 'live', prompt: '90年代写实电影质感，低饱和暖调，胶片颗粒与轻微柔焦，自然光，朴素年代场景' },
  { id: 's48', label: '霓虹赛博电影风格', category: 'live', prompt: '霓虹赛博电影风，青紫与品红霓虹，湿地反光，浓雾与烟，高对比硬光，未来都市夜景' },
  { id: 's49', label: '工业电影风格', category: 'live', prompt: '工业电影质感，冷灰金属色，厂房与管道，硬质顶光与烟尘，粗粝纹理，压抑氛围' },
  { id: 's50', label: '复古叙事电影风格', category: 'live', prompt: '复古叙事电影质感，暖褐色调，柔和自然光，胶片颗粒，怀旧构图，年代生活气息' },
  { id: 's51', label: '咒术回战少年漫画风格', category: '2d', prompt: '少年热血漫画风格，粗重墨线，强烈速度线与冲击感，高对比阴影，夸张透视' },
  { id: 's52', label: '科技感电影风格', category: 'live', prompt: '科技感电影质感，冷白与青蓝，玻璃与金属反光，洁净空间，精确对称构图，未来感' },
  { id: 's53', label: '粘土动画风格', category: '3d', prompt: '粘土定格动画质感，手工捏塑痕迹，柔和棚光，细腻指纹与凹凸，暖色背景，童趣造型' },
  { id: 's54', label: '3D厚涂风格', category: '3d', prompt: '3D厚涂风格，笔触堆叠感，厚重颜料质感，强光影塑形，饱和中间调，艺术化渲染' },
  { id: 's55', label: '3D盲盒涂装风格', category: '3d', prompt: '3D盲盒手办涂装风，光滑树脂质感，圆润比例，均匀棚光，干净纯色背景，工业化涂装' },
  { id: 's56', label: '宫斗权谋冷峻风格', category: 'live', prompt: '宫斗权谋冷峻风，深红与墨金色，对称稳重构图，昏暗烛光，厚重织物与刺绣，压迫感' },
  { id: 's57', label: '日式青春胶片风格', category: 'live', prompt: '日式青春胶片，淡青与米白，柔和自然光，轻微过曝，颗粒质感，青春氛围' },
  { id: 's58', label: '复古city pop风格', category: '2d', prompt: '复古city pop插画，紫粉与青蓝渐变，霓虹与网格，夜景城市，平面化人物，怀旧都市感' },
  { id: 's59', label: '复古科幻原子朋克风格', category: '3d', prompt: '复古科幻原子朋克，50年代未来主义造型，铬金属与圆角，青绿与橘红配色，放射状构图' },
  { id: 's60', label: '90年代港片风格', category: 'live', prompt: '90年代港片质感，偏黄绿色调，浓重阴影，硬朗侧光，胶片颗粒，市井场景' },
  { id: 's61', label: '荒野电影风格', category: 'live', prompt: '荒野电影质感，土黄与灰褐，广袤自然光，硬质高光，粗粝地面纹理，孤独构图' },
  { id: 's62', label: '韩国冷淡电影风格', category: 'live', prompt: '韩国冷淡电影风，灰蓝低饱和，冷白荧光，克制构图，疏离氛围，安静空间' },
  { id: 's63', label: '复古电影摄影风格', category: 'live', prompt: '复古电影摄影质感，暖金色调，柔和光晕，胶片颗粒，经典三分构图，年代质感' },
  { id: 's64', label: '复古战争电影风格', category: 'live', prompt: '复古战争电影质感，土黄与铁灰，烟尘与泥地，硬质阳刚侧光，胶片颗粒，沉重氛围' },
  { id: 's65', label: '3D卡通微缩景观风格', category: '3d', prompt: '3D卡通微缩景观，玩具模型质感，移轴浅景深，柔和棚光，精致细节，可爱比例' },
  { id: 's66', label: '荒诞高调白色色调电影风格', category: 'live', prompt: '高调白色调电影风，大面积过曝白，极简陈设，冷调淡青，荒诞疏离感，干净构图' },
  { id: 's67', label: '3D卡通渲染风格', category: '3d', prompt: '3D卡通渲染，圆滑造型，柔和阴影，明快配色，干净背景，动画电影质感' },
  { id: 's68', label: 'UE5写实渲染风格', category: '3d', prompt: 'UE5写实渲染，物理准确光照与材质，高精度细节，体积雾，环境光遮蔽，次时代画质' },
  { id: 's69', label: '动漫三渲二风格', category: '3d', prompt: '动漫三渲二风格，3D模型配2D描边与平涂上色，清晰轮廓，赛璐璐阴影，动画质感' },
  { id: 's70', label: '超现实3D渲染风格', category: '3d', prompt: '超现实3D渲染，非常规比例与悬浮构图，梦幻渐变光，光滑材质，奇观感' },
  { id: 's71', label: '二次元概念艺术风格', category: '2d', prompt: '二次元概念艺术，精致线稿与柔和上色，氛围光晕，远景场景概念，日系插画质感' },
  { id: 's72', label: '好莱坞黑白电影风格', category: 'live', prompt: '好莱坞黑白电影质感，银盐颗粒，硬朗明暗对比，经典布光，宽银幕构图，年代感' },
  { id: 's73', label: '暗黑调厚涂风格插画', category: '2d', prompt: '暗黑调厚涂插画，厚重笔触，深冷色调，强边缘光，压抑氛围，概念艺术质感' },
  { id: 's74', label: '中国神话风格', category: '3d', prompt: '中国神话风格，金红配色与祥云纹样，飘带与光环，宏大神话场景，庄严构图' },
  { id: 's75', label: '二维卡通插画风格', category: '2d', prompt: '二维卡通插画，干净线条与平涂，柔和阴影，明亮配色，友好造型，平面构图' },
  { id: 's76', label: '像素风', category: '2d', prompt: '像素风格，低分辨率像素块，有限配色，复古游戏画面质感，硬边缘，8bit 氛围' },
  { id: 's77', label: '高质量2D热血漫画风格', category: '2d', prompt: '高质量2D热血漫画，清晰墨线，速度线与冲击构图，高饱和上色，夸张动势' },
  { id: 's78', label: '3D国风高清渲染风格', category: '3d', prompt: '3D国风高清渲染，国风造型与纹样，细腻布料，柔和体积光，青绿与朱红，高级质感' },
  { id: 's79', label: '定格动画风格', category: '3d', prompt: '定格动画质感，手工模型与布景，微缩场景，柔和棚光，细微抖动感，材质真实' },
  { id: 's80', label: '3D游戏渲染风格', category: '3d', prompt: '3D游戏渲染质感，实时渲染光影，清晰材质，硬朗边缘光，游戏内画面感' },
  { id: 's81', label: '东方水墨画风', category: '2d', prompt: '东方水墨画风，宣纸纹理，墨色浓淡与飞白，留白构图，淡彩点缀，文人意境' },
  { id: 's82', label: '3D中国奇幻动画风', category: '3d', prompt: '3D中国奇幻动画，国风奇幻场景，柔和体积光，细腻材质，仙气氛围，通透画面' },
  { id: 's83', label: '上美画风', category: '2d', prompt: '上海美术电影制片厂画风，中国动画学派手绘质感，线条流畅，平涂上色，民族化造型，复古动画感' },
  { id: 's84', label: '复古肌理迷幻插画风格', category: '2d', prompt: '复古迷幻插画，粗糙纸张肌理，高饱和撞色，扭曲有机形状，复古印刷质感，梦幻氛围' },
  { id: 's85', label: '3D人物简约卡通风格', category: '3d', prompt: '3D简约卡通人物，简化造型与圆润体块，柔和纯色背景，均匀棚光，现代感' }
]

export function findStylePreset(id: string): StylePreset | undefined {
  return STYLE_PRESETS.find((preset) => preset.id === id)
}

/** 生图时拼在提示词最前面的风格前缀；没有风格返回空串。 */
export function stylePrefix(style?: StoryStyle | null): string {
  const text = (style?.prompt ?? '').trim()
  return text ? `${text}` : ''
}
