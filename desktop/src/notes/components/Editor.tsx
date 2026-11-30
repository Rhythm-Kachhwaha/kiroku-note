import { useEffect, useRef, useState } from 'preact/hooks';
import {
  PAGE_HEIGHT,
  PAGE_WIDTH,
  pointInPolygon,
  renderPaperTemplate,
  renderStroke,
  renderStrokesToCanvas
} from '../ink';
import { exportNotebookToPdfBytes, triggerPdfDownload } from '../pdf_export';
import { persistNotebook, persistPage } from '../sync';
import type { InkPoint, InkStroke, NotePage, Notebook, PaperTemplate, TextBoxItem, ToolType } from '../types';
import { LookupDrawer } from './LookupDrawer';

interface EditorProps {
  notebook: Notebook;
  initialPages: NotePage[];
  pdfBuffer: ArrayBuffer | null;
  apiClient: any;
  onNotebookUpdated: (nb: Notebook) => void;
  onBack: () => void;
}

const COLORS = [
  { id: 'var(--vermilion)', label: 'Vermilion' },
  { id: 'var(--industrial-aqua)', label: 'Aqua' },
  { id: 'var(--heat-marker)', label: 'Amber' },
  { id: 'var(--jade)', label: 'Jade' },
  { id: 'var(--warm-paper)', label: 'Paper' },
  { id: 'var(--ink-black)', label: 'Ink' }
];

const WIDTHS = [2, 4, 8, 14];

const TOOLS: Array<{ id: ToolType; label: string }> = [
  { id: 'pen', label: 'Pen' },
  { id: 'highlighter', label: 'Highlight' },
  { id: 'eraser', label: 'Eraser' },
  { id: 'text', label: 'Text' },
  { id: 'line', label: 'Line' },
  { id: 'rect', label: 'Rect' },
  { id: 'circle', label: 'Circle' },
  { id: 'arrow', label: 'Arrow' },
  { id: 'lasso', label: 'Lasso' },
  { id: 'ocr', label: 'Box OCR' },
  { id: 'pan', label: 'Pan' }
];

export function Editor({
  notebook,
  initialPages,
  pdfBuffer,
  apiClient,
  onNotebookUpdated,
  onBack
}: EditorProps) {
  const [pagesMap, setPagesMap] = useState<Map<number, NotePage>>(() => {
    const m = new Map<number, NotePage>();
    for (const p of initialPages) m.set(p.pageNum, p);
    return m;
  });
  const [currentPageNum, setCurrentPageNum] = useState(1);
  const [tool, setTool] = useState<ToolType>('pen');
  const [color, setColor] = useState<string>(notebook.hasPdf ? 'var(--vermilion)' : 'var(--warm-paper)');
  const [lineWidth, setLineWidth] = useState<number>(4);
  const [zoom, setZoom] = useState<number>(1);
  const [redoMap, setRedoMap] = useState<Map<number, InkStroke[]>>(new Map());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrText, setOcrText] = useState('');
  const [ocrTokens, setOcrTokens] = useState<any[]>([]);
  const [exporting, setExporting] = useState(false);
  const [canvasDims, setCanvasDims] = useState<{ width: number; height: number }>({
    width: PAGE_WIDTH,
    height: PAGE_HEIGHT
  });

  const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const inkCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdfDocRef = useRef<any>(null);
  const pageDimsRef = useRef<Map<number, { width: number; height: number }>>(new Map());
  const activeStrokeRef = useRef<InkStroke | null>(null);
  const lassoPointsRef = useRef<InkPoint[]>([]);
  const lassoMoveStartRef = useRef<InkPoint | null>(null);
  const ocrRectRef = useRef<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const isPointerDownRef = useRef(false);

  const currentPage: NotePage = pagesMap.get(currentPageNum) || {
    notebookId: notebook.id,
    pageNum: currentPageNum,
    template: notebook.template,
    strokes: [],
    textBoxes: [],
    updatedAt: Date.now()
  };

  useEffect(() => {
    const m = new Map<number, NotePage>();
    for (const p of initialPages) m.set(p.pageNum, p);
    setPagesMap(m);
  }, [initialPages]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!notebook.hasPdf || !pdfBuffer) {
        pdfDocRef.current = null;
        return;
      }
      const pdfjs = (window as any).pdfjsLib;
      if (!pdfjs) return;
      try {
        const doc = await pdfjs.getDocument({ data: pdfBuffer.slice(0) }).promise;
        if (cancelled) {
          await doc.destroy();
          return;
        }
        pdfDocRef.current = doc;
        renderBackground(currentPageNum, currentPage.template);
      } catch (_) {}
    })();
    return () => {
      cancelled = true;
      if (pdfDocRef.current) {
        pdfDocRef.current.destroy?.().catch(() => {});
        pdfDocRef.current = null;
      }
    };
  }, [notebook.id, pdfBuffer]);

  const renderBackground = async (pageNum: number, template: PaperTemplate) => {
    const bg = bgCanvasRef.current;
    if (!bg) return;

    if (notebook.hasPdf && pdfDocRef.current) {
      try {
        const page = await pdfDocRef.current.getPage(pageNum);
        const vp = page.getViewport({ scale: 2.0 });
        bg.width = Math.round(vp.width);
        bg.height = Math.round(vp.height);
        pageDimsRef.current.set(pageNum, { width: bg.width, height: bg.height });
        setCanvasDims({ width: bg.width, height: bg.height });
        const ctx = bg.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, bg.width, bg.height);
          await page.render({ canvasContext: ctx, viewport: vp }).promise;
        }
        return;
      } catch (_) {}
    }

    bg.width = PAGE_WIDTH;
    bg.height = PAGE_HEIGHT;
    pageDimsRef.current.set(pageNum, { width: PAGE_WIDTH, height: PAGE_HEIGHT });
    setCanvasDims({ width: PAGE_WIDTH, height: PAGE_HEIGHT });
    const ctx = bg.getContext('2d');
    if (ctx) {
      renderPaperTemplate(ctx, template, PAGE_WIDTH, PAGE_HEIGHT, false);
    }
  };

  const redrawInk = (pageObj: NotePage = currentPage, active: InkStroke | null = activeStrokeRef.current) => {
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
    renderBackground(currentPageNum, currentPage.template);
  }, [currentPageNum, currentPage.template, notebook.id]);

  useEffect(() => {
    redrawInk(currentPage);
  }, [currentPageNum, pagesMap, selectedIds, canvasDims]);

  const commitPageUpdate = async (nextPage: NotePage) => {
    const stamped = { ...nextPage, updatedAt: Date.now() };
    setPagesMap(prev => {
      const copy = new Map(prev);
      copy.set(stamped.pageNum, stamped);
      return copy;
    });
    await persistPage(apiClient, stamped);
  };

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
    if (tool === 'pan') return;
    const pt = getCanvasPoint(e);

    if (tool === 'text') {
      const tb: TextBoxItem = {
        id: `tb_${Date.now()}`,
        x: Math.round(pt.x),
        y: Math.round(pt.y),
        width: 340,
        text: '',
        color: notebook.hasPdf ? '#141414' : color,
        fontSize: 26
      };
      commitPageUpdate({
        ...currentPage,
        textBoxes: [...(currentPage.textBoxes || []), tb]
      });
      return;
    }

    isPointerDownRef.current = true;
    (e.currentTarget as HTMLElement)?.setPointerCapture?.(e.pointerId);

    if (tool === 'lasso') {
      if (selectedIds.size > 0) {
        lassoMoveStartRef.current = pt;
      } else {
        lassoPointsRef.current = [pt];
      }
      return;
    }

    if (tool === 'ocr') {
      ocrRectRef.current = { x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
      return;
    }

    activeStrokeRef.current = {
      id: `st_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      tool,
      color,
      width: lineWidth,
      points: [pt]
    };
    redrawInk(currentPage, activeStrokeRef.current);
  };

  const handlePointerMove = (e: PointerEvent) => {
    if (!isPointerDownRef.current) return;
    const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
    const events = coalesced.length > 0 ? coalesced : [e];

    if (tool === 'lasso') {
      const pt = getCanvasPoint(events[events.length - 1]);
      if (lassoMoveStartRef.current && selectedIds.size > 0) {
        const dx = pt.x - lassoMoveStartRef.current.x;
        const dy = pt.y - lassoMoveStartRef.current.y;
        lassoMoveStartRef.current = pt;
        const movedStrokes = (currentPage.strokes || []).map(s => {
          if (!selectedIds.has(s.id)) return s;
          return {
            ...s,
            points: s.points.map(p => ({ ...p, x: p.x + dx, y: p.y + dy }))
          };
        });
        const nextPage = { ...currentPage, strokes: movedStrokes };
        setPagesMap(prev => new Map(prev).set(currentPageNum, nextPage));
        redrawInk(nextPage);
      } else {
        lassoPointsRef.current.push(pt);
        redrawInk(currentPage);
      }
      return;
    }

    if (tool === 'ocr' && ocrRectRef.current) {
      const pt = getCanvasPoint(events[events.length - 1]);
      ocrRectRef.current.x2 = pt.x;
      ocrRectRef.current.y2 = pt.y;
      redrawInk(currentPage);
      return;
    }

    if (!activeStrokeRef.current) return;
    for (const ev of events) {
      activeStrokeRef.current.points.push(getCanvasPoint(ev));
    }
    redrawInk(currentPage, activeStrokeRef.current);
  };

  const handlePointerUp = async () => {
    if (!isPointerDownRef.current) return;
    isPointerDownRef.current = false;

    if (tool === 'lasso') {
      if (lassoMoveStartRef.current) {
        lassoMoveStartRef.current = null;
        await commitPageUpdate(currentPage);
      } else if (lassoPointsRef.current.length > 2) {
        const poly = lassoPointsRef.current;
        const hits = new Set<string>();
        for (const s of currentPage.strokes || []) {
          if (s.points.some(p => pointInPolygon(p, poly))) {
            hits.add(s.id);
          }
        }
        setSelectedIds(hits);
        lassoPointsRef.current = [];
        redrawInk(currentPage);
      } else {
        setSelectedIds(new Set());
        lassoPointsRef.current = [];
        redrawInk(currentPage);
      }
      return;
    }

    if (tool === 'ocr' && ocrRectRef.current) {
      const r = ocrRectRef.current;
      ocrRectRef.current = null;
      redrawInk(currentPage);
      await runBoxOcr(r);
      return;
    }

    if (activeStrokeRef.current) {
      const finished = activeStrokeRef.current;
      activeStrokeRef.current = null;
      setRedoMap(prev => {
        const copy = new Map(prev);
        copy.delete(currentPageNum);
        return copy;
      });
      await commitPageUpdate({
        ...currentPage,
        strokes: [...(currentPage.strokes || []), finished]
      });
    }
  };

  const runBoxOcr = async (rect: { x1: number; y1: number; x2: number; y2: number }) => {
    const x = Math.max(0, Math.round(Math.min(rect.x1, rect.x2)));
    const y = Math.max(0, Math.round(Math.min(rect.y1, rect.y2)));
    const w = Math.round(Math.abs(rect.x2 - rect.x1));
    const h = Math.round(Math.abs(rect.y2 - rect.y1));
    if (w < 12 || h < 12 || !bgCanvasRef.current || !inkCanvasRef.current) return;

    const crop = document.createElement('canvas');
    crop.width = w;
    crop.height = h;
    const ctx = crop.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(bgCanvasRef.current, x, y, w, h, 0, 0, w, h);
    ctx.drawImage(inkCanvasRef.current, x, y, w, h, 0, 0, w, h);
    const dataUrl = crop.toDataURL('image/png');
    crop.width = 0;
    crop.height = 0;

    setDrawerOpen(true);
    setOcrLoading(true);
    setOcrText('');
    setOcrTokens([]);

    try {
      const res = await apiClient?.post('/api/ocr', { image_base64: dataUrl });
      const text = String(res?.text || '').trim();
      setOcrText(text || 'No text detected in selected region.');
      if (text) {
        const tokRes = await apiClient?.post('/api/tokenize', { text }).catch(() => null);
        const tokens = Array.isArray(tokRes?.tokens) ? tokRes.tokens : [];
        setOcrTokens(tokens);
      }
    } catch (err: any) {
      setOcrText(err?.message || 'OCR request failed.');
    } finally {
      setOcrLoading(false);
    }
  };

  const handleUndo = async () => {
    const strokes = currentPage.strokes || [];
    if (strokes.length === 0) return;
    const popped = strokes[strokes.length - 1];
    setRedoMap(prev => {
      const copy = new Map(prev);
      copy.set(currentPageNum, [...(copy.get(currentPageNum) || []), popped]);
      return copy;
    });
    await commitPageUpdate({ ...currentPage, strokes: strokes.slice(0, -1) });
  };

  const handleRedo = async () => {
    const list = redoMap.get(currentPageNum) || [];
    if (list.length === 0) return;
    const restored = list[list.length - 1];
    setRedoMap(prev => {
      const copy = new Map(prev);
      copy.set(currentPageNum, list.slice(0, -1));
      return copy;
    });
    await commitPageUpdate({
      ...currentPage,
      strokes: [...(currentPage.strokes || []), restored]
    });
  };

  const handleAddPage = async () => {
    if (notebook.hasPdf) return;
    const nextCount = (notebook.pageCount || 1) + 1;
    const updatedNb: Notebook = { ...notebook, pageCount: nextCount, updatedAt: Date.now() };
    await persistNotebook(apiClient, updatedNb);
    onNotebookUpdated(updatedNb);
    setCurrentPageNum(nextCount);
  };

  const handleExportPdf = async () => {
    setExporting(true);
    try {
      const allPages = Array.from(pagesMap.values());
      const bytes = await exportNotebookToPdfBytes(notebook, allPages, pdfBuffer, pageDimsRef.current);
      triggerPdfDownload(bytes, `${notebook.title || 'notes'}_annotated.pdf`);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div class="notes-editor-shell">
      <header class="notes-editor-topbar">
        <div class="notes-topbar-left">
          <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm" onClick={onBack}>
            Library
          </button>
          <span class="notes-editor-title">{notebook.title}</span>
        </div>

        <div class="notes-topbar-center">
          <button
            type="button"
            class="tactile-btn tactile-btn-ghost tactile-btn-sm"
            disabled={currentPageNum <= 1}
            onClick={() => setCurrentPageNum(p => Math.max(1, p - 1))}
          >
            Prev
          </button>
          <span class="notes-page-counter">
            {currentPageNum} / {notebook.pageCount || 1}
          </span>
          <button
            type="button"
            class="tactile-btn tactile-btn-ghost tactile-btn-sm"
            disabled={currentPageNum >= (notebook.pageCount || 1)}
            onClick={() => setCurrentPageNum(p => Math.min(notebook.pageCount || 1, p + 1))}
          >
            Next
          </button>
          {!notebook.hasPdf && (
            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm" onClick={handleAddPage}>
              + Page
            </button>
          )}
        </div>

        <div class="notes-topbar-right">
          {!notebook.hasPdf && (
            <select
              class="notes-template-select"
              value={currentPage.template}
              onChange={(e) => {
                const tpl = (e.target as HTMLSelectElement).value as PaperTemplate;
                commitPageUpdate({ ...currentPage, template: tpl });
              }}
            >
              <option value="lined">Lined</option>
              <option value="grid">Grid</option>
              <option value="dotted">Dotted</option>
              <option value="blank">Blank</option>
            </select>
          )}
          <button
            type="button"
            class={`tactile-btn tactile-btn-sm ${drawerOpen ? 'tactile-btn-primary' : 'tactile-btn-ghost'}`}
            onClick={() => setDrawerOpen(v => !v)}
          >
            Vocab / OCR
          </button>
          <button
            type="button"
            class="tactile-btn tactile-btn-primary tactile-btn-sm"
            disabled={exporting}
            onClick={handleExportPdf}
          >
            {exporting ? 'Exporting...' : 'Export PDF'}
          </button>
        </div>
      </header>

      <div class="notes-floating-toolbar" role="toolbar" aria-label="Annotation tools">
        <div class="notes-tool-group">
          {TOOLS.map(t => (
            <button
              key={t.id}
              type="button"
              class={`notes-tool-btn ${tool === t.id ? 'is-active' : ''}`}
              onClick={() => {
                setTool(t.id);
                if (t.id !== 'lasso') setSelectedIds(new Set());
              }}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div class="notes-tool-divider" />

        <div class="notes-color-group">
          {COLORS.map(c => (
            <button
              key={c.id}
              type="button"
              class={`notes-color-dot ${color === c.id ? 'is-active' : ''}`}
              style={{ background: c.id }}
              title={c.label}
              onClick={() => setColor(c.id)}
            />
          ))}
        </div>

        <div class="notes-tool-divider" />

        <div class="notes-width-group">
          {WIDTHS.map(w => (
            <button
              key={w}
              type="button"
              class={`notes-width-btn ${lineWidth === w ? 'is-active' : ''}`}
              onClick={() => setLineWidth(w)}
            >
              {w}
            </button>
          ))}
        </div>

        <div class="notes-tool-divider" />

        <div class="notes-action-group">
          <button type="button" class="notes-tool-btn" onClick={handleUndo}>Undo</button>
          <button type="button" class="notes-tool-btn" onClick={handleRedo}>Redo</button>
          <button type="button" class="notes-tool-btn" onClick={() => setZoom(z => Math.max(0.5, +(z - 0.15).toFixed(2)))}>-</button>
          <span class="notes-zoom-label">{Math.round(zoom * 100)}%</span>
          <button type="button" class="notes-tool-btn" onClick={() => setZoom(z => Math.min(2.5, +(z + 0.15).toFixed(2)))}>+</button>
        </div>
      </div>

      <div class="notes-workspace">
        <div class="notes-stage-scroll">
          <div
            class={`notes-page-frame tool-${tool}`}
            style={{
              width: `${Math.round(canvasDims.width * 0.65 * zoom)}px`,
              aspectRatio: `${canvasDims.width} / ${canvasDims.height}`
            }}
          >
            <canvas ref={bgCanvasRef} class="notes-bg-canvas" />
            <canvas
              ref={inkCanvasRef}
              class="notes-ink-canvas"
              onPointerDown={handlePointerDown as any}
              onPointerMove={handlePointerMove as any}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
            />
            <div class="notes-text-layer">
              {(currentPage.textBoxes || []).map(tb => (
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
                    value={tb.text}
                    onInput={(e) => {
                      const val = (e.target as HTMLTextAreaElement).value;
                      const nextBoxes = (currentPage.textBoxes || []).map(item =>
                        item.id === tb.id ? { ...item, text: val } : item
                      );
                      setPagesMap(prev => new Map(prev).set(currentPageNum, { ...currentPage, textBoxes: nextBoxes }));
                    }}
                    onBlur={() => commitPageUpdate(currentPage)}
                  />
                  <button
                    type="button"
                    class="notes-textbox-del"
                    title="Remove text box"
                    onClick={() => {
                      const nextBoxes = (currentPage.textBoxes || []).filter(item => item.id !== tb.id);
                      commitPageUpdate({ ...currentPage, textBoxes: nextBoxes });
                    }}
                  >
                    x
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>

        <LookupDrawer
          isOpen={drawerOpen}
          apiClient={apiClient}
          ocrText={ocrText}
          ocrLoading={ocrLoading}
          ocrTokens={ocrTokens}
          onClose={() => setDrawerOpen(false)}
        />
      </div>
    </div>
  );
}
