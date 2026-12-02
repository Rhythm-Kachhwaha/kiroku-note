import { getStroke } from 'perfect-freehand';
import type { InkPoint, InkStroke, PaperTemplate, StickyNoteColor, StickyNoteItem, TextBoxItem } from './types';

export const PAGE_WIDTH = 1200;
export const PAGE_HEIGHT = 1697; // A4 aspect ratio (~1 : 1.414)

const CSS_VAR_FALLBACKS: Record<string, string> = {
  'var(--vermilion)': '#d64527',
  'var(--industrial-aqua)': '#3498db',
  'var(--heat-marker)': '#e67e22',
  'var(--jade)': '#27ae60',
  'var(--warm-paper)': '#f4efe6',
  'var(--ink-black)': '#141414'
};

export function resolveInkColor(color: string, lightExport = false): string {
  if (!color) return lightExport ? '#141414' : '#f4efe6';
  let resolved = color;
  if (color.startsWith('var(') && typeof document !== 'undefined') {
    const varName = color.slice(4, -1).trim();
    const val = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
    if (val) resolved = val;
  }
  resolved = CSS_VAR_FALLBACKS[resolved] || resolved;
  if (lightExport && resolved.toLowerCase() === '#f4efe6') {
    return '#141414';
  }
  return resolved;
}

function drawPolygonPath(ctx: CanvasRenderingContext2D, points: number[][]) {
  if (points.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length - 1; i++) {
    const xc = (points[i][0] + points[i + 1][0]) / 2;
    const yc = (points[i][1] + points[i + 1][1]) / 2;
    ctx.quadraticCurveTo(points[i][0], points[i][1], xc, yc);
  }
  const last = points[points.length - 1];
  ctx.lineTo(last[0], last[1]);
  ctx.closePath();
  ctx.fill();
}

export function renderPaperTemplate(
  ctx: CanvasRenderingContext2D,
  template: PaperTemplate,
  width: number,
  height: number,
  lightExport = false
) {
  if (template === 'pdf') return;
  ctx.save();
  ctx.fillStyle = lightExport ? '#ffffff' : '#181818';
  ctx.fillRect(0, 0, width, height);

  const lineColor = lightExport ? 'rgba(20, 20, 20, 0.12)' : 'rgba(244, 239, 230, 0.12)';
  const accentColor = lightExport ? 'rgba(214, 69, 39, 0.25)' : 'rgba(214, 69, 39, 0.28)';

  if (template === 'lined') {
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 1;
    const step = 44;
    for (let y = 96; y < height; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(96, 0);
    ctx.lineTo(96, height);
    ctx.stroke();
  } else if (template === 'grid') {
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 1;
    const step = 40;
    for (let x = step; x < width; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let y = step; y < height; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  } else if (template === 'dotted') {
    ctx.fillStyle = lightExport ? 'rgba(20, 20, 20, 0.24)' : 'rgba(244, 239, 230, 0.22)';
    const step = 36;
    for (let y = step; y < height; y += step) {
      for (let x = step; x < width; x += step) {
        ctx.beginPath();
        ctx.arc(x, y, 1.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.restore();
}

export function renderStroke(
  ctx: CanvasRenderingContext2D,
  stroke: InkStroke,
  isSelected = false,
  lightExport = false
) {
  if (!stroke.points || stroke.points.length === 0) return;
  ctx.save();

  if (stroke.tool === 'eraser') {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0,0,0,1)';
    ctx.strokeStyle = 'rgba(0,0,0,1)';
    const outline = getStroke(
      stroke.points.map(p => [p.x, p.y, p.pressure ?? 0.5]),
      { size: Math.max(22, stroke.width * 3), thinning: 0, smoothing: 0.5, streamline: 0.5 }
    );
    drawPolygonPath(ctx, outline);
    ctx.restore();
    return;
  }

  const color = resolveInkColor(stroke.color, lightExport);
  ctx.fillStyle = color;
  ctx.strokeStyle = color;

  if (stroke.tool === 'highlighter') {
    ctx.globalAlpha = 0.34;
    const outline = getStroke(
      stroke.points.map(p => [p.x, p.y, 0.5]),
      {
        size: Math.max(16, stroke.width * 3),
        thinning: 0,
        smoothing: 0.6,
        streamline: 0.6,
        simulatePressure: false
      }
    );
    drawPolygonPath(ctx, outline);
  } else if (stroke.tool === 'pen') {
    const hasRealPressure = stroke.points.some(p => p.pressure !== undefined && p.pressure !== 0.5 && p.pressure > 0);
    const outline = getStroke(
      stroke.points.map(p => [p.x, p.y, p.pressure ?? 0.5]),
      {
        size: stroke.width * 1.4,
        thinning: 0.55,
        smoothing: 0.55,
        streamline: 0.55,
        simulatePressure: !hasRealPressure
      }
    );
    drawPolygonPath(ctx, outline);
  } else {
    const start = stroke.points[0];
    const end = stroke.points[stroke.points.length - 1];
    ctx.lineWidth = stroke.width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (stroke.tool === 'line') {
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
    } else if (stroke.tool === 'rect') {
      ctx.strokeRect(
        Math.min(start.x, end.x),
        Math.min(start.y, end.y),
        Math.abs(end.x - start.x),
        Math.abs(end.y - start.y)
      );
    } else if (stroke.tool === 'circle') {
      const rx = Math.abs(end.x - start.x) / 2;
      const ry = Math.abs(end.y - start.y) / 2;
      const cx = (start.x + end.x) / 2;
      const cy = (start.y + end.y) / 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.max(1, rx), Math.max(1, ry), 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (stroke.tool === 'arrow') {
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
      const angle = Math.atan2(end.y - start.y, end.x - start.x);
      const headLen = Math.max(12, stroke.width * 3.2);
      ctx.beginPath();
      ctx.moveTo(end.x, end.y);
      ctx.lineTo(end.x - headLen * Math.cos(angle - Math.PI / 6), end.y - headLen * Math.sin(angle - Math.PI / 6));
      ctx.moveTo(end.x, end.y);
      ctx.lineTo(end.x - headLen * Math.cos(angle + Math.PI / 6), end.y - headLen * Math.sin(angle + Math.PI / 6));
      ctx.stroke();
    }
  }

  if (isSelected) {
    const b = getStrokeBounds(stroke);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = '#3498db';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(b.minX - 6, b.minY - 6, Math.max(12, b.maxX - b.minX + 12), Math.max(12, b.maxY - b.minY + 12));
  }

  ctx.restore();
}

export function renderStrokesToCanvas(
  ctx: CanvasRenderingContext2D,
  strokes: InkStroke[],
  selectedIds: Set<string> = new Set(),
  lightExport = false
) {
  for (const s of strokes) {
    renderStroke(ctx, s, selectedIds.has(s.id), lightExport);
  }
}

function wrapCanvasLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const out: string[] = [];
  const limit = Math.max(40, maxWidth);
  for (const para of text.split('\n')) {
    if (!para) {
      out.push('');
      continue;
    }
    let current = '';
    for (const ch of Array.from(para)) {
      const candidate = current + ch;
      if (current && ctx.measureText(candidate).width > limit) {
        const lastSpace = current.lastIndexOf(' ');
        if (lastSpace > 0 && ch !== ' ') {
          out.push(current.slice(0, lastSpace));
          current = current.slice(lastSpace + 1) + ch;
        } else {
          out.push(current);
          current = ch === ' ' ? '' : ch;
        }
      } else {
        current = candidate;
      }
    }
    if (current || out.length === 0) out.push(current);
  }
  return out;
}

export function renderTextBoxesToCanvas(
  ctx: CanvasRenderingContext2D,
  textBoxes: TextBoxItem[],
  lightExport = false
) {
  for (const tb of textBoxes) {
    if (!tb.text) continue;
    ctx.save();
    ctx.fillStyle = resolveInkColor(tb.color || '#141414', lightExport);
    ctx.font = `${tb.fontSize || 24}px "Noto Serif", "Hiragino Sans", sans-serif`;
    ctx.textBaseline = 'top';
    const lines = wrapCanvasLines(ctx, tb.text, tb.width || 400);
    const lineHeight = (tb.fontSize || 24) * 1.35;
    lines.forEach((line, idx) => {
      ctx.fillText(line, tb.x, tb.y + idx * lineHeight);
    });
    ctx.restore();
  }
}

const STICKY_EXPORT_COLORS: Record<StickyNoteColor, { bg: string; border: string; text: string }> = {
  amber: { bg: '#fff3cd', border: '#e67e22', text: '#141414' },
  vermilion: { bg: '#fde2dc', border: '#d64527', text: '#141414' },
  aqua: { bg: '#d9effc', border: '#3498db', text: '#141414' },
  jade: { bg: '#d7f4e3', border: '#27ae60', text: '#141414' },
  ink: { bg: '#f4efe6', border: '#2e2c29', text: '#141414' }
};

export function renderStickyNotesToCanvas(
  ctx: CanvasRenderingContext2D,
  stickyNotes: StickyNoteItem[]
) {
  for (const sn of stickyNotes) {
    if (sn.collapsed && !sn.text) continue;
    const palette = STICKY_EXPORT_COLORS[sn.color] || STICKY_EXPORT_COLORS.amber;
    const w = sn.width || 240;
    const h = sn.collapsed ? 36 : (sn.height || 170);
    ctx.save();
    ctx.fillStyle = palette.bg;
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 2;
    ctx.fillRect(sn.x, sn.y, w, h);
    ctx.strokeRect(sn.x, sn.y, w, h);
    ctx.fillStyle = palette.border;
    ctx.fillRect(sn.x, sn.y, w, 12);
    if (!sn.collapsed && sn.text) {
      ctx.fillStyle = palette.text;
      ctx.font = '20px "Noto Serif", "Hiragino Sans", sans-serif';
      ctx.textBaseline = 'top';
      const lines = wrapCanvasLines(ctx, sn.text, w - 24);
      lines.forEach((line, idx) => {
        ctx.fillText(line, sn.x + 12, sn.y + 20 + idx * 26);
      });
    }
    ctx.restore();
  }
}

export function getStrokeBounds(stroke: InkStroke) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of stroke.points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

export function pointInPolygon(pt: InkPoint, poly: InkPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect = (yi > pt.y) !== (yj > pt.y) && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distToSegment(p: InkPoint, a: InkPoint, b: InkPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function hitTestStroke(pt: InkPoint, stroke: InkStroke, radius = 14): boolean {
  if (!stroke.points || stroke.points.length === 0 || stroke.tool === 'eraser') return false;
  const tol = Math.max(radius, stroke.width * 1.2);
  if (stroke.tool === 'rect' || stroke.tool === 'circle') {
    const b = getStrokeBounds(stroke);
    return (
      pt.x >= b.minX - tol &&
      pt.x <= b.maxX + tol &&
      pt.y >= b.minY - tol &&
      pt.y <= b.maxY + tol
    );
  }
  if (stroke.points.length === 1) {
    return Math.hypot(pt.x - stroke.points[0].x, pt.y - stroke.points[0].y) <= tol;
  }
  for (let i = 0; i < stroke.points.length - 1; i++) {
    if (distToSegment(pt, stroke.points[i], stroke.points[i + 1]) <= tol) {
      return true;
    }
  }
  return false;
}
