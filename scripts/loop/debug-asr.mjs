import { connectCdp } from './cdp.mjs'

const list = await (await fetch('http://127.0.0.1:9223/json/list')).json()
const page = list.find(item => item.description?.includes('"visible":true')) || list[0]
const cdp = await connectCdp(page.webSocketDebuggerUrl)
const ev = async expr => { try { return await cdp.evaluate(expr) } catch (error) { return `ERR ${error.message}` } }
await cdp.send('Runtime.enable')
console.log('桥方法', await ev(`(() => { const b = window.NativeAsr; if (!b) return 'NONE'; return Object.getOwnPropertyNames(Object.getPrototypeOf(b)).join(',') })()`))
console.log('可用', await ev(`(() => { try { const b = window.NativeAsr; const out = {}; for (const k of ['isAvailable','engineName','version']) { if (typeof b[k] === 'function') out[k] = String(b[k]()).slice(0, 40) } return JSON.stringify(out) } catch (e) { return 'ERR ' + e.message } })()`))
console.log('录音数', await ev(`(async () => {
  const open = indexedDB.open('ziliaoku')
  const db = await new Promise((res, rej) => { open.onsuccess = () => res(open.result); open.onerror = () => rej(open.error) })
  const names = [...db.objectStoreNames]
  const stores = []
  for (const name of names.slice(0, 8)) {
    const count = await new Promise(res => { const r = db.transaction(name, 'readonly').objectStore(name).count(); r.onsuccess = () => res(r.result); r.onerror = () => res(-1) })
    stores.push(name + ':' + count)
  }
  return stores.join(' ')
})()`))
cdp.close()
