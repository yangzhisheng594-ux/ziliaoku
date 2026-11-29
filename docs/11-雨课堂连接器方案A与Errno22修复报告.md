# 雨课堂连接器 · 方案 A 与 Errno 22 修复报告

- 日期：2026-11-29
- 结论：App 内雨课堂课件导入频繁报错 `[Errno 22] Invalid argument` 的根因是**多个连接器进程抢同一端口**，已根治并发布 v0.5.0（本机实测 53 门课 0 错误）。外部方案选定 **powercess/yuketang-mcp（方案 A）**，修复后完整链路可用，作为 WorkBuddy 侧 MCP 数据入口。

---

## 1. 方案 A（powercess/yuketang-mcp）选型与修复

| 项 | 说明 |
|---|---|
| 来源 | `https://github.com/powercess/yuketang-mcp` |
| 定位 | 只读 MCP 服务，把雨课堂网页端能力封装成 16 个 AI 可调用工具 |
| 覆盖 | 课程、班级、活动时间轴、课时、课件页、回放时间线、AI 思维导图、课堂笔记、学情分数、章节进度、公告讨论 |
| 契合点 | 显式支持 `changjiang` 区域；可直接复用本机现有会话；全部只读，不会代你签到/答题 |
| 隔离分支 | `lab/yuketang-powercess`（18 文件，独立于 main） |

### 关键修复：幻灯片接口

原 `listSlides` 用 `/api/v3/lesson-summary/student/presentation`（返回 0 页），实测确认当前有效接口后已修复：

| 项 | 旧实现 | 修复后 |
|---|---|---|
| 接口 | `/api/v3/lesson-summary/student/presentation` | `/api/v3/classroom-report/student/ppt` |
| 参数 | `presentation_id` + `lesson_id`（下划线） | `presentationId` + `lesson_id`（驼峰） |
| 数据位置 | `data.slides` | `data.slideList` |
| 过滤条件 | 无 | 仅过滤无 `cover` 的页，**不能按 `visible` 过滤**（首页 `visible=false` 但有效） |

- 修改文件：分支 `lab/yuketang-powercess` 的 `src/api.ts` `listSlides`
- 实测：动物学翻转课堂 → **37 页**，封面 URL 可访问
- 提交：`f07e1f8`（接口修复）、`b5d210b`（默认区域改 changjiang）

### WorkBuddy 接入

- 配置：`~/.workbuddy/mcp.json` 指向本地修复版 `D:\yuketang-lab\powercess\dist\index.js`
- 信任：`~/.workbuddy/mcp-approvals.json`
- 验证：WorkBuddy 工具缓存已加载 16 个 `ykt_*` 工具，握手成功
- 用途：在 WorkBuddy 对话里用自然语言查课程、课件、回放、笔记

---

## 2. Errno 22 根因与修复（自研连接器）

### 现象
- 修复前：`/courses` 返回 `courses=0`，带 `[Errno 22] Invalid argument`
- 期间观察到 **3 个连接器进程同时监听 127.0.0.1:39742**

### 根因
`yuketang_connector.py` 用 `ThreadingHTTPServer` 且 Python 默认 `allow_reuse_address=1`，
多个 sidecar 实例都能 bind 同一端口成功。Tauri 每次启动 / 窗口重开都会 spawn 新 sidecar，
旧实例未终止，请求被随机分发到不同实例：

- 实例 A 的线程池写共享缓存（`.cache` / cookie jar）
- 实例 B 同时读同一文件 → `[Errno 22]` 或空结果
- 状态不一致 → 课程列表随机为空

源码在干净单进程下跑：**53 门课、0 错误**，证明 API 与会话本身没问题。

### 修复内容（v0.5.0）
文件：`src-tauri/connector/yuketang_connector.py`

1. **单实例保护**：自定义 `SingleInstanceServer(ThreadingHTTPServer)`，`allow_reuse_address=False`，第二实例 bind 39742 时直接退出。
2. **错误堆栈增强**：scan 异常记录 `traceback` 最后两帧，不再只有裸 `[Errno 22]`。
3. **优雅关闭**：`serve_forever()` 包 `try/finally` 调 `server.server_close()`。

### 验证
| 场景 | 结果 |
|---|---|
| 4 进程并存 | courses=0 + Errno 22 |
| 单进程（源码直跑） | courses=53，errors=0 |
| 双实例测试 | 第二实例立即退出 |
| 安装版 `/courses` | **53 门课，0 错误** |

---

## 3. 有效接口备忘（仓库实用提示）

- **判断"哪些页讲过"**：用 `ykt_replay_timeline` 的 `shownSlideIndexes`；课件接口的 `visible` 字段恒为 true，没有区分度。
- **章节数据**：用 `ykt_course_progress`，含完成度、分数与截止时间。
- **活动分页**：`offset` 是每页条数而非跳过条数，`page` 从 0 开始。
- **已知边界**：雨课堂无公开 API，平台改版可能失效；不代签到；已完成的作业读不到题面。

---

## 4. 交付

- 版本：**v0.5.0**
- Windows NSIS：`releases/资料哭_0.5.0_x64-setup.exe`
- 连接器二进制用 PyInstaller 6.22.3 重建
- 本机已覆盖安装，数据库与文档保留
- GitHub：`main` 已同步；`lab/yuketang-powercess` 为方案 A 隔离分支
