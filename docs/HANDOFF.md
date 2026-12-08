# 交接速查（上下文压缩后先看这一页）

资料哭 = Tauri 2 + React + TS 的安卓本地阅读 App，包名 `com.ziliaoku.app`，全离线，四个 tab：书架 / 真题 / 录音 / 我。

## 路径与构建

- 开发仓库：`D:\MovedFromC\Documents_ChatGPT\资料哭`（`.git` 是 junction → `E:\zlk-build\gitdir`）
- 构建根：`E:\zlk-build`，交付目录：`D:\资料哭`
- 打包：`pwsh -NoProfile -File 'D:\MovedFromC\Documents_ChatGPT\资料哭\scripts\build-android.ps1'`
  需要 `JAVA_HOME=C:\Tools\jdk\jdk-25.0.5.1+2`、`ANDROID_HOME=D:\Androidsdk`、`NDK_HOME=D:\Androidsdk\ndk\28.2.13676358`
- 只验原生语法：`:zlk-overlay:compileReleaseKotlin`、`:zlk-overlay:verifyReleaseResources`（几秒，不出包）
- 门禁清单见 `docs/TESTING_GUARDRAILS.md`（tsc / ux-patrol / ux-style / vitest）

## 符号链接（git 的坑）

仓库里这些是符号链接，实体在 E 盘，`git add` 会把它们变成 120000，必须用哈希写入：

`CHANGELOG.md`、`package.json`、`vite.config.ts`、`scripts/build-android.ps1`、`src/App.tsx`、`src/Recorder.tsx`、`src/OfficeReader.tsx`、`src/PrivacyPage.tsx`、`src/lib/route.ts`

```powershell
git hash-object -w --path=<仓库相对路径> <E盘实体>
git update-index --add --cacheinfo 100644,<hash>,<仓库相对路径>
```

`E:\zlk-build\gitdir\**\*.lock` 会被后台重建，写之前先删。

## 代码地图

| 功能 | 文件 |
| --- | --- |
| PDF 阅读器 / 翻页 / 手势 | `src/PdfReader.tsx` + `src/lib/pdfReaderLayout.ts` |
| 批注 + 局部橡皮 | `src/AnnotationLayer.tsx` + `src/lib/eraserGeometry.ts` |
| 录音 / 转写 / 复制文稿 | `src/Recorder.tsx`（实体 `E:\zlk-build\src-Recorder.tsx`）+ `src/lib/recorderPrefs.ts` |
| 设置（"我"页） | `src/ProfilePage.tsx` |
| 书架 / 收藏 / 星屑动画 | `src/App.tsx`（实体 `E:\zlk-build\src-App.tsx`）+ `src/WeReadAlign.css` |
| 手机内录 / 悬浮字幕 | `gen-android/zlk-overlay/` + `gen-android/app/.../MainActivity.kt` |

## 已定的产品决策（别再翻）

- 收藏只是打标，**不置顶**；封面不写"置顶"字样。
- 点星动画：主星转 + 一颗 6px 小星屑原地由大变小消失（12px 位移，0.34s），不飞远。
- PDF 打开**默认连续滚动**；单页/双页/连续滚动三个模式按钮保留。
- 双页 = 封面单独一屏，之后 2-3、4-5 成对，最后落单右侧留白；顶部翻页器 34×34，页码可输入回车跳转。
- 橡皮按面积擦（GoodNotes 式），撤销/重做能还原被剪掉的段。
- 复制文稿默认**不带**时间戳，设置里可开；复制成功弹底部 toast。
- 悬浮字幕：除了设置/返回/关闭三个按钮和设置面板，整窗都能拖（顶部 44dp 也归拖动区）。
- 每次改动**不打包**，等用户说"出包"再打。

## 待真机验证（代码已改，包没装）

1. 星屑从大变小、不飞远、不掉帧。
2. PDF 打开即连续滚动，且真能往下滚。
3. 双页猛力横滑整屏翻页：手指往左 = 下一屏，往右 = 上一屏（方向若反了，改 `finishSwipe` 里的两个分支即可）。
4. 橡皮只擦覆盖段。
5. 复制弹 toast + 时间戳开关生效。
6. 悬浮字幕整条顶栏可拖。

## 真机调试备忘

- `adb`：`D:\Androidsdk\platform-tools\adb.exe`，无线地址形如 `192.168.1.100:<随机5位数>`，**每次开无线调试都会变**，让用户发截图最快。
- CDP：`am start` → `pidof com.ziliaoku.app` → `adb forward tcp:9333 localabstract:webview_devtools_remote_<pid>` → `/json/list` 取 `"visible":true` 的 page 前 8 位 → `$env:CDP_PAGE=<id>; node drive.mjs './tests/xxx.mjs'`。
- 用户切到抖音/商店时 WebView `visible=false`，CDP 必挂；先拉回前台再连。
- 物理 1440×3168、密度 640、CSS 视口 360dp；`input tap/swipe` 需 ×1.633(x) / ×1.584(y)。

## 已知欠账

- 整体响应偏慢，已优化三处热点（批注层按主键读、橡皮按帧合并、滚动页码每帧一次），但没做过帧率测量。
- 1.0.42 及更早的包里，"复制文稿"的反馈在页面顶部，滚到卡片下面就看不见——所以用户会觉得没反应。
