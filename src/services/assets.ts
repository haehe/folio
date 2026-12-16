let opened: Promise<IDBDatabase> | undefined
const assetChangedListeners = new Set<() => void>()

function database() {
  return (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('folio-preview-assets', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('assets')
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  }))
}

const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]
function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n))
}
/** 纯 JS SHA-256 回退（`crypto.subtle` 不可用时）。 */
function sha256PureJs(bytes: Uint8Array): string {
  const bitLen = bytes.length * 8
  const withOne = new Uint8Array(bytes.length + 1)
  withOne.set(bytes)
  withOne[bytes.length] = 0x80
  const totalLen = Math.ceil((withOne.length + 8) / 64) * 64
  const padded = new Uint8Array(totalLen)
  padded.set(withOne)
  const dv = new DataView(padded.buffer)
  dv.setUint32(totalLen - 8, Math.floor(bitLen / 0x100000000))
  dv.setUint32(totalLen - 4, bitLen >>> 0)

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19
  const w = new Uint32Array(64)

  for (let i = 0; i < padded.length; i += 64) {
    for (let t = 0; t < 16; t++) w[t] = dv.getUint32(i + t * 4)
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3)
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10)
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + K[t] + w[t]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0
      h = g; g = f; f = e; e = (d + temp1) >>> 0
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((x) => x.toString(16).padStart(8, '0')).join('')
}

/** 内容哈希（优先 Web Crypto，回退纯 JS 实现）。 */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle
  if (subtle) {
    const digest = await subtle.digest('SHA-256', new Uint8Array(bytes))
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
  }
  return sha256PureJs(bytes)
}

function extOf(name: string): string {
  const m = /(\.[A-Za-z0-9]+)$/.exec(name)
  return m ? m[1].toLowerCase() : '.png'
}

function safeImportName(fileName: string): string {
  const trimmed = (fileName || '').trim()
  const ext = extOf(trimmed)
  const base = trimmed.slice(0, Math.max(0, trimmed.length - ext.length))
  const sanitized = base
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/g, '')
    .trim()
  return (sanitized || 'asset') + ext
}

export function subscribeAssetsChanged(listener: () => void): () => void {
  assetChangedListeners.add(listener)
  return () => assetChangedListeners.delete(listener)
}

export function notifyAssetsChanged() {
  for (const listener of assetChangedListeners) listener()
}

export async function importAsset(fileName: string, bytes: Uint8Array): Promise<string> {
  const safeName = safeImportName(fileName)
  if (window.desktop) {
    const path = await window.desktop.importAsset(safeName, bytes)
    notifyAssetsChanged()
    return path
  }
  // 静态资源去重：按 SHA-256 内容哈希归档（与桌面端 vault.cjs 一致），同图同键。
  const hash = await sha256Hex(bytes)
  const path = 'assets/' + hash.slice(0, 32) + extOf(safeName)
  const db = await database()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('assets', 'readwrite')
    tx.objectStore('assets').put(bytes, path)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
  notifyAssetsChanged()
  return path
}
export async function readAsset(path: string): Promise<Uint8Array> {
  if (window.desktop) return window.desktop.readAsset(path)
  const db = await database()
  const stored = await new Promise<Uint8Array | undefined>((resolve, reject) => {
    const req = db.transaction('assets').objectStore('assets').get(path)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  if (stored) return stored
  if (['assets/position-guide.pdf', 'assets/rotation-steps.svg', 'assets/attention-reading.pdf', 'assets/multi-head-attention.svg'].includes(path)) {
    const res = await fetch(import.meta.env.BASE_URL + 'demo/' + path)
    if (res.ok) return new Uint8Array(await res.arrayBuffer())
  }
  throw new Error('找不到本地资源：' + path)
}
