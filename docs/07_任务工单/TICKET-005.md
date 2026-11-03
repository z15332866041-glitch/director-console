# TICKET-005：项目目录骨架 + Git 服务（自动提交 / 媒体清单）

- 所属模块：底座 / M1 项目管理
- 需求来源：策划案 §3.1；01 §1.2；05 §6.5；ADR-002 / ADR-007
- 里程碑：M0
- 优先级：P0
- 上下文预算：M（≤25k）
- 依赖工单：004
- 分支：`t005-workspace-git`
- 状态：☐ Todo

## 1. 目标

新建项目时按模板生成完整目录骨架、`git init` 并完成初始提交；之后每个“有意义的变化”可由服务层一键自动提交；媒体文件不进 Git，改由 `报告/媒体清单.json` 记录。项目文件夹整体拷走仍可打开（DoD 2）。

## 2. 范围内 / 范围外

- 范围内：
  - `main/services/workspaceService.ts`：建骨架、校验、`git init`、`commit(message)`、`tag(name)`、`status()`
  - `templates/project-skeleton.json`：默认目录与占位文件（用户可编辑覆盖）
  - `.gitignore` 生成（排除 `视频素材输出/`、`素材/导入/`、`*.mp4`、`*.png` 大图？）
  - `report/mediaManifest.ts`：扫描媒体 → 写 `报告/媒体清单.json`（路径/哈希/大小/来源/成本）
  - IPC：`dc:project:create` 时联动建骨架（004 的 create 扩展）
- 范围外：
  - 具体业务文件的写入与提交时机（后续工单各自调用 `commit()`）
  - Git LFS（默认不做，ADR-007）
  - 项目切换 UI（007/后续）

## 3. 必读片段（≤6 处）

| # | 文件 | 读什么 |
|---|---|---|
| 1 | 策划案 `§3.1` | 默认目录骨架 + Git 策略 + 提交信息模板 |
| 2 | `docs/01_架构设计.md#1.2` | 仓库内目录与项目内目录的区别 |
| 3 | `docs/05_发布与运维.md#6.5` | 数据与迁移、可移植性 |
| 4 | `docs/06_风险与决策日志.md#ADR-007` | 二进制不入库的理由与例外 |

## 4. 依赖摘要

- 004：`projectService.create` 已能建 `.director/app.db`；本单在其后追加“建骨架 + git init + 初始提交”，顺序不可反。

## 5. 技术方案要点

- 目录模板（策划案 §3.1）落为 JSON，支持 `{projectName}` 占位；缺省内置常量。
- `git init` 用 `simple-git`；提交信息模板 `[阶段] 动作: 摘要`，阶段枚举：`①项目 ②剧本 ③分镜 ④提示词 ⑤资产 ⑥生成 ⑦审批 ⑧导出`。
- 自动提交防抖：同一 5 秒内的多次变更合并为一次提交（避免碎提交）。
- 未安装 Git 时：不阻断建项目，返回 `GIT_UNAVAILABLE` 警告，UI 横幅提示，自动提交降级为“关闭”。
- `.gitignore` 至少包含：`视频素材输出/`、`素材/导入/`、`*.mp4`、`*.mov`、`*.wav`、`*.png`（除非 `素材/人设图/.keep` 允许）、`.director/app.db*`、`.director/logs/`、`.director/密钥*`。
- 媒体清单字段：`{file,relPath,sha256,bytes,kind,source,cost,createdAt}`；写入前排序，保证 diff 稳定。

## 6. 任务步骤

1. 写骨架 JSON + `ensureSkeleton(projectPath)`（已存在则只补缺，不覆盖用户文件）。
2. 实现 `git.init()`、`initialCommit()`、`commit(phase, action, summary)`、`tag(name)`。
3. 生成 `.gitignore` 与 `报告/媒体清单.json`（初始空数组 + 头注释）。
4. 扩展 `dc:project:create` 流程：建库 → 建骨架 → git init → 初始提交 → 返回 `{project, warnings[]}`。
5. 拷贝测试：把建好的项目目录复制到临时路径 → `open` 成功、`status()` 正常、`媒体清单` 可读。
6. 单测：骨架幂等、gitignore 内容断言、无 Git 环境降级、媒体清单哈希正确（小文件造数）。

## 7. 验收标准（DoD）

- [ ] 新项目目录与策划案 §3.1 完全一致（含 `迭代/`、`_历史版本/`、`_测试留档/`、`.director/`）
- [ ] `git log` 有初始提交，信息符合模板
- [ ] `git status` 干净（骨架文件已入库、媒体与 DB 被忽略）
- [ ] 目录整体复制到新路径后可打开（DoD 2）
- [ ] 无 Git 环境：项目可建，返回 `GIT_UNAVAILABLE` 警告，不抛异常
- [ ] 媒体清单对同一文件重复扫描哈希稳定、顺序稳定
- [ ] 骨架已存在时不覆盖用户改过的文件
- [ ] `pnpm check` 通过

## 8. 验证命令

```bash
pnpm --filter @dc/desktop test -- workspace git
pnpm typecheck && pnpm lint
pnpm dev   # 手工：建项目 → 目录树/ git log / git status / 拷贝打开
```

## 9. 风险与注意

- 不要在骨架函数里写死绝对路径；全部基于 `projectPath` 拼接。
- 提交前必须确认媒体文件被 ignore，否则一次抽卡就会把仓库撑大。
- 复制项目到新路径后，DB 内记录的绝对路径会失效：打开时做“路径自愈”（以当前路径为准，更新 DB），并写日志。
- 项目名含 Windows 非法字符（`<>:"/\|?*`）要提前拒绝并提示。

## 10. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
|  |  |  |

## 11. 会话摘要

<!-- 写清：骨架是否与策划案一致、git 降级行为、路径自愈实现位置 -->
