(function () {
  if (window.__folioCaptureOverlayLoaded) return;
  window.__folioCaptureOverlayLoaded = true;

  const utils = window.FolioCaptureUtils;
  let cleanup = null;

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

  function loadImage(dataUrl) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('无法读取截图'));
      image.src = dataUrl;
    });
  }

  function cropToDataUrl(image, spec) {
    const canvas = document.createElement('canvas');
    canvas.width = spec.crop[2];
    canvas.height = spec.crop[3];
    canvas.getContext('2d').drawImage(image, spec.crop[0], spec.crop[1], spec.crop[2], spec.crop[3], 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  }

  function mountOverlay(session) {
    if (cleanup) cleanup();
    const root = document.createElement('div');
    root.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(11,13,15,.84);backdrop-filter:blur(2px);cursor:crosshair;';
    const canvas = document.createElement('canvas');
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    canvas.style.cssText = 'width:100vw;height:100vh;display:block;';
    const pill = document.createElement('div');
    pill.style.cssText = 'position:fixed;top:18px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:8px;padding:10px 12px;border-radius:999px;background:#1d2328;color:#f4f1e8;border:1px solid rgba(255,255,255,.12);font:13px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;box-shadow:0 12px 40px rgba(0,0,0,.25);';
    const formula = document.createElement('button');
    const chart = document.createElement('button');
    const hint = document.createElement('span');
    const close = document.createElement('button');
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;border:1px solid #87adc3;background:rgba(135,173,195,.16);box-shadow:0 0 0 9999px rgba(0,0,0,.28);pointer-events:none;display:none;';
    const toast = document.createElement('div');
    toast.style.cssText = 'position:fixed;bottom:22px;left:50%;transform:translateX(-50%);padding:9px 12px;border-radius:999px;background:#20262b;color:#f6f4ef;border:1px solid rgba(255,255,255,.1);font:12px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;display:none;';

    function styleAction(node, active) {
      node.style.cssText = `border:1px solid ${active ? '#8fb3c4' : 'rgba(255,255,255,.12)'};background:${active ? '#2a333a' : 'transparent'};color:${active ? '#8fb3c4' : '#d8d5cf'};border-radius:999px;padding:7px 10px;cursor:pointer;`;
    }

    let mode = session.mode === 'chart' ? 'chart' : 'formula';
    let shiftMode = false;
    let dragging = false;
    let anchor = null;
    let current = null;
    let submitting = false;
    let image = null;

    function effectiveMode() {
      return shiftMode ? 'chart' : mode;
    }

    function refreshButtons() {
      styleAction(formula, effectiveMode() === 'formula');
      styleAction(chart, effectiveMode() === 'chart');
    }

    function showToast(message) {
      toast.textContent = message;
      toast.style.display = 'block';
      window.setTimeout(() => {
        toast.style.display = 'none';
      }, 1400);
    }

    function pointerPoint(event) {
      return { left: Math.min(event.clientX, window.innerWidth), top: Math.min(event.clientY, window.innerHeight) };
    }

    function selectionRect() {
      if (!anchor || !current) return null;
      return {
        left: Math.min(anchor.left, current.left),
        top: Math.min(anchor.top, current.top),
        width: Math.abs(current.left - anchor.left),
        height: Math.abs(current.top - anchor.top),
      };
    }

    function renderBox() {
      const rect = selectionRect();
      if (!rect) {
        box.style.display = 'none';
        return;
      }
      box.style.display = 'block';
      box.style.left = `${rect.left}px`;
      box.style.top = `${rect.top}px`;
      box.style.width = `${rect.width}px`;
      box.style.height = `${rect.height}px`;
    }

    async function submit() {
      const rect = selectionRect();
      if (!rect || rect.width < 4 || rect.height < 4 || !image || submitting) return;
      submitting = true;
      try {
        const modeNow = effectiveMode();
        const spec = utils.computeCropSpec({
          displayWidth: window.innerWidth,
          displayHeight: window.innerHeight,
          imageWidth: image.naturalWidth,
          imageHeight: image.naturalHeight,
          box: rect,
          mode: modeNow,
        });
        const imageDataUrl = cropToDataUrl(image, spec);
        const result = await sendMessage({
          type: 'folio:submit-capture',
          payload: { captureId: session.id, imageDataUrl, roughBox: spec.roughBox },
        });
        showToast(result?.message || '已发送到拾序');
        window.setTimeout(() => {
          if (cleanup) cleanup();
        }, 240);
      } catch (error) {
        showToast(error?.message || '发送失败');
      } finally {
        submitting = false;
      }
    }

    formula.textContent = '公式 · 自动适应+OCR';
    chart.textContent = '图表 · 原彩';
    hint.textContent = '拖拽框选，Shift 临时切到图表，Esc 取消';
    hint.style.cssText = 'color:#9ea6ad;white-space:nowrap;';
    close.textContent = '关闭';
    styleAction(formula, true);
    styleAction(chart, false);
    styleAction(close, false);

    formula.onclick = () => {
      mode = 'formula';
      refreshButtons();
    };
    chart.onclick = () => {
      mode = 'chart';
      refreshButtons();
    };
    close.onclick = () => {
      void sendMessage({ type: 'folio:cancel-capture', captureId: session.id }).catch(() => undefined);
      if (cleanup) cleanup();
    };
    pill.addEventListener('pointerdown', (event) => event.stopPropagation());
    pill.append(formula, chart, hint, close);
    root.append(canvas, pill, box, toast);
    document.documentElement.appendChild(root);

    const onKey = (event) => {
      if (event.key === 'Shift') {
        shiftMode = event.type === 'keydown';
        refreshButtons();
      }
      if (event.key === 'Escape' && event.type === 'keydown') {
        void sendMessage({ type: 'folio:cancel-capture', captureId: session.id }).catch(() => undefined);
        if (cleanup) cleanup();
      }
    };

    root.addEventListener('pointerdown', (event) => {
      if (submitting) return;
      dragging = true;
      shiftMode = event.shiftKey;
      anchor = pointerPoint(event);
      current = anchor;
      renderBox();
    });
    root.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      current = pointerPoint(event);
      renderBox();
    });
    root.addEventListener('pointerup', (event) => {
      if (!dragging) return;
      dragging = false;
      current = pointerPoint(event);
      renderBox();
      void submit();
    });
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);

    cleanup = () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
      root.remove();
      cleanup = null;
    };

    loadImage(session.dataUrl)
      .then((nextImage) => {
        image = nextImage;
        canvas.getContext('2d').drawImage(nextImage, 0, 0, canvas.width, canvas.height);
      })
      .catch((error) => {
        showToast(error?.message || '无法读取截图');
      });
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type !== 'folio:start-overlay-capture') return;
    void sendMessage({ type: 'folio:get-capture-session', captureId: message.captureId })
      .then((session) => {
        if (session) mountOverlay(session);
      })
      .catch(() => undefined);
  });
})();
