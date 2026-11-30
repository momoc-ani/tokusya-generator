import type { PaintLayer } from '@tokusya/shared';

/**
 * 把面内笔画渲染成一张纹理（供 3D 满幅投影使用）。
 * 编辑分辨率不需要等于打印分辨率：笔画是矢量，打印时按 1:1 重绘。
 */
export function renderPaintLayer(layer: PaintLayer, aspect: number, maxSize = 1600): string | null {
  if (!layer.visible || !layer.strokes.length || !layer.strokes.some((s) => s.tool === 'brush')) return null;

  const width = Math.max(64, Math.min(maxSize, 2048));
  const height = Math.max(64, Math.round(width / Math.max(0.2, aspect)));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const stroke of layer.strokes) {
    ctx.globalCompositeOperation = stroke.tool === 'eraser' ? 'destination-out' : 'source-over';
    ctx.globalAlpha = stroke.opacity;
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = Math.max(1, stroke.width * width);
    ctx.beginPath();
    stroke.points.forEach(([x, y], index) => {
      const px = x * width;
      const py = y * height;
      if (index === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    if (stroke.points.length === 1) {
      const [x, y] = stroke.points[0];
      ctx.lineTo(x * width + 0.01, y * height);
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';

  return canvas.toDataURL('image/png');
}
