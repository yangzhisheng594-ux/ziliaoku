# 开源方案调研（OPEN SOURCE RESEARCH）

原则：**动手写之前，先查 GitHub 有没有成熟方案**。本文件记录每个核心模块的调研结论、许可证与最终取舍。
只写核实过的东西：仓库地址、许可证、活跃度都来自 GitHub API 实际返回；没找到确切项目的，明写「未找到」。

最近更新：2026-12-06（新增第八节：同类项目全量扫描，不设 star 门槛）

---

## 一、录音与实时转写

### 已采用：sherpa-onnx

| 项 | 内容 |
| --- | --- |
| 仓库 | https://github.com/k2-fsa/sherpa-onnx |
| 许可证 | Apache-2.0 |
| 活跃度 | 16,369 stars，最近一次推送 2026-12-01（每天在动） |
| 形态 | C++ 核心 + 12 种语言绑定；Python 包、Android AAR、iOS、Rust 都有 |
| 模型 | 流式 Paraformer 中文 int8：`encoder.int8.onnx`(158MB) + `decoder.int8.onnx`(68MB) + `tokens.txt`；说话人向量 CAM++ |
| 我们的用法 | 桌面：Python sidecar 里 `OnlineRecognizer.from_paraformer`，前端每 0.3s 推一片 16k PCM；安卓：`LocalAsr.kt` 用 AAR（`com.bihe0832.android:lib-sherpa-onnx`，Maven Central）+ `AudioRecord` 直采，同一套模型 |
| 复用结论 | **直接集成（A 级）**。断网可用、中文准确率够课堂用、Apache-2.0 允许商用。这一块没有自己写过一行识别算法 |

能力覆盖：Windows 麦克风采集（`getUserMedia` / `AudioRecord` 自己写）、中文流式识别（sherpa）、长时间录音（分片 + 队列）、音频文字同步（句首时间戳由能量判边界）、断网（全本地）、录音保存恢复（每 20s 草稿）、时间戳与回放联动（前端）。

未解决（如实）：**方言与专业术语**没做适配（没有热词表、没有领域微调）；说话人聚类在真实多人课堂上仍标「实验性」。

### 调研过但没采用

| 仓库 | 许可证 | 结论 |
| --- | --- | --- |
| [QuentinFuxa/WhisperLiveKit](https://github.com/QuentinFuxa/WhisperLiveKit) 11,320★ | Apache-2.0 | 许可证友好，但它是 **Python 服务 + Whisper 系模型**，最小可用体积和显存门槛都比 Paraformer int8 高，且自带一套 WebSocket 协议栈，与现有 sidecar 重复。**只取设计思路**（流式分片 + 端点检测 + 断句策略），不引代码 |
| [homelab-00/TranscriptionSuite](https://github.com/homelab-00/TranscriptionSuite) 819★ | **GPL-3.0** | 能力最像（本地 STT、多后端、diarization、日历模式），但 **GPL-3.0 有传染性**，直接集成或抄代码会把整个项目拖成 GPL。**明确排除**，只看交互设计 |
| 「Transcribe Offline」 | — | GitHub 上没有与之对应的、可确认为单一权威项目的仓库（同名零散小项目，无维护）。**不采用**，避免引用不存在的上游 |

---

## 二、AI 课堂学习（总结 / 提纲 / 问答）

**现状：薄接入层已落地（课堂提纲）。** 转写文稿 → OpenAI 兼容接口 → 带行号引用的结构化提纲 → 行号映射回时间戳，点一下跳回原话。实现见 `src/lib/aiNotes.ts` + `src/AiOutline.tsx`。

调研结论：

- 文档里点名的 `lecture-note-app`、`CoursePilot` 在 GitHub 上**未找到确切同名且可确认的仓库**（按能力检索出来的都是 stars 个位数的小 demo，如 `TranscriptoLearn`、`lecture-transcriber`、`Enscribe`，无许可证或已停更），**不作为依赖**。
- 现成的「AI lecture notes」项目基本都绑死自己的转录链路（Whisper + 自有存储 + 自有前端），搬进来等于换掉现有 recorder/sidecar，违反「不破坏现有架构」。所以只借它们的**交互思路**（分段提纲、要点带引用、可重生成），不借代码。
- 真正需要自研的只有很薄一层：提示词、JSON 结构校验、行号→时间戳映射。这部分没有值得引的轮子。
- 模型接入刻意走 **OpenAI 兼容协议**（`POST {base}/chat/completions`），这样 LM Studio / Ollama / 各家云一个代码路径全兼容，也方便以后换本地 llama.cpp 时不动上层。

约束（设计决定）：每条要点必须带 `refs`（行号），越界引用直接丢弃；模型只依据文稿作答，不许补充外部知识；一次最多送 400 行，超出截断并在提示词里写明。

待办：课程内容问答、复习提纲导出、PPT 文本与文稿一起进提示词（现在只送文稿）。

---

## 三、资料库与阅读器

### 已采用

| 组件 | 许可证 | 用法 |
| --- | --- | --- |
| [mozilla/pdf.js](https://github.com/mozilla/pdf.js)（`pdfjs-dist` 5.7） | Apache-2.0 | PDF 渲染，自写单页 / 双页 / 连续滚动三种布局与批注层 |
| `docx-preview` / `mammoth` / `pptx-preview` / `xlsx` | Apache-2.0 / BSD-2 / ISC / Apache-2.0 | Office 与表格预览 |
| Tauri 2 + `tauri-plugin-sql` | MIT OR Apache-2.0 | 宿主能力 + 本地 SQLite |

### 调研过但没采用

| 仓库 | 许可证 | 结论 |
| --- | --- | --- |
| [navaneethbv/navpdf](https://github.com/navaneethbv/navpdf) 1★ | 仓库未声明 LICENSE | 技术栈完全一致（Tauri + React + PDF.js），但只有 1 star、无许可证、体量小。**不能引代码**（无许可证＝保留所有权利），只当同栈参考 |
| `Lume`、`Paperdesk` | — | 同名项目众多，无法确认指向哪一个；**不采用**，避免错认上游 |

自研部分（属于必须自己写、没有成熟替代的）：书架/课程的组织模型、资料与笔记/批注的本地数据设计、大文件按需渲染策略。

---

## 四、真题 / 刷题

**现状：只做离线个人题库**（本地错题本、收藏、套题计时、评论只存本机）。

调研结论：GitHub 上的开源题库系统（各类 `exam-system`、`online-judge`）几乎都是 **Web 服务端 + 数据库 + 管理后台**形态，与「本机优先、无账号」冲突。离线场景没有值得集成的现成项目，**自主开发（D 级）**，且刻意保持简单。

未来要上线「上传 / 审核 / 积分 / 举报」时再评估服务端方案，并与 Supabase（已在依赖里但未配置）对齐。

---

## 五、长江雨课堂

**这一条最重要：先把事实摆正。**

| 项 | 内容 |
| --- | --- |
| 上游仓库 | https://github.com/IoneVesper/changjiang-yuketang-cli |
| 作者 | IoneVesper |
| 许可证 | MIT（`src-tauri/connector/LICENSE.txt` 保留原文） |
| 语言 / 体量 | Python，仓库约 12KB |
| 活跃度 | 0 stars，创建 2026-06-19，最近推送 2026-06-19（**基本静止**） |
| 形态 | **CLI 工具，不是 MCP Server**。电脑版从未使用任何雨课堂 MCP |

我们的用法（`src-tauri/connector/`）：

- `changjiang_yuketang_cli.py`（42KB）＝ 上游代码副本；
- `yuketang_connector.py`（28KB）＝ 自写的本地 HTTP 服务层：扫码授权 → 拉在学课堂 → 过滤近期(210天)/含可存 PPT/主修必修优先 → 过滤签到记录 → 下载 → 转 PDF → 回调前端入库；
- 端口 `127.0.0.1:39742`，带主程序看护（主程序死则自杀，避免孤儿占端口）。

所以：**「打开资料哭 → 选课程 → 选 PPT → 自动下载 → 进资料库」这条链路是我们自己的整合层在跑，底层的登录与下载来自上游 CLI。**

发现并修过的上游/集成问题：`start_owner_watchdog` 只 `from ctypes import wintypes` 没 `import ctypes`，打包后必崩（0.8.4 修）；`resampleTo16k` 把浮点直接 `Math.round` 成静音（0.8.3 修）。两处都在**集成层**解决，没有改上游下载逻辑。

风险：上游 0 stars、半年未更新，等于**单点依赖**。备选已记录：

| 备选 | 许可证 | 状态 |
| --- | --- | --- |
| [DonAzufre/rain-class-reviewer](https://github.com/DonAzufre/rain-class-reviewer) | MIT | 同样做长雨课件下载 + 复习材料，JS，带 MCP/Agent Skill 形态；2026-08 更新。**未使用**，作为上游失维时的替换候选 |

待办：给上游开 Issue 反馈 ctypes 问题并提 PR；把「上游版本 + 我们改了哪几处」在本文件持续登记。

---

## 六、许可证纪律（硬规则）

1. 引入前必须查 LICENSE，记录到 `THIRD_PARTY_NOTICES.md`；
2. **GPL / AGPL / SSPL / PolyForm / 禁商用** 一律先评估，默认不引；
3. 不复制他人 Logo、图标、专有视觉资产；
4. 修改过的上游文件保留原版权头与原 LICENSE；
5. 上游停更 → 在本文件登记替代方案；
6. 不为复用某个项目而破坏现有架构（宁可只借思路）。

## 七、下一轮要查的

- 本地 LLM 推理（`llama.cpp` / `candle` / `mistral.rs`）在 Tauri 里做「课堂总结」的可行性与包体积代价；
- PPTX → PDF 的纯前端方案（现在靠 LibreOffice/连接器，体积大）；
- 语音端点检测（VAD）现成实现（sherpa-onnx 自带 VAD 是否够用），替换现在「能量阈值 + 最近 50 片最小值」的土办法；
- 热词/领域词表注入（sherpa 的 hotwords）以改善专业术语识别。

---

## 八、同类项目全量扫描（2026-12-06，不设 star 门槛）

方法纠偏：此前按 stars 排序导致漏掉新发布的小项目。本轮改用 GitHub 仓库搜索 **按更新时间 + 相关度双通道**，中英文 9 组关键词（课堂/录音/转写/实时字幕/lecture/transcription/whisper android/sherpa/sensevoice/meeting notes），**0 star 项目一律纳入**。许可证凡标「已核验」均读过 LICENSE 原文；其余标「待核」，引用前必须补查。

### 8.1 与资料哭直接同类（录音 + 转文字 + AI 学习笔记）

| 项目 | Stars | 平台/技术 | 核心功能 | 许可证 | 复用结论 |
| --- | --- | --- | --- | --- | --- |
| [ClassCue 课醒](https://github.com/lu0973-cb02d/ClassCue) | 103 | Android Kotlin/Compose | 课表 + 离线录音转写（Vosk 小档内置 / Zipformer 中大档）+ **点名提问提醒（同音字容错）** + 逐句回放 + 全文搜索 + AAC 压缩 + 录音崩溃修复 + 华为手表端 | **MIT（已核验）** | **重点学习对象，B 级可移植**：点名打分引擎、模型目录 SHA-256 校验下载（GitHub/hf-mirror 双源）、录音修复 |
| [ClassEcho 课堂回声](https://github.com/jason121233/ClassEcho) | 4 | Android + Windows 桌面（Compose） | 离线实时字幕 + 自动答题 + 录音 + 云端精修 + Map-Reduce 总结 | **PolyForm Noncommercial（禁商用）** | 已部署本机试用。**代码一行都不能进资料哭**；只参考参数思路（endpoint 1.8s/2.5s、MIC 原始采集、2s 缓冲、静音 30s 暂停、预卷 1.5s） |
| [EyeOpener-Translator](https://github.com/zt-Fang/EyeOpener-Translator) | 76 | Android Kotlin | ClassEcho 的上游：悬浮实时字幕 + 41 语种翻译（sherpa/Vosk + ML Kit/云端/LLM） | Apache-2.0 | 可商用，悬浮字幕链路 A/B 级候选 |
| [NEKONOTE](https://github.com/acnekot/NEKONOTE) | 0 | **Compose Multiplatform：Android + Desktop 一套代码** | 课堂录音 + 实时 AI + 课后精修笔记 | 未见 LICENSE（默认版权保留） | 只借架构思路：跨端复用与资料哭路线一致 |
| [lecture-notes-assistant](https://github.com/Stark-X6/lecture-notes-assistant) | 2 | Windows/macOS JS | 课堂录音实时转写 + 课件/教材/模板结合 + **课程资料管理** + 多对话问答 + 预习复习资料 | **MIT（已核验）** | 与资料哭「资料库 + AI 学习」定位最接近的桌面实现，重点读 |
| [UniHelperProMax](https://github.com/Nimaj2002/UniHelperProMax) | 20 | Electron + FastAPI | 学生 all-in-one：日历 + Markdown 笔记 + **PDF 阅读批注 + 录音转写** + AI tutor + 任务板 | **AGPL-3.0（已核验）** | 功能组合最像资料哭，但 AGPL 传染，**只看交互不引代码** |
| [classnote](https://github.com/maoshaoxing/classnote) | 0 | Android Kotlin | 自动录音→转写→AI 笔记/总结（订阅制商业品） | 待核 | 竞品观察 |
| [Listen_this_lesson](https://github.com/cmhr0086/Listen_this_lesson) | 1 | Android Kotlin + sherpa-onnx | 课堂语音识别 + 课程记录 + AI 整理 | 待核 | 同引擎同场景，读 LocalAsr 对照 |
| [voice-note-ai-tutor 随堂录](https://github.com/username-1234567/voice-note-ai-tutor) | 2 | Android Kotlin/Compose | 录音 + **拍照标记**，课后 AI 逐张讲解（DeepSeek 流式、LaTeX） | 待核 | 「录音时间轴 × 照片」对齐思路值得借 |
| [classroom-notes](https://github.com/LAmireuxP/classroom-notes) | 1 | Android 原生 Java（APK 187KB） | 笔记 + 待办 + 转写 + AI 总结，零第三方依赖 | 待核 | 极简实现参考 |
| [classroom-translator](https://github.com/soyoung5565/classroom-translator) | 0 | Android Kotlin | 三引擎 ASR 切换（云端流式/本地/分片回退）+ **自研 AGC 增益** + 整课转录 | 待核 | AGC 与引擎回退策略 |
| [lecture_assistant](https://github.com/chan666777/lecture_assistant) | 0 | Flutter（iOS/Android/Win） | 日语课堂同传 + 上下文纠错批量翻译 + 自动分节总结 | 待核 | 分节总结思路 |
| [keji-ai-study-assistant 课迹](https://github.com/tybqfsqj/keji-ai-study-assistant) | 0 | Python + Android/iOS 原生 + Web | 本地转写 + AI 网课学习 | 待核 | 多端工程组织参考 |
| [ApocNote KNote](https://github.com/Skier33/ApocNote-app) | 0 | TypeScript | 录音→章节划分 + 知识点 + 公式 + 题目归纳 + PDF 导出 | 待核 | 「课堂题目归纳」与真题模块联动思路 |
| [ZhiJi2026 智记](https://github.com/AKAYWJ/ZhiJi2026) | 4 | Python（另有 Gitee） | 拍照（板书/PPT）+ 录音 → 融合笔记 + 思维导图 + 复习提纲 | 待核 | 多模态融合思路 |
| [Listenote 听课](https://github.com/Snowflake006/Listenote) | 2 | Windows Python | 本地离线课堂录音转写与笔记 | 待核 | — |
| [echonote](https://github.com/Qsianuo/echonote) | 7 | Python faster-whisper + Web | 本地录音 + 实时转写 | 待核 | — |
| [LectureEdit](https://github.com/bocchitherock888-ux/LectureEdit) | 1 | Tauri + Rust + React（qwen3-asr） | **录音时即修订转写** + 公式/图片/例子 + 按句回放 + 全文搜索 | 待核 | 与资料哭技术栈最接近，边录边改交互重点看 |
| [meetlaud](https://github.com/geovanneb/meetlaud) | 5 | Swift + Kotlin 双原生 | 全本机 whisper + llama.cpp + 说话人识别 + 问答 | 待核 | 端侧 LLM 总结参考 |
| [lecturevault](https://github.com/Mastn1kth/lecturevault) | 0 | Kotlin 四平台 | 录音转写 + Markdown + Obsidian 导出 + 恢复流程 | 待核 | — |

### 8.2 Android 离线转写 / 实时字幕组件（引擎层）

| 项目 | Stars | 说明 | 许可证 | 结论 |
| --- | --- | --- | --- | --- |
| [WaveScribe](https://github.com/Confusedisprecious/WaveScribe) | 2 | sherpa-onnx + SenseVoice：实时转写 / 文件转写 / 原始录音自动保存 | 未见 LICENSE | **与资料哭录课模块几乎同构**，只借思路 |
| [Android_Local_Live_Caption](https://github.com/SaitoTommo/Android_Local_Live_Caption) | 4 | 全本机实时字幕 + 说话人识别 + 导出 | 待核 | 说话人挂载方式对照 |
| [meet_trace 会迹](https://github.com/zhangheng2022/meet_trace) | 6 | Flutter：SenseVoice + **3D-Speaker 说话人分离** + sherpa | **MIT（已核验）** | 声纹分离 B 级参考（0.8.18 CAM++ 方案对照） |
| [Scrib](https://github.com/23rd/Scrib) | 112 | whisper.cpp 端侧转写，FOSS | **GPL-3.0（已核验）** | 只看思路 |
| [LiveTranscribe-Android](https://github.com/chartmann1590/LiveTranscribe-Android) | 29 | Whisper 实时转写（活跃） | 待核 | 实时分片策略 |
| [whisper_android](https://github.com/vilassn/whisper_android) | 696 | TFLite Whisper（2023 起） | 待核 | 历史参考 |
| [react-native-sherpa-onnx](https://github.com/XDcobra/react-native-sherpa-onnx) | 50 | RN TurboModule：STT/TTS/VAD/分离，Android+iOS | 待核 | 若走 RN 跨端可直接评估 |
| [voite](https://github.com/locvel/voite) | 131 | Flutter 加密录音日记 + 本地转写 | 待核 | 加密存储思路 |
| [daedalus-echo](https://github.com/DaedalusApps/daedalus-echo) | 14 | Whisper + Gemma 3 全离线录音助手 | 待核 | 端侧 LLM |
| [anti-vocale](https://github.com/RisorseArtificiali/anti-vocale) | 162 | 语音消息本地转写 | 待核 | — |
| [voltip](https://github.com/sunerpy/voltip) | 146 | Rust/Tauri 全平台；手机可作电脑麦克风（E2E 加密） | 待核 | 「手机当 PC 麦克风」链路参考 |
| [anxinzhuan 安心转](https://github.com/233stone/anxinzhuan) | 3 | Rust 全平台批量转写 + 说话人 + 时间轴 | 待核 | — |
| 悬浮字幕族：[LiveSub-Offline-Translator](https://github.com/R-Dilipkumar/LiveSub-Offline-Translator) 16★ / [InstantCaption](https://github.com/zmxhot/InstantCaption) 40★（NPU）/ [LiveSub-Pro](https://github.com/siam38/LiveSub-Pro) 2★ / [AudioScript-Android](https://github.com/alighhjj/AudioScript-Android) 1★ / [floatcap](https://github.com/Ghfight-bilibili/floatcap) 1★（平板内录）/ [OpenCaption](https://github.com/samael0119/OpenCaption) 1★ / [HearizonSync-Mobile](https://github.com/eyru/HearizonSync-Mobile) 0★ / [MagNorns/LiveSub](https://github.com/MagNorns/LiveSub) 0★ | — | 系统声音/麦克风 → 本地 ASR → 悬浮字幕，多为 sherpa/SenseVoice + ML Kit | 均待核 | 若资料哭做悬浮窗/内录，从这里选 |
| 输入法族（外围）：[local-voice-ime](https://github.com/Lewin671/local-voice-ime) 1★ / [fcitx5-sensevoice](https://github.com/stormrise/fcitx5-sensevoice) 1★ / [soksak](https://github.com/KyongSik-Yoon/soksak) 3★（NPU+悬浮球） | — | 端侧语音输入 | 待核 | 外围参考 |

### 8.3 雨课堂相关（接资料哭雨课堂模块）

| 项目 | Stars | 说明 | 结论 |
| --- | --- | --- | --- |
| [ykt_assistant](https://github.com/FirmPluvia/ykt_assistant) | 13 | 非官方雨课堂 Android 助手：签到、**课件查看与下载**、历史习题、AI 答题、多账号 | 与现有 MCP 能力对照，课件下载链路可互验 |
| [yuketang-android-helper](https://github.com/serein918/yuketang-android-helper) | 2 | 动态二维码直进课堂、独立答题页、全屏 PPT 缩放 | 交互参考 |
| [yuketang-reverse](https://github.com/2422725977/yuketang-reverse) | 0 | 接口逆向字段级证据 + Frida 脚本 | 仅研究，不引入 |

### 8.4 本轮结论

1. **没有**发现与资料哭「资料库 + 录课转写 + 雨课堂 + 真题」四合一完全相同的项目；最接近的单点竞品是 **ClassCue（课堂链路，MIT）** 和 **lecture-notes-assistant（桌面学习链路，MIT）**。
2. 商用红线（已核验，代码禁入）：ClassEcho（PolyForm 禁商用）、UniHelperProMax（AGPL）、Scrib（GPL）、TranscriptionSuite（GPL，见第一节）。
3. 可商用、值得马上读源码的：**ClassCue、EyeOpener-Translator、meet_trace、Stark-X6/lecture-notes-assistant**。
4. 下一步：① 读 ClassCue `engine/`（点名打分、模型目录校验、录音修复）；② 用 ClassEcho 的 endpoint/VAD 参数对照调自家断句；③ 0.8.18 声纹分离前对照 meet_trace 的 3D-Speaker 接法。
