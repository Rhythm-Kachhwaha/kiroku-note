import { useEffect, useRef, useState } from 'preact/hooks';
import {
  PAGE_HEIGHT,
  PAGE_WIDTH,
  getStrokeBounds,
  hitTestStroke,
  pointInPolygon,
  renderPaperTemplate,
  renderStroke,
  renderStrokesToCanvas
} from '../ink';
import type { InkPoint, InkStroke, NotePage, StickyNoteColor, StickyNoteItem, TextBoxItem, ToolType } from '../types';
import { PINCH_CANCEL_STROKE_MS, shouldRejectDrawPointer } from '../palm_rejection';
import { TrashLidIcon } from './AnimatedIcons';

const STICKY_COLORS: StickyNoteColor[] = ['amber', 'vermilion', 'aqua', 'jade', 'ink'];

interface PageCanvasProps {
  pageNum: number;
  totalPages: number;
  pageData: NotePage;
  hasPdf: boolean;
  pdfDoc: any;
  tool: ToolType;
  color: string;
  lineWidth: number;
  zoom: number;
  scaleFactor?: number;
  readOnly?: boolean;
  pencilOnly?: boolean;
  lastPenTimeRef?: { current: number };
  activePenCountRef?: { current: number };
  onPenStateChange?: (isDown: boolean) => void;
  onAutoPencilOnly?: (pointerType?: string) => void;
  eraserMode?: 'stroke' | 'pixel';
  darkPdf?: boolean;
  selectedIds: Set<string>;
  onSelectIds: (ids: Set<string>) => void;
  onActivatePage: (pageNum: number) => void;
  onCommitPage: (page: NotePage) => Promise<void>;
  onDraftPage: (page: NotePage) => void;
  onBoxOcr: (dataUrl: string) => void;
  onDimsKnown: (pageNum: number, dims: { width: number; height: number }) => void;
  onDeletePage: (pageNum: number) => void;
  registerSheetRef: (pageNum: number, el: HTMLDivElement | null) => void;
}

export function PageCanvas({
  pageNum,
  totalPages,
  pageData,
  hasPdf,
  pdfDoc,
  tool,
  color,
  lineWidth,
  zoom,
  scaleFactor = 0.65,
  readOnly = false,
  pencilOnly = false,
  lastPenTimeRef,
  activePenCountRef,
  onPenStateChange,
  onAutoPencilOnly,
  eraserMode = 'stroke',
  darkPdf = false,
  selectedIds,
  onSelectIds,
  onActivatePage,
  onCommitPage,
  onDraftPage,
  onBoxOcr,
  onDimsKnown,
  onDeletePage,
  registerSheetRef
}: PageCanvasProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [canvasDims, setCanvasDims] = useState<{ width: number; height: number }>({
    width: PAGE_WIDTH,
    height: PAGE_HEIGHT
  });
  const [isNearViewport, setIsNearViewport] = useState(!hasPdf || pageNum <= 3);

  const sheetRef = useRef<HTMLDivElement | null>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const inkCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeStrokeRef = useRef<InkStroke | null>(null);
  const lassoPointsRef = useRef<InkPoint[]>([]);
  const lassoMoveStartRef = useRef<InkPoint | null>(null);
  const lassoMovedRef = useRef<boolean>(false);
  const latestPageRef = useRef<NotePage>(pageData);
  latestPageRef.current = pageData;
  const ocrRectRef = useRef<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const stickyDragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => {
    stickyDragCleanupRef.current?.();
    stickyDragCleanupRef.current = null;
  }, []);
  const strokeErasedRef = useRef<NotePage | null>(null);
  const isPointerDownRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);
  const activePointerTypeRef = useRef<string>('');
  const activePointerStartTimeRef = useRef<number>(0);

  const isPointNearSelectedStroke = (pt: InkPoint): boolean => {
    if (selectedIds.size === 0) return false;
    const pad = 18;
    for (const s of pageData.strokes || []) {
      if (!selectedIds.has(s.id) || !s.points?.length) continue;
      const b = getStrokeBounds(s);
      if (pt.x >= b.minX - pad && pt.x <= b.maxX + pad && pt.y >= b.minY - pad && pt.y <= b.maxY + pad) {
        return true;
      }
    }
    return false;
  };

  const resetActiveInput = () => {
    if (activePointerTypeRef.current === 'pen') {
      onPenStateChange?.(false);
    }
    isPointerDownRef.current = false;
    activePointerIdRef.current = null;
    activePointerTypeRef.current = '';
    activeStrokeRef.current = null;
    lassoMoveStartRef.current = null;
    lassoMovedRef.current = false;
    lassoPointsRef.current = [];
    ocrRectRef.current = null;
    strokeErasedRef.current = null;
  };

  useEffect(() => {
    registerSheetRef(pageNum, sheetRef.current);
    return () => registerSheetRef(pageNum, null);
  }, [pageNum]);

  useEffect(() => {
    if (!hasPdf || isNearViewport || !sheetRef.current) return;
    if (typeof IntersectionObserver === 'undefined') {
      setIsNearViewport(true);
      return;
    }
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setIsNearViewport(true);
          obs.disconnect();
        }
      },
      { rootMargin: '700px 0px' }
    );
    obs.observe(sheetRef.current);
    return () => obs.disconnect();
  }, [hasPdf, isNearViewport]);

  useEffect(() => {
    let cancelled = false;
    const bg = bgCanvasRef.current;
    if (!bg) return;

    (async () => {
      if (hasPdf && pdfDoc) {
        if (!isNearViewport) return;
        try {
          const page = await pdfDoc.getPage(pageNum);
          if (cancelled) return;
          const vp = page.getViewport({ scale: 1.5 });
          const w = Math.round(vp.width);
          const h = Math.round(vp.height);
          bg.width = w;
          bg.height = h;
          setCanvasDims({ width: w, height: h });
          onDimsKnown(pageNum, { width: w, height: h });
          const ctx = bg.getContext('2d');
          if (ctx) {
            ctx.clearRect(0, 0, w, h);
            await page.render({ canvasContext: ctx, viewport: vp }).promise;
          }
          return;
        } catch (_) {}
      }

      bg.width = PAGE_WIDTH;
      bg.height = PAGE_HEIGHT;
      setCanvasDims({ width: PAGE_WIDTH, height: PAGE_HEIGHT });
      onDimsKnown(pageNum, { width: PAGE_WIDTH, height: PAGE_HEIGHT });
      const ctx = bg.getContext('2d');
      if (ctx) {
        renderPaperTemplate(ctx, pageData.template, PAGE_WIDTH, PAGE_HEIGHT, false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [hasPdf, pdfDoc, pageNum, pageData.template, isNearViewport]);

  const redrawInk = (pageObj: NotePage = pageData, active: InkStroke | null = activeStrokeRef.current) => {
    const ink = inkCanvasRef.current;
    if (!ink) return;
    if (ink.width !== canvasDims.width || ink.height !== canvasDims.height) {
      ink.width = canvasDims.width;
      ink.height = canvasDims.height;
    }
    const ctx = ink.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, ink.width, ink.height);
    renderStrokesToCanvas(ctx, pageObj.strokes || [], selectedIds);
    if (active) renderStroke(ctx, active, false);

    if (lassoPointsRef.current.length > 1) {
      ctx.save();
      ctx.strokeStyle = '#3498db';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(lassoPointsRef.current[0].x, lassoPointsRef.current[0].y);
      for (let i = 1; i < lassoPointsRef.current.length; i++) {
        ctx.lineTo(lassoPointsRef.current[i].x, lassoPointsRef.current[i].y);
      }
      ctx.stroke();
      ctx.restore();
    }

    if (ocrRectRef.current) {
      const r = ocrRectRef.current;
      ctx.save();
      ctx.strokeStyle = '#d64527';
      ctx.fillStyle = 'rgba(214, 69, 39, 0.14)';
      ctx.lineWidth = 2;
      const x = Math.min(r.x1, r.x2);
      const y = Math.min(r.y1, r.y2);
      const w = Math.abs(r.x2 - r.x1);
      const h = Math.abs(r.y2 - r.y1);
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
      ctx.restore();
    }
  };

  useEffect(() => {
    redrawInk(pageData);
  }, [pageData, selectedIds, canvasDims]);

  const getCanvasPoint = (e: PointerEvent): InkPoint => {
    const canvas = inkCanvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / (rect.width || 1);
    const scaleY = canvas.height / (rect.height || 1);
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
      pressure: e.pressure && e.pressure > 0 ? e.pressure : 0.5
    };
  };

  const handlePointerDown = (e: PointerEvent) => {
    if (readOnly) return;
    if (e.pointerType === 'mouse' && (e.button ?? 0) !== 0) return;
    const isPlacementTool = tool === 'sticky' || tool === 'text';
    if (e.pointerType === 'pen') {
      if (e.cancelable) e.preventDefault();
      onAutoPencilOnly?.(e.pointerType);
      if (activePointerIdRef.current !== null && activePointerTypeRef.current !== 'pen') {
        resetActiveInput();
        redrawInk(pageData);
      }
    }
    if (
      !isPlacementTool &&
      shouldRejectDrawPointer(e, {
        pencilOnly,
        lastPenTime: lastPenTimeRef?.current || 0,
        activePenCount: activePenCountRef?.current || 0
      })
    ) {
      return;
    }
    if (activePointerIdRef.current !== null) {
      if (
        activePointerTypeRef.current === 'touch' &&
        e.pointerType === 'touch' &&
        Date.now() - activePointerStartTimeRef.current < PINCH_CANCEL_STROKE_MS
      ) {
        resetActiveInput();
        redrawInk(pageData);
      }
      return;
    }
    onActivatePage(pageNum);
    if (tool === 'pan') return;
    const pt = getCanvasPoint(e);

    if (tool === 'sticky') {
      const sn: StickyNoteItem = {
        id: `sn_${Date.now()}`,
        x: Math.max(16, Math.min(canvasDims.width - 280, Math.round(pt.x))),
        y: Math.max(16, Math.min(canvasDims.height - 200, Math.round(pt.y))),
        width: 260,
        height: 180,
        text: '',
        color: 'amber'
      };
      onCommitPage({
        ...pageData,
        stickyNotes: [...(pageData.stickyNotes || []), sn]
      });
      return;
    }

    if (tool === 'text') {
      const tb: TextBoxItem = {
        id: `tb_${Date.now()}`,
        x: Math.round(pt.x),
        y: Math.round(pt.y),
        width: 340,
        text: '',
        color: hasPdf ? '#141414' : color,
        fontSize: 26
      };
      onCommitPage({
        ...pageData,
        textBoxes: [...(pageData.textBoxes || []), tb]
      });
      return;
    }

    isPointerDownRef.current = true;
    activePointerIdRef.current = e.pointerId;
    activePointerTypeRef.current = e.pointerType;
    activePointerStartTimeRef.current = Date.now();
    if (e.pointerType === 'pen') {
      onPenStateChange?.(true);
    }
    (e.currentTarget as HTMLElement)?.setPointerCapture?.(e.pointerId);

    if (tool === 'lasso') {
      if (selectedIds.size > 0 && isPointNearSelectedStroke(pt)) {
        lassoMoveStartRef.current = pt;
        lassoMovedRef.current = false;
      } else {
        if (selectedIds.size > 0) {
          onSelectIds(new Set());
        }
        lassoPointsRef.current = [pt];
      }
      return;
    }

    if (tool === 'ocr') {
      ocrRectRef.current = { x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
      return;
    }

    if (tool === 'eraser' && eraserMode === 'stroke') {
      const tol = Math.max(12, lineWidth * 2);
      const remaining = (pageData.strokes || []).filter((s) => !hitTestStroke(pt, s, tol));
      if (remaining.length !== (pageData.strokes || []).length) {
        const nextPage = { ...pageData, strokes: remaining };
        strokeErasedRef.current = nextPage;
        onDraftPage(nextPage);
        redrawInk(nextPage);
      }
      return;
    }

    activeStrokeRef.current = {
      id: `st_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      tool,
      color,
      width: lineWidth,
      points: [pt]
    };
    redrawInk(pageData, activeStrokeRef.current);
  };

  const handlePointerMove = (e: PointerEvent) => {
    if (!isPointerDownRef.current || activePointerIdRef.current !== e.pointerId) return;
    if (e.pointerType === 'pen' && lastPenTimeRef) {
      lastPenTimeRef.current = Date.now();
    }
    const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
    const events = coalesced.length > 0 ? coalesced : [e];

    if (tool === 'lasso') {
      const pt = getCanvasPoint(events[events.length - 1]);
      if (lassoMoveStartRef.current && selectedIds.size > 0) {
        const dx = pt.x - lassoMoveStartRef.current.x;
        const dy = pt.y - lassoMoveStartRef.current.y;
        lassoMoveStartRef.current = pt;
        if (dx !== 0 || dy !== 0) {
          lassoMovedRef.current = true;
        }
        const movedStrokes = (pageData.strokes || []).map((s) => {
          if (!selectedIds.has(s.id)) return s;
          return {
            ...s,
            points: s.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy }))
          };
        });
        const nextPage = { ...pageData, strokes: movedStrokes };
        onDraftPage(nextPage);
        redrawInk(nextPage);
      } else {
        lassoPointsRef.current.push(pt);
        redrawInk(pageData);
      }
      return;
    }

    if (tool === 'ocr' && ocrRectRef.current) {
      const pt = getCanvasPoint(events[events.length - 1]);
      ocrRectRef.current.x2 = pt.x;
      ocrRectRef.current.y2 = pt.y;
      redrawInk(pageData);
      return;
    }

    if (tool === 'eraser' && eraserMode === 'stroke') {
      const tol = Math.max(12, lineWidth * 2);
      const basePage = strokeErasedRef.current || pageData;
      let currentStrokes = basePage.strokes || [];
      let changed = false;
      for (const ev of events) {
        const pt = getCanvasPoint(ev);
        const filtered = currentStrokes.filter((s) => !hitTestStroke(pt, s, tol));
        if (filtered.length !== currentStrokes.length) {
          currentStrokes = filtered;
          changed = true;
        }
      }
      if (changed) {
        const nextPage = { ...basePage, strokes: currentStrokes };
        strokeErasedRef.current = nextPage;
        onDraftPage(nextPage);
        redrawInk(nextPage);
      }
      return;
    }

    if (!activeStrokeRef.current) return;
    for (const ev of events) {
      activeStrokeRef.current.points.push(getCanvasPoint(ev));
    }
    redrawInk(pageData, activeStrokeRef.current);
  };

  const handlePointerUp = async (e: PointerEvent) => {
    if (!isPointerDownRef.current || activePointerIdRef.current !== e.pointerId) return;
    isPointerDownRef.current = false;
    activePointerIdRef.current = null;
    if (activePointerTypeRef.current === 'pen') {
      onPenStateChange?.(false);
    }
    activePointerTypeRef.current = '';

    if (tool === 'lasso') {
      if (lassoMoveStartRef.current) {
        const moved = lassoMovedRef.current;
        lassoMoveStartRef.current = null;
        lassoMovedRef.current = false;
        if (moved) {
          await onCommitPage(latestPageRef.current);
        }
      } else if (lassoPointsRef.current.length > 2) {
        const poly = lassoPointsRef.current;
        const hits = new Set<string>();
        for (const s of pageData.strokes || []) {
          if (s.points.some((p) => pointInPolygon(p, poly))) {
            hits.add(s.id);
          }
        }
        onSelectIds(hits);
        lassoPointsRef.current = [];
        redrawInk(pageData);
      } else {
        onSelectIds(new Set());
        lassoPointsRef.current = [];
        redrawInk(pageData);
      }
      return;
    }

    if (tool === 'ocr' && ocrRectRef.current) {
      const r = ocrRectRef.current;
      ocrRectRef.current = null;
      redrawInk(pageData);
      const x = Math.max(0, Math.round(Math.min(r.x1, r.x2)));
      const y = Math.max(0, Math.round(Math.min(r.y1, r.y2)));
      const bgW = bgCanvasRef.current?.width ?? 0;
      const bgH = bgCanvasRef.current?.height ?? 0;
      const w = Math.min(Math.round(Math.abs(r.x2 - r.x1)), Math.max(0, bgW - x));
      const h = Math.min(Math.round(Math.abs(r.y2 - r.y1)), Math.max(0, bgH - y));
      if (w >= 12 && h >= 12 && bgCanvasRef.current && inkCanvasRef.current) {
        const crop = document.createElement('canvas');
        crop.width = w;
        crop.height = h;
        const ctx = crop.getContext('2d');
        if (ctx) {
          ctx.drawImage(bgCanvasRef.current, x, y, w, h, 0, 0, w, h);
          ctx.drawImage(inkCanvasRef.current, x, y, w, h, 0, 0, w, h);
          const dataUrl = crop.toDataURL('image/png');
          crop.width = 0;
          crop.height = 0;
          onBoxOcr(dataUrl);
        }
      }
      return;
    }

    if (tool === 'eraser' && eraserMode === 'stroke') {
      if (strokeErasedRef.current) {
        const toSave = strokeErasedRef.current;
        strokeErasedRef.current = null;
        await onCommitPage(toSave);
      }
      return;
    }

    if (activeStrokeRef.current) {
      const finished = activeStrokeRef.current;
      activeStrokeRef.current = null;
      await onCommitPage({
        ...pageData,
        strokes: [...(pageData.strokes || []), finished]
      });
    }
  };

  const handlePointerCancel = async (e: PointerEvent) => {
    if (!isPointerDownRef.current || activePointerIdRef.current !== e.pointerId) return;
    if (activePointerTypeRef.current === 'pen' && activeStrokeRef.current && activeStrokeRef.current.points.length >= 1) {
      await handlePointerUp(e);
      return;
    }
    resetActiveInput();
    redrawInk(pageData);
  };

  const startStickyDrag = (e: PointerEvent, sn: StickyNoteItem) => {
    if (readOnly) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();
    const frame = (e.currentTarget as HTMLElement).closest('.notes-page-frame') as HTMLElement | null;
    if (!frame) return;
    const rect = frame.getBoundingClientRect();
    const scaleX = canvasDims.width / (rect.width || 1);
    const scaleY = canvasDims.height / (rect.height || 1);
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = sn.x;
    const origY = sn.y;
    let latestPage = pageData;

    const onMove = (mv: PointerEvent) => {
      const nx = Math.max(8, Math.min(canvasDims.width - sn.width - 8, Math.round(origX + (mv.clientX - startX) * scaleX)));
      const ny = Math.max(8, Math.min(canvasDims.height - 48, Math.round(origY + (mv.clientY - startY) * scaleY)));
      const nextNotes = (latestPage.stickyNotes || []).map((item) =>
        item.id === sn.id ? { ...item, x: nx, y: ny } : item
      );
      latestPage = { ...latestPage, stickyNotes: nextNotes };
      onDraftPage(latestPage);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      stickyDragCleanupRef.current = null;
      onCommitPage(latestPage);
    };

    stickyDragCleanupRef.current?.();
    stickyDragCleanupRef.current = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <div ref={sheetRef} class="notes-page-sheet" data-page-num={pageNum}>
      <div
        class={`notes-page-frame tool-${readOnly ? 'pan' : tool} ${pencilOnly ? 'is-pencil-only' : ''}`}
        style={{
          width: `${Math.round(canvasDims.width * scaleFactor * zoom)}px`,
          aspectRatio: `${canvasDims.width} / ${canvasDims.height}`
        }}
      >
        <canvas ref={bgCanvasRef} class={`notes-bg-canvas ${hasPdf && darkPdf ? 'is-pdf-inverted' : ''}`} />
        <canvas
          ref={inkCanvasRef}
          class={`notes-ink-canvas ${pencilOnly ? 'is-pencil-only' : ''}`}
          style={{ pointerEvents: readOnly ? 'none' : 'auto' }}
          onPointerDown={handlePointerDown as any}
          onPointerMove={handlePointerMove as any}
          onPointerUp={handlePointerUp as any}
          onPointerCancel={handlePointerCancel as any}
        />
        <div class="notes-text-layer">
          {(pageData.textBoxes || []).map((tb) => (
            <div
              key={tb.id}
              class="notes-textbox-wrap"
              style={{
                left: `${(tb.x / canvasDims.width) * 100}%`,
                top: `${(tb.y / canvasDims.height) * 100}%`,
                width: `${(tb.width / canvasDims.width) * 100}%`
              }}
            >
              <textarea
                class="notes-textbox-input"
                style={{ color: tb.color }}
                placeholder="Type note..."
                readOnly={readOnly}
                value={tb.text}
                onFocus={() => onActivatePage(pageNum)}
                onInput={(e) => {
                  if (readOnly) return;
                  const val = (e.target as HTMLTextAreaElement).value;
                  const nextBoxes = (pageData.textBoxes || []).map((item) =>
                    item.id === tb.id ? { ...item, text: val } : item
                  );
                  const nextPage = { ...pageData, textBoxes: nextBoxes };
                  latestPageRef.current = nextPage;
                  onDraftPage(nextPage);
                }}
                onBlur={() => !readOnly && onCommitPage(latestPageRef.current)}
              />
              {!readOnly && (
                <button
                  type="button"
                  class="notes-textbox-del"
                  title="Remove text box"
                  aria-label="Remove text box"
                  onClick={() => {
                    const nextBoxes = (pageData.textBoxes || []).filter((item) => item.id !== tb.id);
                    onCommitPage({ ...pageData, textBoxes: nextBoxes });
                  }}
                >
                  <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              )}
            </div>
          ))}

          {(pageData.stickyNotes || []).map((sn) => (
            <div
              key={sn.id}
              class={`notes-sticky-card sticky-${sn.color} ${sn.collapsed ? 'is-collapsed' : ''}`}
              style={{
                left: `${(sn.x / canvasDims.width) * 100}%`,
                top: `${(sn.y / canvasDims.height) * 100}%`,
                width: `${(sn.width / canvasDims.width) * 100}%`
              }}
            >
              <div
                class="notes-sticky-head"
                onPointerDown={(e) => startStickyDrag(e as any, sn)}
              >
                {!readOnly && (
                  <div class="notes-sticky-colors" onPointerDown={(e) => e.stopPropagation()}>
                    {STICKY_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        class={`notes-sticky-dot sticky-dot-${c} ${sn.color === c ? 'is-active' : ''}`}
                        aria-label={`Sticky color ${c}`}
                        onClick={() => {
                          const next = (pageData.stickyNotes || []).map((item) =>
                            item.id === sn.id ? { ...item, color: c } : item
                          );
                          onCommitPage({ ...pageData, stickyNotes: next });
                        }}
                      />
                    ))}
                  </div>
                )}
                <div class="notes-sticky-actions" onPointerDown={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    class="notes-sticky-btn"
                    title={sn.collapsed ? 'Expand sticky note' : 'Collapse sticky note'}
                    onClick={() => {
                      const next = (pageData.stickyNotes || []).map((item) =>
                        item.id === sn.id ? { ...item, collapsed: !item.collapsed } : item
                      );
                      onCommitPage({ ...pageData, stickyNotes: next });
                    }}
                  >
                    {sn.collapsed ? '+' : '-'}
                  </button>
                  {!readOnly && (
                    <button
                      type="button"
                      class="notes-sticky-btn"
                      title="Delete sticky note"
                      aria-label="Delete sticky note"
                      onClick={() => {
                        const next = (pageData.stickyNotes || []).filter((item) => item.id !== sn.id);
                        onCommitPage({ ...pageData, stickyNotes: next });
                      }}
                    >
                      x
                    </button>
                  )}
                </div>
              </div>
              {!sn.collapsed && (
                <textarea
                  class="notes-sticky-body"
                  placeholder="Sticky note..."
                  readOnly={readOnly}
                  value={sn.text}
                  onFocus={() => onActivatePage(pageNum)}
                  onInput={(e) => {
                    if (readOnly) return;
                    const val = (e.target as HTMLTextAreaElement).value;
                    const next = (pageData.stickyNotes || []).map((item) =>
                      item.id === sn.id ? { ...item, text: val } : item
                    );
                    const nextPage = { ...pageData, stickyNotes: next };
                    latestPageRef.current = nextPage;
                    onDraftPage(nextPage);
                  }}
                  onBlur={() => !readOnly && onCommitPage(latestPageRef.current)}
                />
              )}
            </div>
          ))}
        </div>
      </div>
      <div class="notes-page-footer">
        <span>Page {pageNum} of {totalPages}</span>
        <button
          type="button"
          class={`notes-page-bookmark-btn ${pageData.bookmarked ? 'is-bookmarked' : ''}`}
          title={pageData.bookmarked ? 'Remove bookmark' : 'Bookmark page'}
          aria-label={pageData.bookmarked ? `Remove bookmark on page ${pageNum}` : `Bookmark page ${pageNum}`}
          onClick={() => onCommitPage({ ...pageData, bookmarked: !pageData.bookmarked })}
        >
          <svg viewBox="0 0 24 24" width="12" height="12" fill={pageData.bookmarked ? 'currentColor' : 'none'} stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
          </svg>
        </button>
        {!readOnly && (pageData.strokes?.length || 0) > 0 && (
          confirmClear ? (
            <span class="notes-page-del-confirm">
              <button
                type="button"
                class="notes-page-del-yes"
                onClick={() => {
                  setConfirmClear(false);
                  onCommitPage({ ...pageData, strokes: [] });
                }}
              >
                Clear ink
              </button>
              <button
                type="button"
                class="notes-page-del-cancel"
                onClick={() => setConfirmClear(false)}
              >
                Cancel
              </button>
            </span>
          ) : (
            <button
              type="button"
              class="notes-page-clear-btn"
              title={`Clear ink on page ${pageNum}`}
              onClick={() => {
                setConfirmDelete(false);
                setConfirmClear(true);
              }}
            >
              Clear
            </button>
          )
        )}
        {!readOnly && !hasPdf && totalPages > 1 && (
          confirmDelete ? (
            <span class="notes-page-del-confirm">
              <button
                type="button"
                class="notes-page-del-yes"
                onClick={() => {
                  setConfirmDelete(false);
                  onDeletePage(pageNum);
                }}
              >
                Delete page
              </button>
              <button
                type="button"
                class="notes-page-del-cancel"
                onClick={() => setConfirmDelete(false)}
              >
                Cancel
              </button>
            </span>
          ) : (
            <button
              type="button"
              class="notes-page-del-btn"
              title={`Delete page ${pageNum}`}
              aria-label={`Delete page ${pageNum}`}
              onClick={() => setConfirmDelete(true)}
            >
              <TrashLidIcon size={12} />
            </button>
          )
        )}
      </div>
    </div>
  );
}
