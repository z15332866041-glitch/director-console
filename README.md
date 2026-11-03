# 导演台（Director Console）

一款 Windows 单机桌面应用：把「剧本 → 分镜 → 提示词 → 素材 → 视频 → 验收」固化成可视化流水线。
**Agent 执行，人决策。** 导演台只负责“生成到能剪”，成片由用户在剪映/达芬奇完成。

- 需求基线：[`导演台需求策划案-v1.0.md`](导演台需求策划案-v1.0.md)（v1.0 冻结）
- 工作流入口：**[`docs/INDEX.md`](docs/INDEX.md)** ← 任何会话从这里开始
- 工作流模板来源：[`软件项目工作流文档模板.md`](软件项目工作流文档模板.md)

## 当前状态（2026-11-03）

| 项 | 状态 |
|---|---|
| 需求 | v1.0 + 增补（模型感知提示词，ADR-008） |
| 工作流文档 | 已建立（00–08 + 48 张工单排期 + Sprint 0 工单展开） |
| 代码 | Sprint 0 完成（001–007：骨架/契约/主进程/项目库/Git/密钥/UI 基座），下一张 008 |
| 决策 | 技术栈 Electron + React + TS + Python sidecar；图片 Agnes + OpenAI；视频 RunningHub(H3) + 字节 Seedance；语料 `D:\工作\短剧素材\智启泽州\素材` |
| 当前工单 | `docs/07_任务工单/TICKET-008.md`（剧本导入 txt/md） |

## 启动（Windows 必须注意盘符）

**双击 `启动开发.cmd`**（推荐，脚本内已 `cd /d` 到项目目录）。

命令行启动时，如果项目在 D 盘而终端在 C 盘，必须用 `cd /d`：

```bat
cd /d D:\work\director-console
pnpm run dev
```

> 只写 `cd D:\...` 在 cmd 里**不会切换盘符**，随后 `pnpm dev` 会在 `C:\Users\user` 里执行，
> 报 `ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL / Command "dev" not found`。这不是项目坏了。

其他命令：

```bat
pnpm run check         :: lint + typecheck + test
pnpm run build         :: 构建 out/
pnpm run env:check     :: 环境自检（或双击 检查环境.cmd）
```

## 怎么开工

1. 打开 [`docs/INDEX.md`](docs/INDEX.md)，按「开工五步」做。
2. 一次会话只做一张工单；收工按「收工五步」写摘要并提交。
3. 提示词模板与模型风格的对应关系见 [06 ADR-008](docs/06_风险与决策日志.md)。

## 目录

```
director-console/
├── 导演台需求策划案-v1.0.md      # 需求基线（只读）
├── 软件项目工作流文档模板.md      # 原始模板（只读）
├── README.md
├── 启动开发.cmd                  # 一键启动（含 cd /d）
├── 检查环境.cmd                  # 一键环境自检
├── apps/desktop/                 # Electron 主进程 / preload / React 渲染层
├── packages/                     # contracts / core / adapters
├── scripts/                      # env-check 等
├── templates/                    # 提示词风格模板（TICKET-018 建立）
└── docs/                         # 工作流真值源
    ├── INDEX.md
    ├── 00_项目总纲.md
    ├── 01_架构设计.md
    ├── 02_需求与任务池.md
    ├── 03_开发工作流.md
    ├── 04_测试策略.md
    ├── 05_发布与运维.md
    ├── 06_风险与决策日志.md
    ├── 07_任务工单/
    └── 08_会话摘要归档.md
```
