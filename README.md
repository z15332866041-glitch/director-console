# 导演台（Director Console）

一款 Windows 单机桌面应用：把「剧本 → 分镜 → 提示词 → 素材 → 视频 → 验收」固化成可视化流水线。
**Agent 执行，人决策。** 导演台只负责“生成到能剪”，成片由用户在剪映/达芬奇完成。

- 需求基线：[`导演台需求策划案-v1.0.md`](导演台需求策划案-v1.0.md)（v1.0 冻结）
- 工作流入口：**[`docs/INDEX.md`](docs/INDEX.md)** ← 任何会话从这里开始
- 工作流模板来源：[`软件项目工作流文档模板.md`](软件项目工作流文档模板.md)

## 当前状态（2026-12-13 · v0.2.10）

| 项 | 状态 |
|---|---|
| 版本 | `v0.2.10`（Windows 打包版可直装，数据目录走 Electron userData） |
| 需求 | v1.0 + 增补（模型感知提示词 ADR-008、分集与合集、配音可控、H3 参考图槽位） |
| 代码 | M4 工单 038–053 完成；v0.2.10 新增 H3 英文骨架渲染、剧本自动拆镜、资讯流模板 |
| 真机验证 | MiniMax H3 竖屏双人对话 8s，48G Plus 算力档，768×1344 / 24fps，参考图 3 张 + 参考音频 2 段（上传前自动裁剪）实际跑通 |
| 决策 | Electron + React + TS + Python sidecar；图片 Agnes + OpenAI；视频 RunningHub(H3) + 字节 Seedance；语音 Seed-TTS / MiniMax；ASR 本地 SenseVoice |
| 语料 | 真实短剧语料只作本地只读引用，**不入库**；索引见 `tests/corpus/manifest.json` |
| 当前工单 | 无（v0.2.10 已发版）；下一阶段见 `docs/02_需求与任务池.md` |

近期踩坑与解决方案统一记在 [`docs/research/2026-12-13-MiniMax-H3实战踩坑与解决方案.md`](docs/research/2026-12-13-MiniMax-H3实战踩坑与解决方案.md)。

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
