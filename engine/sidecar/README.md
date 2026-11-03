# Python sidecar

## 协议

- stdio 行分隔 JSON：每行一个请求/响应。
- 请求：`{"id": <number>, "method": "<name>", "params": {...}}`
- 成功：`{"id": <number>, "result": ...}`
- 失败：`{"id": <number>, "error": {"code": <int>, "message": "<text>"}}`

## 方法（v0.1）

| method | params | result |
|---|---|---|
| `ping` | — | `{pong: true, version}` |
| `echo` | 任意 | 原样返回 |
| `sleep` | `{seconds}` | `{slept}`（仅测试用） |

## 打包约定

- PyInstaller **onedir**，产物目录 `engine/sidecar/dist/sidecar/`，入口 `sidecar.exe`。
- Electron 打包时整体作为 `extraResources/sidecar/`；开发时用 `python engine/sidecar/main.py`。
- 模型/权重不入仓库；ASR/OCR 模型放 `models/` 并在打包时按需复制。
