import { importAsset, readAsset } from '../services/assets'

export async function archiveAsset(file: File | Blob, name: string) {
  return importAsset(name, new Uint8Array(await file.arrayBuffer()))
}
export const readLocalAsset = readAsset

export function imageMarkdown(path: string, caption: string) {
  const alt = caption.replace(/[\[\]\n]/g, ' ')
  return '![' + alt + '](<' + path.replace(/[<>\n]/g, '') + '>)'
}

export function assetBlob(bytes: Uint8Array, path: string): Blob {
  const type = ({ svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp' } as Record<string,string>)[path.split('.').pop()?.toLowerCase() ?? '']
  return new Blob([new Uint8Array(bytes).buffer], { type: type || 'application/octet-stream' })
}
