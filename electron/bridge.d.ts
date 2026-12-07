export interface VaultSnapshot {
  path: string
  revision: string
  files: Record<string, string>
}
export interface DesktopBridge {
  loadVault(): Promise<VaultSnapshot>
  chooseVault(): Promise<VaultSnapshot | null>
  saveVault(files: Record<string, string>, revision: string): Promise<string>
  revealVault(): Promise<void>
  importAsset(fileName: string, bytes: Uint8Array): Promise<string>
  readAsset(relativePath: string): Promise<Uint8Array>
  exportMarkdown(title: string, markdown: string): Promise<boolean>
  onVaultChange(callback: () => void): () => void
  onBeforeClose(callback: () => Promise<void>): () => void
}
declare global {
  interface Window { desktop?: DesktopBridge }
}
