# TICKET-002：contracts 契约包（类型 / 错误码 / 校验）

- 所属模块：底座
- 需求来源：策划案 §4.1–4.5；01 §1.6；ADR-003
- 里程碑：M0
- 优先级：P0
- 上下文预算：S（≤12k）
- 依赖工单：001
- 分支：`t002-contracts`
- 状态：✅ Done（2026-11-03；RunningHub 状态码映射移交 TICKET-028）

## 1. 目标

把 `Result`、`AppError`、三类 Provider 接口、领域类型与错误码固化成**唯一真值**，让后续所有工单只引用这里，不再各写一套。

## 2. 范围内 / 范围外

- 范围内：`packages/contracts/src/` 全部文件与单测；`index.ts` 统一导出
- 范围外：任何实现（适配器、服务、UI）；数据库 schema（004）；IPC 实际注册（003）

## 3. 必读片段（≤6 处）

| # | 文件 | 读什么 |
|---|---|---|
| 1 | 策划案 `§4.1` | 通用约定与 AppError 字段 |
| 2 | 策划案 `§4.2–4.5` | 四个 Provider 接口签名 |
| 3 | 策划案 `§5.1` | 领域实体字段 |
| 4 | 策划案 `§4.3` | RunningHub 状态码语义（转错误码） |
| 5 | `docs/06_风险与决策日志.md#ADR-003` | 冻结规则 |

## 4. 依赖摘要

- 001 已建好空包与 tsconfig/vitest；本单只往里填内容，不动构建配置（除非缺路径别名）。

## 5. 技术方案要点

- 文件：`result.ts`、`errors.ts`、`domain.ts`、`image.ts`、`video.ts`、`llm.ts`、`ipc.ts`、`engine.ts`、`index.ts` + `*.test.ts`
- 契约变更：本单即建立基线，之后只增不改（破坏性变更需 ADR-003 流程）
- 关键决策：
  - `Result<T>` 用判别联合，禁止抛异常跨边界
  - `AppError.stage` 枚举固定 7 值：`auth|validate|submit|queue|run|download|local`
  - 错误码单独枚举，附 `retryable` 与 `hints` 默认值表
  - 领域类型同时导出 zod schema（DB/JSON 边界校验用），schema 与 TS 类型由 `z.infer` 单向产生
  - Provider 接口**不依赖 Electron / Node API**，纯类型

## 6. 任务步骤

1. 写 `result.ts` + 单测（ok/err、类型收窄、序列化）。
2. 写 `errors.ts`：错误码表 + `toAppError(unknown): AppError`（未知异常兜底为 `local/UNEXPECTED`）。
3. 写 `domain.ts`：Project、ScriptDoc、Segment、Shot、PromptRev、Asset、Generation、Approval、Grant、Batch、QcFinding、WorkflowProfile、AuditReport；JSON 字段用 zod。
4. 写四个 Provider 接口与 `ipc.ts` 通道名常量、`engine.ts` RPC 方法名常量。
5. 补测试：RunningHub 状态码映射（0/804/813/805/421/803/807）、grant 三档枚举、状态机枚举穷举。
6. `index.ts` 全量导出；确认无 `any`、无循环依赖（`pnpm -r typecheck`）。

## 7. 验收标准（DoD）

- [x] 类型无 `any`（`unknown` 可用）；`strict` 下通过
- [x] `Result`/`AppError` 与策划案 §4.1 字段一一对应
- [x] 错误码表覆盖：`OOM` `QUEUE_FULL` `NODE_INFO_MISMATCH` `RATE_LIMIT` `AUTH` `TIMEOUT` `NOT_FOUND` `NO_ASSET_MATCH` `GRANT_DENIED` `PROVIDER_CAPABILITY` `ENGINE_UNAVAILABLE` `UNEXPECTED`
- [ ] 状态码映射单测 —— **移交 TICKET-028**（属于适配器，不在契约包内）
- [x] 领域 schema 能解析策划案 §5.1 所有表的示例行（4 个 schema 单测）
- [x] 包可被其他包 `import` 且无副作用

## 8. 验证命令

```bash
pnpm --filter @dc/contracts test
pnpm --filter @dc/contracts typecheck
```

## 9. 风险与注意

- 不要在本单写业务逻辑或默认值策略（策略属 `core`）。
- 领域 schema 别过度约束（例如 cost 结构可能演进），先宽松 `passthrough` 再收紧。
- 一旦提交，后续会话只允许追加字段；删改字段必须 ADR。

## 10. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 17:19 | 14 个文件：result/errors/domain/prompt-style/image/video/llm/ipc/engine/index + 4 个测试 | `pnpm --filter @dc/contracts test` 13 passed；typecheck 通过 |
| 2026-11-03 17:21 | 全仓 `pnpm run check` | 通过（lint/typecheck/test） |

## 11. 会话摘要

契约包已冻结：`Result/AppError`（7 个 stage、15 个错误码，含提示与 retryable 默认）、域模型 zod（Project/Segment/Shot/PromptRev/Asset/Generation/Approval/Grant/WorkflowProfile/VoiceProfile/DialogueLine/DubTake/LipsyncJob/AudioTrack/QcFinding）、`PromptStyle` 注册表（H3/Seedance2.0/2.5/neutral）、三个 Provider 接口、IPC 通道与 engine RPC 常量。13 个单测通过，全仓 check 绿。RunningHub 状态码映射按计划留给 028。后续只允许加字段，破坏性变更走 ADR-003。
