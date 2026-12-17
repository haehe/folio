const { contextBridge, ipcRenderer } = require('electron');

const call = (name, ...args) => ipcRenderer.invoke(`folio:${name}`, ...args);
const subscribe = (channel) => (callback) => {
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
};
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
  copyText: text => call('copy-text', String(text ?? '')),
  replaceCopiedText: (expected, replacement) => call('replace-copied-text', expected, replacement),
  copyImage: payload => call('copy-image', payload),
  readClipboardText: () => call('read-clipboard-text'),
  revealAsset: relativePath => call('reveal-asset', relativePath),
  aiChat: {
    config: () => call('ai-chat-config'),
    configure: patch => call('ai-chat-configure', patch),
    open: options => call('ai-chat-open', options),
    setBounds: options => call('ai-chat-bounds', options),
    setVisible: options => call('ai-chat-visible', options),
    close: options => call('ai-chat-close', options),
    action: options => call('ai-chat-action', options),
    bridgeStatus: () => call('ai-bridge-status'),
    setBridgeState: payload => call('ai-bridge-state', payload),
    regenerateBridgeToken: () => call('ai-bridge-regenerate-token'),
    revealExtensionDir: () => call('ai-bridge-reveal-extension'),
    enqueueBridgeAsk: payload => call('ai-bridge-enqueue', payload),
    setBridgeContext: payload => call('ai-bridge-context', payload),
    openExternalSource: value => call('open-external-source', value),
    onBridgeClip: subscribe('folio:ai-bridge-clip'),
    onBridgeStateCommand: subscribe('folio:ai-bridge-state-command'),
  },
  ocr: {
    status: () => call('ocr-status'),
    recognize: assetPath => call('ocr-recognize', assetPath),
    configure: patch => call('ocr-configure', patch),
    chooseModelDir: () => call('ocr-choose-model-dir'),
    downloadModel: () => call('ocr-download-model'),
    cancelDownload: () => call('ocr-cancel-download'),
    onDownloadProgress: subscribe('folio:ocr-download-progress'),
  },
  updater: {
    status: () => call('updater-status'),
    configure: patch => call('updater-configure', patch),
    check: () => call('updater-check'),
    download: () => call('updater-download'),
    install: () => call('updater-install'),
    openReleases: url => call('updater-open-releases', url),
    onState: subscribe('folio:updater-state'),
  },
  pdfWindow: {
    open: state => call('pdf-window-open', state),
    ready: () => call('pdf-window-ready'),
    sync: patch => call('pdf-window-sync', patch),
    dock: state => call('pdf-window-dock', state),
    clip: payload => call('pdf-window-clip', payload),
    state: patch => call('pdf-window-state', patch),
    onOpen: subscribe('folio:pdf-window-open'),
    onSync: subscribe('folio:pdf-window-sync'),
    onClip: subscribe('folio:pdf-window-clip'),
    onDock: subscribe('folio:pdf-window-dock'),
    onClosed: subscribe('folio:pdf-window-closed'),
    onState: subscribe('folio:pdf-window-state'),
  },
  screenCapture: {
    start: () => call('screen-capture-start'),
    image: () => call('screen-capture-image'),
    commit: payload => call('screen-capture-commit', payload),
    cancel: () => call('screen-capture-cancel'),
    onImage: subscribe('folio:screen-capture-image'),
    onClip: subscribe('folio:screen-capture-clip'),
  },
  companion: {
    status: () => call('companion-status'),
    enable: permissions => call('companion-enable', permissions),
    disable: () => call('companion-disable'),
    setPermissions: patch => call('companion-set-permissions', patch),
    listClients: () => call('companion-list-clients'),
    revokeClient: clientId => call('companion-revoke-client', clientId),
    respondPairing: (socketId, allow) => call('companion-respond-pairing', socketId, allow),
    sendEvent: message => call('companion-send-event', message),
    request: message => call('companion-request', message),
    respond: reply => call('companion-respond', reply),
    setActiveVault: folder => call('companion-set-active-vault', folder),
    pushOffline: payload => call('companion-push-offline', payload),
    consumeWakeups: () => call('companion-wakeup-consume'),
    markWakeupReady: () => call('companion-wakeup-ready'),
    onMessage: subscribe('folio:companion-message'),
    onPairing: subscribe('folio:companion-pairing'),
    onOnline: subscribe('folio:companion-online'),
    onPermissions: subscribe('folio:companion-permissions'),
    onWakeup: subscribe('folio:companion-wakeup'),
  },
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
