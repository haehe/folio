(function () {
  if (typeof globalThis !== 'undefined' && globalThis.FolioCaptureUtils) {
    if (typeof module !== 'undefined' && module.exports) module.exports = globalThis.FolioCaptureUtils;
    return;
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function clampOrbPosition({ x, y, viewportWidth, viewportHeight, size, margin }) {
    const safeMargin = Math.max(0, Number(margin) || 0)
    const orbSize = Math.max(1, Number(size) || 1)
    const maxX = Math.max(safeMargin, Math.round((Number(viewportWidth) || 0) - orbSize - safeMargin))
    const maxY = Math.max(safeMargin, Math.round((Number(viewportHeight) || 0) - orbSize - safeMargin))
    return {
      x: clamp(Math.round(Number(x) || 0), safeMargin, maxX),
      y: clamp(Math.round(Number(y) || 0), safeMargin, maxY),
    }
  }

  function orbPositionFromState({ side, topRatio, viewportWidth, viewportHeight, size, margin }) {
    const safeMargin = Math.max(0, Number(margin) || 0)
    const orbSize = Math.max(1, Number(size) || 1)
    const maxX = Math.max(safeMargin, Math.round((Number(viewportWidth) || 0) - orbSize - safeMargin))
    const maxY = Math.max(safeMargin, Math.round((Number(viewportHeight) || 0) - orbSize - safeMargin))
    const ratio = clamp(Number.isFinite(Number(topRatio)) ? Number(topRatio) : 1, 0, 1)
    const availableY = Math.max(0, maxY - safeMargin)
    return {
      x: side === 'right' ? maxX : safeMargin,
      y: availableY <= 0 ? safeMargin : Math.round(safeMargin + ratio * availableY),
    }
  }

  function normalizeOrbState({ x, y, viewportWidth, viewportHeight, size, margin }) {
    const safeMargin = Math.max(0, Number(margin) || 0)
    const orbSize = Math.max(1, Number(size) || 1)
    const clamped = clampOrbPosition({ x, y, viewportWidth, viewportHeight, size: orbSize, margin: safeMargin })
    const maxX = Math.max(safeMargin, Math.round((Number(viewportWidth) || 0) - orbSize - safeMargin))
    const maxY = Math.max(safeMargin, Math.round((Number(viewportHeight) || 0) - orbSize - safeMargin))
    const midpoint = safeMargin + Math.max(0, maxX - safeMargin) / 2
    const side = clamped.x > midpoint ? 'right' : 'left'
    const snapped = orbPositionFromState({
      side,
      topRatio: maxY <= safeMargin ? 0 : (clamped.y - safeMargin) / Math.max(1, maxY - safeMargin),
      viewportWidth,
      viewportHeight,
      size: orbSize,
      margin: safeMargin,
    })
    return {
      side,
      topRatio: maxY <= safeMargin ? 0 : clamp((clamped.y - safeMargin) / Math.max(1, maxY - safeMargin), 0, 1),
      x: snapped.x,
      y: snapped.y,
    }
  }

  function parsePageFromUrl(url) {
    if (typeof url !== 'string' || !url.trim()) return null;
    try {
      const target = new URL(url);
      const candidates = [target.searchParams.get('page')];
      if (target.hash) {
        const hash = target.hash.replace(/^#/, '');
        const direct = /^page=(\d+)$/i.exec(hash);
        if (direct) candidates.unshift(direct[1]);
        const params = new URLSearchParams(hash.replace(/^.*?[?&]/, ''));
        candidates.push(params.get('page'));
      }
      for (const value of candidates) {
        const page = Number(value);
        if (Number.isFinite(page) && page > 0) return Math.round(page);
      }
    } catch {
      return null;
    }
    return null;
  }

  function computeCropSpec({ displayWidth, displayHeight, imageWidth, imageHeight, box, mode }) {
    const scaleX = imageWidth / Math.max(1, displayWidth);
    const scaleY = imageHeight / Math.max(1, displayHeight);
    const left = clamp(Math.floor(Math.min(box.left, box.left + box.width) * scaleX), 0, imageWidth);
    const top = clamp(Math.floor(Math.min(box.top, box.top + box.height) * scaleY), 0, imageHeight);
    const right = clamp(Math.ceil(Math.max(box.left, box.left + box.width) * scaleX), 0, imageWidth);
    const bottom = clamp(Math.ceil(Math.max(box.top, box.top + box.height) * scaleY), 0, imageHeight);
    const width = Math.max(1, right - left);
    const height = Math.max(1, bottom - top);
    if (mode === 'chart') {
      return { crop: [left, top, width, height], roughBox: null };
    }
    const pad = clamp(Math.round(Math.max(width, height) * 0.06), 20, 24);
    const px0 = clamp(left - pad, 0, imageWidth);
    const py0 = clamp(top - pad, 0, imageHeight);
    const px1 = clamp(right + pad, 0, imageWidth);
    const py1 = clamp(bottom + pad, 0, imageHeight);
    return {
      crop: [px0, py0, Math.max(1, px1 - px0), Math.max(1, py1 - py0)],
      roughBox: [left - px0, top - py0, width, height],
    };
  }

  const exported = { parsePageFromUrl, computeCropSpec, clampOrbPosition, orbPositionFromState, normalizeOrbState };

  if (typeof globalThis !== 'undefined') globalThis.FolioCaptureUtils = exported;
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
})()
