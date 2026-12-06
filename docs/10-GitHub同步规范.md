# GitHub 同步规范 · 资料哭

> 每次在 WorkBuddy 完成修改后，按本规范同步到 GitHub，保持版本记录可追踪。
> 仓库：https://github.com/yangzhisheng594-ux/ziliaoku

---

## 1. 版本号规则

- 格式：`主版本.次版本.修订号`（如 `0.4.8`、`1.0.0`）。
- 同步来源：`package.json` 与 `src-tauri/tauri.conf.json` 的 `version` 必须一致。
- Android `versionCode` 映射：主版本×1000 + 次版本×100 + 修订号（0.4.8 → 4008；1.0.0 → 1000）。
- 上线版本定为 `1.0.0`（2026-12-06）。

## 2. 提交信息规范（Conventional Commits）

格式：`<类型>: <简短描述>`，必要时加空行 + 正文说明。

| 类型 | 用途 | 示例 |
|---|---|---|
| `feat` | 新功能 | `feat: 课程内录音与音频自动归档` |
| `fix` | 修 bug | `fix: 单文件导入失败不再中断整批` |
| `refactor` | 重构 | `refactor: 统一桌面端与移动端导航样式` |
| `docs` | 文档 | `docs: 补充 1.0.0 验收测试报告` |
| `chore` | 构建/配置/依赖 | `chore: 升级依赖并更新版本号至 0.4.8` |

规则：每次提交只做一件事；描述用中文祈使句，不加句号。

## 3. 标签（Tag）规范

- 每个可交付版本打** annotated tag**：`v<版本号>`，如 `v0.4.8`、`v1.0.0`。
- 标签信息写版本号 + 该版本核心变更摘要（3–5 条）。
- 推送用 `git push --follow-tags`。

## 4. Release 发布说明规范

每个正式版本创建 GitHub Release，固定结构：

```
## 资料哭 vX.Y.Z
### 已实现        ← 本版本新增/完成的功能
### 已知问题      ← 未修的问题，如实列出
### 工程文档      ← docs/ 更新说明
### 构建          ← 指向 README
```

预发布版本勾选 prerelease；正式上线版本发布 Release。

## 5. 同步前检查清单（每次必做）

1. `git status` 确认工作区干净，无意外文件。
2. 敏感文件校验：`git diff --cached --name-only | grep -Ei "(keys/|\.jks|\.env|target/|output/|releases/|\.idsig)"` 必须为空。
3. `npm run build` + `npm run lint` 通过。
4. 版本号两处一致。
5. 更新 `docs/09-维护记录.md`：追加一行版本变更记录。
6. 按规范提交、打标签、推送、建 Release。

## 6. 排除清单（.gitignore 已固化）

`keys/`（含 jks 与明文密码）、`.env.*`、`node_modules/`、`src-tauri/target/`、`src-tauri/binaries/`、`output/`（本地验证产物）、`releases/`（安装包）、`__pycache__/`、`*.pyc`、`*.idsig`、`.playwright-cli/`。

## 7. 已发布记录

| 版本 | 提交 | 标签 | 日期 |
|---|---|---|---|
| 0.4.8 | d412b56 | v0.4.8 | 2026-11-29 |
| 1.0.0 | 38a274b | v1.0.0 | 2026-12-06 |
