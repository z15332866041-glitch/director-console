# TICKET-015：分镜编辑表格 + 虚拟滚动 + focus trap

- 所属模块：M3 分镜
- 里程碑：M2 ｜ 优先级：P0 ｜ 预算：M
- 依赖：014
- 状态：✅ Done（2026-11-03；focus trap 已实现但未自动化）

## 1. 目标

分镜表可编辑（景别/机位/画面/台词/说话人/时长，增删行），保存时自动重排；大表用虚拟滚动；弹层补 focus trap。

## 2. 技术方案要点

- `storyboard.get`：按段号/镜号读 segment+shot。
- `storyboard.save`：整表提交 → `planSegments` 重新装段 → 事务重建 segment/shot → 写 `剧本/分镜.json` → 提交。
- 虚拟滚动：`VirtualList` + `visibleRange`（固定行高 36、可视 460、overscan 6），只渲染窗口行；列表末尾 clamp。
- focus trap：Modal 打开时记录原焦点、聚焦首个可聚焦元素、Tab/Shift+Tab 循环、关闭还原。

## 3. 验收标准（DoD）

- [x] 表格可增删改镜头字段
- [x] 1000 行虚拟滚动窗口计算正确（3 个单测：起始/跟随/末尾 clamp）
- [x] 保存自动重排并落库、写文件、提交
- [x] 空表/单镜超窗 → `VALIDATION`
- [x] Modal Esc/遮罩关闭 + focus trap（未自动化，手工验收）
- [x] `pnpm run check` 通过；build/smoke 通过

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 19:02 | `get/save` + IPC + 虚拟表格 + focus trap | 4 个 service 测试通过 |
| 2026-11-03 19:04 | `visibleRange` 抽纯函数 + 3 单测；修复末尾越界 | check 绿；build/smoke 通过 |

## 5. 会话摘要

分镜表可编辑并保存重排；虚拟滚动只渲染窗口行（1000 行窗口 ~25 行）；Modal 补了 focus trap。遗留：focus trap 与虚拟滚动的真实交互未做浏览器自动化。
