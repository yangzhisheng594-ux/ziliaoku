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
  Write-Output '-- 2/6 rust 编译（前端被编译期内嵌进 so，必须重编才能带上最新前端）'
  # Tauri 用 generate_context! 在编译期把 dist 嵌进 libapp_lib.so，安卓运行时从 so 取前端。
  # cargo 不一定感知 dist 变化，强制清掉 app crate 再编，确保新前端真的进 so。
  # 2026-12-06 白屏事故根因：跳过 rust 重编，so 里一直是旧前端，assets 拷得再对也没用。
  Push-Location (Join-Path $root 'src-tauri')
  try { cargo clean -p ziliaoku --target aarch64-linux-android --release 2>&1 | Out-Null } finally { Pop-Location }
  npx tauri android build --apk --target aarch64 2>&1 | Select-Object -Last 6
} else {
  Write-Output '-- 2/6 跳过 rust（-SkipRust）：仅当本次没改任何前端时才允许，否则 so 里是旧前端 = 白屏'
}

Write-Output '-- 3/6 复制前端产物进 assets（先清旧文件，漏了这步 = 白屏）'
# 旧 hash 的 js 若留在包里，WebView 命中旧缓存的 index.html 时还能加载到旧前端，
# 新修复永远不生效 —— 2026-12-06 白屏事故的第二根因，必须先清再拷。
# assets\assets 是 junction 指向 E 盘，只能清里面的文件，删链接本身会把 E 盘那层也弄丢
$inner = Join-Path $assets 'assets'
if (-not (Test-Path $inner)) { New-Item -ItemType Directory -Force -Path $inner | Out-Null }
Get-ChildItem $inner -Force -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $assets 'index.html') -Force -ErrorAction SilentlyContinue
Get-ChildItem $assets -File -ErrorAction SilentlyContinue | Where-Object { $_.Extension -in '.png', '.svg' } | Remove-Item -Force
Copy-Item 'E:\zlk-build\dist\index.html' $assets -Force
Copy-Item 'E:\zlk-build\dist\assets\*' $inner -Recurse -Force
if (-not (Test-Path (Join-Path $assets 'index.html'))) { throw 'assets 里没有 index.html' }

Write-Output '-- 4/6 复制 so'
New-Item -ItemType Directory -Force -Path $jni | Out-Null
$so = Join-Path $root 'src-tauri\target\aarch64-linux-android\release\libapp_lib.so'
if (-not (Test-Path $so)) { throw "找不到 $so，先跑一次不带 -SkipRust 的构建" }
Remove-Item (Join-Path $jni 'libapp_lib.so') -Force -ErrorAction SilentlyContinue
Copy-Item $so (Join-Path $jni 'libapp_lib.so') -Force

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
