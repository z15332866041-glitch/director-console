# Git 版本与回滚

## 1. 现状

- 源码仓库：`D:\work\director-console`，分支 `main`
- 版本管理方式：本地 Git，**每个可运行节点都会提交**
- 用户项目目录：每个项目自带 Git（`.director/` 之外的业务文件自动提交），与源码仓相互独立
- 远程仓库：**目前没有配置**（`git remote -v` 为空）

## 2. 标签策略

| 标签 | 含义 |
|---|---|
| `v0.1.0` | 验收通过版：21/21 DoD，打包版生图/视频/OCR/VLM/ASR 全链路通过 |
| `v0.2.0-dev` | 打磨中：首页引导、自检、报告音频策略、内置助手（B 模式） |
| 后续 | 每个可交付版本打一个 annotated tag；开发中间态用 `-dev` 后缀 |

查看：

```powershell
git tag -n
git log --oneline --decorate -10
```

## 3. 回滚

### 只看某个版本

```powershell
git switch --detach v0.1.0
```

### 把 main 退回某个版本（丢弃之后的提交）

```powershell
git switch main
git reset --hard v0.1.0
```

### 保留历史、撤销某次改动

```powershell
git revert <commit>
```

### 找回被 reset 掉的东西

```powershell
git reflog
git reset --hard <reflog 里的 hash>
```

## 4. 备份

- 当前有源码快照：`release/director-console-src-v0.2.0-dev.bundle`（`git bundle` 单文件，可用 `git clone` 恢复）
- 建议再加一个远程私有仓库（GitHub / Gitee / 自建），命令示例：

```powershell
git remote add origin <你的私有仓库地址>
git push -u origin main --tags
```

- 打包产物（ZIP/exe/模型）不入 git，需要时按 tag 重新构建：
  `pnpm run build` → `electron-builder --win dir`

## 5. 规则（我会遵守）

1. 每轮改动跑 `pnpm run check`，通过再提交
2. 可交付版本一定打 tag，标签信息写清验收结论
3. 破坏性操作（reset/覆盖）先确认，不用 `--force` 推远程
4. 用户项目目录的 Git 只追加提交，不自动重写历史
