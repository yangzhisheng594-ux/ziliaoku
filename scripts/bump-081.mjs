import { readFileSync, writeFileSync } from 'node:fs'

const bump = (file, from, to) => {
  const text = readFileSync(file, 'utf8')
  if (!text.includes(from)) throw new Error(`${file} 里找不到 ${from}`)
  writeFileSync(file, text.split(from).join(to))
}

bump('package.json', '"version": "0.8.0"', '"version": "0.8.1"')
bump('src-tauri/tauri.conf.json', '"version": "0.8.0"', '"version": "0.8.1"')
bump('src-tauri/Cargo.toml', 'version = "0.8.0"', 'version = "0.8.1"')
bump('src-tauri/gen/android/app/tauri.properties', 'versionName=0.8.0', 'versionName=0.8.1')
bump('src-tauri/gen/android/app/tauri.properties', 'versionCode=8000', 'versionCode=8001')
bump('src-tauri/gen/android/app/src/main/res/values/strings.xml', '资料哭 0.8.0', '资料哭 0.8.1')
console.log('版本已升到 0.8.1')
