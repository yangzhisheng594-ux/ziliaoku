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
npx vite build
if ($LASTEXITCODE -ne 0) { throw '前端构建失败' }

if (-not $SkipRust) {
  Write-Output '-- 2/6 rust 编译（symlink 报错是预期，编译产物已生成）'
  npx tauri android build --apk --target aarch64 2>&1 | Select-Object -Last 6
}

Write-Output '-- 3/6 复制前端产物进 assets（漏了这步 = 白屏）'
Copy-Item 'dist\*' $assets -Recurse -Force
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
  .\gradlew.bat :app:assembleArm64Release -x :app:rustBuildArm64Release
  if ($LASTEXITCODE -ne 0) { throw 'gradle 失败' }
} finally {
  Pop-Location
}

Write-Output '-- 6/6 对齐 + 签名'
$unsigned = Join-Path $androidRoot 'app\build\outputs\apk\arm64\release\app-arm64-release-unsigned.apk'
$aligned = 'D:\temp\zlk-aligned.apk'
$out = "D:\资料哭\资料哭-$version-android-arm64.apk"
New-Item -ItemType Directory -Force -Path 'D:\temp' | Out-Null
& "$bt\zipalign.exe" -p -f 4 $unsigned $aligned
if ($LASTEXITCODE -ne 0) { throw 'zipalign 失败' }
& "$bt\apksigner.bat" sign --ks 'keys\ziliaoku-release.jks' --ks-key-alias ziliaoku `
  --ks-pass pass:ziliaoku2026 --key-pass pass:ziliaoku2026 --out $out $aligned
if ($LASTEXITCODE -ne 0) { throw '签名失败' }
Remove-Item $aligned -Force -ErrorAction SilentlyContinue

$size = [math]::Round((Get-Item $out).Length / 1MB)
Write-Output "== 完成：$out（${size}MB）"
Write-Output '== 下一步必须跑：node scripts/loop/loop.mjs --gates apk,device --no-checkpoint'
