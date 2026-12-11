/**
 * 门禁集合：每条都是「可自动判定」的客观检查，不需要人看。
 * 全部返回 { id, title, status: pass|fail|skip, detail, metrics, artifacts }。
 */
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'
import { formatsGate, recorderGate } from './format-gates.mjs'
import { recorderE2EGate } from './recorder-e2e.mjs'
import { pdfReaderGate } from './pdf-reader.mjs'
import { unitGate } from './unit.mjs'
import { apkContentGate } from './apk-content.mjs'

const isWin = process.platform === 'win32'

export function makeRunner({ root, config, log }) {
  const baseEnv = {
    ...process.env,
    // 这个沙箱 Node 的 PATH 被裁过，不含 C:\Windows\System32；子进程里 taskkill / adb 会 ENOENT。
    // 统一补回系统目录，避免 UX、录音、巡检因为杀进程失败被误判成红灯。
    PATH: `${process.env.SystemRoot || 'C:\\Windows'}\\System32;${process.env.PATH || ''}`,
  }
  for (const [key, value] of Object.entries(config.env || {})) {
    if (key === 'CARGO_BIN') continue
    if (value) baseEnv[key] = value
  }
  const pathParts = []
  if (config.env?.CARGO_BIN) pathParts.push(config.env.CARGO_BIN)
  if (config.env?.ANDROID_HOME) pathParts.push(join(config.env.ANDROID_HOME, 'platform-tools'))
  if (config.env?.JAVA_HOME) pathParts.push(join(config.env.JAVA_HOME, 'bin'))
  const merged = { ...baseEnv, PATH: [...pathParts, baseEnv.PATH || baseEnv.Path || ''].join(isWin ? ';' : ':') }
  if (isWin) { delete merged.Path; merged.Path = merged.PATH }

  return function run(command, args, { timeout = 300000, cwd = root, shell = isWin, extraEnv = {}, name } = {}) {
    return new Promise(resolve => {
      const startedAt = Date.now()
      const child = spawn(command, args, { cwd, env: { ...merged, ...extraEnv }, shell, windowsHide: true })
      let stdout = ''
      let stderr = ''
      let timer = null
      let timedOut = false
      const finish = (code, signal) => {
        if (timer) clearTimeout(timer)
        resolve({ code, signal, timedOut, ms: Date.now() - startedAt, stdout, stderr, name: name || command })
      }
      child.stdout?.on('data', chunk => { stdout += chunk.toString() })
      child.stderr?.on('data', chunk => { stderr += chunk.toString() })
      child.on('error', error => { stderr += String(error.message); finish(-1, null) })
      child.on('close', (code, signal) => finish(code, signal))
      if (timeout) {
        timer = setTimeout(() => {
          timedOut = true
          try {
            if (isWin && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
            else child.kill('SIGKILL')
          } catch { /* 忽略 */ }
        }, timeout)
      }
      if (log) log(`$ ${command} ${args}`)
    })
  }
}

function tail(text, lines = 40, chars = 3000) {
  const sliced = String(text || '').trim().split(/\r?\n/).slice(-lines).join('\n')
  return sliced.length > chars ? `${sliced.slice(0, chars)}\n…（截断）` : sliced
}

function which(root, relativePath) {
  return existsSync(join(root, relativePath))
}

export const gates = {
  /** 安装包门禁：出包之后回头验一次包内容，APK 里没前端就是白屏，绝不放过 */
  apk: apkContentGate,
  /** 格式门禁：真浏览器 + 真文件，照片导入后必须是图片，不能是一屏乱码 */
  formats: formatsGate,
  /** 录音门禁：假麦克风跑一遍录音页，必须真的开始计时，不能报「被占用」 */
  recorder: recorderGate,
  /** 录音端到端：真应用 + 真 sidecar + 真模型，中文语音必须真的出字、暂停/结束/回放/持久化/离线全验 */
  'recorder-e2e': recorderE2EGate,
  /** PDF 阅读器：双页 / 连续滚动 / 阅读进度 / 键盘翻页必须真的动（以前是有按钮没实现） */
  'pdf-reader': pdfReaderGate,
  /** 非 PDF 资料缩放：PPT/图片/EPUB/纯文本按钮锚中心、双指锚两指中点 */
  'reader-zoom': async ctx => {
    const result = await ctx.run(process.execPath, [join(ctx.root, 'scripts', 'loop', 'check-reader-zoom.mjs')], { timeout: 180000, shell: false, name: 'reader-zoom' })
    return {
      status: result.code === 0 ? 'pass' : 'fail',
      detail: tail(`${result.stdout}\n${result.stderr}`),
      metrics: { ms: result.ms },
      artifacts: ['output/reader-zoom/01-ppt-zoom.png', 'output/reader-zoom/02-image-zoom.png', 'output/reader-zoom/03-text-zoom.png', 'output/reader-zoom/04-epub-zoom.png'],
    }
  },
  /**
   * 视图回归（HITL）：PDF 单页/双页/连续 × 50/100/180/200/400%，Word/PPT × 50/100/200/300%。
   * 自动判白屏、断片、内容过小、横向被裁不能平移、缩放标签漂移；同时出人工复核报告。
   */
  view: async ctx => {
    const result = await ctx.run(process.execPath, [join(ctx.root, 'scripts', 'loop', 'hitl-view-check.mjs'), '--no-wait'], { timeout: 480000, shell: false, name: 'view' })
    return {
      status: result.code === 0 ? 'pass' : 'fail',
      detail: tail(`${result.stdout}\n${result.stderr}`),
      metrics: { ms: result.ms },
      artifacts: ['output/hitl-view/report.html', 'output/hitl-view/report.json'],
    }
  },
  /** 单元测试：vitest（前端纯逻辑）+ Python 连接器 unittest，秒级，回归第一道网 */
  unit: unitGate,

  /** UX 巡检：文案（操作指令 / 空状态无收益 / 机器视角）+ 布局（底部安全区 / 44px 触控） */
  ux: async ctx => {
    const text = await ctx.run(process.execPath, [join(ctx.root, 'scripts', 'loop', 'ux-patrol.mjs')], { timeout: 120000, shell: false, name: 'ux-text' })
    const textFindings = existsSync(join(ctx.root, 'output', 'ux-patrol', 'text-findings.json'))
      ? JSON.parse(readFileSync(join(ctx.root, 'output', 'ux-patrol', 'text-findings.json'), 'utf8'))
      : [{ rule: '未产出报告' }]
    const layout = await ctx.run(process.execPath, [join(ctx.root, 'scripts', 'loop', 'ux-layout.mjs')], { timeout: 180000, shell: false, name: 'ux-layout' })
    const style = await ctx.run(process.execPath, [join(ctx.root, 'scripts', 'loop', 'ux-style.mjs')], { timeout: 60000, shell: false, name: 'ux-style' })
    const styleFindings = existsSync(join(ctx.root, 'output', 'ux-patrol', 'style-findings.json'))
      ? JSON.parse(readFileSync(join(ctx.root, 'output', 'ux-patrol', 'style-findings.json'), 'utf8'))
      : [{ rule: '未产出报告' }]
    const layoutReport = existsSync(join(ctx.root, 'output', 'ux-patrol', 'layout-findings.json'))
      ? JSON.parse(readFileSync(join(ctx.root, 'output', 'ux-patrol', 'layout-findings.json'), 'utf8'))
      : { findings: [{ rule: '未产出报告' }] }
    const failed = text.code !== 0 || layout.code !== 0 || style.code !== 0 || textFindings.length > 0 || layoutReport.findings.length > 0 || styleFindings.length > 0
    const lines = [
      `文案违规 ${textFindings.length}${textFindings.length ? ` → ${textFindings.map(f => `${f.file}:${f.line} [${f.rule}] ${f.text}`).join('；').slice(0, 500)}` : ''}`,
      `布局违规 ${layoutReport.findings.length}${layoutReport.findings.length ? ` → ${layoutReport.findings.map(f => `[${f.rule}] ${f.detail}`).join('；').slice(0, 400)}` : ''}`,
      `视觉红线违规 ${styleFindings.length}${styleFindings.length ? ` → ${styleFindings.map(f => `[${f.rule}] ${f.detail}`).join('；').slice(0, 400)}` : ''}`,
    ]
    return { status: failed ? 'fail' : 'pass', detail: lines.join('\n'), metrics: { text: textFindings.length, layout: layoutReport.findings.length, style: styleFindings.length }, artifacts: ['output/ux-patrol/mobile-tabbar.png'] }
  },

  /** 巡检门禁：全流程真点一遍（导入/阅读/星标/删除/回收站/笔记/书架/四入口/录音），有错就红 */
  patrol: async ctx => {
    const runs = [
      { name: '手机 430', env: { PATROL_PORT: '4220', PATROL_WIDTH: '430' } },
      { name: '桌面 1440', env: { PATROL_PORT: '4230', PATROL_WIDTH: '1440' } },
    ]
    const lines = []
    let failed = false
    for (const run of runs) {
      const result = await ctx.run(process.execPath, [join(ctx.root, 'scripts', 'loop', 'patrol.mjs')], { timeout: 300000, shell: false, extraEnv: run.env, name: 'patrol' })
      const report = existsSync(join(ctx.root, 'output', 'patrol', 'report.json'))
        ? JSON.parse(readFileSync(join(ctx.root, 'output', 'patrol', 'report.json'), 'utf8'))
        : { errors: -1, warnings: 0, findings: [] }
      const errors = report.errors > 0 ? report.findings.filter(item => item.level === 'error') : []
      if (result.code !== 0 || report.errors > 0) failed = true
      lines.push(`${run.name}：错误 ${Math.max(0, report.errors)}，警告 ${report.warnings}${errors.length ? ` → ${errors.map(item => `[${item.area}] ${item.message}`).join('；').slice(0, 400)}` : ''}`)
    }
    return {
      status: failed ? 'fail' : 'pass',
      detail: lines.join('\n'),
      metrics: { runs: runs.length },
      artifacts: ['output/patrol/01-书架.png', 'output/patrol/report.md'],
    }
  },

  /** 环境门禁：工具链齐不齐，决定后面能不能跑 */
  async env(ctx) {
    const { run, config } = ctx
    const checks = []
    const javaHome = config.env.JAVA_HOME
    const java = await run(join(javaHome, 'bin', 'java.exe'), ['-version'], { timeout: 30000, shell: false })
    checks.push({ name: 'JDK17', ok: java.code === 0, detail: tail(java.stderr || java.stdout, 2, 200) })

    const cargo = await run(join(config.env.CARGO_BIN, 'cargo.exe'), ['-V'], { timeout: 30000, shell: false })
    checks.push({ name: 'cargo', ok: cargo.code === 0, detail: tail(cargo.stdout, 1, 200) })

    const rustlib = join(config.env.CARGO_BIN, '..', 'lib', 'rustlib')
    const targets = ['aarch64-linux-android', 'armv7-linux-androideabi', 'x86_64-linux-android']
    const installed = existsSync(rustlib) ? readdirSync(rustlib) : []
    const missingTargets = targets.filter(target => !installed.includes(target))
    checks.push({ name: 'rust-android-targets', ok: missingTargets.length === 0, detail: missingTargets.length ? `缺 ${missingTargets.join(',')}` : 'aarch64/armv7/x86_64 均在' })

    const ndk = join(config.env.ANDROID_HOME, 'ndk', '28.2.13676358')
    checks.push({ name: 'NDK', ok: existsSync(ndk), detail: ndk })

    const adb = await run(config.env.ADB, ['version'], { timeout: 30000, shell: false })
    checks.push({ name: 'adb', ok: adb.code === 0, detail: tail(adb.stdout, 1, 200) })

    const platforms = existsSync(join(config.env.ANDROID_HOME, 'platforms')) ? readdirSync(join(config.env.ANDROID_HOME, 'platforms')) : []
    checks.push({ name: 'android-platform', ok: platforms.includes('android-37.0') || platforms.includes('android-36'), detail: platforms.join(',') })

    const ok = checks.every(check => check.ok)
    return { status: ok ? 'pass' : 'fail', detail: checks.filter(check => !check.ok).map(check => `${check.name}: ${check.detail}`).join('；') || '工具链齐全', metrics: { checks } }
  },

  /** 类型门禁 */
  async typecheck(ctx) {
    const result = await ctx.run('npx', ['tsc', '-b'], { timeout: ctx.config.timeouts.typecheck })
    return { status: result.code === 0 ? 'pass' : 'fail', detail: result.code === 0 ? `${result.ms}ms` : tail(result.stdout + result.stderr), metrics: { ms: result.ms } }
  },

  /** 静态检查 */
  async lint(ctx) {
    const result = await ctx.run('npx', ['oxlint'], { timeout: ctx.config.timeouts.lint })
    return { status: result.code === 0 ? 'pass' : 'fail', detail: tail(`${result.stdout}\n${result.stderr}`, 12, 1200), metrics: { ms: result.ms } }
  },

  /** 前端产物 */
  async web(ctx) {
    const result = await ctx.run('npx', ['vite', 'build'], { timeout: ctx.config.timeouts.web })
    const dist = join(ctx.root, 'dist', 'index.html')
    const ok = result.code === 0 && existsSync(dist)
    return { status: ok ? 'pass' : 'fail', detail: ok ? `dist 已生成，${result.ms}ms` : tail(result.stdout + result.stderr), metrics: { ms: result.ms } }
  },

  /** 手机形态门禁：真 Chrome、三档安卓视口、横向溢出/主按钮尺寸/截图 */
  async mobileUi(ctx) {
    const { root, config, outDir } = ctx
    const port = 4181
    const previewPort = 4180
    // 预览服务是常驻进程，不能用 run()（它会等进程退出），单独 spawn 后手动收尾。
    // 必须显式 --host 127.0.0.1：vite preview 默认只监听 ::1，fetch 127.0.0.1 会被拒。
    const previewChild = ctx.spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(previewPort), '--strictPort'])
    try {
      await waitHttp(`http://127.0.0.1:${previewPort}/`, 20000)
      const { child: chrome } = launchChrome({ chromePath: config.env.CHROME, port, url: `http://127.0.0.1:${previewPort}/` })
      try {
        const page = await waitForPage(port)
        const cdp = await connectCdp(page.webSocketDebuggerUrl)
        try {
          await cdp.send('Page.enable')
          await cdp.send('Runtime.enable')
          mkdirSync(outDir, { recursive: true })
          const results = []
          // 两遍：普通浏览器形态 + 强制安卓分支（?platform=android，验证说话人面板/桌面专属模块真的消失了）
          const plans = [
            ...config.viewports.map(viewport => ({ viewport, label: viewport.name, query: '' })),
            ...config.viewports
              .filter(viewport => ['390x844', '360x800'].includes(viewport.name))
              .map(viewport => ({ viewport, label: `android-${viewport.name}`, query: '?platform=android' })),
          ]
          for (const { viewport, label, query } of plans) {
            await cdp.send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: viewport.scale, mobile: true })
            await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
            const loaded = waitLoad(cdp, 10000)
            await cdp.send('Page.navigate', { url: `http://127.0.0.1:${previewPort}/${query}` })
            await loaded
            await sleep(2200)
            // 干净 profile 每次都会弹「更新到 x.y.z」发布说明，挡住半屏，先关掉再测
            await cdp.evaluate(DISMISS_SCRIPT)
            await sleep(400)
            // 默认落地页是书架，录音页要主动切过去再测
            await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('.mobile-tabbar button')].find(x => (x.textContent || '').trim() === '录音'); if (b) b.click(); return Boolean(b) })()`)
            await sleep(800)
            const probe = await cdp.evaluate(PROBE_SCRIPT)
            const file = join(outDir, `mobile-${label}.png`)
            await cdp.screenshot(file)
            results.push({ viewportName: label, forcedAndroid: Boolean(query), ...probe, screenshot: relative(root, file) })
          }
          const failing = results.filter(item =>
            !item.recorderVisible || item.overflowPx > 1 || item.mainButtonHeight < 44 || item.modeCards !== 4 || (item.forcedAndroid && item.speakerPanel) || item.contentTop < 30)
          return {
            status: failing.length ? 'fail' : 'pass',
            detail: failing.length
              ? failing.map(item => `${item.viewportName}: ${[
                !item.recorderVisible && '录音页不可见',
                item.contentTop < 30 && `内容顶到 ${item.contentTop}px（安全区 --safe-top=${item.safeTop}）`,
                item.overflowPx > 1 && `横向溢出 ${item.overflowPx}px`,
                item.mainButtonHeight < 44 && `主按钮高 ${item.mainButtonHeight}px`,
                item.modeCards !== 4 && `模式卡 ${item.modeCards} 个（应为 4）`,
                item.forcedAndroid && item.speakerPanel && '安卓分支仍显示说话人面板',
              ].filter(Boolean).join('、')}`).join('；')
              : `${results.length} 个安卓视口用例（含 2 个强制安卓分支）无溢出，主按钮 ≥44px`,
            metrics: { viewports: results },
            artifacts: results.map(item => item.screenshot),
          }
        } finally { cdp.close() }
      } finally { killTree(chrome) }
    } finally { killTree(previewChild) }
  },

  /** Android 出包门禁 */
  async android(ctx) {
    const { root, config, outDir } = ctx
    // NDK 的 ld.lld 在 Windows 上读不了含中文的路径（报 "cannot find version script"），
    // 所以安卓构建统一在纯 ASCII 镜像目录里跑；源码仍以中文目录为准，先镜像过去。
    const buildRoot = config.env.ANDROID_BUILD_ROOT || root
    const prepared = await prepareBuildMirror(ctx, root, buildRoot)
    if (!prepared.ok) {
      return { status: 'fail', detail: `镜像目录准备失败：${prepared.detail}`, metrics: {} }
    }
    // ★ 关键：tauri custom-protocol 会把 frontendDist（dist/）编进 .so，安卓端读的是 .so 里那份。
    // MIRROR_SKIP 排除了 dist，镜像里的 dist 永远是旧的，于是无论怎么改前端，APK 里都是旧界面。
    // 必须在 cargo build 之前把源码最新 dist 同步进镜像，并在 cargo 之后校验 .so 里嵌的 index.html 与之一致。
    const srcDist = join(root, 'dist')
    if (!existsSync(join(srcDist, 'index.html'))) {
      return { status: 'fail', detail: '源码目录没有 dist/index.html，先跑 web 门禁', metrics: {} }
    }
    const dstDist = join(buildRoot, 'dist')
    rmSync(dstDist, { recursive: true, force: true })
    mkdirSync(dstDist, { recursive: true })
    const syncDist = await ctx.run('robocopy', [srcDist, dstDist, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NC', '/NS'], { timeout: 120000, shell: false })
    if (syncDist.code >= 8) return { status: 'fail', detail: `dist 同步到镜像失败 robocopy ${syncDist.code}`, metrics: {} }
    // tauri-build 的 rerun-if-changed 盯的是 tauri.conf.json，不一定盯 dist；touch 一下保证 build script 重跑、重新嵌入前端
    const now = new Date()
    const confPath = join(buildRoot, 'src-tauri', 'tauri.conf.json')
    try { utimesSync(confPath, now, now) } catch { /* 文件不存在则交给 cargo 自然报错 */ }
    // ★ 版本号：gen/android/app/tauri.properties 是 tauri CLI 生成、不进 git 的文件；这里绕过 CLI 直接 gradle，
    // 它就永远停在上一次 CLI 跑过的版本 → APK 显示 v0.8.2、装的却是 0.8.3 的内容。按 tauri.conf.json 重写。
    const appVersion = String(JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8')).version || '')
    const [major, minor, patch] = (appVersion.match(/\d+/g) || [0, 0, 0]).map(Number)
    const propsPath = join(buildRoot, 'src-tauri', 'gen', 'android', 'app', 'tauri.properties')
    mkdirSync(dirname(propsPath), { recursive: true })
    writeFileSync(propsPath, `tauri.android.versionName=${appVersion}\ntauri.android.versionCode=${major * 1000000 + minor * 1000 + patch}\n`, 'utf8')
    // 不走 `tauri android build`：本机创建符号链接会返回 os error 2（链接其实建成功了），
    // tauri CLI 把 jniLibs 的 .so 软链当硬失败。改成「cargo 出 .so → 复制成真文件 → 跳过 rust 任务直接 gradle 出包」。
    const rustTarget = config.android?.rustTarget || 'aarch64-linux-android'
    const abi = config.android?.abi || 'arm64-v8a'
    const profile = config.android?.profile === 'release' ? 'release' : 'debug'
    const variant = config.android?.variant || 'universal'
    const cargo = join(config.env.CARGO_BIN || '', 'cargo.exe')
    const gradleDir = join(buildRoot, 'src-tauri', 'gen', 'android')
    const soSrc = join(buildRoot, 'src-tauri', 'target', rustTarget, profile, 'libapp_lib.so')

    const cargoArgs = ['build', '--target', rustTarget, '--lib', '--features', 'tauri/custom-protocol']
    if (profile === 'release') cargoArgs.push('--release')
    // 直接调 cargo 时没人替我们指 NDK，必须自己把 clang/ar/linker 注入环境（tauri CLI 内部也是这么干的）
    const ndkBin = join(config.env.NDK_HOME || '', 'toolchains', 'llvm', 'prebuilt', 'windows-x86_64', 'bin')
    const clangCmd = join(ndkBin, `aarch64-linux-android${config.android?.minSdk || 24}-clang.cmd`)
    const clangXXCmd = join(ndkBin, `aarch64-linux-android${config.android?.minSdk || 24}-clang++.cmd`)
    const ndkEnv = {
      ANDROID_NDK_HOME: config.env.NDK_HOME,
      ANDROID_NDK_ROOT: config.env.NDK_HOME,
      CC_aarch64_linux_android: clangCmd,
      CXX_aarch64_linux_android: clangXXCmd,
      AR_aarch64_linux_android: join(ndkBin, 'llvm-ar.exe'),
      CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER: clangCmd,
    }
    const rustBuild = await ctx.run(cargo, cargoArgs, { timeout: config.timeouts.android, cwd: join(buildRoot, 'src-tauri'), shell: false, extraEnv: ndkEnv })
    let fullLog = `$ ${cargo} ${cargoArgs.join(' ')}\nexit=${rustBuild.code} ms=${rustBuild.ms}\n\n${tail(rustBuild.stdout + rustBuild.stderr, 40, 4000)}\n`
    if (rustBuild.code !== 0 || !existsSync(soSrc)) {
      fullLog += `\n!! 没有产出 ${soSrc}`
      mkdirSync(outDir, { recursive: true })
      writeFileSync(join(outDir, 'android-build.log'), fullLog, 'utf8')
      const errors = (rustBuild.stdout + rustBuild.stderr).split(/\r?\n/).filter(line => /error[:[]|error: |undefined reference|cannot find|failed to/.test(line)).slice(-25).join('\n')
      return { status: 'fail', detail: `Rust 编译失败：\n${errors || tail(rustBuild.stdout + rustBuild.stderr, 30, 2500)}`, metrics: { ms: rustBuild.ms }, artifacts: [relative(root, join(outDir, 'android-build.log'))] }
    }

    // tauri 的 dev 标记 = !custom_protocol：少了 --features tauri/custom-protocol 会编成 dev 模式，
    // 手机上空有 assets 也会去连 http://localhost:1420 然后白屏（R14 线上事故就是这么来的）。
    const devFlag = readTauriDevFlag(join(buildRoot, 'src-tauri', 'target'), rustTarget, profile)
    fullLog += `\ntauri dev flag = ${devFlag}\n`
    if (devFlag !== false) {
      mkdirSync(outDir, { recursive: true })
      writeFileSync(join(outDir, 'android-build.log'), fullLog, 'utf8')
      return { status: 'fail', detail: `编译成了 dev 模式（dev=${devFlag}）：手机会去连 localhost:1420 直接白屏。cargo 必须带 --features tauri/custom-protocol`, metrics: { devFlag }, artifacts: [relative(root, join(outDir, 'android-build.log'))] }
    }

    // ★ 校验 .so 里嵌的前端就是刚才同步进去的那份；不一致 = 手机上必然还是旧界面
    const soCheck = verifyEmbeddedFrontend(soSrc, join(srcDist, 'index.html'))
    fullLog += `\nembedded frontend check = ${JSON.stringify(soCheck)}\n`
    if (!soCheck.ok) {
      mkdirSync(outDir, { recursive: true })
      writeFileSync(join(outDir, 'android-build.log'), fullLog, 'utf8')
      return { status: 'fail', detail: `.so 内嵌前端与 dist 不一致：${soCheck.reason}。APK 装上去还是旧界面，禁止出包。`, metrics: soCheck, artifacts: [relative(root, join(outDir, 'android-build.log'))] }
    }

    const jniDir = join(buildRoot, 'src-tauri', 'gen', 'android', 'app', 'src', 'main', 'jniLibs', abi)
    rmSync(jniDir, { recursive: true, force: true })
    mkdirSync(jniDir, { recursive: true })
    copyFileSync(soSrc, join(jniDir, 'libapp_lib.so'))

    // 前端产物必须真的进 APK 的 assets/。mobile 端 WebView 从 assets 读 index.html，
    // 只靠 .so 里的 asset 表会直接白屏（R14 就是踩了这个坑）；tauri CLI 平时替我们做这一步，直连 gradle 就得自己做。
    const distDir = join(root, 'dist')
    if (!existsSync(join(distDir, 'index.html')) && !existsSync(join(buildRoot, 'dist', 'index.html'))) {
      const webBuild = await ctx.run('npm', ['run', 'build'], { timeout: config.timeouts.web, cwd: root })
      fullLog += `\n$ npm run build\nexit=${webBuild.code}\n${tail(webBuild.stdout + webBuild.stderr, 20, 2000)}\n`
    }
    const dist = existsSync(join(distDir, 'index.html')) ? distDir : join(buildRoot, 'dist')
    const assetsDir = join(buildRoot, 'src-tauri', 'gen', 'android', 'app', 'src', 'main', 'assets')
    mkdirSync(assetsDir, { recursive: true })
    // 用 robocopy 而不是 fs.cpSync：本机文件层对 cpSync 的内部覆盖写会返回 ESRCH（源和目标都在），robocopy 稳。
    const copyAssets = await ctx.run('robocopy', [dist, assetsDir, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NC', '/NS'], { cwd: dist, timeout: 120000, shell: false })
    fullLog += `\n$ robocopy dist→assets exit=${copyAssets.code}\n${tail(copyAssets.stdout, 5, 500)}\n`
    if (copyAssets.code >= 8) {
      mkdirSync(outDir, { recursive: true })
      writeFileSync(join(outDir, 'android-build.log'), fullLog, 'utf8')
      return { status: 'fail', detail: `前端产物复制到 assets 失败：${tail(copyAssets.stdout + copyAssets.stderr, 10, 1500)}`, artifacts: [relative(root, join(outDir, 'android-build.log'))] }
    }

    const capital = profile === 'release' ? 'Release' : 'Debug'
    const assembleTask = `assemble${variant[0].toUpperCase()}${variant.slice(1)}${capital}`
    const skipRust = ['rustBuildUniversal', 'rustBuildArm64', 'rustBuildArm', 'rustBuildX86', 'rustBuildX86_64']
      .flatMap(name => [`-x`, `${name}${capital}`])
    const gradle = await ctx.run(join(gradleDir, 'gradlew.bat'), [assembleTask, ...skipRust, '--console=plain'], {
      timeout: config.timeouts.android, cwd: gradleDir, shell: true,
    })
    fullLog += `\n$ gradlew ${assembleTask} (cwd=${gradleDir})\nexit=${gradle.code} ms=${gradle.ms}\n\n${gradle.stdout}\n${gradle.stderr}`
    mkdirSync(outDir, { recursive: true })
    writeFileSync(join(outDir, 'android-build.log'), fullLog, 'utf8')
    if (gradle.code !== 0) {
      const errors = fullLog.split(/\r?\n/).filter(line => /error[:[]|error: |FAILURE|Execution failed|undefined reference|cannot find/.test(line)).slice(-25).join('\n')
      return { status: 'fail', detail: errors || tail(fullLog, 30, 3000), metrics: { ms: rustBuild.ms + gradle.ms }, artifacts: [relative(root, join(outDir, 'android-build.log'))] }
    }

    const apks = findNewestApks(join(buildRoot, 'src-tauri/gen/android/app/build/outputs/apk'))
    if (!apks.length) return { status: 'fail', detail: '构建成功但没找到 APK', artifacts: [relative(root, join(outDir, 'android-build.log'))] }
    const apk = apks[0]
    const sizeMb = Number((statSync(apk).size / 1024 / 1024).toFixed(1))
    const permissions = await readApkPermissions(config.env.AAPT2, apk)
    const badging = readApkBadging(config.env.AAPT2, apk)
    const required = config.android.requiredPermissions
    const missing = required.filter(name => !permissions.includes(name))
    const entries = readApkEntries(apk)
    const hasFrontend = entries.includes('assets/index.html')
    // 最终成品再校验一次：从 APK 里抽出 .so，确认内嵌前端主入口与 dist 一致（防止 gradle 阶段又换回旧 .so）
    const soInApk = entries.find(item => item === `lib/${abi}/libapp_lib.so`)
    let embedded = { ok: false, reason: `APK 里没有 lib/${abi}/libapp_lib.so` }
    if (soInApk) {
      const tmpSo = join(outDir, 'libapp_lib.so')
      mkdirSync(outDir, { recursive: true })
      extractApkEntry(apk, soInApk, tmpSo)
      embedded = verifyEmbeddedFrontend(tmpSo, join(srcDist, 'index.html'))
      rmSync(tmpSo, { force: true })
    }
    const checks = [
      { name: 'permissions', ok: missing.length === 0, detail: missing.length ? `缺 ${missing.join(',')}` : '录音/联网权限齐全' },
      { name: 'native-code', ok: badging.nativeCode.includes(abi), detail: `ABI ${badging.nativeCode.join(',') || '无'}（期望 ${abi}）` },
      { name: 'launchable', ok: Boolean(badging.launchable), detail: badging.launchable || '没有启动 Activity' },
      { name: 'version', ok: Boolean(appVersion) && badging.versionName === appVersion, detail: badging.versionName === appVersion ? `${badging.packageName} v${badging.versionName}` : `APK 版本是 v${badging.versionName || '?'}，应为 v${appVersion}（tauri.properties 没同步）` },
      { name: 'frontend-assets', ok: hasFrontend, detail: hasFrontend ? `assets/ 内共 ${entries.filter(item => item.startsWith('assets/')).length} 个文件` : 'APK 里没有 assets/index.html，装到手机上必白屏' },
      { name: 'embedded-frontend', ok: embedded.ok, detail: embedded.ok ? `.so 内嵌前端 ${embedded.mainJs} = dist` : `APK 内 .so 是旧前端：${embedded.reason}` },
    ]
    const failed = checks.filter(item => !item.ok)
    return {
      status: failed.length ? 'fail' : 'pass',
      detail: failed.length
        ? failed.map(item => `${item.name}: ${item.detail}`).join(' · ')
        : `${apk.split('\\').pop()} · ${sizeMb}MB · ${badging.packageName} v${badging.versionName} · ${badging.nativeCode.join(',')} · 内嵌前端 ${embedded.mainJs} · 权限齐全`,
      metrics: { apk, sizeMb, profile, permissions, badging, checks, ms: rustBuild.ms + gradle.ms },
      artifacts: [relative(root, join(outDir, 'android-build.log'))],
    }
  },

  /**
   * 视觉门禁：把「像不像微信读书」变成可判定指标。
   * 判据：无渐变、无投影（弹层除外）、无糖果色、封面 3:4、网格 3 列、页码字号不小于 10、
   *       主按钮圆角 ≤ 12。带一张资料的场景跑 390 宽，另跑 1440 宽确认桌面端不破。
   */
  async visual(ctx) {
    const { root, config, outDir } = ctx
    const previewPort = 4196
    const port = 9344
    const previewChild = ctx.spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(previewPort), '--strictPort'])
    const check = `(() => {
      const bad = { gradients: [], shadows: [], colors: [], fonts: [], radius: [] }
      const allow = el => el.closest('.modal,.modal-backdrop,.toast,.context-menu,.import-progress-toast,.pdf-reader,.annotation-overlay')
      const all = [...document.querySelectorAll('body *')]
      for (const el of all) {
        const r = el.getBoundingClientRect()
        if (r.width < 2 || r.height < 2) continue
        const cs = getComputedStyle(el)
        if (cs.backgroundImage && cs.backgroundImage.includes('gradient') && !allow(el)) bad.gradients.push(el.className || el.tagName)
        if (cs.boxShadow && cs.boxShadow !== 'none' && !allow(el)) bad.shadows.push(el.className || el.tagName)
        for (const key of ['backgroundColor', 'borderTopColor']) {
          const v = cs[key]
          if (['rgb(245, 166, 35)', 'rgb(67, 205, 168)', 'rgb(243, 135, 137)', 'rgb(242, 121, 131)', 'rgb(47, 198, 198)', 'rgb(90, 156, 248)', 'rgb(62, 128, 86)', 'rgb(39, 139, 234)'].includes(v)) bad.colors.push((el.className || el.tagName) + ':' + v)
        }
        if (el.matches('.document-info b,.cover-title,.mobile-tabbar button,.document-info span') && parseFloat(cs.fontSize) < 10) bad.fonts.push((el.className || el.tagName) + ':' + cs.fontSize)
        if (el.matches('.button,.button-primary,.button-secondary') && parseFloat(cs.borderTopLeftRadius) > 12) bad.radius.push((el.className || el.tagName) + ':' + cs.borderTopLeftRadius)
      }
      const grid = document.querySelector('.document-grid,.weread-book-grid')
      const cols = grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length : 0
      const cover = document.querySelector('.document-cover')
      const coverRatio = cover ? +(cover.getBoundingClientRect().width / cover.getBoundingClientRect().height).toFixed(2) : 0
      const tabs = [...document.querySelectorAll('.mobile-tabbar button')].map(b => Math.round(b.getBoundingClientRect().height))
      return { ...bad, cols, coverRatio, tabHeights: tabs, smallTargets: [...document.querySelectorAll('.mobile-tabbar button,.import-menu-option,.document-tile')].filter(b => { const r = b.getBoundingClientRect(); return r.width > 0 && (r.width < 40 || r.height < 40) }).length }
    })()`
    try {
      await waitHttp(`http://127.0.0.1:${previewPort}/`, 20000)
      mkdirSync(outDir, { recursive: true })
      const results = []
      for (const plan of [{ label: '390', width: 390, height: 844, scale: 3, mobile: true, withData: true }, { label: '1440', width: 1440, height: 900, scale: 1, mobile: false, withData: false }]) {
        const { child: chrome } = launchChrome({ chromePath: config.env.CHROME, port, url: `http://127.0.0.1:${previewPort}/?platform=android` })
        try {
          const page = await waitForPage(port)
          const cdp = await connectCdp(page.webSocketDebuggerUrl)
          try {
            await cdp.send('Page.enable')
            await cdp.send('Runtime.enable')
            await cdp.send('DOM.enable')
            await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true })
            await cdp.send('Emulation.setDeviceMetricsOverride', { width: plan.width, height: plan.height, deviceScaleFactor: plan.scale, mobile: plan.mobile })
            const loaded = waitLoad(cdp, 10000)
            await cdp.send('Page.navigate', { url: `http://127.0.0.1:${previewPort}/?platform=android` })
            await loaded
            await sleep(2200)
            await cdp.evaluate(DISMISS_SCRIPT)
            await sleep(400)
            let imported = false
            if (plan.withData) {
              const mouseClick = async (selector, needle) => {
                const pos = await cdp.evaluate(`(() => {
                  const list = [...document.querySelectorAll(${JSON.stringify(selector)})]
                  const el = ${needle ? `list.find(x => (x.textContent || '').includes(${JSON.stringify(needle)}))` : 'list[0]'}
                  if (!el) return null
                  el.scrollIntoView({ block: 'center' })
                  const r = el.getBoundingClientRect()
                  return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
                })()`)
                if (!pos) return false
                await sleep(250)
                await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y })
                await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
                await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
                await sleep(500)
                return true
              }
              await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('.mobile-tabbar button')].find(x => (x.textContent || '').trim() === '书架'); if (b) b.click(); return Boolean(b) })()`)
              await sleep(700)
              await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(x => (x.textContent || '').includes('添加资料')); if (b) { b.click(); return true } return false })()`)
              await sleep(700)
              // 弹窗里的「本地上传」只是打开文件选择器；WebView 里没手势点不动，直接把字节塞进 input 更稳
              const sampleBytes = readFileSync(join(root, 'output/audit/visual-sample.png')).toString('base64')
              await cdp.evaluate(`(async () => {
                const res = await fetch('data:image/png;base64,${sampleBytes}')
                const blob = await res.blob()
                const input = document.querySelector('input[type=file]')
                if (!input) return false
                const dt = new DataTransfer()
                dt.items.add(new File([blob], '视觉样图.png', { type: 'image/png' }))
                input.files = dt.files
                input.dispatchEvent(new Event('change', { bubbles: true }))
                return true
              })()`)
              {
                await sleep(1200)
                // 1.0 起导入前要用户确认，脚本得点掉，否则书架永远空着、量不到网格
                await cdp.evaluate(`(async () => {
                  for (let i = 0; i < 60; i += 1) {
                    const b = [...document.querySelectorAll('.import-confirm-modal button')].find(x => x.textContent.includes('确认导入'))
                    if (b) { b.click(); return true }
                    await new Promise(r => setTimeout(r, 100))
                  }
                  return false
                })()`)
                await sleep(2600)
                await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('.mobile-tabbar button')].find(x => (x.textContent || '').trim() === '书架'); if (b) b.click(); return Boolean(b) })()`)
                await sleep(900)
                imported = true
              }
            }
            const probe = await cdp.evaluate(check)
            const file = join(outDir, `visual-${plan.label}.png`)
            await cdp.screenshot(file)
            results.push({ label: plan.label, imported, ...probe, screenshot: relative(root, file) })
          } finally { cdp.close() }
        } finally { killTree(chrome) }
        await sleep(300)
      }
      const failing = results.filter(item =>
        item.gradients.length || item.shadows.length || item.colors.length || item.fonts.length || item.radius.length ||
        (item.label === '390' && (item.cols !== 3 || Math.abs(item.coverRatio - 0.75) > 0.06)))
      return {
        status: failing.length ? 'fail' : 'pass',
        detail: failing.length
          ? failing.map(item => `${item.label}px: ${[
            item.gradients.length && `渐变 ${item.gradients.length} 处（${item.gradients.slice(0, 3).join('/')}）`,
            item.shadows.length && `投影 ${item.shadows.length} 处（${item.shadows.slice(0, 3).join('/')}）`,
            item.colors.length && `禁用色 ${item.colors.slice(0, 3).join('/')}`,
            item.fonts.length && `字号过小 ${item.fonts.slice(0, 3).join('/')}`,
            item.radius.length && `胶囊按钮 ${item.radius.slice(0, 3).join('/')}`,
            item.label === '390' && item.cols !== 3 && `网格 ${item.cols} 列（应为 3）`,
            item.label === '390' && Math.abs(item.coverRatio - 0.75) > 0.06 && `封面比例 ${item.coverRatio}（应接近 0.75）`,
          ].filter(Boolean).join('、')}`).join('；')
          : `390：无渐变/投影/禁用色，封面 ${results[0].coverRatio}，${results[0].cols} 列；1440：干净`,
        metrics: { viewports: results },
        artifacts: results.map(item => item.screenshot),
      }
    } finally { killTree(previewChild) }
  },

  /**
   * 规范门禁：版本号 / 更新日志 / 导航入口数 / 手机安全区，这四件事最容易被"改一半"。
   */
  async spec(ctx) {
    const { root, config, outDir } = ctx
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')
    const mainActivity = readFileSync(join(root, 'src-tauri', 'gen', 'android', 'app', 'src', 'main', 'java', 'com', 'ziliaoku', 'app', 'MainActivity.kt'), 'utf8')
    const firstHeading = changelog.split(/\r?\n/).find(line => line.startsWith('## ')) || ''
    const previewPort = 4197
    const port = 9345
    const previewChild = ctx.spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(previewPort), '--strictPort'])
    let chrome
    try {
      await waitHttp(`http://127.0.0.1:${previewPort}/`, 20000)
      const { child: chrome } = launchChrome({ chromePath: config.env.CHROME, port, url: `http://127.0.0.1:${previewPort}/?platform=android` })
      const page = await waitForPage(port)
      const cdp = await connectCdp(page.webSocketDebuggerUrl)
      try {
        await cdp.send('Page.enable')
        await cdp.send('Runtime.enable')
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
        const loaded = waitLoad(cdp, 10000)
        await cdp.send('Page.navigate', { url: `http://127.0.0.1:${previewPort}/?platform=android` })
        await loaded
        await sleep(1800)
        const probe = await cdp.evaluate(`(() => {
          const tabs = [...document.querySelectorAll('.mobile-tabbar button')].map(b => (b.textContent || '').trim())
          const active = document.querySelector('.mobile-tabbar button.active')
          const first = document.querySelector('.mobile-home-search') || document.querySelector('.page-content .page-heading') || document.querySelector('.page-content > *')
          const top = first ? Math.round(first.getBoundingClientRect().top) : -1
          const update = document.querySelector('.update-modal')
          return {
            tabs, active: active ? (active.textContent || '').trim() : '',
            top,
            modalText: update ? (update.innerText || '').replace(/\\s+/g, ' ').slice(0, 120) : '',
            pageTop: (document.querySelector('.page-home') ? 'home' : 'other'),
          }
        })()`)
        const problems = []
        if (pkg.version && !firstHeading.includes(pkg.version)) problems.push(`CHANGELOG 首条「${firstHeading}」不等于 package.json ${pkg.version}`)
        if (probe.tabs.length !== 4) problems.push(`底部导航 ${probe.tabs.length} 个（应为 4）：${probe.tabs.join('/')}`)
        if (probe.tabs.join('/') !== '书架/课表/录音/我') problems.push(`底部导航文案为 ${probe.tabs.join('/')}`)
        if (probe.active !== '书架') problems.push(`默认落地页是「${probe.active}」（应为书架）`)
        if (probe.top < 34) problems.push(`首页首个控件 top=${probe.top}，顶部安全区没留够（应 ≥34）`)
        if (probe.modalText && (!probe.modalText.includes(pkg.version) || probe.modalText.includes('0.6.0'))) problems.push(`更新日志弹窗版本不对：「${probe.modalText}」`)
        // 覆盖安装后必须读到新前端：WebView 缓存开关 + 安装包自检桥，缺一个都可能在手机上继续跑旧界面
        if (!mainActivity.includes('LOAD_NO_CACHE')) problems.push('MainActivity 没有禁用 WebView 缓存')
        if (!mainActivity.includes('"BuildInfo"')) problems.push('MainActivity 没有注入 BuildInfo 自检桥')
        mkdirSync(outDir, { recursive: true })
        const file = join(outDir, 'spec-390.png')
        await cdp.screenshot(file)
        return {
          status: problems.length ? 'fail' : 'pass',
          detail: problems.length ? problems.join('；') : `${pkg.version}：4 入口（${probe.tabs.join('/')}）、默认书架、顶部安全区 ${probe.top}px、更新日志版本一致、CHANGELOG 对齐`,
          metrics: probe,
          artifacts: [relative(root, file)],
        }
      } finally { cdp.close() }
    } finally {
      if (chrome) killTree(chrome)
      killTree(previewChild)
    }
  },

  /**
   * 真机门禁：没插手机就 skip，插了才装、启、截屏、抓崩溃、按返回。
   *
   * 这里踩过两次坑，所以写死：
   * 1. 包名不能硬编码 .debug —— 装的是 release 包，用 debug 包名启动等于什么都没验。
   * 2. 「没崩溃」不等于「能打开」—— 前端资源没打进包时 WebView 是纯白，logcat 一片干净。
   *    所以必须看截图大小 + 界面文案，白屏要判红。
   */
  async device(ctx) {
    const { root, config, outDir } = ctx
    const devices = await ctx.run(config.env.ADB, ['devices', '-l'], { timeout: 30000, shell: false })
    // 无线调试的连接行里列宽可能是空格而不是 tab，别只认 \t
    const lines = devices.stdout.split(/\r?\n/).filter(line => /^\S+\s+device\b/.test(line.trim()) && !/\boffline\b/.test(line))
    if (!lines.length) return { status: 'skip', detail: '未连接安卓设备/模拟器，跳过真机验证' }
    const serial = (lines[0].trim().match(/^\S+/) || [])[0]
    if (!serial) return { status: 'skip', detail: '设备行解析不出序列号，跳过真机验证' }
    const adb = (...args) => ctx.run(config.env.ADB, ['-s', serial, ...args], { timeout: config.timeouts.device, shell: false })

    // 优先装交付目录里的签名包：那才是用户手机上那个
    const delivery = 'D:\\资料哭'
    const signed = existsSync(delivery)
      ? readdirSync(delivery)
          .filter(name => /^资料哭-.*-android-arm64\.apk$/.test(name))
          .map(name => join(delivery, name))
          .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
      : []
    const buildRoot = config.env.ANDROID_BUILD_ROOT || root
    const fallback = findNewestApks(join(buildRoot, 'src-tauri/gen/android/app/build/outputs/apk'))
    const apk = signed[0] ?? fallback[0]
    if (!apk) return { status: 'skip', detail: '没有可安装的 APK' }

    const install = await adb('install', '-r', '-g', apk)
    if (install.code !== 0) return { status: 'fail', detail: tail(install.stdout + install.stderr, 12) }

    // 包名以手机里实际装的为准，别再猜 debug/release
    const packages = await adb('shell', 'pm', 'list', 'packages', 'com.ziliaoku')
    const pkg = (packages.stdout.match(/package:(com\.ziliaoku\.app(?:\.debug)?)/) || [])[1]
    if (!pkg) return { status: 'fail', detail: '安装完成但没找到 com.ziliaoku.app 包' }

    const artifacts = []
    const problems = []

    // 冷启：先杀掉，再让它自己起，避免「上次还在前台」的假通过
    await adb('shell', 'am', 'force-stop', pkg)
    await sleep(1200)
    const launched = await adb('shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1')
    if (launched.code !== 0) problems.push(`启动命令失败：${tail(launched.stdout + launched.stderr, 4)}`)
    await sleep(7000)

    const focus = await adb('shell', 'dumpsys', 'window', 'windows')
    const focusLine = (focus.stdout.split(/\r?\n/).find(line => /mCurrentFocus|mFocusedApp/.test(line)) || '').trim()
    if (focusLine && !focusLine.includes(pkg)) problems.push(`启动后前台不是本应用：${focusLine.slice(0, 120)}`)

    mkdirSync(outDir, { recursive: true })
    // Windows 上 exec-out 的二进制会被 CRLF 污染成 0 字节，必须 shell 落盘再 pull
    const capturePng = async name => {
      const file = join(outDir, name)
      await adb('shell', 'screencap', '-p', '/sdcard/zlk-gate.png')
      const pulled = await adb('pull', '/sdcard/zlk-gate.png', file)
      const bytes = pulled.code === 0 && existsSync(file) ? statSync(file).size : 0
      if (bytes) artifacts.push(relative(root, file))
      return bytes
    }
    const homeBytes = await capturePng('device-home.png')

    // 白屏判定：纯白图 PNG 压缩后极小。WebView 内容不进 uiautomator 树，故只靠截图字节数
    if (homeBytes && homeBytes < 25000) problems.push(`首屏截图只有 ${Math.round(homeBytes / 1024)}KB，疑似白屏`)
    if (!homeBytes) problems.push('首屏截图没拿到（截图通道异常）')

    // 返回键：按一下，截一张，确认进程还在、没崩（子页面回上一级仍在本应用属正常）
    await adb('shell', 'input', 'keyevent', '4')
    await sleep(1800)
    await capturePng('device-back.png')

    const logcat = await adb('logcat', '-d', '-t', '600')
    const fatalLines = logcat.stdout.split(/\r?\n/).filter(line => /FATAL EXCEPTION|ANR in com\.ziliaoku|chromium.*Uncaught|net::ERR_FILE_NOT_FOUND/i.test(line))
    if (fatalLines.length) problems.push(`真机日志异常：\n${tail(fatalLines.join('\n'), 12)}`)

    return {
      status: problems.length ? 'fail' : 'pass',
      detail: problems.length
        ? problems.join('\n')
        : `${serial} 冷启正常、首屏 ${Math.round(homeBytes / 1024)}KB、返回键可用`,
      metrics: { serial, package: pkg, homeBytes },
      artifacts,
    }
  },
}

const DISMISS_SCRIPT = `(() => {
  const modal = document.querySelector('.update-modal')
  if (!modal) return false
  const button = modal.querySelector('.button-primary') || modal.querySelector('.icon-button')
  if (!button) return false
  button.click()
  return true
})()`

const PROBE_SCRIPT = `(() => {
  const width = window.innerWidth
  const scrollWidth = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth)
  const recorder = document.querySelector('.recorder-page')
  const main = document.querySelector('.live-start')
  const modeCards = document.querySelectorAll('.mode-card').length
  const activeMode = document.querySelector('.mode-card.active b')?.textContent || ''
  const offenders = []
  for (const el of document.querySelectorAll('body *')) {
    const rect = el.getBoundingClientRect()
    if (rect.width > 0 && rect.right > width + 1) {
      offenders.push({ cls: String(el.className || el.tagName).slice(0, 48), right: Math.round(rect.right), width: Math.round(rect.width) })
    }
  }
  offenders.sort((a, b) => b.right - a.right)
  const smallTargets = []
  for (const el of document.querySelectorAll('button, [role="button"], a')) {
    const rect = el.getBoundingClientRect()
    if (rect.width > 0 && (rect.height < 40 || rect.width < 40)) {
      smallTargets.push({ label: String(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 24), w: Math.round(rect.width), h: Math.round(rect.height) })
    }
  }
  return {
    viewport: { width, height: window.innerHeight, dpr: window.devicePixelRatio },
    bodyWidth: Math.round(document.body.getBoundingClientRect().width),
    scrollWidth,
    overflowPx: Math.max(0, Math.round(scrollWidth - width)),
    recorderVisible: Boolean(recorder && recorder.getBoundingClientRect().height > 0),
    speakerPanel: Boolean(document.querySelector('.speaker-panel')),
    ocrPanel: Boolean(document.querySelector('.ocr-panel')),
    badge: (document.querySelector('.recorder-privacy')?.textContent || '').trim(),
    mainButtonHeight: main ? Math.round(main.getBoundingClientRect().height) : 0,
    modeCards, activeMode,
    recorderHeight: recorder ? Math.round(recorder.getBoundingClientRect().height) : 0,
    safeTop: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-top')) || 0,
    contentTop: (() => {
      const nodes = [...document.querySelectorAll('.page-content > *')].filter(el => el.getBoundingClientRect().height > 0)
      return nodes.length ? Math.round(Math.min(...nodes.map(el => el.getBoundingClientRect().top))) : -1
    })(),
    offenders: offenders.slice(0, 6),
    smallTargets: smallTargets.slice(0, 10),
    title: document.title,
  }
})()`

/** 把源码镜像到纯 ASCII 目录（安卓链接器不认中文路径），node_modules 用目录联接省时间。 */
const MIRROR_SKIP = ['node_modules', '.git', 'dist', 'output', '.venv-asr', 'models', 'releases', 'community', 'keys', '.playwright-cli', 'target']

/**
 * 校验 .so 里内嵌的前端资源是否就是 dist/ 这一份。
 * tauri codegen 会把 index.html + 资源 brotli 压缩后嵌入，JS 内容在 .so 里不是明文，
 * 但资源路径名是明文。vite 的文件名 hash 由内容决定，所以主入口文件名匹配 == JS 内容匹配。
 *   1) dist/index.html 引用的主入口 JS 文件名必须在 .so 里
 *   2) dist 里引用的 CSS 文件名也必须在 .so 里（防 index 对了、样式没换）
 */
function verifyEmbeddedFrontend(soPath, distIndexPath) {
  const indexHtml = readFileSync(distIndexPath, 'utf8')
  const so = readFileSync(soPath)
  const mainJs = (indexHtml.match(/assets\/(index-[\w-]+\.js)/) || [])[1]
  if (!mainJs) return { ok: false, reason: 'dist/index.html 里找不到主入口 JS 文件名' }
  if (!so.includes(Buffer.from(mainJs, 'utf8'))) return { ok: false, reason: `主入口 ${mainJs} 不在 .so 中（.so 里是旧前端）` }
  const mainCss = (indexHtml.match(/assets\/(index-[\w-]+\.css)/) || [])[1]
  if (mainCss && !so.includes(Buffer.from(mainCss, 'utf8'))) return { ok: false, reason: `样式 ${mainCss} 不在 .so 中` }
  return { ok: true, mainJs, mainCss }
}

async function prepareBuildMirror(ctx, src, dst) {
  if (!dst || dst === src) return { ok: true }
  mkdirSync(dst, { recursive: true })
  // jniLibs 里是 tauri 每次构建重建的符号链接，镜像过来只会得到指向旧路径的死链，
  // 而链接器/tauri 在「先删后建」时会被死链卡成 os error 2。
  const jniLibs = join(dst, 'src-tauri', 'gen', 'android', 'app', 'src', 'main', 'jniLibs')
  if (existsSync(jniLibs)) rmSync(jniLibs, { recursive: true, force: true })
  const copy = await ctx.run('robocopy', [src, dst, '/MIR', '/XD', ...MIRROR_SKIP, join(src, 'src-tauri', 'gen', 'android', 'app', 'src', 'main', 'jniLibs'), '/NFL', '/NDL', '/NJH', '/NJS', '/NC', '/NS'], { cwd: src, timeout: 300000, shell: false })
  // robocopy 退出码 0~7 都是正常（1=有复制，2=有额外文件，3=两者都有…），≥8 才是失败
  if (copy.code >= 8) return { ok: false, detail: `robocopy ${copy.code}：${tail(copy.stdout, 5, 500)}` }
  const link = join(dst, 'node_modules')
  if (!existsSync(link)) {
    const mklink = await ctx.run('cmd', ['/c', 'mklink', '/J', link, join(src, 'node_modules')], { shell: false, timeout: 30000 })
    if (mklink.code !== 0) return { ok: false, detail: `node_modules 目录联接失败：${tail(`${mklink.stdout}${mklink.stderr}`, 3, 300)}` }
  }
  return { ok: true }
}

function findNewestApks(dir) {  if (!existsSync(dir)) return []
  const found = []
  const walk = current => {
    for (const name of readdirSync(current)) {
      const full = join(current, name)
      const stat = statSync(full)
      if (stat.isDirectory()) walk(full)
      else if (name.endsWith('.apk')) found.push({ full, mtime: stat.mtimeMs })
    }
  }
  walk(dir)
  return found.sort((a, b) => b.mtime - a.mtime).map(item => item.full)
}

async function readApkPermissions(aapt2, apk) {
  if (!existsSync(aapt2)) return []
  const { execFileSync } = await import('node:child_process')
  try {
    const out = execFileSync(aapt2, ['dump', 'permissions', apk], { encoding: 'utf8', windowsHide: true })
    const matches = [...out.matchAll(/android\.permission\.[A-Z_]+/g)].map(match => match[0])
    if (matches.length) return [...new Set(matches)]
  } catch { /* 换 badging 再试 */ }
  try {
    const out = execFileSync(aapt2, ['dump', 'badging', apk], { encoding: 'utf8', windowsHide: true })
    return [...new Set([...out.matchAll(/android\.permission\.[A-Z_]+/g)].map(match => match[0]))]
  } catch { return [] }
}

/** 读 APK 的包名/版本/ABI/入口 Activity，用于出包门禁判定。 */
function readApkBadging(aapt2, apk) {
  const empty = { packageName: '', versionName: '', nativeCode: [], launchable: '' }
  if (!existsSync(aapt2)) return empty
  try {
    const out = execFileSync(aapt2, ['dump', 'badging', apk], { encoding: 'utf8', windowsHide: true })
    const packageLine = out.match(/package: name='([^']+)' versionCode='([^']*)' versionName='([^']*)'/m)
    const native = out.match(/native-code: (.+)/m)
    const launchable = out.match(/launchable-activity: name='([^']+)'/m)
    return {
      packageName: packageLine?.[1] || '',
      versionName: packageLine?.[3] || '',
      nativeCode: native ? [...native[1].matchAll(/'([^']+)'/g)].map(match => match[1]) : [],
      launchable: launchable?.[1] || '',
    }
  } catch { return empty }
}

/** 列 APK 内的文件条目（用系统自带 bsdtar，零依赖）。 */
function readApkEntries(apk) {
  try {
    const out = execFileSync('tar', ['-tf', apk], { encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 })
    return out.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  } catch { return [] }
}

/** 从 APK 里抽出单个条目（APK 就是 zip，用 PowerShell 的 ZipFile 不依赖 tar 的路径解析） */
function extractApkEntry(apk, entryName, dest) {
  const ps = `Add-Type -AssemblyName System.IO.Compression.FileSystem; $z=[System.IO.Compression.ZipFile]::OpenRead('${apk.replace(/'/g, "''")}'); $e=$z.Entries | Where-Object FullName -eq '${entryName.replace(/'/g, "''")}'; if(-not $e){$z.Dispose(); exit 2}; [System.IO.Compression.ZipFileExtensions]::ExtractToFile($e,'${dest.replace(/'/g, "''")}',\$true); $z.Dispose()`
  execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'pipe', windowsHide: true })
}

/** 读 tauri crate 构建脚本产出的 dev 标记（dev=true 表示编成了 dev 模式，运行时连 devUrl）。 */
function readTauriDevFlag(targetDir, rustTarget, profile) {
  const buildDir = join(targetDir, rustTarget, profile, 'build')
  if (!existsSync(buildDir)) return null
  const dirs = readdirSync(buildDir)
    .filter(name => /^tauri-[0-9a-f]{8,}$/.test(name))
    .map(name => ({ name, mtime: statSync(join(buildDir, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
  if (!dirs.length) return null
  const out = join(buildDir, dirs[0].name, 'output')
  if (!existsSync(out)) return null
  const match = readFileSync(out, 'utf8').match(/cargo:dev=(true|false)/)
  return match ? match[1] === 'true' : null
}

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)) }

/** Windows 上 npm/npx 会多生一层 node 子进程，必须整棵杀，否则端口一直占着。 */
export function killTree(child) {
  if (!child) return
  try {
    if (isWin && child.pid) {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
    } else child.kill('SIGKILL')
  } catch { /* 已经退了 */ }
}

async function waitHttp(url, timeout) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url)
      if (response.ok) return true
    } catch { /* 还没起 */ }
    await sleep(300)
  }
  throw new Error(`预览服务 ${url} 未就绪`)
}

async function waitLoad(cdp, timeout) {
  try { await cdp.once('Page.loadEventFired', timeout) } catch { await sleep(1500) }
}


