export const PROJECT_DIRS = [
  '剧本',
  '剧本/迭代',
  '素材/人设图',
  '素材/场景图',
  '素材/导入',
  '视频素材输出',
  '视频素材输出/_历史版本',
  '视频素材输出/_测试留档',
  '提示词',
  '报告',
  '.director/logs'
] as const

export const PROJECT_GITIGNORE = `# 二进制与媒体默认不入库（ADR-007），走 报告/媒体清单.json
素材/
视频素材输出/
*.mp4
*.mov
*.mkv
*.wav
*.png
*.jpg
*.jpeg
*.webp

# 项目运行数据
.director/app.db*
.director/logs/

# 系统
Thumbs.db
.DS_Store
`

export const INITIAL_MEDIA_MANIFEST = '[]\n'
