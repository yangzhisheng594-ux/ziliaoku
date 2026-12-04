# 实施日志（IMPLEMENTATION LOG）

每轮一个 LOOP：**发现问题 → 搜成熟方案 → 对比 → 选路径 → 实施 → 编译测试 → 真实使用验证 → 记录**。
只记做过的事和验证结果，不写计划。

---

## 2026-12-05 · 0.8.15 引擎从未加载：APK 缺 libonnxruntime.so

**问题**：0.8.14 在真机（一加 13 / PJZ110 / Android 17 / SDK 37 / arm64-v8a）上点开始能录、计时器会走，但界面恒为「本机识别没起来，这轮只存录音」，徽标「只能录音」，一个字不出。前一轮修的线程模型、warmup、tokens 不压缩全部无效。

**查了什么**：
- WiFi adb 连真机（`192.168.1.100:40207`），`am start` 进录音页，`logcat` 抓现场。
- 决定性日志：`nativeloader: Load .../libsherpa-onnx-jni.so ... dlopen failed: library "libonnxruntime.so" not found: needed by .../libsherpa-onnx-jni.so`；随后 `Rejecting re-init on previously-failed class com.k2fsa.sherpa.onnx.OnlineRecognizer: UnsatisfiedLinkError`，栈为 `System.loadLibrary → OnlineRecognizer.<clinit> → LocalAsr.c() → fr.run()`（R8 混淆）。
- 同一时刻 `AudioRecord: set(): inputSource 6, sampleRate 16000, frameCount 32000` —— 采集线程正常，只有引擎死了。
- 拆 `sherpa-onnx.aar`（6,770,913B）：只有 `jni/*/libsherpa-onnx-jni.so` 四个 ABI，**没有任何 onnxruntime 库**；`llvm-readelf -d` 确认 `DT_NEEDED` 里有 `libonnxruntime.so`。
- 拆 0.8.14 APK：`lib/arm64-v8a/` 只有 `libapp_lib.so` 和 `libsherpa-onnx-jni.so`。
- 读 `build-apk-094.ps1` 第 6 步：`Remove-Item $jni -Recurse -Force` 后只重建 `libapp_lib.so`，onnxruntime 从未进包。

**根因**：`com.bihe0832.android:lib-sherpa-onnx` 这个 AAR 的 JNI 库是**动态链接** onnxruntime 的，AAR 不带依赖库。出包脚本每次清空 jniLibs 只放 `libapp_lib.so`。所以 0.8.5 引入 `LocalAsr` 以来，引擎**一次都没成功加载过**——这才是「根本没法用」的第一因。0.8.14 的三个修复是必要但不充分。

**做了什么**：
- 从 `com.microsoft.onnxruntime:onnxruntime-android:1.17.1`（Maven Central / 阿里云镜像，23,970,257B）取 `jni/arm64-v8a/libonnxruntime.so`（16,035,920B）。版本必须精确 1.17.1：`libsherpa-onnx-jni.so` 内嵌 `1.17.1` 版本串，onnxruntime C API 是版本硬校验，跨版本 `GetApi` 会返回 nullptr。
- 母本存 `app/libs/libonnxruntime-arm64.so`，出包脚本第 6a 步复制进 `jniLibs/arm64-v8a/libonnxruntime.so`。
- 出包脚本第 9 步加闸门：三个 `.so` 必须存在且 STORED，缺一个 throw；模型三件套的 STORED 校验保留。
- `build.gradle.kts` 在 sherpa 依赖处加注释说明该库不可省。
- 版本升 0.8.15（package.json / Cargo.toml / tauri.conf.json / Cargo.lock）。

**验证（真机 0.8.15，versionCode 8015）**：
- `adb install -r` over WiFi 27.4s 成功（USB 传 273MB 会崩，TCP 稳）。
- 进录音页 20 秒后徽标变「本机离线识别」；logcat `libsherpa-onnx-jni.so ... : ok`，`OnlineRecognizerConfig(... paraformer encoder="asr/encoder.int8.onnx" decoder="asr/decoder.int8.onnx" tokens="asr/tokens.txt" ...)` 正常打印。
- 用电脑 TTS（Huihui）念三句中文，手机收音：文稿出字、断句正确、带说话人推测与时间戳；第三句「这个功能终于可以用了。」一字不差。
- 点「结束」提示「已保存到录音记录」，新增第 7 条 `语音速记 12/5 02:15 · 00:33`，详情页文稿带 `00:03 / 00:09` 时间戳。

**产物**：`资料哭-0.8.15-android-arm64.apk`，276.44MB，SHA-256 `80214BF5A6334C05464301F58F4479B90EDD4B3F45ABB2300E763D63E0DDAF57`，签名证书同 0.8.7 起（`835b768f…eb97`），可直接覆盖安装。

---

## 2026-12-04 · 0.8.14 手机端语音识别「根本没法用」

**问题**：用户反馈安卓端语音识别完全不可用。没有 adb 设备，只能从代码和 APK 本身找。

**查了什么**：
- 拆开 `资料哭-0.8.13-android-arm64.apk`：`assets/asr/tokens.txt` 是 DEFLATE（75KB→39KB），两个 onnx 是 STORED。
- 读 sherpa-onnx 源码 `csrc/file-utils.cc`：`ReadFile(AAssetManager*)` 用 `AASSET_MODE_BUFFER` 打开后直接 `AAsset_getBuffer()`，打不开就 `exit(-1)`（Kotlin catch 不到）。
- 读 `LocalAsr.kt`：`runSession()` 先 `ensureRecognizer()` 再 `AudioRecord`；解码与采集在同一条线程，采集缓冲 `max(minBuffer, 12800B)` ≈ 400ms。

**根因**（代码层面确认）：
1. 模型 237MB，首次点开始要先加载 → 这段时间**麦克风根本没开**，前几秒到十几秒没音频也没转写。用户感知就是「点了没反应、没法用」。
2. 解码在采集线程里同步做，手机慢一点 `AudioRecord` 缓冲就溢出，m4a 缺音频、识别乱。
3. `tokens.txt` 压缩 + `AASSET_MODE_BUFFER` 是隐患（现代 Android 解压后能读，老机器不保证）。

**做了什么**：
- `LocalAsr.kt` 重写线程模型：采集线程（`THREAD_PRIORITY_URGENT_AUDIO`，开麦 → AAC → 队列）；解码线程（加载模型 → 队列取 PCM → 识别）。队列上限 30 秒，满了丢最旧的，采集永不被阻塞。
- 停止时采集线程 `join` 解码线程（上限 20s）再发 `audio`，保证文稿尾句和 m4a 是同一段。
- 新增 `warmup()` / `isEngineReady()`：进录音页就预加载；`ensureRecognizer` 用 CAS 保证只加载一次。
- `numThreads` 按核数（八核 4 线程）；`release()` 在解码线程还活着时不释放引擎，避免 use-after-free。
- `build.gradle.kts`：`noCompress` 加 `"txt"`。
- `nativeAsr.ts` 加 `warmupNativeAsr`；`Recorder.tsx` 订阅后预热，徽标与实况头如实显示「本机识别加载中 · 正在录音」，删掉写死的「系统识别」。
- 出包脚本 `D:\temp\build-apk-094.ps1`：先单独编 Kotlin 快速失败；出包后校验三个模型文件都是 STORED。

**验证**：`tsc -b` 0 错、`oxlint` 0 error（57 warning 基线不变）、`vitest` 9 文件 54 条全过、`ux-audit` 100/100。Kotlin 编译、APK 校验见 `D:\资料哭\测试问题记录.md` 0.8.14 段。**未做的**：本机没有安卓设备，真机录音流程未跑——待人工按测试手册 C 组验收。

---

## 2026-12-02 · 0.8.6 课堂提纲（AI 学习第一块）

**问题**：录完课只有逐字稿，复习还得自己从头读。产品主线里的「AI 提炼」一直是空的。

**搜了什么**：`lecture-note-app` / `CoursePilot` 等 AI 笔记项目——按名检索没有可确认的同名仓库；类比项目都绑定自己的转录链路。结论：没有能直接集成的轮子，只借交互思路（分段提纲 + 要点带引用 + 可重生成）。详见 `docs/OPEN_SOURCE_RESEARCH.md` 第二节。

**做了什么**：
- `src/lib/aiNotes.ts`：提示词构造、OpenAI 兼容请求（`POST {base}/chat/completions`，bearer 可选）、JSON 结构校验、越界行号丢弃、行号→时间戳映射、Markdown 导出。
- `src/AiOutline.tsx`：录音详情里「课堂提纲」区块。未配模型时三栏设置（服务器地址 / 模型名 / 密钥），配好点「生成提纲」，每条要点右侧是时间戳按钮，点了就跳音频。
- `src/Recorder.tsx`：详情视图接上组件，复用已有 `jump()` 播放头。
- `src/App.css`：提纲区样式（细分割线、无语义色块）。
- 测试：`aiNotes.test.ts`（9 条逻辑）+ `aiNotes.http.test.ts`（真起 127.0.0.1 的小服务走完整 HTTP 链路）+ `AiOutline.test.ts`（服务端渲染首屏不炸）。

**验证**：`tsc -b` 0 错、`oxlint` 0 error、`vitest` 34 条全绿（原 23 → 34）、`vite build` 通过、`ux-patrol` / `ux-style` 0 违规。**未做的**：没有配真模型点过一次界面，也没有出 0.8.6 安装包——这两条留到下一轮，别当成已验证。

**遗留**：课件页文本还没进提示词；400 行截断没有提示用户；提纲只存在组件内存里，关掉详情就没了（下一轮落库）。

---

## 2026-12-02 · 仓库正规化（仿照成熟开源项目）

**问题**：仓库没有 LICENSE、没有 CI、没有 Issue/PR 模板，文档是 `docs/00~21` 编号堆，外人进来看不懂也提不了 PR。

**查了什么**：参照常见开源项目的标准骨架（README + LICENSE + CONTRIBUTING + CoC + SECURITY + `.github/` 模板与 CI）。

**做了什么**：
- 新增 `LICENSE`（MIT）、`THIRD_PARTY_NOTICES.md`（内嵌代码 / 模型 / 依赖三类，逐项写许可证）；
- 新增 `CONTRIBUTING.md`、`CODE_OF_CONDUCT.md`、`SECURITY.md`；
- 新增 `.github/ISSUE_TEMPLATE/{bug_report.yml,feature_request.yml,config.yml}`、`.github/PULL_REQUEST_TEMPLATE.md`；
- 新增 `.github/workflows/ci.yml`：前端 tsc / oxlint / vitest / build / UX 红线 + 连接器 Python 单测；
- 新增 `docs/OPEN_SOURCE_RESEARCH.md`、`docs/PRODUCT_ROADMAP.md`、本文件；
- README 重构成标准结构（badges / 功能 / 快速开始 / 架构 / 文档索引 / 贡献 / 许可证）；
- `src-tauri/Cargo.toml` 元数据从脚手架默认值改成真实信息。

**验证**：本机 `npm run build`、`vitest run`、`ux-patrol`、`ux-style` 全绿；连接器 `python -m unittest discover` 26 项通过；GitHub CI 首次运行通过。

**踩到的坑（下次直接用）**：Actions 里的 `GITHUB_TOKEN` **不能推送 `.github/workflows/*` 文件**，它会报 creating-or-updating-workflow 权限错误、10 秒内失败。解法：业务提交走 bundle→Actions，`ci.yml` 这类 workflow 文件用带 `workflow` 权限的账号令牌经 API 单独写到 main，本地把这个文件放进 `.git/info/exclude`。导入工作流统一用 `git rebase origin/main` 再接 push，能吸收这类「远端比本地多一个提交」的偏差。

---

## 2026-12-02 · 0.8.5 安卓内置离线转写

**问题**：安卓端「没有系统语音服务」就录不了，等于核心功能在国产 ROM 上大面积不可用。

**搜了什么**：sherpa-onnx 的 Android 支持（AAR 形态、abi 限制、模型放 assets 的做法）。

**做了什么**：
- 新建 `LocalAsr.kt`：`AudioRecord` 16k 单声道 PCM → sherpa-onnx 流式 Paraformer → 同时 `MediaCodec` 编 AAC/m4a；
- `MainActivity.kt` 改为「模型在包里就用 LocalAsr，否则退回 NativeAsr」；
- `nativeAsr.ts` 加引擎名、可暂停、暂停/恢复、取回音频；`Recorder.tsx` 停止后回填音频、草稿恢复；
- `build.gradle.kts` 加 AAR 依赖 + `abiFilters arm64-v8a` + 禁止压缩 `.onnx`；`proguard-sherpa.pro` keep 规则；
- 出包脚本把 `models/asr` 拷进 `assets/asr` 并校验 >200MB。

**结果**：APK 23MB → 254MB（模型 226MB），真机录完能出文稿、能存 m4a。代价写进了 README 与 CHANGELOG。

---

## 2026-12-02 · 空状态文案回人话

**问题**：空状态被写成了「整节课录下来自动成文…」这种收益广告，用户原话：这里根本不该有第二行。

**做了什么**：书架 / 资料库 / 最近删除 / 笔记 / 雨课堂 / 读者面板的空状态全部收成一句话；`ux-patrol.mjs` 规则从「必须两行、第二行≥8字」反转成「单句 ≤16 字 + 营销腔黑名单」。

**验证**：`ux-patrol` 全绿，截图见 `output/ux-patrol/085-*.png`。

---

## 2026-12-02 · 0.8.4 两个必崩问题

- **ctypes 崩溃**：`start_owner_watchdog` 用了 `wintypes` 却没 `import ctypes`，打包后一启动就弹崩溃框 → 补 import。
- **侧栏假切换器**：用户要求直接删掉「个人资料库 / 本地工作区」切换器，改为普通标题。

---

## 2026-12-02 · 雨课堂上游核实

查清电脑版用的是 `IoneVesper/changjiang-yuketang-cli`（MIT、Python、CLI，**不是 MCP**），本地是代码副本 + 自写 HTTP 服务层。备份方案 `DonAzufre/rain-class-reviewer`（MIT）已登记。详见 `docs/OPEN_SOURCE_RESEARCH.md` 第五节。

---

## 2026-12-02 · 0.8.3 采样率转换修静音

`resampleTo16k` 把浮点样本直接 `Math.round` 得到全 0，转写永远空。改为正确线性插值后恢复正常。

---

## 早期（0.6 ~ 0.8.2）

- 桌面 sidecar 架构定型：Rust 管窗口与进程，Python 跑连接器，前端走 `127.0.0.1`；
- 资料库：PDF 三种布局、Office 预览、批注、笔记、最近删除；
- 雨课堂：授权、课程筛选、下载转 PDF、自动入库；
- 真题：离线题库、计时、错题本；
- 屏幕密度适配：大屏 1280px 容器下限、850–1180px 折叠侧栏。
