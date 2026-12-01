# 资料哭

个人本地知识资料库。当前版本完成第一阶段的可运行桌面应用，并提供共用前端的 Android ARM64 预览包。

## 当前功能

- **课堂录音（默认首页）**：本机录音、开始/暂停/继续/停止、录音中手动标记时间点、回放跳转、文稿编辑；**本地实时转写**（流式 Paraformer，sherpa-onnx，断网可用，中文课堂内容真的出字，每句带句首时间戳，点时间戳跳回音频对应位置）；**说话人自动聚类（实验性）**：按音色在本次录音内区分说话人一/二…，标签可点击改名（如「老师」），在真人多人录音上的准确度尚未系统验证；每 20 秒落草稿，异常退出后可恢复。音频与转写文本全部在本机处理，不上传服务器。真应用端到端门禁见下文「验证」。
- **PDF 阅读**：单页 / 双页 / 连续滚动三种布局，记住上次读到的页码；批注（画笔、高亮、橡皮擦、撤销），颜色与粗细可调，笔迹与文件绑定保存在本机。PPTX 可批注。
- **真题社区（本机演示版）**：资料检索、热度/最新排序、点赞收藏、投稿、公告与反馈——全部只保存在本机，**没有接入社区服务器，没有审核、稿费或提现**。
- **界面红线**：正文不教操作（动作只在按钮上）、空状态只说一句状态（不写收益广告）、报错只讲限制；底部导航避让系统安全区、触控 ≥44px；换页同组滑动跨组淡入、文稿水墨渐显、数字等宽。由 `ux` 门禁自动巡检。
- **手机版离线录音转写**：APK 内置桌面同款 sherpa-onnx 流式 Paraformer 模型，自己开 `AudioRecord` 采音，一路识别一路编成 m4a，不依赖手机有没有系统语音服务、不联网。代价是 APK 约 254MB。
- **刷题**：内置示例套题（演示用，不是真题）、套题计时、整套提交后统一出答案、本地错题本与收藏题；评论只存本机。
- 从系统文件选择器批量导入资料，按 SHA-256 去重。
- 文件内容保存在应用本地目录；书架、课程、资料元数据和笔记保存在本地。
- 创建书架并将同一份资料归入多个书架。
- 资料库支持搜索、封面/网格/列表视图及格式标识；手机首页以书架封面为主，支持主题筛选和底部导航。
- 首页、课程中心、笔记和设置页面；笔记可关联资料并导出 Markdown。
- 从书架右上角“＋”进入导入流程，再选择长江雨课堂；微信确认即完成电脑端授权。连接器并行检查当前在学课堂，只显示近期且含可保存 PPT 的课程，优先展示平台标记的主修/必修课程并过滤签到记录。下载的课件作为普通 PDF 资料加入本地资料库。
- 支持 PDF、图片、TXT、Markdown、CSV、JSON、YAML 与日志的基础阅读预览。
- 不支持的文件格式会明确提示，不修改或伪装原文件。
- Windows 与 Android 共用 React、TypeScript 前端；Android 使用手机布局和底部导航。

应用不需要资料哭账号，也不会上传个人资料。录音、批注、错题、投稿与社区数据全部保存在本机（Windows 使用 SQLite + IndexedDB + 本机私有文件目录；浏览器开发预览使用 IndexedDB）。雨课堂扫码只用于读取用户有权限访问的课件，登录态保存在 Windows 本机。**本地 ASR / 说话人聚类已接入**（sherpa-onnx + CAM++，Python sidecar 随应用启动、随应用退出），sidecar 内有 OCR 接口但**界面没有 OCR 入口**。实名支付、云端同步、AI 会议纪要尚未接入；Android 端离线转写自 0.8.5 起已接入（内置模型）。

## 已知限制（如实说明）

- 说话人区分是**实验性**：在合成语音上基本分不开，真人课堂效果需要实测；分错时点标签改名即可。
- 安卓端自 0.8.5 起用内置离线模型转写并同时保存 m4a；模型缺失时才退回系统语音服务（可能需联网、且不保存音频）。**安卓录音仍无真机自动化验证**（无连接设备），只验了 APK 内模型 / JNI 库 / 类名齐全。
- 真题社区 / 刷题 / 「别哭」社区：数据只在本机；Supabase 社区代码在仓库里但未配置、未测连通。
- 雨课堂连接器依赖扫码登录态，cookie 过期需重新扫码；本轮未做真实账号回归。
- 阅读器不支持的格式（如 .doc / .ppt 旧版二进制）会明确提示，不会伪装成可读。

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

离线识别模型不在 git 里（226MB）。出正式 APK 时由出包脚本把 `src-tauri/resources/models/asr/{encoder.int8.onnx,decoder.int8.onnx,tokens.txt}` 拷进 `app/src/main/assets/asr/`，sherpa-onnx 的 JNI/AAR 放在 `app/libs/sherpa-onnx.aar`。直接跑 `npm run android:build` 不会带模型，此时 App 自动退回系统语音服务。

本仓库 `releases/` 中的 Android APK 使用本机 Android 调试证书签名，可直接用于本机安装测试。由于这是新生成的调试密钥，若设备上安装过旧调试签名版本，升级前需要先卸载旧版；应用商店发布前需换成自己的发布签名。Android 启动图使用白色背景，Windows 应用及桌面快捷方式图标保留透明背景。雨课堂扫码连接器仅打包在 Windows 桌面安装器中；Android 仍可导入本地课件并继续阅读。

## 验证

```powershell
npm run build
npm run lint
cargo check --manifest-path src-tauri/Cargo.toml
npm run test:unit                   # vitest 前端纯逻辑单测（秒级）
node scripts/loop/loop.mjs            # 全部门禁；任一没绿就不允许出包
```

出包红线门禁（`scripts/loop/`）：`unit` / `typecheck` / `web` / `spec` / `ux` / `formats` / `recorder` / `recorder-e2e` / `pdf-reader` / `patrol` / `mobile-ui`。其中：

- `ux`：UX 六条红线自动巡检。`ux-patrol.mjs` 逐字符解析 JSX，区分正文 / 按钮 / 提示属性，查「正文含操作指令」「空状态文案过长或写成营销腔」「机器视角文案」；`ux-layout.mjs` 真 Chrome 手机视口注入 34px 安全区，量底部导航避让与 ≥44px 触控；`ux-style.mjs` 静态扫粗黑边框、换页动效、水墨渐显、等宽数字、拖拽无过渡、反馈回弹。

- `unit`：vitest 23 条（PCM 转换 / 重采样 / sidecar 请求体 / MIME 嗅探 / 导入过滤器 / 本地存储工具）+ Python 连接器 25 条 unittest（`src-tauri/connector/test_*.py`），不开浏览器不加载模型。
- `recorder-e2e`：用隔离标识构建的真应用 + 真 sidecar + 真模型 + 中文合成语音，19 项自动判定（引擎身份、残留清场、出字速度、字错率、暂停/继续、尾句 flush、时间戳与跳转、音频时长、强杀后无孤儿、重启持久化、离线、控制台）。样本由 `scripts/loop/make-tts-fixture.ps1` 用 Windows 自带语音合成。
- `pdf-reader`：真 Chrome 导入 12 页 PDF，验证单页 / 连续滚动 / 双页 / 阅读进度恢复 / 键盘翻页。
- `patrol`：真 Chrome 把导入 → 阅读 → 收藏 → 删除 → 回收站 → 笔记 → 书架 → 录音走一遍，手机与桌面两套视口。

导入任意文本文件、创建书架、把资料加入书架、从资料页创建关联笔记，刷新或重启后检查数据是否保留。重复导入同一文件时会提示跳过。

## 数据位置

- Windows 数据库由 Tauri SQL 插件创建在应用配置目录。
- Windows 原始文件保存在应用本机数据目录的 `documents/` 下。
- 删除资料目前使用软删除字段，原始文件不会被物理删除。

## 当前范围

DOCX/EPUB/Office 的批注、思维导图和 Android 雨课堂直连属于后续阶段（阅读位置跟踪、PDF 批注与双页/连续滚动已实现）。雨课堂连接器基于 [changjiang-yuketang-cli](https://github.com/IoneVesper/changjiang-yuketang-cli)，其 MIT 许可随 Windows 安装器附带；连接器仅面向用户已授权的课堂与课件。
