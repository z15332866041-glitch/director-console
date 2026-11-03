# TICKET-006：密钥管理（safeStorage/DPAPI）+ 设置页

- 所属模块：底座
- 需求来源：策划案 §9（密钥安全）；05 §6.7；01 §1.4-R7
- 里程碑：M0
- 优先级：P0
- 上下文预算：S（≤12k）
- 依赖工单：003
- 分支：`t006-secrets`
- 状态：☐ Todo

## 1. 目标

用户能安全保存 API Key：密文落盘、UI 不明文回显、导出不带走、日志不泄露；设置页可测试连通性并给出可读结果。

## 2. 范围内 / 范围外

- 范围内：
  - `main/services/secretService.ts`：`set/get/delete/has`，`safeStorage.encryptString/decryptString`
  - 存储位置：`%APPDATA%\导演台\secrets.json`（值是 base64 密文，元数据明文）
  - IPC：`dc:settings:listKeys`（返回尾 4 位）、`dc:settings:setKey`、`dc:settings:deleteKey`、`dc:settings:testKey`
  - 渲染层：设置页（Provider 列表 + 输入 + 保存/删除/测试）
  - 导出/诊断包的密钥剔除逻辑（先提供 `sanitizeForExport(obj)` 工具 + 单测）
- 范围外：
  - 各 Provider 的真实调用实现（025/026/028）
  - 项目级密钥覆盖（本版全局，ADR 记录）
  - 密钥轮换/多账号（后续按需）

## 3. 必读片段（≤6 处）

| # | 文件 | 读什么 |
|---|---|---|
| 1 | `docs/05_发布与运维.md#6.7` | 安全与密钥规则（尾 4 位、导出剔除、审计） |
| 2 | `docs/05_发布与运维.md#6.6` | 诊断包内容边界 |
| 3 | `docs/01_架构设计.md#1.4` | R7：密钥不进渲染层/日志/导出 |
| 4 | `docs/07_任务工单/TICKET-003.md#5` | IPC 注册封装用法 |

## 4. 依赖摘要

- 003：IPC 封装与 logger 已就绪；本单新增 4 个 `dc:settings:*` 通道，沿用 `register()`。

## 5. 技术方案要点

- `safeStorage.isEncryptionAvailable()` 为 false 时**拒绝保存明文**，返回 `SECRET_STORAGE_UNAVAILABLE`，提示用户检查系统（不降级到明文）。
- 读取只在主进程内存解密；IPC 出参只给 `{provider, tail4, updatedAt}`，**永不**返回明文。
- `testKey` 先做格式校验（非空、长度范围），再调用对应 Provider 的 `probe/health`（M0 阶段用 mock 或最小请求），结果 `{ok, latencyMs, message}`。
- `sanitizeForExport`：递归删除 key 名为 `apiKey/apiSecret/token/password/authorization` 的字段，并把疑似值（`sk-`、`Bearer `）替换为 `***`。
- 密钥文件权限：创建时限制为当前用户（Windows 默认继承，够用；记录说明）。

## 6. 任务步骤

1. 实现 `secretService`（读写密文文件、原子写、损坏时返回 `SECRETS_CORRUPTED` 并允许重置）。
2. 注册 4 个通道；`setKey` 返回尾 4 位，`deleteKey` 幂等。
3. 设置页：Provider 列表（OpenAI/Agnes/即梦/RunningHub）、输入框、保存/删除/测试按钮、状态徽标。
4. 单测：保存后文件不含明文、解密可还原、损坏文件处理、`sanitizeForExport` 覆盖嵌套结构。
5. 手工：保存 → 重启应用 → 仍显示尾 4 位；日志中搜索明文应为 0 命中。

## 7. 验收标准（DoD）

- [ ] 磁盘上无明文 Key（`rg "sk-" secrets.json` 无命中，值为 base64 密文）
- [ ] UI 只显示 `****abcd`，无“显示明文”按钮
- [ ] 删除后 `has=false`，再次保存覆盖成功
- [ ] `testKey` 失败返回具体错误（鉴权失败/网络/格式），不静默
- [ ] `sanitizeForExport` 单测通过，导出对象不含密钥字段
- [ ] 日志与诊断包中无明文密钥
- [ ] 加密不可用时拒绝保存并给出可操作提示
- [ ] `pnpm check` 通过

## 8. 验证命令

```bash
pnpm --filter @dc/desktop test -- secrets
pnpm typecheck && pnpm lint
pnpm dev   # 手工：保存/重启/删除/测试
```

## 9. 风险与注意

- 不要用 `localStorage` 或 renderer 侧加密（等于明文）。
- 不要把 Key 拼进 URL query。
- `testKey` 属于外部调用：即使只是测试，也应走审计日志，且不得自动重试多次（避免触发风控）。

## 10. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
|  |  |  |

## 11. 会话摘要

<!-- 写清：密文存储路径、加密不可用时的行为、testKey 当前是 mock 还是真调用 -->
