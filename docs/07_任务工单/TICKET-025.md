# TICKET-025：多图参考 + 资产一致性

- 所属模块：M3 资产/生成
- 里程碑：M4 ｜ 优先级：P1 ｜ 预算：M
- 依赖：024
- 状态：✅ Done（2026-11-03；真实多图生成待供应商确认）

## 1. 目标

多张参考图按固定顺序进入生成请求（@图片1…），并提供每段参考清单与角色/场景资产一致性检查。

## 2. 技术方案要点

- 适配器：无参考走 `/images/generations`；有参考走 `/images/edits` 的 multipart（`image[]` 按顺序，最多 9 张）。
- `asset.manifest`：按 cast 顺序返回 @图片N → 资产名/路径/是否存在；超 9 张、未绑定、缺图给 warnings。
- `asset.consistency`：抽取角色/场景 vs 资产名，缺失 warn、未使用 info。
- UI：资产页“查看参考清单”“一致性检查”。

## 3. 验收标准（DoD）

- [x] 有参考时走 multipart edits，`image[]` 数量与顺序正确
- [x] 参考清单顺序 = cast 顺序，缺图标红
- [x] 超 9 张/未绑定给 warning
- [x] 角色/场景缺资产 → warn；多余资产 → info
- [x] UI 可查看清单与一致性
- [x] 1 个适配器测试 + 2 个服务测试；check/build/smoke 通过
- [!] 真实多图生成未实测（供应商未定）

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 19:28 | 适配器 multipart edits + 1 测试 | adapters 10 测试通过 |
| 2026-11-03 19:29 | manifest/consistency + IPC/UI + 2 测试 | check/build/smoke 通过 |

## 5. 会话摘要

多图参考链路完成：顺序固定、缺图可见、超限提示；资产一致性可查。真实生成质量仍待供应商确认后验收。
