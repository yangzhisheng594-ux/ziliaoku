# 资料哭

个人本地知识资料库。当前版本完成第一阶段的可运行桌面应用，并提供共用前端的 Android ARM64 预览包。

## 当前功能

- **课堂录音（默认首页）**：本机录音、开始/暂停/停止控制、录音中手动标记时间点、回放跳转、文稿编辑；**本地实时转写**（流式 Paraformer，文字即时上屏）、**说话人校准与区分**（默认说话人一/二/三，支持点击重命名为「老师」「学生」）、**本地 OCR**（图片识别文字并可手动校正）、重点知识点标记。音频、图片与转写文本全部在本机处理，不上传服务器。
- **PDF / PPTX 批注**：画笔、高亮、橡皮擦、撤销，颜色与粗细可调，笔迹与文件绑定保存在本机。
- **真题社区**：免费资料检索、热度/最新排序、点赞收藏、投稿、公告与反馈；已关闭私信，禁止私下交易。
- **刷题**：套题计时、整套提交后统一出答案、本地错题本与收藏题、先发后审评论。
- 从系统文件选择器批量导入资料，按 SHA-256 去重。
- 文件内容保存在应用本地目录；书架、课程、资料元数据和笔记保存在本地。
- 创建书架并将同一份资料归入多个书架。
- 资料库支持搜索、封面/网格/列表视图及格式标识；手机首页以书架封面为主，支持主题筛选和底部导航。
- 首页、课程中心、笔记和设置页面；笔记可关联资料并导出 Markdown。
- 从书架右上角“＋”进入导入流程，再选择长江雨课堂；微信确认即完成电脑端授权。连接器并行检查当前在学课堂，只显示近期且含可保存 PPT 的课程，优先展示平台标记的主修/必修课程并过滤签到记录。下载的课件作为普通 PDF 资料加入本地资料库。
- 支持 PDF、图片、TXT、Markdown、CSV、JSON、YAML 与日志的基础阅读预览。
- 不支持的文件格式会明确提示，不修改或伪装原文件。
- Windows 与 Android 共用 React、TypeScript 前端；Android 使用手机布局和底部导航。

应用不需要资料哭账号，也不会上传个人资料。录音、批注、错题、投稿与社区数据全部保存在本机（Windows 使用 SQLite + IndexedDB + 本机私有文件目录；浏览器开发预览使用 IndexedDB）。雨课堂扫码只用于读取用户有权限访问的课件，登录态保存在 Windows 本机。**本地 ASR / 说话人区分 / OCR 已接入**（sherpa-onnx + CAM++ + RapidOCR，Python sidecar 随应用启动，详见 `docs/16-本地语音引擎接入说明.md`）。实名支付、云端同步、AI 会议纪要、Android 端语音能力尚未接入，详见 `docs/17-v0.7.0变更说明.md`。

## 运行开发版

需要 Node.js 20.19+ 或 22.12+，Python 3.9+、PyInstaller 6、Rust stable、Windows C++ Build Tools 和 WebView2 Runtime。

```powershell
npm install
npm run build
npm run app
```

只预览前端：

```powershell
npm run dev
```

## 构建安装包

Windows x64 NSIS 安装器（构建时会把雨课堂连接器与本地语音引擎 sidecar 一并打包，语音模型约 282MB 内嵌其中）：

```powershell
npm run bundle -- --bundles nsis
```

Android 首次构建需安装 Android Studio/JDK、Android SDK Platform、Build Tools、NDK，并通过 SDK Manager 接受相关许可；随后初始化并构建 ARM64 APK：

```powershell
npm run android:init -- --ci
npm run android:build -- --apk --target aarch64
```

Android 构建会先用 `scripts/generate-android-static-icons.ps1` 将头像按比例居中放在白色圆角底板上，为旧版启动器生成静态图标；自适应图标使用同一前景和底板。

本仓库 `releases/` 中的 Android APK 使用本机 Android 调试证书签名，可直接用于本机安装测试。由于这是新生成的调试密钥，若设备上安装过旧调试签名版本，升级前需要先卸载旧版；应用商店发布前需换成自己的发布签名。Android 启动图使用白色背景，Windows 应用及桌面快捷方式图标保留透明背景。雨课堂扫码连接器仅打包在 Windows 桌面安装器中；Android 仍可导入本地课件并继续阅读。

## 验证

```powershell
npm run build
npm run lint
cargo check --manifest-path src-tauri/Cargo.toml
```

导入任意文本文件、创建书架、把资料加入书架、从资料页创建关联笔记，刷新或重启后检查数据是否保留。重复导入同一文件时会提示跳过。

## 数据位置

- Windows 数据库由 Tauri SQL 插件创建在应用配置目录。
- Windows 原始文件保存在应用本机数据目录的 `documents/` 下。
- 删除资料目前使用软删除字段，原始文件不会被物理删除。

## 当前范围

统一 PDF 工具栏、PDF 阅读位置跟踪与批注、DOCX/EPUB/PPT 阅读、思维导图和 Android 雨课堂直连属于后续阶段。雨课堂连接器基于 [changjiang-yuketang-cli](https://github.com/IoneVesper/changjiang-yuketang-cli)，其 MIT 许可随 Windows 安装器附带；连接器仅面向用户已授权的课堂与课件。
