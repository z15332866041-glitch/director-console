# TICKET-018：提示词模板引擎（四套风格 + 槽位渲染）

- 所属模块：M2 提示词
- 里程碑：M3 ｜ 优先级：P0 ｜ 预算：M
- 依赖：017
- 状态：✅ Done（2026-11-03）

## 1. 目标

用当前分镜渲染四套风格模板（H3 / Seedance 2.0 / 2.5 / neutral），输出每段提示词文件；变量缺失必须报错，不产出半成品。

## 2. 技术方案要点

- 模板：`templates/styles/<id>/{template.md,meta.json}`，占位符 `{{var}}` 共 9 个（aspect/refImages/durationSec/contentSec/leadInSec/tailOutSec/shotList/dialogueLines/styleNotes）。
- 渲染器：`packages/core/src/prompt.ts`，纯函数；未提供变量 → 收集 missing 并保留占位符，服务层报 `VALIDATION`。
- 服务：读 project.aspect + segment/shot；`shotList` 带段内累计时间码；台词标注“开口”；输出 `提示词/段-XXX.md` 并提交。
- 模板目录解析：`DC_TEMPLATES_DIR` → 开发目录 → 打包 `resources/templates/styles`。
- UI：提示词页选风格、渲染、按段展开预览。

## 3. 验收标准（DoD）

- [x] 四套模板可列出（id/显示名/版本）
- [x] 按段渲染 9 个变量，输出无 `{{` 残留
- [x] 变量缺失 → `VALIDATION`，不写半成品
- [x] `提示词/段-XXX.md` 落盘并自动提交
- [x] 未知风格 → `NOT_FOUND`
- [x] 3 个服务测试 + 3 个渲染器单测；check/build/smoke 通过
- [!] 打包时需把 `templates/` 加进 extraResources（047 处理）

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 19:11 | `prompt.ts` 渲染器 + 3 单测 | core 18 测试通过 |
| 2026-11-03 19:12 | `promptService` + 3 测试 | 通过 |
| 2026-11-03 19:13 | prompt IPC、提示词页、App 路由 | check/build/smoke 通过 |

## 5. 会话摘要

模板引擎落地：9 变量渲染、段内时间码、台词/参考图槽位、缺失变量报错；四套风格可切换；输出到 `提示词/段-XXX.md`。打包资源路径待 047 配置。
