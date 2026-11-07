/**
 * 道具图的提示词规整：抽取出来的道具描述常带场景（「摊在木质茶几上」），
 * 道具图只该出现物品本身，因此在同步资产时就去掉环境从句，生成时再补隔离约束。
 */

const ENV_PATTERN = /(桌|茶几|台面|地面|地板|墙面|背景|摊在|放在|摆在|置于|搁在|挂在|铺在|窗外|室内|室外|场景|环境)/

export const PROP_ISOLATION_CONSTRAINT =
  '画面只画这一件物品本身：纯白或透明背景，物品居中悬空展示；不要桌面、家具、地面、墙面、环境、人物、手、文字、水印，物品不要放在任何东西上'

/** 去掉带环境/摆放信息的从句，保留外观、材质、年代等描述。 */
export function sanitizePropPrompt(prompt: string): string {
  const text = prompt.trim()
  if (!text) return ''
  const clauses = text
    .split(/[；;。，,]/)
    .map((c) => c.trim())
    .filter(Boolean)
  const kept = clauses.filter((c) => !ENV_PATTERN.test(c))
  return (kept.length ? kept.join('，') : text).trim()
}

/** 生成用提示词：清洗后的描述 + 强制隔离约束（总是追加，避免旧描述把桌子带回画面）。 */
export function buildPropPrompt(prompt: string): string {
  const text = sanitizePropPrompt(prompt)
  if (!text) return PROP_ISOLATION_CONSTRAINT
  if (text.includes(PROP_ISOLATION_CONSTRAINT)) return text
  return `${text}；${PROP_ISOLATION_CONSTRAINT}`
}
