let opened: Promise<IDBDatabase> | undefined
function database() {
  return (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('folio-preview-assets', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('assets')
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  }))
}
export async function importAsset(fileName: string, bytes: Uint8Array): Promise<string> {
  if (window.desktop) return window.desktop.importAsset(fileName, bytes)
  const path = 'assets/' + crypto.randomUUID() + '-' + fileName.replace(/[^\p{L}\d._-]/gu, '_')
  const db = await database()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('assets', 'readwrite')
    tx.objectStore('assets').put(bytes, path)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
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
  if (['assets/attention-reading.pdf', 'assets/multi-head-attention.svg'].includes(path)) {
    const res = await fetch(import.meta.env.BASE_URL + 'demo/' + path)
    if (res.ok) return new Uint8Array(await res.arrayBuffer())
  }
  throw new Error('找不到本地资源：' + path)
}
