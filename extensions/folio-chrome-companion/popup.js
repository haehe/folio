function sendMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      if (!response?.ok) {
        reject(new Error(response?.error || 'Request failed'));
        return;
      }
      resolve(response.data);
    });
  });
}

function parseBridgeConfigInput(value) {
  const text = typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : '';
  const tokenMatch = text.match(/folio_ext_[A-Za-z0-9_-]+/);
  const rest = tokenMatch ? text.replace(tokenMatch[0], ' ') : text;
  const hostPortMatch = rest.match(/(?:127\.0\.0\.1|localhost)\s*:\s*(\d{1,5})/i);
  const loosePortMatch = hostPortMatch ? null : rest.match(/(?:^|\s)(\d{1,5})(?=\s|$)/);
  return {
    port: hostPortMatch?.[1] || loosePortMatch?.[1] || '',
    token: tokenMatch ? tokenMatch[0] : '',
  };
}

async function activeTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

async function refresh() {
  const config = await sendMessage({ type: 'folio:get-config' });
  const orbState = await sendMessage({ type: 'folio:get-orb-state' }).catch(() => ({ hidden: false }))
  document.getElementById('port').value = String(config.port || 17369);
  document.getElementById('token').value = config.token || '';
  document.getElementById('show-orb').checked = orbState?.hidden !== true;
  const feedback = await sendMessage({ type: 'folio:get-feedback' }).catch(() => ({ message: '' }));
  document.getElementById('feedback').textContent = feedback?.message || '悬浮球会常驻网页左下角，无需依赖 Chrome 侧边栏。';
}

if (typeof document !== 'undefined') {
  document.getElementById('save').addEventListener('click', async () => {
    const parsed = parseBridgeConfigInput(document.getElementById('token').value || '');
    await sendMessage({
      type: 'folio:set-config',
      payload: {
        port: parsed.port || document.getElementById('port').value,
        token: document.getElementById('token').value || parsed.token,
      },
    });
    await refresh();
  });

  document.getElementById('open-sidepanel').addEventListener('click', async () => {
    const tab = await activeTab();
    await sendMessage({ type: 'folio:open-sidepanel', tabId: tab?.id });
    window.close();
  });

  document.getElementById('show-orb').addEventListener('change', async (event) => {
    await sendMessage({
      type: 'folio:set-orb-state',
      payload: { hidden: !event.target.checked },
    });
    await refresh();
  });

  document.getElementById('capture-formula').addEventListener('click', async () => {
    const tab = await activeTab();
    await sendMessage({ type: 'folio:start-capture', mode: 'formula', tabId: tab?.id });
    window.close();
  });

  document.getElementById('capture-chart').addEventListener('click', async () => {
    const tab = await activeTab();
    await sendMessage({ type: 'folio:start-capture', mode: 'chart', tabId: tab?.id });
    window.close();
  });

  void refresh();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    parseBridgeConfigInput,
  };
}
