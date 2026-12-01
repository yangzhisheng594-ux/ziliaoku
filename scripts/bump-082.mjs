import { readFileSync, writeFileSync } from 'node:fs'

const targets = [
  ['package.json', '"version": "0.8.1"', '"version": "0.8.2"'],
  ['src-tauri/tauri.conf.json', '"version": "0.8.1"', '"version": "0.8.2"'],
  ['src-tauri/Cargo.toml', 'version = "0.8.1"', 'version = "0.8.2"'],
  ['src-tauri/gen/android/app/tauri.properties', 'versionName=0.8.1', 'versionName=0.8.2'],
  ['src-tauri/gen/android/app/tauri.properties', 'versionCode=8001', 'versionCode=8002'],
  ['src-tauri/gen/android/app/src/main/res/values/strings.xml', '资料哭 0.8.1', '资料哭 0.8.2'],
]

for (const [file, from, to] of targets) {
  const text = readFileSync(file, 'utf8')
  if (!text.includes(from)) throw new Error(`${file} 里找不到 ${from}`)
  writeFileSync(file, text.split(from).join(to))
}
console.log('版本已升到 0.8.2')
