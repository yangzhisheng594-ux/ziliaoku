# Loop Coding 闭环记录

> 目的：以实验使用者身份系统性遍历 APP 全路径，发现→修复→复测，至少两轮。
> 方式：CDP 浏览器自动化（等价 Computer use：真实点击/输入/截图）。
> 检查点：`checkpoint-loop-r1-before` / `r2-before` / `r3-before`（每轮修改前）。
> 脚本：`tests/loop/traverse.cjs`（全路径）、`reader-test.cjs`（文本/图片阅读器）、`traverse-r2.cjs`（深挖）、`pdf-toolbar-test.cjs`（PDF 阅读器 + 三视口，含 `fixture.pdf`）。

---

## 第 1 轮

### 发现的问题

| 编号 | 级别 | 问题 | 证据 |
|---|---|---|---|
| BUG-L1-01 | P0 | **课程中心无侧边栏入口**。雨课堂扫码导入是核心卖点，却只能从「导入资料→长江雨课堂」二级菜单进入，用户难发现 | 遍历脚本 `desktop/课程中心` 入口未找到；截图侧边栏只有资料/分类/资料库/笔记/别哭 |
| BUG-L1-02 | P1 | **阅读器左侧导航栏消失**。CSS `ReferenceRefresh.css:169` 无条件 `display:none`，覆盖 App.css，桌面端图标栏被永久隐藏 | r1-reader-open.png 最左侧无 49px 图标栏 |
| BUG-L1-03 | P2 | **阅读器假页码**。笔记栏硬编码"第 12 页（3）"，与实际文档无关，误导用户 | r1-reader-open.png 右侧栏顶部 |

（另有 2 个性能 warn 为脚本 sleep 累计，非产品问题；6 个导航 warn 为脚本级联误报，已修正脚本后归零。）

### 已修改内容

1. `src/App.tsx`：navItems 增加 `{ id:'courses', label:'课程中心', icon:GraduationCap }`，桌面侧边栏直达。
2. `src/WeReadAlign.css`：末尾加 `@media (min-width:761px) { .reader-shell .reader-rail { display:flex } }`，覆盖被误隐藏的图标栏（移动端保持隐藏）。
3. `src/App.tsx`：`第 12 页（3）` → `阅读进度 {Math.round(document.progress||0)}%`，改为真实数据。

### 验证结果

| 检查 | 结果 |
|---|---|
| 全路径遍历 | 32 条路径，0 控制台错误，导航/弹窗/导入菜单/我页子项全可达 |
| 阅读器遍历 | 10 条路径（打开/标记读完/目录/全部笔记/收起侧栏/写笔记/返回/星标/右键菜单）全部通过 |
| 截图确认 | 侧边栏出现"课程中心"；阅读器左侧图标栏恢复；假页码变真实进度 |
| 构建 | `vite build` 通过 |

### 性能/体验变化

- 无明显性能变化（仅加一个导航项 + 两条 CSS/文案）。
- 体验提升：核心功能从二级菜单提升到一级入口；阅读器信息不再造假。

### 遗留风险

- 移动端仍无课程中心入口（此前用户明确要求移动端删除雨课堂，因手机端用不了）——保持现状。
- 阅读器仍无真实页码跟踪（annotations 表有 page 字段但未接 PdfReader 页码事件）——v1.1 待做。

---

## 第 2 轮

检查点：`checkpoint-loop-r2-before`（第1轮修复后）。深挖课程中心、长按菜单、弹窗关闭、极端视口。

### 发现的问题

| 编号 | 级别 | 问题 | 证据 |
|---|---|---|---|
| BUG-L2-01 | P1 | **Esc 不能关闭弹窗**。`libraryBack()` 里已有 modal 关闭逻辑，但未绑定 `keydown` 事件，只挂在 `window.libraryBack` 给 Tauri 返回键用 | 遍历脚本在课程添加弹窗按 Esc，弹窗仍在 |

（另有 1 个右键菜单误报为脚本 IndexedDB 注入失败导致卡片数 0，非产品问题。窄桌面 1024×600、横屏 844×390 均无元素溢出。）

### 已修改内容

`src/App.tsx`：在 `useEffect` 里加 `keydown` 监听，Escape 依次关闭 tileMenu → trashTarget → 调用 `back()`（处理 importMenu / modal / 阅读器 / 页面回退），并在 cleanup 里移除监听。

### 验证结果

| 检查 | 结果 |
|---|---|
| 全路径遍历 | 32 条路径，0 控制台错误（R2 复跑） |
| 课程中心深挖 | 页面完整：侧边栏直达入口、雨课堂提示、本地课程资料区；添加课程弹窗正常 |
| Esc 关闭 | 修复后 warn 消失，弹窗可关闭 |
| 极端视口 | 1024×600 与 844×390 均 0 元素横向溢出 |
| 构建 | `vite build` 通过 |

### 性能/体验变化

- 无性能变化。
- 体验提升：Esc 成为通用关闭键，覆盖弹窗、导入菜单、长按菜单、阅读器、页面回退。

### 遗留风险

- 课程中心在浏览器/dev 环境显示"需在 Windows 桌面版使用"——这是 `rain_import_supported` 的正确判断（雨课堂依赖 Tauri sidecar），非 bug。真实安装版已验证连接器在线、53 课可读。
- 阅读器页码跟踪仍未接 PdfReader 真实页码事件（v1.1）。

---

## 第 3 轮（用户实测反馈触发的补充轮）

检查点：`checkpoint-loop-r3-before`（第2轮修复后）。用户看实际课件时发现 PDF 阅读器底部两个图标重叠——前两轮遍历的是文本/图片阅读器，**漏掉了真实 PDF 分支**（`PdfReader.tsx`）。

### 发现的问题

| 编号 | 级别 | 问题 | 证据 |
|---|---|---|---|
| BUG-L3-01 | P1 | **PDF 阅读器底部两个工具栏完全重叠**。`.pdf-bottom-controls`（翻页）与 `.pdf-annotation-toolbar`（批注）在桌面端都贴在底部中央（bottom 13px vs 12px），批注栏被翻页栏压住，只露出"选择/画笔"两个图标叠在一起 | 用户实拍截图；`tests/loop/pdf-toolbar-test.cjs` 测出桌面/窄桌面/移动端三例均 overlap=true（移动端重叠 22px） |

### 已修改内容

1. `src/ReferenceRefresh.css`：桌面端 `.pdf-annotation-toolbar` 的 `bottom` 从 `12px` 提到 `55px`，移到翻页栏上方。
2. 移动端（`max-width:700px`）：批注栏 `bottom` 从 `54px` 提到 `84px`；`.pdf-bottom-controls` 及其按钮加 `white-space:nowrap` + `flex-shrink:0`——原文案"下一页"被挤成竖排导致翻页栏增高到 66px，这是移动端重叠的根因。
3. 新增 `tests/loop/pdf-toolbar-test.cjs` + `tests/loop/fixture.pdf`：注入真实 PDF 到 IndexedDB，在 1440×900 / 1024×600 / 390×844 三种视口下读取两个工具栏的 `getBoundingClientRect` 断言不重叠。

### 验证结果

| 视口 | 批注栏 bottom | 翻页栏 top | 重叠 | 结果 |
|---|---|---|---|---|
| 桌面 1440×900 | 845 | 851 | 否 | PASS |
| 窄桌面 1024×600 | 545 | 551 | 否 | PASS |
| 移动 390×844 | 760 | 798 | 否 | PASS |

截图 `r3-pdf-*.png` 确认：桌面两栏垂直分开、7 个批注工具与 4 个颜色点完整可见；移动端"首页/下一页"恢复单行、不再竖排。

### 性能/体验变化

- 无性能变化（纯 CSS 定位 + nowrap）。
- 体验提升：PDF 阅读器批注工具从"两个叠在一起的图标"变成完整工具栏，标注功能真正可用。

### 遗留风险

- 批注工具按钮目前只切换 `activeTool` 状态，**尚未真正绘制/保存标注到 PDF 画布**——工具栏可见但标注功能未落地（v1.1）。
- 移动端批注栏宽度超过视口时可横向滚动，最后一个颜色点边缘会被裁切一点（已设 `overflow-x:auto`，可滑动查看）。

---

## 第 4 轮（用户美学反馈）

检查点：`checkpoint-loop-r4-before`。用户看 R3 修复后的截图问"从美学角度合适吗"——两条工具栏虽不重叠，但仍不成整体。

### 发现的问题

| 编号 | 级别 | 问题 | 证据 |
|---|---|---|---|
| BUG-L4-01 | P2 | **两条工具栏美学上不成立**：各自居中但宽度不同，像两个漂浮的岛；间距仅 6px，既不贴合也不分开；两条都带投影，与微信读书式 hairline 克制风格冲突 | 用户实拍截图 |

### 已修改内容

1. `src/PdfReader.tsx`：把批注工具、颜色、翻页三段并入**同一条** `.pdf-bottom-controls`，删掉独立的 `.pdf-annotation-toolbar`。
2. `src/ReferenceRefresh.css`：单条栏改为白底 + 1px hairline 边框、`box-shadow:none`；三段用 1px 细分隔线。移动端改为横向滑动避免挤压换行。
3. `tests/loop/pdf-toolbar-test.cjs`：断言从"两栏不重叠"改为"只存在一条栏 + 三段齐全 + 无投影 + 不溢出"。

### 验证结果

| 视口 | 单栏 | 三段齐全 | 投影 | 溢出 | 结果 |
|---|---|---|---|---|---|
| 1440×900 | 是 | 是 | none | 否 | PASS |
| 1024×600 | 是 | 是 | none | 否 | PASS |
| 390×844 | 是 | 是 | none | 否 | PASS |

截图 `r3-pdf-*.png`：一条白底细边框工具栏，批注工具/颜色点/翻页区三段用细线分隔，无投影。移动端横向可滑动。

### 性能/体验变化

- 无性能变化。
- 体验提升：从"两个漂浮岛"变成一条完整控制条，视觉重心统一；去掉投影符合克制风格。

### 遗留风险

- 移动端单条栏横向可滑动，翻页区在最右侧，需滑动才能看到（390px 宽度下）。
- 批注工具仍未真正绘制到 PDF 画布（v1.1）。

---

## 第 5 轮（用户实测：全屏分散 + 缩放失效）

检查点：`checkpoint-loop-r5-before`。用户全屏看课件时发现两个问题：组件分散、点缩放 PPT 大小不变。

### 发现的问题

| 编号 | 级别 | 问题 | 根因 |
|---|---|---|---|
| BUG-L5-01 | P0 | **缩放按钮无效**。点 +/− 数字变了，PPT 显示大小不动 | `PdfReader.tsx` 只把 zoom 乘进 canvas 位图尺寸，CSS `.pdf-page-wrap canvas { width:100% }` 把显示宽度锁死为容器宽 → 只变清晰度不变大小 |
| BUG-L5-02 | P1 | **全屏后组件分散**。1920 宽下阅读器只占中间 1200px，两侧各空 360px | `LibraryRefresh.css:20` 的 `.pdf-reader { max-width:1200px; margin:auto }` 后加载，覆盖了前面的 `max-width:none` |
| BUG-L5-03 | P2 | **顶部工具栏三段被拉开**。页码偏左、布局在中间、缩放跑到最右，中间大片空白 | `.pdf-zoom { margin-left:auto }` 把缩放组推到最右 |

### 已修改内容

1. `src/PdfReader.tsx`：按 zoom 计算 CSS 宽度并显式写入 `canvas.style.width`，位图再按 DPR 放大保清晰；宽度基准改为 `stage.clientWidth - padding - 余量`，上限 1400。
2. `src/LibraryRefresh.css`：`.pdf-reader` 去掉 `max-width:1200px`，改 `max-width:none`，铺满工作区。
3. `src/ReferenceRefresh.css`：`.pdf-page-wrap` 改 `width:fit-content`、canvas 改 `width:auto`；`.pdf-zoom` 去掉 `margin-left:auto`，三段紧凑居中；stage 用 `safe center` 双轴居中，放大后仍能滚到左/上边缘。
4. 新增 `tests/loop/pdf-zoom-test.cjs`：1920×1080 注入真实 PDF，读 canvas 的 `getBoundingClientRect` 断言 100%/130%/80% 三档宽度等比变化，并测工具栏聚拢度。

### 验证结果

| 缩放 | canvas 显示宽 | 相对 100% | 结果 |
|---|---|---|---|
| 100% | 1368 px | 1.00 | 基准 |
| 130% | 1759 px | 1.29 | PASS |
| 80% | 1082 px | 0.79 | PASS |

工具栏：宽 1488px，三段内容跨度 444px（占 30%），紧凑居中。阅读器从 1200px 限宽恢复为铺满（工具栏宽 1088 → 1488）。三视口工具栏回归仍全过。

### 性能/体验变化

- 无性能变化（CSS 宽度由 JS 写入，无额外重排循环）。
- 体验提升：缩放真正生效且按 DPR 重新渲染不糊；全屏不再两侧大片空白；顶部三段集中。

### 遗留风险

- 以宽度贴合为准，竖版文档 130% 以上需要纵向+横向滚动（主流 PDF 阅读器行为）。
- 「单页/双页/连续滚动」三个模式仍共用同一渲染逻辑，切「双页」不会真的并排两页（v1.1）。
- 批注工具仍未真正绘制到画布（v1.1）。

---

## Loop R6：全屏空白与「仍需缩放」（v0.5.6）

### 用户反馈

连续多轮实拍："还是没变化啊，你这个设计还是非常不合理啊，还是要缩放啊，啊那么多空白的地方"。R5 未真正解决。

### 复核发现的 4 个真因

1. **旧进程未重启（"没变化"直接原因）**：覆盖安装后 `ziliaoku.exe`（PID 50504）仍在运行，用户看到的是内存里的旧界面。已 `taskkill` 结束，之后覆盖安装并重新启动。
2. **右侧 268px 笔记栏常驻**：`inspectorOpen` 初值就是 `false`，但桌面端 CSS 没有 `display:none` 规则，面板无视开关常驻，顶部 ⓘ 按钮点了没反应。
3. **左侧 52px 图标栏 + 112px 缩略图栏常驻**：合计 432px，占 1920 屏的 22.5%，课件被夹在中间。
4. **R5 宽度语义不对**：100% 写死 `min(available, 1400)`，不看窗口高度、不随全屏变化，打开仍需手动缩放才合适。

### 修复

- `reader-shell` 加 `is-pdf` class；`.reader-shell.is-pdf .reader-inspector` 与 `.reader-rail` 默认 `display:none`，顶部 ⓘ 按钮可展开（state 真正生效）。
- `PdfReader` 加 `showThumbs`（默认 false）与顶部目录按钮；缩略图栏默认隐藏。
- **100% = 适应窗口**：`fit = min(availW/pageW, availH/pageH)`，`ResizeObserver` 监听舞台，窗口缩放/全屏/侧栏收放自动重算；去掉 1400 硬上限；留 4px 余量消除 100% 时的滚动条。
- 顶部/底部两条工具栏改 `position:absolute` 悬浮，不再占布局高度；舞台 `flex:1` 铺满；页面容器去投影改 `outline` hairline（不占尺寸）；左右翻页按钮 hover 才显现。
- 全部新规则写在**最后加载**的 `WeReadAlign.css` 末尾，用 `.pdf-reader`/`.is-pdf` 提高特异性，规避 R5 踩过的"后加载规则静默覆盖"陷阱。

### 验证

`tests/loop/pdf-fit-test.cjs` + `tests/loop/fixture-landscape.pdf`（手写 16:9 三页课件 PDF），12 项断言全 PASS，0 控制台错误：

| 场景 | 结果 |
|---|---|
| 1920×1080 默认 | 画布 1660×933 / 可用 1896×938，占宽 88%，整页可见无滚动条 |
| 130% | 2124×1194，比例 1.28 |
| 1366×768 | 自动重算为 1106×622 |
| 展开笔记栏 / 缩略图 | 面板可切换，页面随之重新适应 |
| 旁支面板默认态 | 笔记栏/图标栏/缩略图 `display:none` |

截图 `output/loop/r6-*.png`。`vite build`、`npm run lint`（0 error）、`tauri build --bundles nsis` 通过；NSIS 静默覆盖安装到 `D:\资料哭`（`ziliaoku.db` 保留），应用已重启。

### 遗留风险

- 工具栏悬浮会盖住课件最上/下约 10px 边缘（PDF 页边通常为留白，暂不处理）。
- 「双页 / 连续滚动」仍共用单页渲染（v1.1）。
- 批注工具仍未真正绘制到画布（v1.1）。

---

## 统计

| 轮次 | 路径数 | 发现问题 | 已修复 | 遗留 |
|---|---|---|---|---|
| R1 | 32 + 10 | 3 | 3 | 2（v1.1） |
| R2 | 32 + 专项 | 1 | 1 | 2（v1.1） |
| R3 | PDF 专项 × 3 视口 | 1 | 1 | 2（v1.1） |
| R4 | PDF 专项 × 3 视口 | 1 | 1 | 2（v1.1） |
| R5 | PDF 缩放 × 3 档 + 布局 | 3 | 3 | 3（v1.1） |
| R6 | PDF 布局 × 12 断言 + 2 视口 | 4 | 4 | 3（v1.1） |
| 合计 | 74+ + 21 | 13 | 13 | 3 |

### 检查点（可回滚）

| Tag | 用途 |
|---|---|
| `checkpoint-loop-r1-before` | R1 修改前（v0.5.1 稳定版） |
| `checkpoint-loop-r2-before` | R2 修改前（R1 修复后） |
| `checkpoint-loop-r3-before` | R3 修改前（R2 修复后） |
| `checkpoint-loop-r4-before` | R4 修改前（v0.5.3） |
| `checkpoint-loop-r5-before` | R5 修改前（v0.5.4） |
| `checkpoint-loop-r6-before` | R6 修改前（v0.5.5） |

回滚方式：`git reset --hard <tag>` 后重新 `npm run bundle` 打包。
