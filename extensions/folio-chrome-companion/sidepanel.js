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

function bridge(path, options) {
  return sendMessage({ type: 'folio:bridge-request', path, options });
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

function setFeedback(message) {
  document.getElementById('feedback').textContent = message || '最近一次操作会显示在这里。';
}

function deliveryMessage(kind, delivery, cropMode) {
  if (delivery === 'stream') {
    return kind === 'image' && cropMode !== 'chart' ? '公式已磁吸到草稿柱 · 后台识别中' : '已磁吸到拾序草稿柱';
  }
  if (kind === 'image') {
    return cropMode === 'chart'
      ? '图表已复制到剪贴板（Ctrl+V 粘贴进笔记）'
      : '公式已复制到剪贴板 · 后台识别中（Ctrl+V 粘贴进笔记）';
  }
  return '已复制到剪贴板（Ctrl+V 粘贴进笔记）';
}

async function refresh() {
  const config = await sendMessage({ type: 'folio:get-config' });
  document.getElementById('port').value = String(config.port || 17369);
  document.getElementById('token').value = config.token || '';
  try {
    const health = await bridge('/v1/health');
    const state = await bridge('/v1/state');
    document.getElementById('status').textContent = `已连接拾序 v${health.version} · 队列 ${health.pendingCount} · 文档 ${state.documents.length}`;
    const select = document.getElementById('document-select');
    select.innerHTML = '';
    for (const item of state.documents || []) {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = item.title || item.id;
      if (item.id === state.activeDocumentId) option.selected = true;
      select.appendChild(option);
    }
    document.getElementById('stream-enabled').checked = Boolean(state.streamEnabled);
  } catch (error) {
    document.getElementById('status').textContent = `未连接：${error?.message || '本地网关不可用'}`;
  }
  const feedback = await sendMessage({ type: 'folio:get-feedback' }).catch(() => ({ message: '' }));
  setFeedback(feedback?.message || '');
}

if (typeof document !== 'undefined') {
  document.getElementById('save-config').addEventListener('click', async () => {
    const tokenInput = document.getElementById('token');
    const portInput = document.getElementById('port');
    const parsed = parseBridgeConfigInput(tokenInput.value || '');
    await sendMessage({
      type: 'folio:set-config',
      payload: {
        port: parsed.port || portInput.value,
        token: tokenInput.value || parsed.token,
      },
    });
    if (parsed.port) portInput.value = parsed.port;
    if (parsed.token) tokenInput.value = parsed.token;
    await refresh();
  });

  document.getElementById('refresh-state').addEventListener('click', async () => {
    await refresh();
  });

  document.getElementById('document-select').addEventListener('change', async (event) => {
    await bridge('/v1/state', { method: 'POST', body: { activeDocumentId: event.target.value } });
    await refresh();
  });

  document.getElementById('stream-enabled').addEventListener('change', async (event) => {
    await bridge('/v1/state', { method: 'POST', body: { streamEnabled: event.target.checked } });
    await refresh();
  });

  document.getElementById('capture-formula').addEventListener('click', async () => {
    const tab = await activeTab();
    const result = await sendMessage({ type: 'folio:start-capture', mode: 'formula', tabId: tab?.id });
    setFeedback(result?.message || '已开启公式框选');
  });

  document.getElementById('capture-chart').addEventListener('click', async () => {
    const tab = await activeTab();
    const result = await sendMessage({ type: 'folio:start-capture', mode: 'chart', tabId: tab?.id });
    setFeedback(result?.message || '已开启图表框选');
  });

  document.getElementById('send-note').addEventListener('click', async () => {
    const noteNode = document.getElementById('note');
    const text = noteNode.value.trim();
    if (!text) return;
    const tab = await activeTab();
    const result = await bridge('/v1/clips', {
      method: 'POST',
      body: {
        kind: 'text',
        text,
        markdown: text,
        title: tab?.title || '',
        sourceUrl: tab?.url || '',
        provider: tab?.url ? new URL(tab.url).hostname : '',
        mode: 'card',
      },
    });
    noteNode.value = '';
    setFeedback(deliveryMessage('text', result?.delivery));
  });

  void refresh();
}
