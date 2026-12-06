# 资料哭 (ZILIAOKU)

**大学生个人学习工作台 —— 上课录音、实时转写、课程资料、刷题复习，全在本机跑。**

[![CI](https://github.com/yangzhisheng594-ux/ziliaoku/actions/workflows/ci.yml/badge.svg)](https://github.com/yangzhisheng594-ux/ziliaoku/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Android-lightgrey.svg)](#快速开始)
[![Tauri](https://img.shields.io/badge/Tauri-2-orange.svg)](https://tauri.app)

不需要注册账号。录音、文稿、批注、笔记、错题、投稿全部只存在你自己电脑上。转写用本地模型，断网也能上课。

目标是跑通一条线：**获取课程资料 → 上课录音 → 实时转写 → AI 提炼 → 资料管理 → 真题练习 → 复习**

## 功能

**录课**
- 桌面与安卓都做本地实时中文转写（sherpa-onnx 流式 Paraformer），断网可用，每句带句首时间戳，点时间戳跳回音频对应位置。
- 开始 / 暂停 / 继续 / 停止，录音中手动打点；每 20 秒落草稿，异常退出可恢复。
- 说话人自动聚类（**实验性**），标签可改名成「老师」「同学」。
- 安卓 0.8.5 起内置离线模型，自己开 `AudioRecord` 采音、自己编 m4a，不依赖手机有没有系统语音服务。

**AI 学习**
- 录音详情里点「生成提纲」：把转写文稿交给任意 OpenAI 兼容模型（LM Studio / Ollama / 云端都行），拿回分节要点。
- 每条要点带时间戳，点一下跳回那句原话；模型只依据文稿作答，编出来的行号会被丢掉。
- 模型地址、模型名、密钥只存本机；没配模型时这一块就是一块空面板，不影响其他功能。
- 用本机 Ollama 时填 `http://127.0.0.1:11434/v1`、模型名填 `qwen3:4b`（或已拉取的其他模型）。**Ollama 默认拒绝 `http://tauri.localhost` 来源**，必须先带白名单启动：`OLLAMA_ORIGINS=http://tauri.localhost ollama serve`，否则点生成会报「生成失败」。Windows 临时设环境变量后重启 Ollama 即可，不需要改应用。

**资料库**
- PDF 三种布局（单页 / 双页 / 连续滚动），记住读到哪页；画笔、高亮、橡皮擦、撤销，笔迹绑文件存本机。
- 支持 DOCX / PPTX / XLSX / 图片 / TXT / Markdown / CSV / JSON / YAML 预览；不支持的格式明确提示，绝不伪装成能读。
- 从系统文件选择器批量导入，SHA-256 去重；书架与课程组织，同一份资料可归多个书架。

**雨课堂**
- 书架右上角「＋」→ 长江雨课堂 → 微信扫码授权，电脑端直接拉到本地资料库。
- 只显示近期、含可保存 PPT 的课程，优先主修/必修，过滤签到记录。
- 底层基于开源 CLI [changjiang-yuketang-cli](https://github.com/IoneVesper/changjiang-yuketang-cli)（MIT），登录与下载流程归上游，筛选与入库是我们自己的。

**真题**
- 离线个人题库：套题计时、整套提交后统一出答案、错题本、收藏；评论只存本机。

## 界面红线（不是审美偏好，是门禁）

正文不教操作，动作只放按钮上；空状态只说一句状态，不写收益广告；报错只讲限制；底部导航避让系统安全区，触控热区 ≥44px。这些由 `scripts/loop/` 的 `ux` 门禁自动巡检，CI 里也跑。

## 快速开始

需要 Node.js 20.19+ 或 22.12+、Python 3.9+、PyInstaller 6、Rust stable、Windows C++ Build Tools、WebView2 Runtime。

```powershell
npm install
npm run dev      # 只预览前端（浏览器）
npm run build; npm run app    # 桌面应用
```

出安装包：

```powershell
npm run bundle -- --bundles nsis        # Windows x64 NSIS，内含连接器与语音模型（约 282MB）
npm run android:init -- --ci            # 首次
npm run android:build -- --apk --target aarch64
```

离线识别模型不在 git 里（226MB）。出正式 APK 时由出包脚本把 `src-tauri/resources/models/asr/{encoder.int8.onnx,decoder.int8.onnx,tokens.txt}` 拷进 `app/src/main/assets/asr/`，AAR 放 `app/libs/sherpa-onnx.aar`；不带模型时 App 自动退回系统语音服务。

## 架构

```
src/                 React + TypeScript 前端（Windows 与 Android 共用）
src-tauri/           Rust 宿主：窗口、SQLite、sidecar 生命周期
  connector/         Python 连接器：语音识别服务（:39743）、雨课堂服务（:39742）
  resources/models/  ASR 与说话人模型（不入库）
  gen/android/       安卓工程，含 LocalAsr.kt（内置离线识别）
scripts/loop/        出包门禁与 UX 巡检
tests/               前端纯逻辑单测
docs/                设计文档、路线图、实施日志
```

前端不碰系统能力，Rust 只管宿主，业务逻辑在 TypeScript 与 Python 连接器里。连接器只监听 `127.0.0.1`。

## 验证

```powershell
npm run build
npm run lint
cargo check --manifest-path src-tauri/Cargo.toml
npm run test:unit          # vitest 前端 + Python 连接器 unittest
node scripts/loop/loop.mjs # 全部门禁，任一不绿不出包
```

门禁包括 `unit` / `typecheck` / `web` / `spec` / `ux` / `formats` / `recorder` / `recorder-e2e` / `pdf-reader` / `patrol` / `mobile-ui`。其中 `recorder-e2e` 用真应用 + 真模型 + 中文合成语音跑 19 项自动判定；`pdf-reader`、`patrol` 用真 Chrome 操作。

## 已知限制（如实说明）

- 说话人区分是**实验性**：合成语音上基本分不开，真人课堂效果需要实测；分错时点标签改名即可。
- 安卓录音**没有真机自动化验证**（无连接设备），只验了 APK 内模型、JNI 库、类名齐全。
- 方言与专业术语没做适配（无热词表、无领域微调）。
- 雨课堂连接器依赖扫码登录态，cookie 过期要重扫；上游 CLI 自 2026-06 起未更新，属单点依赖。
- 真题 / 「别哭」社区：数据只在本机；Supabase 代码在仓库里但未配置、未测连通。
- **AI 学习只做了提纲**：不内置模型，要自己填一个 OpenAI 兼容地址；课程问答、复习提纲导出、课件页参与上下文都还没做。生成的提纲目前不落库，关掉详情就没了。
- 实名支付、云端同步未做；sidecar 里有 OCR 接口，界面没有入口。
- 阅读器不支持的格式（`.doc` / `.ppt` 旧二进制）会明确提示，不会伪装成可读。

## 文档

| 文档 | 内容 |
| --- | --- |
| [docs/README.md](docs/README.md) | **文档总索引**：34 份文档按用途分组，找东西从这进 |
| [docs/OPEN_SOURCE_RESEARCH.md](docs/OPEN_SOURCE_RESEARCH.md) | 每个模块查了哪些开源方案、许可证、为什么用/不用 |
| [docs/PRODUCT_ROADMAP.md](docs/PRODUCT_ROADMAP.md) | 五个模块现状与阶段计划、明确不做的事 |
| [docs/IMPLEMENTATION_LOG.md](docs/IMPLEMENTATION_LOG.md) | 每轮 LOOP 的问题、做法、验证结果 |
| [docs/qa/测试标准与执行手册.md](docs/qa/测试标准与执行手册.md) | 测试标准：用户画像、旅程剧本、场景矩阵、量化门槛、取证规范、缺陷写法 |
| [docs/00-文档总览与开发模型.md](docs/00-文档总览与开发模型.md) | 早期设计与开发模型（历史文档，编号 00~21） |
| [CHANGELOG.md](CHANGELOG.md) | 版本变更 |

## 贡献

见 [CONTRIBUTING.md](CONTRIBUTING.md)。动手前先读 [docs/OPEN_SOURCE_RESEARCH.md](docs/OPEN_SOURCE_RESEARCH.md)：这个项目优先复用成熟开源方案，不重复造轮子。安全问题走 [SECURITY.md](SECURITY.md)，别开公开 Issue。

## 许可证

本项目代码以 [MIT](LICENSE) 发布，Copyright (c) 2026 yangzhisheng594-ux。

第三方组件（内嵌的雨课堂 CLI、sherpa-onnx 与随包分发的模型、各 npm/crate 依赖）各自保留原许可证，逐项见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。未引入 GPL / AGPL 代码。
