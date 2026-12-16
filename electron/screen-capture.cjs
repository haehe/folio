const { desktopCapturer, screen } = require('electron');

/**
 * 定位当前鼠标所在显示器，并用 `desktopCapturer` 截取该显示器的高清冻结帧。
 * 返回 PNG 字节与显示器逻辑边界（供全屏遮罩窗口铺满 `display.bounds`）。
 */
async function captureDisplay() {
  const point = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(point);
  const scale = display.scaleFactor || 1;
  const bounds = display.bounds;
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: {
      width: Math.max(1, Math.round(bounds.width * scale)),
      height: Math.max(1, Math.round(bounds.height * scale)),
    },
  });
  const source = sources.find((s) => s.display_id === String(display.id) || s.display_id === display.id);
  if (!source) throw new Error('无法定位当前显示器的截图源');
  if (!source || !source.thumbnail) throw new Error('无法截取当前屏幕');
  const png = source.thumbnail.toPNG();
  return {
    png: new Uint8Array(png.buffer, png.byteOffset, png.byteLength),
    bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
    scale,
  };
}

module.exports = { captureDisplay };
