# 资料哭的 Loop：怎么转、什么不许干

这套 Loop 不是"AI 自己瞎改代码"，而是**一个必须靠客观证据才能前进的闭环**。
结构沿用业界通行的 agent loop（Anthropic 的 gather context → take action → verify → repeat，
加上 stop rules：目标达成 / 迭代上限 / 预算耗尽 / 无进展就停），落到本仓库就是：

```
读台账 → 跑门禁（验证） → 红了就修 → 再跑 → 全绿且台账清零 → 才允许出包
```

## 五个阶段（对应 scripts/loop）

1. **打检查点**：`git tag loop-rXXX-before`，任何一轮搞坏了都能 `git reset --hard` 回去。
2. **跑门禁**：`node scripts/loop/loop.mjs`，顺序固定
   `env → typecheck → lint → web → visual → spec → formats → recorder → patrol → mobile-ui → android → device`。
3. **落证据**：每轮写 `output/loop/rXXX/report.md`、失败截图、`git-status-before.txt`。没有证据等于没做。
4. **同步台账**：门禁红 → 自动开 `GATE-xxx` 待办；绿 → 自动关。台账不清零不算完。
5. **出下一轮工作单**：`next.md` 按 P0→P3 排序，下一轮只按这个单子干。

## 停止条件（四条，缺一条就会失控）

| 条件 | 实现 |
|---|---|
| 目标达成 | 门禁全 pass 且台账 open = 0 → `stopReason: goal` |
| 迭代上限 | `--attempts`（默认 2）：同一条门禁最多自动重试一次 |
| 预算 | `--budget <ms>`：累计耗时超了就停，不再烧时间 |
| 无进展 | 连续两次失败的还是同一批门禁 → `stopReason: no-progress`，停手交人 |

## 硬约束（写死在 `REQUIRED_FOR_RELEASE`，不是建议）

- **红线门禁**：`typecheck / web / spec / formats / recorder / mobile-ui` 任一没绿，**禁止出安装包、禁止提交发布**。
  脚本会直接打印"✗ 不许出包"，`report.json` 里 `loop.readyForRelease = false`。
- **台账不清零不出包**：哪怕门禁全绿，只要还有 open 待办，`readyForRelease` 也是 false。
- **验证必须外部化**：不许"我觉得改好了"。照片渲染由 `formats` 门禁在真 Chrome 里塞真文件看 `<img>` 有没有解码成功；
  录音由 `recorder` 门禁用假麦克风真点一遍看计时有没有走。自己说自己没问题不算证据。
- **每轮必有检查点**：没有 tag 的轮次视为无效轮次。
- **改坏就回滚**：`git reset --hard loop-rXXX-before`，不许手工缝合。

## 两条新门禁为什么存在

- `formats`：真浏览器 + 真文件（PNG/JPEG/GIF/无后缀二进制/HEIC），断言照片必须渲染成 `<img>`（`naturalWidth > 0`），
  且阅读区**不允许出现 `<pre>`**——上一版把照片当二进制文本打印，屏幕上就是那屏乱码。
- `recorder`：`--use-fake-device-for-media-stream` 假麦克风，点「开始录音」，等 3.5 秒，
  断言录音计时真的在走、且页面**不出现"占用 / 被其他应用"字样**——上一版把"没授权"、"系统识别引擎在正常工作"
  全都说成"被占用"，用户以为坏了。

## 一次性命令

```powershell
npm run build                     # 出 dist
npm run loop                      # 全门禁 + 台账 + 报告 + 出包判定
npm run loop -- --gates formats,recorder --attempts 3   # 只验格式与录音，最多试 3 次
```
