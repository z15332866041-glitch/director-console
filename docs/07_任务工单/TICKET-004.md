# TICKET-004：SQLite 迁移框架 + 项目 CRUD

- 所属模块：底座 / M1 项目管理
- 需求来源：策划案 §3.1 / §5.1；01 §1.5
- 里程碑：M0
- 优先级：P0
- 上下文预算：M（≤25k）
- 依赖工单：003
- 分支：`t004-db`
- 状态：✅ Done（2026-11-03）

## 1. 目标

项目能真正落盘：`app.db` 自动建库建表、可迁移、可备份；`project` 的创建/打开/关闭/最近列表可用，并把路径错误变成可解释的 `AppError`。

## 2. 范围内 / 范围外

- 范围内：
  - `apps/desktop/src/main/db/`：连接管理、迁移执行器、`migrations/0001_init.sql`（§1.5 全表）
  - `main/services/projectService.ts`：`create/open/close/listRecent`
  - 主进程 IPC：`dc:project:create|open|close|listRecent`（入参 zod，出参 Result）
  - 单测：临时目录建库、重复迁移幂等、路径非法/重复项目
- 范围外：
  - 目录骨架生成与 Git（005）
  - 其余表的读写（后续工单按需实现）
  - 项目列表 UI（007 只做占位页）

## 3. 必读片段（≤6 处）

| # | 文件 | 读什么 |
|---|---|---|
| 1 | `docs/01_架构设计.md#1.5` | 全部表与字段（0001_init 照此建） |
| 2 | 策划案 `§3.1` | 默认目录骨架与项目字段 |
| 3 | `docs/03_开发工作流.md#3.0.4` | 改代码后必须跑的相关测试 |
| 4 | `packages/contracts/src/result.ts`、`domain.ts` | Project 类型与 Result |

## 4. 依赖摘要

- 003：已有 IPC 注册封装（`register(channel, schema, handler)`）与 logger；本单沿用，不重写。

## 5. 技术方案要点

- 技术选型：`better-sqlite3`（同步、简单、事务强）。若原生编译在目标机失败 → 先记录，评估 `node:sqlite`（Node 22 内置）作为 fallback，并写进 06 ADR（不得静默换库）。
- 迁移：读 `migrations/*.sql` 数字排序，`schema_version` 表记录已执行版本；执行前复制 `app.db` → `app.db.bak`；单事务执行。
- 连接：每个项目一个连接；打开项目时 `PRAGMA journal_mode=WAL`、`foreign_keys=ON`。
- 路径校验：必须是绝对路径、父目录可写、不与已打开项目重复（按规范化路径比对，大小写不敏感）。
- DB 位置：`<项目>/.director/app.db`；项目未初始化时不允许 open。

## 6. 任务步骤

1. 写 `0001_init.sql`（14 张表 + 索引：project.path 唯一、segment(project_id,no) 唯一、generation(segment_id,version) 唯一）。
2. 实现迁移执行器 + `openDatabase(projectPath)`（含 wal/pragma/备份/版本校验）。
3. 实现 `projectService`：create（校验路径→建 `.director`→建库→返回 Project）、open、close、listRecent（最近 10 个，路径失效标 `missing`）。
4. 注册 4 个 IPC 通道，错误映射：`PATH_NOT_WRITABLE` / `PROJECT_EXISTS` / `PROJECT_NOT_FOUND` / `DB_MIGRATION_FAILED`。
5. 单测：临时目录建库→迁移幂等→重复 create 报错→路径含中文/空格可用→迁移失败回滚。
6. 手工：在真实目录建项目，`sqlite3` 打开确认表存在（无 sqlite3 则用单测断言）。

## 7. 验收标准（DoD）

- [x] 新建项目生成 `.director/app.db`，15 张表 + 索引齐全
- [x] 重复执行迁移不报错、不重复建表（`PRAGMA user_version` + 单测）
- [!] 备份与回滚逻辑已实现，但当前只有 v1 迁移、未触发；待 v2 迁移时补测（记入 004 遗留）
- [x] 重复创建返回 `PROJECT_EXISTS`；UI 展示留给 007
- [!] 已覆盖相对路径/非空目录/不存在的项目库；只读目录（Windows ACL）未自动化，留给 007 手工
- [x] 中文 + 空格路径单测通过（避免中文路径坑）
- [x] `listRecent` 对缺失项目标 `missing`，不崩
- [x] `pnpm check` 通过（19 个测试）

## 8. 验证命令

```bash
pnpm --filter @dc/desktop test -- db project
pnpm typecheck && pnpm lint
pnpm dev   # 手工：create → 检查 .director/app.db
```

## 9. 风险与注意

- `better-sqlite3` 是原生模块，Electron 版本升级后需 rebuild；先锁 Electron 版本。
- 不要在 renderer 里拼 SQL；所有查询在 main。
- DB 只存索引与状态，**不要**把分镜/提示词正文只存 DB（ADR-002）。
- 迁移脚本一旦发布不可改，只能新增。

## 10. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 18:23 | `db/schema.ts`（15 表）、`db/database.ts`（迁移/备份/WAL）、`services/projectService.ts`、IPC 4 通道、preload | 19 测试通过；`pnpm run build` 通过 |
| 2026-11-03 18:24 | Electron 主进程内 `node:sqlite` 冒烟 | 建表/插入/查询成功（ADR-012） |

## 11. 会话摘要

迁移用 `PRAGMA user_version`，schema 内嵌在 `db/schema.ts`（避免 asar 路径问题）；`openDatabase` 开 WAL/外键，迁移前复制 `.bak`。项目服务支持 create/open/close/listRecent，最近项目存 `userData/recent-projects.json`，路径缺失标 `missing`。错误码新增 `PROJECT_EXISTS/PROJECT_NOT_FOUND/PATH_NOT_WRITABLE/DB_*`。SQLite 使用 Electron 内置 `node:sqlite`（ADR-012），无原生编译。
