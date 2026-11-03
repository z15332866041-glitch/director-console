# TICKET-028：RunningHub 提交 / 轮询 / 下载

- 所属模块：M3 生成
- 里程碑：M4 ｜ 优先级：P0 ｜ 预算：M
- 依赖：027
- 状态：✅ Done（2026-11-03；真实联调未做，等 Key 授权）

## 1. 目标

把队列执行器接到 RunningHub：上传参考图 → 组装 nodeInfoList → 提交 → 轮询 → 下载入资产库。

## 2. 技术方案要点

- 客户端：`/api/openapi/v2/media/upload/binary`（multipart）、`/run/workflow`（workflowId+nodeInfoList）、`/query/task`；`waitFor` 轮询（默认 3s/10min）。
- 错误：401/403→AUTH、429→RATE_LIMIT、业务 code≠0→PROVIDER_ERROR（带 msg）、网络→TIMEOUT。
- 执行器：按档案 mapping 填文本槽；参考图按 cast 顺序上传并填 image 槽；提交/轮询/下载；写 `资产/generated/<sha8>.mp4` + asset 行（kind=generated）。
- 无 Key → AUTH 可读提示；UI “运行队列”按钮。

## 3. 验收标准（DoD）

- [x] 上传 multipart、create 带 nodeInfoList、query 状态解析
- [x] 业务错误码映射为可读 AppError
- [x] 轮询成功/失败/超时路径
- [x] 执行器上传参考图 → 填槽 → 下载入资产（mock 客户端测试）
- [x] 无档案/无文本槽位 → 任务 failed 且 error_code 可读
- [x] 4 个客户端测试 + 2 个执行器测试；check/build/smoke 通过
- [!] 真实 RunningHub 联调未做（等 Key 授权）；接口路径按公开文档，待实测校准

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 19:37 | `runninghub/client.ts` + 4 测试 | adapters 14 测试通过 |
| 2026-11-03 19:38 | `runninghubExecutor` + 2 测试；IPC/UI | check/build/smoke 通过 |

## 5. 会话摘要

RunningHub 提交/轮询/下载链路完成（mock 验证）：参考图按 cast 上传填槽，成片入资产库。真实接口未联调，路径与字段需用 Key 实测校准。
