(function () {
  const utils = window.FolioCaptureUtils;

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

  function showToast(message) {
    const node = document.getElementById('toast');
    node.textContent = message;
    node.style.display = 'block';
    window.setTimeout(() => {
      node.style.display = 'none';
    }, 1400);
  }

  function setModeButtons(mode) {
    document.getElementById('formula').classList.toggle('on', mode === 'formula');
    document.getElementById('chart').classList.toggle('on', mode === 'chart');
  }

  async function bootstrap() {
    const captureId = new URLSearchParams(location.search).get('id') || '';
    const session = await sendMessage({ type: 'folio:get-capture-session', captureId });
    if (!session) {
      showToast('截图会话不存在');
      return;
    }
    const stage = document.getElementById('stage');
    const canvas = document.getElementById('canvas');
    const selection = document.getElementById('selection');
    const image = await loadImage(session.dataUrl);
    const ctx = canvas.getContext('2d');
    let mode = session.mode === 'chart' ? 'chart' : 'formula';
    let shiftMode = false;
    let dragging = false;
    let anchor = null;
    let current = null;
    let submitting = false;

    function effectiveMode() {
      return shiftMode ? 'chart' : mode;
    }

    function resizeCanvas() {
      canvas.width = stage.clientWidth;
      canvas.height = stage.clientHeight;
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    }

    function point(event) {
      const rect = stage.getBoundingClientRect();
      return { left: event.clientX - rect.left, top: event.clientY - rect.top };
    }

    function rectOf() {
      if (!anchor || !current) return null;
      return {
        left: Math.min(anchor.left, current.left),
        top: Math.min(anchor.top, current.top),
        width: Math.abs(current.left - anchor.left),
        height: Math.abs(current.top - anchor.top),
      };
    }

    function renderSelection() {
      const rect = rectOf();
      if (!rect) {
        selection.style.display = 'none';
        return;
      }
      selection.style.display = 'block';
      selection.style.left = `${rect.left}px`;
      selection.style.top = `${rect.top}px`;
      selection.style.width = `${rect.width}px`;
      selection.style.height = `${rect.height}px`;
    }

    async function submit() {
      const rect = rectOf();
      if (!rect || rect.width < 4 || rect.height < 4 || submitting) return;
      submitting = true;
      try {
        const spec = utils.computeCropSpec({
          displayWidth: stage.clientWidth,
          displayHeight: stage.clientHeight,
          imageWidth: image.naturalWidth,
          imageHeight: image.naturalHeight,
          box: rect,
          mode: effectiveMode(),
        });
        const result = await sendMessage({
          type: 'folio:submit-capture',
          payload: { captureId: session.id, imageDataUrl: cropToDataUrl(image, spec), roughBox: spec.roughBox },
        });
        showToast(result?.message || '已发送到拾序');
      } catch (error) {
        showToast(error?.message || '发送失败');
      } finally {
        submitting = false;
      }
    }

    document.getElementById('formula').onclick = () => {
      mode = 'formula';
      setModeButtons(effectiveMode());
    };
    document.getElementById('chart').onclick = () => {
      mode = 'chart';
      setModeButtons(effectiveMode());
    };
    document.getElementById('cancel').onclick = () => {
      void sendMessage({ type: 'folio:cancel-capture', captureId: session.id }).catch(() => undefined);
    };

    stage.addEventListener('pointerdown', (event) => {
      shiftMode = event.shiftKey;
      dragging = true;
      anchor = point(event);
      current = anchor;
      renderSelection();
      setModeButtons(effectiveMode());
    });
    stage.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      current = point(event);
      renderSelection();
    });
    stage.addEventListener('pointerup', (event) => {
      if (!dragging) return;
      dragging = false;
      current = point(event);
      renderSelection();
      void submit();
    });
    window.addEventListener('resize', resizeCanvas);
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Shift') {
        shiftMode = true;
        setModeButtons(effectiveMode());
      }
      if (event.key === 'Escape') void sendMessage({ type: 'folio:cancel-capture', captureId: session.id }).catch(() => undefined);
    });
    window.addEventListener('keyup', (event) => {
      if (event.key === 'Shift') {
        shiftMode = false;
        setModeButtons(effectiveMode());
      }
    });

    resizeCanvas();
  }

  void bootstrap().catch((error) => showToast(error?.message || '启动失败'));
})();
