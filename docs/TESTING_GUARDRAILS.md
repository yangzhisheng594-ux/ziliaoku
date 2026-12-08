# 回归闸门（这些 bug 已经犯过一次，别再犯）

规则：凡是用户**重复提过两次**的问题，先写一条能红的测试，再改代码。
断言尽量落在纯函数 / 布局函数层，不依赖真机，这样每次改完都能在 1 秒内自证没退回去。

跑一遍全部门禁：

```powershell
Set-Location 'D:\MovedFromC\Documents_ChatGPT\资料哭'
npx tsc --noEmit
node scripts/loop/ux-patrol.mjs      # 文案违规必须 0
node scripts/loop/ux-style.mjs       # 视觉红线必须 0
npx vitest run                       # 现在 52 条
```

## 1. PDF 默认版式必须是连续滚动

- 病：`useState` 读 `localStorage['ziliaoku-reader-mode-v2']`，用户手滑切过一次单页，之后**永远**回不到连续滚动，每次打开都像"又变回单页了"。
- 药：`src/lib/pdfReaderLayout.ts` 的 `defaultReaderMode()` 恒返回 `'scroll'`，`PdfReader` 不再读写那个键。
- 锁：`src/lib/pdfReaderLayout.test.ts`
  - 打开即 `'scroll'`；
  - 单页模式一次翻一页，双页模式一次翻两页。

## 2. PDF 双页必须是「一屏两页」，封面单独一屏

- 病：往右翻只前进一页，右页变成下一屏左页，同一页看两遍；封面被硬塞进 1-2 双页。
- 药：`spreadStartFor` / `spreadPagesFor` / `nextPageTarget` / `prevPageTarget`。
- 锁：`src/lib/pdfReaderLayout.test.ts` 对 total=1..100 **穷举**验证：
  - 封面单独一屏；
  - 每屏 1 或 2 页，最后一屏允许落单（右侧留白）；
  - 页页恰好出现一次，没有重复、没有漏页；
  - 屏首只能是 1 或偶数；
  - next / prev 互为逆运算；最后一屏没有下一页。

## 3. 连续滚动必须真的能滚

- 病：`.pdf-stage` 是 `display:flex; align-items:safe center`，WebView 把超长内容裁住，滚不到底，看着像"死页面"。
- 药：`.pdf-reader.mode-scroll .pdf-stage { display:block; overflow-x:auto; overflow-y:auto; }` + `.pdf-scroll { width:fit-content; min-width:100%; margin:0 auto }`。
- 锁：`src/lib/pdfReaderLayout.test.ts` 里读 `WeReadAlign.css` 断言这两条规则还在（`display:block` 且 `overflow-y:auto`）。CSS 被"顺手优化"掉就会红。

## 4. 橡皮只擦到的地方，不许一碰删整条

- 病：判定是"整条笔迹完全被圆盖住才删"，实际表现是一碰就把整条笔记抹掉；补丁式加容差后又残留半透明残影。
- 药：按**中心线到圆心距离**判定，再用圆与线段的交点把折线剪开，只删圆覆盖的那一段（GoodNotes 同款）。半径 `18` + 容差 `3` + 半个笔宽（高亮 2.5 倍）。
- 锁：`src/lib/eraserGeometry.test.ts`
  - 240px 长横线擦正中间 → 断成 **2 段**，两头都还在；
  - 擦在线外 → 原样保留、一个点不少；
  - 只有整条都落在圆里才允许返回空；
  - 随机 300 组：留下来的每个点都在圆外（不留残渣），且每段 ≥2 点；
  - 随机 300 组：没盖满整条就一定有东西留下；
  - 半径越大擦得越多（单调）。

## 5. 复制文稿：默认只复制正文

- 病：复制出来的每行前面带 `[00:12]`，用户只要正文；而且复制成功没有可见反馈（提示被滚出屏幕）。
- 药：`src/lib/recorderPrefs.ts`：`copyWithStamp()` 默认 `false`，`stripTimestamps()` 只裁行首时间戳；反馈改底部浮条 toast（1.8 秒）。
- 锁：`src/lib/recorderPrefs.test.ts`
  - 默认不带时间戳、开关能存能读；
  - `[00:12]` / `[75:30]` 行首能裁；
  - `[1]`「参考文献」这类方括号**不许**动；
  - 时间戳不在行首时不动（防误删正文）。

## 6. 收藏只打标，不置顶；点星不能播两次动画

- 病：点收藏卡片直接跳到第一位，用户不知道发生了什么；换页回来还重播一次星标动画。
- 药：`onToggleFavorite` 只改标记；动画只由点击触发（`has-burst` 一次性）。
- 锁：这条没有单测，靠 `ux-style.mjs` 的"动效只允许出现在交互后"规则 + 真机截图。

## 为什么不用真机当唯一证据

无线 adb 会随时掉线（端口一换就 offline），CDP 还会因为用户切到抖音而挂死。
**能在纯函数层锁住的，就不要留给真机。** 真机只用来确认"手感"（动画快慢、热区大小、拖拽跟手），不用来证明"逻辑对不对"。

## 7. 设置页与格式清单

- 病：App 从头到尾没有设置入口；格式清单散落在 `filetypes`（能选哪些）、`FormatReader`（哪些自己渲染）两处，各改各的，用户遇到「能选不能开」。
- 药：`src/lib/readerFormats.ts` 一处归类，`SettingsPage` 只负责展示；设置项键名与默认值统一进 `src/lib/appPrefs.ts`。
- 锁：
  - `src/lib/readerFormats.test.ts`：`PICKER_EXTENSIONS` 每一个都必须出现在清单里且只出现一次；总数 = 内置 + 外部；内置组不许混进 Office。
  - `src/SettingsPage.smoke.test.tsx`：设置页与「我」页都真渲染一遍（`renderToString`），任何 undefined / Hook 顺序 / 缺 import 直接红；开关必须是 `role="switch"` + `aria-checked`；默认档位有且仅有一个选中；不出现「敬请期待 / 即将上线 / TODO」这类假文案。
  - `src/lib/appPrefs.test.ts`：默认值必须与旧版本手写死的一致（填满开、橡皮中、录音课堂），脏值回落不抛异常，`localStorage` 被禁用也不能崩。
  - `src/lib/eraserGeometry.test.ts`：不传半径等于原来的 18；半径脏值夹在 6~48，不会一次擦掉整页。

## 加新设置项前的自检

1. 这个开关有没有真在用的键？没有就别放，宁可不做。
2. 键名写进 `appPrefs.ts`，别在组件里散写 `localStorage`。
3. 默认值必须等于「不加这个设置时」的老行为，否则老用户升级等于被改了设置。
4. 补一条渲染冒烟，保证打开设置页不会白屏。

## 8. 格式清单（1.0.45）

盯三件事，任一条红了说明格式能力被改坏：

1. `src/lib/readerFormats.test.ts` → **内置格式不少于 42 种**。数字回退说明有人把 `formatCatalog` 里的条目删了，或把某类挪回外部。
2. **OOXML 必须在内置组**（docx/pptx/xlsx/xlsm/ppsx），老二进制与 WPS 私有格式（doc/ppt/xls/wps/et/dps）不许进内置组。以前正是这里错位，导致 docx 明明 `OfficeReader` 能渲染却被推给 WPS。
3. **字幕 srt/vtt/ass 与 tex 必须内置**（走纯文本直出）。

加新格式的顺序：`formatCatalog.ts` 加扩展名 → `filetypes.ts` 的 `PICKER_EXTENSIONS` 补上 → `route.ts` 里给出归属（viewer 还是 external）→ 跑三条守卫测试。**只改其中一处必然出现「能选不能开」**。

## 9. 减负后的红线（1.0.46）

- **格式清单只能有一个源**：`src/lib/formatCatalog.ts`。任何新文件里再出现一份 `['docx','pptx',...]` 字面量，就是又埋了一次「两份清单打架」。
- **不要恢复 `isPreviewSupported` 二次探测**：它每次打开文件都要实例化 pdf/image/text 三套插件，属于可测速的性能倒退。
- 外部格式只允许渲染「说明卡 + 打开按钮」，不要再加自研解析分支——那是 FormatReader 被删掉的原因。
