# 安卓出包一条龙：从源码到签名 APK，中间一步都不能漏。
#
# 为什么要有这个脚本：Windows 上 `tauri android build` 一定会卡在 .so 的 symlink 上
# （os error 2），而「把 dist 复制进 assets」正好排在它后面。手工补 .so 的时候很容易
# 只补 .so、忘了补前端，打出来的包就是全白 —— 2026-12-06 就是这么翻车的两次。
#
# 用法：
#   powershell -File scripts\build-android.ps1              # 全量
#   powershell -File scripts\build-android.ps1 -SkipRust    # 只改前端时，跳过 rust 编译
param(
  [switch]$SkipRust
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$env:PATH = "C:\Users\yzs\.rustup\toolchains\stable-x86_64-pc-windows-msvc\bin;D:\tools\bin;$env:PATH"
$env:JAVA_HOME = 'C:\Tools\jdk\jdk-25.0.5.1+2'
$env:ANDROID_HOME = 'D:\Androidsdk'
$env:NDK_HOME = 'D:\Androidsdk\ndk\28.2.13676358'
$bt = 'D:\Androidsdk\build-tools\37.0.0'
$androidRoot = Join-Path $root 'src-tauri\gen\android'
$assets = Join-Path $androidRoot 'app\src\main\assets'
$jni = Join-Path $androidRoot 'app\src\main\jniLibs\arm64-v8a'

$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
Write-Output "== 资料哭 $version 安卓出包 =="

Get-Process ziliaoku -ErrorAction SilentlyContinue | Stop-Process -Force

Write-Output '-- 1/6 前端构建'
npx vite build --outDir 'E:/zlk-build/dist' --emptyOutDir
if ($LASTEXITCODE -ne 0) { throw '前端构建失败' }

if (-not $SkipRust) {
  # 真根因（2026-12-08）：tauri.conf.json 的 frontendDist 是 "../dist"，指向仓库根 dist；
  # 而 vite 的 outDir 是 E:\zlk-build\dist。两份 dist 各走各的，so 永远内嵌仓库根那份旧前端。
  # 编译前先把新产物镜像到仓库根 dist，so 才可能带上本次前端。
  $repoDist = Join-Path $root 'dist'
  robocopy 'E:\zlk-build\dist' $repoDist /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "同步 dist 到仓库根失败（robocopy 退出码 $LASTEXITCODE）" }
  $expected = (Get-ChildItem 'E:\zlk-build\dist\assets\index-*.js').Name
  $actual = (Get-ChildItem (Join-Path $repoDist 'assets\index-*.js')).Name
  if ($expected -ne $actual) { throw "仓库根 dist 没同步成功：期望 $expected，实际 $actual" }
  Write-Output ("   仓库根 dist 已同步：" + $actual)
  Write-Output '-- 2/6 rust 编译（前端被编译期内嵌进 so，必须重编才能带上最新前端）'
  # Tauri 用 generate_context! 在编译期把 dist 嵌进 libapp_lib.so，安卓运行时从 so 取前端。
  # cargo 不一定感知 dist 变化，强制清掉 app crate 再编，确保新前端真的进 so。
  # 2026-12-06 白屏事故根因：跳过 rust 重编，so 里一直是旧前端，assets 拷得再对也没用。
  Push-Location (Join-Path $root 'src-tauri')
  try { cargo clean -p ziliaoku --target aarch64-linux-android --release 2>&1 | Out-Null } finally { Pop-Location }
  # tauri 编译完会自己把 so symlink 进 jniLibs；上一次构建留在那儿的真实文件会撞上
  # 「当文件已存在时，无法创建该文件 (os error 183)」。先清掉，最后第 4 步还会再拷一份。
  Remove-Item (Join-Path $jni 'libapp_lib.so') -Force -ErrorAction SilentlyContinue
  Write-Output ("   jniLibs 清理后是否还有 so: " + (Test-Path (Join-Path $jni 'libapp_lib.so')))
  $soPath = Join-Path $root 'src-tauri\target\aarch64-linux-android\release\libapp_lib.so'
  $soBefore = if (Test-Path $soPath) { (Get-Item $soPath).LastWriteTimeUtc } else { [datetime]::MinValue }
  npx tauri android build --apk --target aarch64 2>&1 | Select-Object -Last 6
  # 这一行的退出码以前没人看：tauri 挂掉后脚本照样往下跑，把上一次的旧 so 打进包里，
  # 结果就是「版本号翻了、界面一点没变」—— 1.0.11 到 1.0.15 五个包全栽在这。
  # 现在只认「so 真的被重写了」这一个事实，退出码只是辅助判断：
  # tauri 在 Windows 上把 so symlink 进 jniLibs 会报 os error 2/183，但编译本身早就完成了，
  # 所以只要 so 的 mtime 前进了，就说明新前端真的进了 so，可以继续。
  $soAfter = if (Test-Path $soPath) { (Get-Item $soPath).LastWriteTimeUtc } else { [datetime]::MinValue }
  if ($LASTEXITCODE -ne 0) {
    if ($soAfter -gt $soBefore) {
      Write-Warning ("tauri android build 退出码 $LASTEXITCODE，但 so 已重新编译（$soBefore -> $soAfter），链接步骤的老毛病，继续")
    } else {
      throw "rust 编译失败（tauri android build 退出码 $LASTEXITCODE），so 也没更新（$soBefore）。旧 so 里是旧前端，绝不能继续出包"
    }
  }
  if (-not (Test-Path $soPath)) { throw "编译结束但找不到 $soPath" }
} else {
  Write-Output '-- 2/6 跳过 rust（-SkipRust）：仅当本次没改任何前端时才允许，否则 so 里是旧前端 = 白屏'
}

Write-Output '-- 3/6 复制前端产物进 assets（先清旧文件，漏了这步 = 白屏）'
# 旧 hash 的 js 若留在包里，WebView 命中旧缓存的 index.html 时还能加载到旧前端，
# 新修复永远不生效 —— 2026-12-06 白屏事故的第二根因，必须先清再拷。
# 打包用的 assets 目录在 E 盘（见 app/build.gradle.kts 的 sourceSets 注释）：
# 仓库里那个 src/main/assets 被文件保护驱动看着，删不掉旧文件，所以整棵不用了。
$pack = 'E:\zlk-build\android-assets'
$inner = Join-Path $pack 'assets'
if (-not (Test-Path $pack)) { New-Item -ItemType Directory -Force -Path $pack | Out-Null }
# 模型和图标只搬一次：从旧 assets 拷贝（拷贝不受保护驱动影响）
if (-not (Test-Path (Join-Path $pack 'asr'))) {
  foreach ($dir in @('asr', 'spk')) {
    $from = Join-Path $assets $dir
    if (Test-Path $from) { Copy-Item $from (Join-Path $pack $dir) -Recurse -Force }
  }
  foreach ($file in @('app-icon.png', 'favicon.svg', 'icons.svg')) {
    $from = Join-Path $assets $file
    if (Test-Path $from) { Copy-Item $from $pack -Force }
  }
}
# 前端每次都是全新的：先清空再铺（E 盘删得掉，这一步是真清）
if (Test-Path $inner) { Get-ChildItem $inner -Force | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue }
New-Item -ItemType Directory -Force -Path $inner | Out-Null
Copy-Item 'E:\zlk-build\dist\index.html' $pack -Force
Copy-Item 'E:\zlk-build\dist\assets\*' $inner -Recurse -Force
Write-Output ("   前端文件数：" + (Get-ChildItem $inner -Force | Measure-Object).Count)
if (-not (Test-Path (Join-Path $pack 'index.html'))) { throw '打包 assets 里没有 index.html' }

Write-Output '-- 4/6 复制 so'
New-Item -ItemType Directory -Force -Path $jni | Out-Null
$so = Join-Path $root 'src-tauri\target\aarch64-linux-android\release\libapp_lib.so'
if (-not (Test-Path $so)) { throw "找不到 $so，先跑一次不带 -SkipRust 的构建" }
$jniSo = Join-Path $jni 'libapp_lib.so'
$existingSo = Get-Item $jniSo -Force -ErrorAction SilentlyContinue
if ($existingSo -and $existingSo.LinkType) {
  # tauri 已经把 so symlink 进来了，链接指向的就是刚编译的产物。
  # 这时候再 Copy-Item 会报 "Cannot overwrite the item with itself"，直接跳过。
  Write-Output '   jniLibs 里的 so 是符号链接，指向新编译产物，跳过复制'
  if (-not (Test-Path $so)) { throw "符号链接指向的 so 不存在：$so" }
} else {
  Remove-Item $jniSo -Force -ErrorAction SilentlyContinue
  Copy-Item $so $jniSo -Force
  Write-Output '   已复制真实 so'
}

# gradle 的 versionName / versionCode 来自 app\tauri.properties，这个文件只有 tauri init 时才生成。
# 改版本号后如果不重写它，包名版本会一直停在老版本（2026-12-09 就出过：界面 1.0.47、包还是 1.0.46）。
$versionLine = (Get-Content (Join-Path $root 'package.json') | Select-String '"version"' | Select-Object -First 1).Line
$version = ([regex]::Match($versionLine, '[0-9]+\.[0-9]+\.[0-9]+')).Value
if (-not $version) { throw '读不到 package.json 里的版本号' }
$code = '1' + (($version -split '\.' | ForEach-Object { $_.PadLeft(2, '0') }) -join '')
$props = Join-Path $androidRoot 'app\tauri.properties'
@(
  '// THIS IS AN AUTOGENERATED FILE. DO NOT EDIT THIS FILE DIRECTLY.'
  "tauri.android.versionName=$version"
  "tauri.android.versionCode=$code"
) | Set-Content -LiteralPath $props -Encoding ASCII
Write-Output ("   包版本：$version / code $code")
Write-Output '-- 5/6 gradle 打包'
Push-Location $androidRoot
try {
  .\gradlew.bat :app:assembleArm64Release -x :app:rustBuildArm64Release --project-cache-dir 'E:/zlk-build/gdgradle'
  if ($LASTEXITCODE -ne 0) { throw 'gradle 失败' }
} finally {
  Pop-Location
}

Write-Output '-- 6/6 对齐 + 签名'
$unsigned = Join-Path $androidRoot 'app\build\outputs\apk\arm64\release\app-arm64-release-unsigned.apk'
# D 盘常年被 cargo/gradle 缓存占到 0 字节，先在 E 盘出包，能复制再复制回交付目录
$stagingDir = 'E:\zlk-build\out'
New-Item -ItemType Directory -Force -Path $stagingDir | Out-Null
$aligned = Join-Path $stagingDir 'zlk-aligned.apk'
$staging = Join-Path $stagingDir "资料哭-$version-android-arm64.apk"
& "$bt\zipalign.exe" -p -f 4 $unsigned $aligned
if ($LASTEXITCODE -ne 0) { throw 'zipalign 失败' }
& "$bt\apksigner.bat" sign --ks 'keys\ziliaoku-release.jks' --ks-key-alias ziliaoku `
  --ks-pass pass:ziliaoku2026 --key-pass pass:ziliaoku2026 --out $staging $aligned
if ($LASTEXITCODE -ne 0) { throw '签名失败' }
Remove-Item $aligned -Force -ErrorAction SilentlyContinue

$out = "D:\资料哭\资料哭-$version-android-arm64.apk"
try {
  Copy-Item $staging $out -Force -ErrorAction Stop
} catch {
  $out = $staging
  Write-Output "== D 盘写不下，包留在 E 盘：$out"
}

$size = [math]::Round((Get-Item $out).Length / 1MB)
Write-Output "== 完成：$out（${size}MB）"
Write-Output '== 下一步必须跑：node scripts/loop/loop.mjs --gates apk,device --no-checkpoint'
