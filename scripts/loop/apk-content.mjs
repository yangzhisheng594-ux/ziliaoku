/**
 * 安装包门禁：APK 里必须真的有前端。
 *
 * 这条是被真实事故打出来的（2026-12-06）：Tauri 构建在 windows 上会卡在 .so 的 symlink 上，
 * 后面的「把 dist 复制进 assets」整段被跳过，结果打出来的 APK 只有模型和 tauri.conf.json，
 * 一装就是全白。phone 上没有控制台，用户只能看到「打都打不开」。
 *
 * 所以出包之后必须回头验一次包内容，而不是相信构建脚本「跑完了」。
 */
import { existsSync, openSync, readSync, closeSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const DELIVERY_DIR = 'D:\\资料哭'

/** 从文件尾部读一段，转成 latin1 字符串：zip 中央目录里的文件名是明文，够用来点名。 */
function tailText(file, bytes = 3 * 1024 * 1024) {
  const fd = openSync(file, 'r')
  try {
    const size = statSync(file).size
    const length = Math.min(bytes, size)
    const buffer = Buffer.alloc(length)
    readSync(fd, buffer, 0, length, size - length)
    return buffer.toString('latin1')
  } finally {
    closeSync(fd)
  }
}

function latestApk() {
  if (!existsSync(DELIVERY_DIR)) return null
  const found = readdirSync(DELIVERY_DIR)
    .filter(name => /^资料哭-.*-android-arm64\.apk$/.test(name))
    .map(name => join(DELIVERY_DIR, name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  return found[0] ?? null
}

export async function apkContentGate() {
  const apk = latestApk()
  if (!apk) {
    return { status: 'fail', detail: `交付目录里没有 arm64 安装包：${DELIVERY_DIR}`, metrics: {} }
  }
  const text = tailText(apk)
  const hasIndex = text.includes('assets/index.html')
  const mainJs = /assets\/assets\/index-[A-Za-z0-9_-]+\.js/.exec(text)
  const hasPdfWorker = text.includes('pdf.worker')
  const hasAsr = text.includes('assets/asr/')
  const sizeMb = Math.round(statSync(apk).size / 1024 / 1024)

  const problems = []
  if (!hasIndex) problems.push('缺 assets/index.html')
  if (!mainJs) problems.push('缺主 js（assets/assets/index-*.js）')
  if (!hasAsr) problems.push('缺离线模型（assets/asr/）')

  const name = apk.split('\\').pop()
  return {
    status: problems.length ? 'fail' : 'pass',
    detail: problems.length
      ? `${name}（${sizeMb}MB）前端没打进包：${problems.join('、')} —— 装上就是白屏`
      : `${name}（${sizeMb}MB）index.html + 主 js + 离线模型都在，pdf worker ${hasPdfWorker ? '在' : '缺（按需加载，可接受）'}`,
    metrics: { sizeMb, mainJs: mainJs?.[0] ?? null },
  }
}
