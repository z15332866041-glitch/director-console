# TICKET-024：生图适配器 + 参考图

- 所属模块：M3 资产/生成
- 里程碑：M4 ｜ 优先级：P0 ｜ 预算：M
- 依赖：023
- 状态：✅ Done（2026-11-03；真实供应商待确认）

## 1. 目标

提供供应商无关的生图接口：文生图 + 参考图（顺序来自段 cast），生成结果落资产库并记录参数。

## 2. 技术方案要点

- 适配器：OpenAI 兼容 `POST /images/generations`（b64_json），60–120s 超时，401/403→AUTH、429→RATE_LIMIT、其他→PROVIDER_ERROR。
- 服务：按段读取 cast 顺序 → 参考图绝对路径数组 → 调 provider → 写 `资产/generated/<sha8>.png` → 插 asset 行（kind=generated，features 存 prompt/provider/refs）。
- 主进程：Key 取设置里的 `agnes` 或 `openai`；baseUrl/model 可用 `DC_IMAGE_BASE_URL/DC_IMAGE_MODEL` 覆盖；无 Key 明确 AUTH。
- UI：资产页“生成参考图”（段号 + 提示词）。

## 3. 验收标准（DoD）

- [x] b64 解码为图片字节；401→AUTH；缺 b64→PROVIDER_ERROR
- [x] 参考图顺序 = cast 顺序（服务测试捕获 refs）
- [x] 生成文件落 `资产/generated`，sha256 入库
- [x] provider 错误原样上抛
- [x] 无 Key → AUTH 可读提示
- [x] 3 个适配器测试 + 2 个服务测试；check/build/smoke 通过
- [!] 真实 Agnes/OpenAI 生图未实测（等供应商确认）

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 19:26 | `image/openai.ts` + 3 测试 | adapters 9 测试通过 |
| 2026-11-03 19:27 | `imageService` + 2 测试；IPC/UI | check/build/smoke 通过 |

## 5. 会话摘要

生图链路打通：参考图顺序取 cast、结果带 sha 入资产库、错误可读。真实供应商未定，默认按 Agnes/OpenAI 兼容入口，实测留到 Key 确认后。
