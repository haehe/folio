/**
 * 桌面 IPC 来源校验与处理器绑定。
 *
 * 关键点：`chenxi:` 属于非特殊协议，WHATWG `URL.origin` 恒为字面量 `'null'`，
 * 因此绝不能通过 `url.origin` 判定来源，必须逐段比较 protocol / host / pathname。
 */

const ALLOWED_VIEWS = ['app', 'pdf', 'capture'];

/** 从发送方事件判定其所属视图：`app`、`pdf`、`capture`；校验失败返回 `null`。 */
function resolveSenderView(event, windows) {
  const wc = event?.sender;
  const frame = event?.senderFrame;
  if (!wc || !frame || frame !== wc.mainFrame) return null;
  let url;
  try { url = new URL(frame.url); } catch { return null; }
  if (url.protocol !== 'chenxi:' || url.host !== 'app' || url.pathname !== '/index.html') return null;
  const view = url.searchParams.get('view') || 'app';
  if (!ALLOWED_VIEWS.includes(view)) return null;
  const target = windows?.[view];
  if (!target || target.isDestroyed() || target.webContents !== wc) return null;
  return view;
}

/** 生成 `bindAllowed`：严格只透传 `...args`，绝不前置塞入 `event`。 */
function createBinder(ipcMain, getWindows) {
  return function bindAllowed(name, allowedViews, handler) {
    ipcMain.handle(`folio:${name}`, (event, ...args) => {
      const view = resolveSenderView(event, getWindows());
      if (!view || !allowedViews.includes(view)) throw new Error('无效的桌面请求来源');
      return handler(...args);
    });
  };
}

// The two work surfaces set their hash with replaceState before reloading.
// A reload must target the exact current main entry. Never navigate to another view or URL.
function isWorkspaceReload(current, target) {
  return typeof target === 'string' && current === target && target.split('#', 1)[0] === 'chenxi://app/index.html';
}

module.exports = { resolveSenderView, createBinder, isWorkspaceReload };
