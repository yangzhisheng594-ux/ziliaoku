# 贡献指南

谢谢愿意搭把手。这个项目做的是「大学生个人学习工作台」：录课 → 转写 → 整理 → 刷题 → 复习，全部在本机跑。

## 先看清边界

- **本机优先**：音频、文稿、批注、错题、投稿都不上传。任何把用户数据发到服务器的改动默认拒绝。
- **不造轮子**：动手写之前先查 GitHub 有没有成熟方案，结论写进 `docs/OPEN_SOURCE_RESEARCH.md`。
- **许可证**：新引入依赖必须先看 LICENSE。GPL / AGPL / PolyForm / 禁商用的一律先开 Issue 讨论，不要直接提交。
- **界面红线**（改 UI 必看，`ux` 门禁会自动查）：
  1. 正文不写操作指令，「点击/请/前往」这类动作只放按钮上；
  2. 空状态只说一句状态（≤16 字），不写收益广告；
  3. 报错只讲限制，不写长路径教程；
  4. 分层靠浅色阶，不用粗黑边框；
  5. 底部导航避让安全区，触控热区 ≥44px。

## 提 Issue 之前

在 [Issues](https://github.com/yangzhisheng594-ux/ziliaoku/issues) 里搜一下，可能已经有人报过。Bug 请带：

- 版本号（设置页底部 / 安装包文件名）与平台（Windows / Android / 机型）；
- 复现步骤、期望结果、实际结果；
- 截图或控制台报错。

## 提 Pull Request

```bash
git clone https://github.com/yangzhisheng594-ux/ziliaoku.git
cd ziliaoku
npm install
npm run dev          # 浏览器预览
npm run tauri dev    # 桌面版（需要 Rust 工具链）
```

改完必须自己先跑通这几条（和 CI 一致）：

```bash
npx tsc -b
npx oxlint
npx vitest run
npm run build
node scripts/loop/ux-patrol.mjs     # 文案红线
node scripts/loop/ux-style.mjs      # 视觉红线
```

- 提交信息说清「改了什么、为什么」；
- 一个 PR 只做一件事，别把重构和功能混在一起；
- 改了行为就同步 `CHANGELOG.md`，并在 `docs/IMPLEMENTATION_LOG.md` 记一笔。

## 代码约定

- 前端 TypeScript + React，函数组件与 Hooks；样式集中在 `src/*.css`，不引 UI 框架；
- Rust 只管宿主能力（窗口、SQLite、sidecar 生命周期），业务逻辑在前端与 Python 连接器；
- Python 连接器是本地 HTTP 服务，跑在 `127.0.0.1` 随机/固定端口，必须有单测；
- 注释写「为什么」，不写「是什么」。

## 安全

发现安全问题别开公开 Issue，按 [SECURITY.md](SECURITY.md) 私下联系。
