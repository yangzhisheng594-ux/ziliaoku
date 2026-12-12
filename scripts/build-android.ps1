param(
  [switch]$SkipRust
)

$ErrorActionPreference = 'Stop'
$root = 'D:\MovedFromC\Documents_ChatGPT\资料哭'
Set-Location $root

$env:PATH = "C:\Windows\System32;C:\Windows\System32\WindowsPowerShell\v1.0;C:\Users\yzs\.rustup\toolchains\stable-x86_64-pc-windows-msvc\bin;D:\tools\bin;$env:PATH"
$jbr = 'C:\Program Files\Android\Android Studio\jbr'
$env:JAVA_HOME = if (Test-Path (Join-Path $jbr 'lib\jvm.cfg')) { $jbr } else { 'C:\Tools\jdk\jdk-25.0.5.1+2' }
$env:ANDROID_HOME = 'D:\Androidsdk'
$env:NDK_HOME = 'D:\Androidsdk\ndk\28.2.13676358'
$bt = 'D:\Androidsdk\build-tools\37.0.0'
$androidRoot = Join-Path $root 'src-tauri\gen\android'
$assets = Join-Path $androidRoot 'app\src\main\assets'
$jni = Join-Path $androidRoot 'app\src\main\jniLibs\arm64-v8a'

$version = ([IO.File]::ReadAllText((Join-Path $root 'package.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json).version
Write-Output "== 资料哭 $version 安卓出包 =="

Get-Process ziliaoku -ErrorAction SilentlyContinue | Stop-Process -Force

Write-Output '-- 1/6 前端构建'
npx vite build --outDir 'E:/zlk-build/dist' --emptyOutDir
if ($LASTEXITCODE -ne 0) { throw '前端构建失败' }

if (-not $SkipRust) {
  $repoDist = Join-Path $root 'dist'
  $eap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  robocopy 'E:\zlk-build\dist' $repoDist /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
  $ErrorActionPreference = $eap
  if ($LASTEXITCODE -ge 8) { throw "同步 dist 到仓库根失败（robocopy 退出码 $LASTEXITCODE）" }
  $expected = (Get-ChildItem 'E:\zlk-build\dist\assets\index-*.js').Name
  $actual = (Get-ChildItem (Join-Path $repoDist 'assets\index-*.js')).Name
  if ($expected -ne $actual) { throw "仓库根 dist 没同步成功：期望 $expected，实际 $actual" }
  Write-Output ("   仓库根 dist 已同步：" + $actual)

  Write-Output '-- 2/6 rust 编译（前端被编译期内嵌进 so，必须重编才能带上最新前端）'
  Push-Location (Join-Path $root 'src-tauri')
  $cleanEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { cargo clean -p ziliaoku --target aarch64-linux-android --release 2>&1 | Out-Null } finally { $ErrorActionPreference = $cleanEap; Pop-Location }
  Remove-Item (Join-Path $jni 'libapp_lib.so') -Force -ErrorAction SilentlyContinue
  Write-Output ("   jniLibs 清理后是否还有 so: " + (Test-Path (Join-Path $jni 'libapp_lib.so')))
  $soPath = Join-Path $root 'src-tauri\target\aarch64-linux-android\release\libapp_lib.so'
  $soBefore = if (Test-Path $soPath) { (Get-Item $soPath).LastWriteTimeUtc } else { [datetime]::MinValue }
  # tauri CLI 会往 stderr 打 NDK/SDK 信息；PowerShell 7 会把它当终止错误，必须临时放宽。
  $buildEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  npx tauri android build --apk --target aarch64 2>&1 | Select-Object -Last 6
  $buildCode = $LASTEXITCODE
  $ErrorActionPreference = $buildEap
  $soAfter = if (Test-Path $soPath) { (Get-Item $soPath).LastWriteTimeUtc } else { [datetime]::MinValue }
  if ($buildCode -ne 0) {
    if ($soAfter -gt $soBefore) {
      Write-Warning ("tauri android build 退出码 $buildCode，但 so 已重新编译（$soBefore -> $soAfter），链接步骤的老毛病，继续")
    } else {
      throw "rust 编译失败（tauri android build 退出码 $buildCode），so 也没更新（$soBefore）。旧 so 里是旧前端，绝不能继续出包"
    }
  }
  if (-not (Test-Path $soPath)) { throw "编译结束但找不到 $soPath" }
} else {
  Write-Output '-- 2/6 跳过 rust（-SkipRust）：仅当本次没改任何前端时才允许，否则 so 里是旧前端 = 白屏'
}

Write-Output '-- 3/6 复制前端产物进 assets（先清旧文件，漏了这步 = 白屏）'
$pack = 'E:\zlk-build\android-assets'
$inner = Join-Path $pack 'assets'
if (-not (Test-Path $pack)) { New-Item -ItemType Directory -Force -Path $pack | Out-Null }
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
  Write-Output '   jniLibs 里的 so 是符号链接，指向新编译产物，跳过复制'
  if (-not (Test-Path $so)) { throw "符号链接指向的 so 不存在：$so" }
} else {
  Remove-Item $jniSo -Force -ErrorAction SilentlyContinue
  Copy-Item $so $jniSo -Force
  Write-Output '   已复制真实 so'
}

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
$stagingDir = 'E:\zlk-build\out'
New-Item -ItemType Directory -Force -Path $stagingDir | Out-Null
$aligned = Join-Path $stagingDir 'zlk-aligned.apk'
$staging = Join-Path $stagingDir "资料哭-$version-android-arm64.apk"
& "$bt\zipalign.exe" -P 16 -f 4 $unsigned $aligned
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
