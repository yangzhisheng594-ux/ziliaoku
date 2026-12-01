# Loop 闭环框架

> 一句话：**每轮先打检查点，再跑客观门禁，红了就写进台账，绿了就自动关单**。人不看界面也能判断「这轮到底改好了没有」。

不再需要「你先改，我再看，不行再改」——门禁本身就是那个「看」的人。

## 目录

```
scripts/loop/
├── config.json     # 工具链路径 / 视口 / 超时 / APK 必需权限（换机器只改这里）
├── loop.mjs        # 轮次运行器：检查点 → 门禁 → 报告 → 台账 → 下一轮工作单
├── gates.mjs       # 门禁实现：env / typecheck / lint / web / mobile-ui / android / device
├── cdp.mjs         # 零依赖 CDP 客户端（Node 22 内置 WebSocket 驱动真实 Chrome）
├── issues.mjs      # 问题台账 CRUD（增删改查）
└── issues.json     # 台账本体
```

产物全部落在 `output/loop/rNNN/`：`report.json`、`report.md`、`next.md`、`git-status-before.txt`、截图和 APK 路径。

## 用法

```powershell
npm run loop                                        # 全部门禁
npm run loop -- --gates typecheck,web,mobile-ui      # 只跑前端与手机形态
npm run loop -- --gates android                      # 只出 APK
npm run loop -- --no-checkpoint --note "只改文案"     # 不打检查点（小改动）
```

退出码 0 = 全绿，1 = 有红项。CI 或定时任务可以直接用退出码判断。

## 门禁与判据

| 门禁 | 判据 | 红了下轮必做 |
|---|---|---|
| `env` | JDK17 / cargo / 三个 Android target / NDK / adb / platform 齐全 | 修工具链，否则后面全部跑不动 |
| `typecheck` | `tsc -b` 0 错误 | 修类型 |
| `lint` | `oxlint` 0 error | 修静态问题 |
| `web` | `vite build` 出 `dist/index.html` | 修构建 |
| `mobile-ui` | 390×844 / 360×800 / 412×915 + 两个「强制安卓分支」用例：横向溢出 ≤1px、录音页可见、主按钮 ≥44px、安卓分支不出现说话人面板 | 改 CSS / 改平台分支 |
| `android` | `tauri android build --debug --apk` 成功、APK 存在、`RECORD_AUDIO`+`INTERNET` 权限都在 | 修 Gradle / Kotlin / 权限 |
| `device` | 有设备才跑：安装、启动、截屏、`logcat *:E` 无 FATAL；没设备自动 skip | 插手机上真机复测 |

`mobile-ui` 是**真 Chrome、真像素、真截图**：每个用例单独设 deviceMetrics、单独截图，不是靠 CSS 里有没有写 media query 来「猜」。

## 台账（增删改查）

```powershell
npm run loop:issues -- list --status open
npm run loop:issues -- show MOB-001
npm run loop:issues -- add --title "…" --severity P1 --area mobile-ui
npm run loop:issues -- set MOB-001 --status fixed --note "改了 X"
npm run loop:issues -- close MOB-003 --note "mobile-ui 门禁通过"
npm run loop:issues -- open MOB-003          # 回归失败时复开
npm run loop:issues -- stats
```

运行器会自动维护 `GATE-*` 类条目：门禁红 → 新增/复开；门禁绿 → 自动置 `verified` 并记轮次。

## 回滚

每轮开始会在 HEAD 打 `loop-rNNN-before` 标签（`--no-checkpoint` 可关）。

```powershell
git reset --hard loop-r002-before
npm run bundle            # 桌面
npm run android:build     # 安卓
```

## 边界（写清楚免得误判）

- `mobile-ui` 用 Chrome 模拟安卓视口，**不等于真机**：字体渲染、圆角、状态栏安全区会有差异；真机以 `device` 门禁为准。
- 没有插手机时 `device` 只 skip，不会假装通过。
- 门禁只判「可自动判定的东西」。视觉审美、转写准确率这类主观项，仍要靠人看截图，但**截图已自动产出**，不用再手动开应用。
