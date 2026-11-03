# TICKET-009：剧本导入 docx / pdf

- 所属模块：M2 剧本解析
- 里程碑：M1 ｜ 优先级：P0 ｜ 预算：M
- 依赖：008
- 状态：✅ Done（2026-11-03）

## 1. 目标

让 docx / pdf 与 txt/md 走同一条导入链路：提取纯文本 → 切场 → 落库 → 提交；扫描件必须明确提示，不静默产出空稿。

## 2. 范围内 / 范围外

- 范围内：`scriptExtract`（docx 解包、pdf 文本层）、`importScript` 按扩展名分流、IPC 过滤器、UI 文案。
- 范围外：扫描件 OCR（不在本期）、docx 样式/表格保真、pdf 排版还原。

## 3. 技术方案要点

- docx：JSZip 读 `word/document.xml`，段落/换行/制表符还原，XML 实体解码；损坏或缺文件给可读错误。
- pdf：`unpdf`（pdfjs）提取文本层，合并页；空白文本 → 明确“无文本层，请先 OCR”。
- 分流：`.docx` / `.pdf` / `.txt|.md|.markdown|无扩展名`；其他类型拒绝。
- 统一走 `parseText` → `ScriptStructured`，落盘/落库/提交与 008 完全一致。

## 4. 验收标准（DoD）

- [x] docx 段落提取正确（含 `第1场 客厅`、台词行），损坏文件报“docx 文件损坏”
- [x] pdf 文本层提取正确（pdf-lib 生成样本 → `Script PDF`）
- [x] 空白 pdf 报“没有文本层（可能是扫描件）”
- [x] 与 txt/md 同一 structured 格式与落库路径
- [x] 导入后自动 Git 提交、邮件…（同 008 提交模板）
- [x] `pnpm run check` 通过；build 通过
- [!] 加密 PDF 未单独用例（走通用“PDF 解析失败”提示）

## 5. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 18:45 | `scriptExtract.ts` + 5 个单测；service 分流；IPC 过滤器 | 45 测试通过 |
| 2026-11-03 18:46 | build + Electron Node 下 unpdf 冒烟 | `ELECTRON TEXT: "PDF in Electron"` |

## 6. 会话摘要

docx 走 JSZip 解 `document.xml`，pdf 走 unpdf 文本层；两者统一转 `parseText`，复用 008 的切场/落盘/落库/提交。扫描件与损坏文件都有可读错误。加密 PDF 未专项测试。
