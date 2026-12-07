const { contextBridge, ipcRenderer } = require('electron');

const call = (name, ...args) => ipcRenderer.invoke(`folio:${name}`, ...args);
let flush = async () => {};
ipcRenderer.on('folio:before-close', async () => {
  try { await flush(); await call('finish-close', true); }
  catch (error) { await call('finish-close', false, String(error?.message ?? error)); }
});
contextBridge.exposeInMainWorld('desktop', {
  loadVault: () => call('load'),
  saveVault: (files, revision) => call('save', files, revision),
  chooseVault: () => call('choose'),
  revealVault: () => call('reveal'),
  readAsset: key => call('read-asset', key),
  importAsset: (name, bytes) => call('import-asset', name, bytes),
  exportMarkdown: (title, markdown) => call('export', title, markdown),
  onVaultChange(callback) {
    const handler = () => callback();
    ipcRenderer.on('folio:vault-changed', handler);
    return () => ipcRenderer.off('folio:vault-changed', handler);
  },
  onBeforeClose(callback) {
    flush = callback;
    return () => { if (flush === callback) flush = async () => {}; };
  },
});
