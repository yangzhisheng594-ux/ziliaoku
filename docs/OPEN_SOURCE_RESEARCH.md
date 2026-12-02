# 开源方案调研（OPEN SOURCE RESEARCH）

原则：**动手写之前，先查 GitHub 有没有成熟方案**。本文件记录每个核心模块的调研结论、许可证与最终取舍。
只写核实过的东西：仓库地址、许可证、活跃度都来自 GitHub API 实际返回；没找到确切项目的，明写「未找到」。

最近更新：2026-12-02（0.8.5 出包后）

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
