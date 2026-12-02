import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { exportNotebookToPdfBytes, shareOrDownloadPdf } from '../pdf_export';
import { PAGE_HEIGHT, PAGE_WIDTH } from '../ink';
import { persistNotebook, persistPage, removeNotebookPageLocal } from '../sync';
import { isPalmTouchList, isPenCoolingDown, shouldAutoEnablePencilOnly, shouldIgnorePinchGesture } from '../palm_rejection';
import type { InkStroke, NotePage, Notebook, PaperTemplate, ToolType } from '../types';
import {
  AnimatedToolIcon,
  BackChevronIcon,
  DownloadExportIcon,
  OcrScanIcon,
  PlusRotateIcon,
  ReadOnlyEyeIcon,
  RedoIcon,
  ScratchpadIcon,
  StylusIcon,
  TrashLidIcon,
  UndoIcon,
  ViewLayoutIcon,
  VocabSearchIcon
} from './AnimatedIcons';
import { LookupDrawer } from './LookupDrawer';
import { PageCanvas } from './PageCanvas';
import { ScratchpadDrawer } from './ScratchpadDrawer';

interface EditorProps {
  notebook: Notebook;
  initialPages: NotePage[];
  pdfBuffer: ArrayBuffer | null;
  apiClient: any;
  onNotebookUpdated: (nb: Notebook) => void;
  onBack: () => void;
}

const COLOR_SLOTS_KEY = 'kiroku.notes.color_slots';
const PENCIL_ONLY_KEY = 'kiroku.notes.pencil_only';
const PENCIL_ONLY_MANUAL_OFF_KEY = 'kiroku.notes.pencil_only_manual_off';
const DARK_PDF_KEY = 'kiroku.notes.dark_pdf';

function loadPencilOnly(): boolean {
  try {
    return localStorage.getItem(PENCIL_ONLY_KEY) === '1';
  } catch (_) {
    return false;
  }
}

function loadPencilOnlyManualOff(): boolean {
  try {
    return localStorage.getItem(PENCIL_ONLY_MANUAL_OFF_KEY) === '1';
  } catch (_) {
    return false;
  }
}

function loadDarkPdf(): boolean {
  try {
    return localStorage.getItem(DARK_PDF_KEY) === '1';
  } catch (_) {
    return false;
  }
}

const DEFAULT_COLOR_SLOTS: string[] = [
  '#d64527',
  '#3498db',
  '#e67e22',
  '#27ae60',
  '#f4efe6',
  '#141414'
];

function loadColorSlots(): string[] {
  try {
    const raw = localStorage.getItem(COLOR_SLOTS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length === 6 && parsed.every((c) => typeof c === 'string')) {
        return parsed;
      }
    }
  } catch (_) {}
  return [...DEFAULT_COLOR_SLOTS];
}

const WIDTHS = [
  { size: 2, dot: 4, label: 'Fine' },
  { size: 4, dot: 7, label: 'Medium' },
  { size: 8, dot: 10, label: 'Bold' },
  { size: 14, dot: 14, label: 'Heavy' }
];

const SHAPE_TOOLS: Array<{ id: 'line' | 'rect' | 'circle' | 'arrow'; label: string }> = [
  { id: 'line', label: 'Line' },
  { id: 'rect', label: 'Rectangle' },
  { id: 'circle', label: 'Circle' },
  { id: 'arrow', label: 'Arrow' }
];

const TEMPLATE_CHOICES: Array<{ id: PaperTemplate; label: string }> = [
  { id: 'lined', label: 'Lined' },
  { id: 'grid', label: 'Grid' },
  { id: 'dotted', label: 'Dotted' },
  { id: 'blank', label: 'Blank' }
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
  const [pageInput, setPageInput] = useState('1');
  const [tool, setTool] = useState<ToolType>('pen');
  const [lastShape, setLastShape] = useState<'line' | 'rect' | 'circle' | 'arrow'>('rect');
  const [shapesOpen, setShapesOpen] = useState(false);
  const [colorOpen, setColorOpen] = useState(false);
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [viewMode, setViewMode] = useState<'single' | 'double'>('single');
  const [scrollDir, setScrollDir] = useState<'vertical' | 'horizontal'>('vertical');
  const [readOnly, setReadOnly] = useState(false);
  const [pencilOnly, setPencilOnly] = useState<boolean>(() => loadPencilOnly());
  const [darkPdf, setDarkPdf] = useState<boolean>(() => loadDarkPdf());
  const [eraserMode, setEraserMode] = useState<'stroke' | 'pixel'>('stroke');
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(notebook.title);
  const [scratchOpen, setScratchOpen] = useState(false);
  const [colorSlots, setColorSlots] = useState<string[]>(() => loadColorSlots());
  const [color, setColor] = useState<string>(() => {
    const slots = loadColorSlots();
    return notebook.hasPdf ? slots[0] : slots[4];
  });
  const [lineWidth, setLineWidth] = useState<number>(4);
  const [zoom, setZoom] = useState<number>(1);
  const [undoMap, setUndoMap] = useState<Map<number, InkStroke[][]>>(new Map());
  const [redoMap, setRedoMap] = useState<Map<number, InkStroke[][]>>(new Map());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerMode, setDrawerMode] = useState<'vocab' | 'ocr'>('vocab');
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrText, setOcrText] = useState('');
  const [ocrTokens, setOcrTokens] = useState<any[]>([]);
  const [exporting, setExporting] = useState(false);
  const [readyPdfExport, setReadyPdfExport] = useState<{ bytes: Uint8Array; filename: string } | null>(null);
  const [pdfDoc, setPdfDoc] = useState<any>(null);

  const stageScrollRef = useRef<HTMLDivElement | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const zoomLabelRef = useRef<HTMLButtonElement | null>(null);
  const sheetRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const observerRef = useRef<IntersectionObserver | null>(null);
  const pageDimsRef = useRef<Map<number, { width: number; height: number }>>(new Map());
  const jumpingUntilRef = useRef<number>(0);
  const pinchStartRef = useRef<{
    dist: number;
    zoom: number;
    startMidX: number;
    startMidY: number;
    lastMidX: number;
    lastMidY: number;
    targetZoom: number;
    anchor: { pageNum: number; fracX: number; fracY: number; clientX: number; clientY: number } | null;
  } | null>(null);
  const pendingZoomAnchorRef = useRef<{
    pageNum: number;
    fracX: number;
    fracY: number;
    clientX: number;
    clientY: number;
  } | null>(null);
  const singlePanRef = useRef<{ x: number; y: number } | null>(null);
  const lastPenTimeRef = useRef<number>(0);
  const activePenCountRef = useRef<number>(0);
  const zoomRef = useRef<number>(zoom);
  zoomRef.current = zoom;
  const pencilOnlyRef = useRef<boolean>(pencilOnly);
  pencilOnlyRef.current = pencilOnly;

  const findZoomAnchor = (container: HTMLElement, clientX: number, clientY: number) => {
    const sheets = container.querySelectorAll('.notes-page-sheet');
    let bestFrame: HTMLElement | null = null;
    let bestPageNum = 0;
    let bestDist = Infinity;

    sheets.forEach((sheet) => {
      const frame = sheet.querySelector('.notes-page-frame') as HTMLElement | null;
      if (!frame) return;
      const r = frame.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      const dx = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
      const dy = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
      const dist = dx * dx + dy * dy;
      if (dist < bestDist) {
        bestDist = dist;
        bestFrame = frame;
        bestPageNum = Number((sheet as HTMLElement).dataset.pageNum || 0);
      }
    });

    if (!bestFrame || !bestPageNum) return null;
    const r = (bestFrame as HTMLElement).getBoundingClientRect();
    return {
      pageNum: bestPageNum,
      fracX: (clientX - r.left) / r.width,
      fracY: (clientY - r.top) / r.height,
      clientX,
      clientY
    };
  };

  const applyAnchoredZoom = (nextZoom: number) => {
    const clamped = Math.max(0.5, Math.min(2.5, +nextZoom.toFixed(2)));
    if (clamped === zoomRef.current) return;
    const el = stageScrollRef.current;
    if (el) {
      const r = el.getBoundingClientRect();
      const anchor = findZoomAnchor(el, r.left + r.width / 2, r.top + r.height / 2);
      if (anchor) {
        pendingZoomAnchorRef.current = anchor;
      }
    }
    setZoom(clamped);
  };

  useLayoutEffect(() => {
    const el = stageScrollRef.current;
    const feedEl = feedRef.current;
    if (feedEl) {
      feedEl.style.transform = '';
      feedEl.style.transformOrigin = '';
      feedEl.style.willChange = '';
    }
    const anchor = pendingZoomAnchorRef.current;
    if (el && anchor) {
      const sheet = el.querySelector(`.notes-page-sheet[data-page-num="${anchor.pageNum}"]`);
      const frame = sheet?.querySelector('.notes-page-frame') as HTMLElement | null;
      if (frame) {
        const r = frame.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          const pointX = r.left + anchor.fracX * r.width;
          const pointY = r.top + anchor.fracY * r.height;
          el.scrollLeft = Math.max(0, el.scrollLeft + (pointX - anchor.clientX));
          el.scrollTop = Math.max(0, el.scrollTop + (pointY - anchor.clientY));
        }
      }
      pendingZoomAnchorRef.current = null;
    }
  }, [zoom]);

  useEffect(() => {
    const el = stageScrollRef.current;
    if (!el) return;

    const clearPinchPreview = () => {
      const feedEl = feedRef.current;
      if (feedEl) {
        feedEl.style.transform = '';
        feedEl.style.transformOrigin = '';
        feedEl.style.willChange = '';
      }
      if (zoomLabelRef.current) {
        zoomLabelRef.current.textContent = `${Math.round(zoomRef.current * 100)}%`;
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        singlePanRef.current = null;
        if (
          shouldIgnorePinchGesture(e.touches, {
            lastPenTime: lastPenTimeRef.current,
            activePenCount: activePenCountRef.current
          })
        ) {
          if (e.cancelable) e.preventDefault();
          pinchStartRef.current = null;
          return;
        }
        if (e.cancelable) e.preventDefault();
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        const feedEl = feedRef.current;
        if (feedEl) {
          feedEl.style.transform = '';
          const feedRect = feedEl.getBoundingClientRect();
          feedEl.style.transformOrigin = `${(midX - feedRect.left).toFixed(1)}px ${(midY - feedRect.top).toFixed(1)}px`;
          feedEl.style.willChange = 'transform';
        }
        pinchStartRef.current = {
          dist: Math.max(10, Math.hypot(dx, dy)),
          zoom: zoomRef.current,
          startMidX: midX,
          startMidY: midY,
          lastMidX: midX,
          lastMidY: midY,
          targetZoom: zoomRef.current,
          anchor: findZoomAnchor(el, midX, midY)
        };
        return;
      }

      if (
        e.touches.length === 1 &&
        pencilOnlyRef.current &&
        !(e.target as HTMLElement)?.closest?.('.notes-sticky-card, .notes-textbox-wrap') &&
        !isPenCoolingDown(lastPenTimeRef.current, activePenCountRef.current) &&
        !isPalmTouchList(e.touches)
      ) {
        singlePanRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && pinchStartRef.current) {
        if (activePenCountRef.current > 0) {
          if (e.cancelable) e.preventDefault();
          pinchStartRef.current = null;
          clearPinchPreview();
          return;
        }
        if (e.cancelable) e.preventDefault();
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.hypot(dx, dy);
        const ratio = dist / pinchStartRef.current.dist;
        const targetZoom = Math.max(0.5, Math.min(2.5, +(pinchStartRef.current.zoom * ratio).toFixed(2)));
        const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        pinchStartRef.current.lastMidX = midX;
        pinchStartRef.current.lastMidY = midY;
        pinchStartRef.current.targetZoom = targetZoom;

        const feedEl = feedRef.current;
        if (feedEl) {
          const visualScale = targetZoom / pinchStartRef.current.zoom;
          const panX = midX - pinchStartRef.current.startMidX;
          const panY = midY - pinchStartRef.current.startMidY;
          feedEl.style.transform = `translate3d(${panX.toFixed(1)}px, ${panY.toFixed(1)}px, 0) scale(${visualScale.toFixed(4)})`;
        }
        if (zoomLabelRef.current) {
          zoomLabelRef.current.textContent = `${Math.round(targetZoom * 100)}%`;
        }
        return;
      }

      if (e.touches.length === 1 && singlePanRef.current && pencilOnlyRef.current) {
        if (
          isPenCoolingDown(lastPenTimeRef.current, activePenCountRef.current) ||
          isPalmTouchList(e.touches)
        ) {
          singlePanRef.current = null;
          return;
        }
        if (e.cancelable) e.preventDefault();
        const x = e.touches[0].clientX;
        const y = e.touches[0].clientY;
        el.scrollLeft -= x - singlePanRef.current.x;
        el.scrollTop -= y - singlePanRef.current.y;
        singlePanRef.current = { x, y };
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2 && pinchStartRef.current) {
        const pinch = pinchStartRef.current;
        pinchStartRef.current = null;
        if (pinch.targetZoom !== zoomRef.current) {
          if (pinch.anchor) {
            pendingZoomAnchorRef.current = {
              ...pinch.anchor,
              clientX: pinch.lastMidX,
              clientY: pinch.lastMidY
            };
          }
          setZoom(pinch.targetZoom);
        } else {
          clearPinchPreview();
          el.scrollLeft = Math.max(0, el.scrollLeft - (pinch.lastMidX - pinch.startMidX));
          el.scrollTop = Math.max(0, el.scrollTop - (pinch.lastMidY - pinch.startMidY));
        }
      }
      if (e.touches.length !== 1) singlePanRef.current = null;
    };

    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    };
  }, []);

  const totalPages = Math.max(1, notebook.pageCount || 1);
  const pageNumbers = Array.from({ length: totalPages }, (_, idx) => idx + 1);

  const getPageObj = (pageNum: number): NotePage =>
    pagesMap.get(pageNum) || {
      notebookId: notebook.id,
      pageNum,
      template: notebook.template,
      strokes: [],
      textBoxes: [],
      updatedAt: Date.now()
    };

  const activePage = getPageObj(currentPageNum);

  useEffect(() => {
    const m = new Map<number, NotePage>();
    for (const p of initialPages) m.set(p.pageNum, p);
    setPagesMap(m);
  }, [initialPages]);

  useEffect(() => {
    let cancelled = false;
    let loadedDoc: any = null;
    (async () => {
      if (!notebook.hasPdf || !pdfBuffer) {
        setPdfDoc(null);
        return;
      }
      let pdfjs = (window as any).pdfjsLib;
      if (!pdfjs && typeof document !== 'undefined') {
        for (let i = 0; i < 30; i++) {
          if ((window as any).pdfjsLib) {
            pdfjs = (window as any).pdfjsLib;
            break;
          }
          await new Promise((r) => setTimeout(r, 100));
        }
        if (!pdfjs) {
          await new Promise<void>((resolve) => {
            const script = document.createElement('script');
            const origin = window.location?.origin || '';
            script.src = origin ? `${origin}/ui/vendor/pdf.min.js` : '/ui/vendor/pdf.min.js';
            script.onload = () => resolve();
            script.onerror = () => resolve();
            document.head.appendChild(script);
          });
          pdfjs = (window as any).pdfjsLib;
        }
      }
      if (!pdfjs) return;
      const useWorker = typeof window !== 'undefined' && window.location?.protocol !== 'file:';
      if (useWorker && pdfjs.GlobalWorkerOptions && !pdfjs.GlobalWorkerOptions.workerSrc) {
        const origin = window.location?.origin || '';
        pdfjs.GlobalWorkerOptions.workerSrc = origin
          ? `${origin}/ui/vendor/pdf.worker.min.js`
          : '/ui/vendor/pdf.worker.min.js';
      }
      try {
        let doc: any;
        try {
          doc = await pdfjs.getDocument({ data: pdfBuffer.slice(0), disableWorker: !useWorker }).promise;
        } catch (workerErr) {
          if (!useWorker) throw workerErr;
          doc = await pdfjs.getDocument({ data: pdfBuffer.slice(0), disableWorker: true }).promise;
        }
        if (cancelled) {
          await doc.destroy();
          return;
        }
        loadedDoc = doc;
        setPdfDoc(doc);
      } catch (err) {
        console.warn('[NotesEditor] PDF load error:', err);
      }
    })();
    return () => {
      cancelled = true;
      if (loadedDoc) {
        loadedDoc.destroy?.().catch(() => {});
      }
      setPdfDoc(null);
    };
  }, [notebook.id, pdfBuffer]);

  useEffect(() => {
    const root = stageScrollRef.current;
    if (!root || typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (Date.now() < jumpingUntilRef.current) return;
        let bestPage = -1;
        let bestRatio = 0;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const num = Number((entry.target as HTMLElement).dataset.pageNum || 0);
          if (num > 0 && entry.intersectionRatio >= bestRatio) {
            bestRatio = entry.intersectionRatio;
            bestPage = num;
          }
        }
        if (bestPage > 0) setCurrentPageNum(bestPage);
      },
      { root, threshold: [0.15, 0.45, 0.75] }
    );
    observerRef.current = obs;

    for (const el of sheetRefs.current.values()) {
      obs.observe(el);
    }
    return () => {
      obs.disconnect();
      observerRef.current = null;
    };
  }, []);

  const scrollToPage = (pageNum: number) => {
    const clamped = Math.max(1, Math.min(totalPages, pageNum));
    jumpingUntilRef.current = Date.now() + 550;
    setCurrentPageNum(clamped);
    setPageInput(String(clamped));
    requestAnimationFrame(() => {
      const el = sheetRefs.current.get(clamped);
      el?.scrollIntoView({
        behavior: 'smooth',
        block: scrollDir === 'horizontal' ? 'nearest' : 'start',
        inline: scrollDir === 'horizontal' ? 'center' : 'nearest'
      });
    });
  };

  useEffect(() => {
    setPageInput(String(currentPageNum));
  }, [currentPageNum]);

  const commitPageJump = () => {
    const parsed = parseInt(pageInput, 10);
    if (!Number.isFinite(parsed)) {
      setPageInput(String(currentPageNum));
      return;
    }
    scrollToPage(parsed);
  };

  const registerSheetRef = (pageNum: number, el: HTMLDivElement | null) => {
    const prev = sheetRefs.current.get(pageNum);
    if (prev && prev !== el && observerRef.current) {
      observerRef.current.unobserve(prev);
    }
    if (el) {
      sheetRefs.current.set(pageNum, el);
      observerRef.current?.observe(el);
    } else {
      sheetRefs.current.delete(pageNum);
    }
  };

  const draftOriginStrokesRef = useRef<Map<number, any[]>>(new Map());

  const handleDraftPage = (page: NotePage) => {
    if (!draftOriginStrokesRef.current.has(page.pageNum)) {
      const curr = getPageObj(page.pageNum);
      draftOriginStrokesRef.current.set(page.pageNum, curr.strokes || []);
    }
    setPagesMap((prev) => new Map(prev).set(page.pageNum, page));
  };

  const commitPageUpdate = async (nextPage: NotePage) => {
    const prevPage = getPageObj(nextPage.pageNum);
    const hasDraftOrigin = draftOriginStrokesRef.current.has(nextPage.pageNum);
    const prevStrokes = hasDraftOrigin
      ? (draftOriginStrokesRef.current.get(nextPage.pageNum) || [])
      : (prevPage.strokes || []);
    draftOriginStrokesRef.current.delete(nextPage.pageNum);
    const nextStrokes = nextPage.strokes || [];
    if (prevStrokes !== nextStrokes) {
      setUndoMap((prev) => {
        const copy = new Map(prev);
        const stack = copy.get(nextPage.pageNum) || [];
        copy.set(nextPage.pageNum, [...stack.slice(-29), prevStrokes]);
        return copy;
      });
    }
    const stamped = { ...nextPage, updatedAt: Date.now() };
    setReadyPdfExport(null);
    setPagesMap((prev) => new Map(prev).set(stamped.pageNum, stamped));
    setRedoMap((prev) => {
      if (!prev.has(stamped.pageNum)) return prev;
      const copy = new Map(prev);
      copy.delete(stamped.pageNum);
      return copy;
    });
    await persistPage(apiClient, stamped);
  };

  const isDesktop = typeof window !== 'undefined' && Boolean((window as any).desktopAPI?.isDesktop);

  const handleBoxOcr = async (dataUrl: string) => {
    setDrawerMode('ocr');
    setDrawerOpen(true);
    setOcrLoading(true);
    setOcrText('');
    setOcrTokens([]);

    try {
      const res = await apiClient?.request('/api/ocr/recognize', {
        method: 'POST',
        body: { image: dataUrl },
        timeoutMs: 30000
      });
      const text = String(res?.text || '').trim();
      setOcrText(text || 'No text detected in selected region.');
      if (text) {
        let tokens: any[] = [];
        if (typeof apiClient?.tokenize === 'function') {
          const tokRes = await apiClient.tokenize(text, 'C', { merge: true }).catch(() => null);
          tokens = Array.isArray(tokRes?.tokens) ? tokRes.tokens : [];
        }
        if (tokens.length === 0 && typeof apiClient?.annotateText === 'function') {
          const annRes = await apiClient.annotateText(text).catch(() => null);
          const annTokens = annRes?.cues?.[0]?.tokens || annRes?.tokens || [];
          tokens = Array.isArray(annTokens) ? annTokens : [];
        }
        setOcrTokens(tokens);
      }
    } catch (err: any) {
      setOcrText(err?.message || 'OCR request failed.');
    } finally {
      setOcrLoading(false);
    }
  };

  const handleUndo = async () => {
    const page = getPageObj(currentPageNum);
    const strokes = page.strokes || [];
    const stack = undoMap.get(currentPageNum) || [];
    let restoredStrokes: InkStroke[];
    if (stack.length > 0) {
      restoredStrokes = stack[stack.length - 1];
      setUndoMap((prev) => {
        const copy = new Map(prev);
        copy.set(currentPageNum, stack.slice(0, -1));
        return copy;
      });
    } else if (strokes.length > 0) {
      restoredStrokes = strokes.slice(0, -1);
    } else {
      return;
    }
    setRedoMap((prev) => {
      const copy = new Map(prev);
      copy.set(currentPageNum, [...(copy.get(currentPageNum) || []).slice(-29), strokes]);
      return copy;
    });
    const stamped = { ...page, strokes: restoredStrokes, updatedAt: Date.now() };
    setPagesMap((prev) => new Map(prev).set(currentPageNum, stamped));
    await persistPage(apiClient, stamped);
  };

  const handleRedo = async () => {
    const list = redoMap.get(currentPageNum) || [];
    if (list.length === 0) return;
    const page = getPageObj(currentPageNum);
    const currentStrokes = page.strokes || [];
    const restored = list[list.length - 1];
    setRedoMap((prev) => {
      const copy = new Map(prev);
      copy.set(currentPageNum, list.slice(0, -1));
      return copy;
    });
    setUndoMap((prev) => {
      const copy = new Map(prev);
      const stack = copy.get(currentPageNum) || [];
      copy.set(currentPageNum, [...stack.slice(-29), currentStrokes]);
      return copy;
    });
    const stamped = {
      ...page,
      strokes: restored,
      updatedAt: Date.now()
    };
    setPagesMap((prev) => new Map(prev).set(currentPageNum, stamped));
    await persistPage(apiClient, stamped);
  };

  const pendingScrollPageRef = useRef<number | null>(null);

  useEffect(() => {
    const target = pendingScrollPageRef.current;
    if (target == null) return;
    const el = sheetRefs.current.get(target);
    if (!el) return;
    pendingScrollPageRef.current = null;
    jumpingUntilRef.current = Date.now() + 550;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setCurrentPageNum(target);
  }, [totalPages]);

  const handleAddPage = async () => {
    if (notebook.hasPdf) return;
    setReadyPdfExport(null);
    const nextCount = totalPages + 1;
    const updatedNb: Notebook = { ...notebook, pageCount: nextCount, updatedAt: Date.now() };
    await persistNotebook(apiClient, updatedNb);
    pendingScrollPageRef.current = nextCount;
    onNotebookUpdated(updatedNb);
  };

  const handleDeletePage = async (pageNum: number) => {
    if (notebook.hasPdf || totalPages <= 1) return;
    setReadyPdfExport(null);
    setSelectedIds(new Set());
    const nextMap = new Map<number, NotePage>();
    const pagesToPersist: NotePage[] = [];

    for (let p = 1; p <= totalPages; p++) {
      if (p === pageNum) continue;
      const targetNum = p > pageNum ? p - 1 : p;
      const existing = getPageObj(p);
      const shifted: NotePage = { ...existing, pageNum: targetNum, updatedAt: Date.now() };
      nextMap.set(targetNum, shifted);
      if (p > pageNum) pagesToPersist.push(shifted);
    }

    const nextCount = totalPages - 1;
    const updatedNb: Notebook = { ...notebook, pageCount: nextCount, updatedAt: Date.now() };
    setPagesMap(nextMap);
    setCurrentPageNum((curr) => Math.min(curr, nextCount));
    setUndoMap((prev) => {
      const nextUndo = new Map<number, any[][]>();
      for (const [k, stack] of prev.entries()) {
        if (k < pageNum) nextUndo.set(k, stack);
        else if (k > pageNum) nextUndo.set(k - 1, stack);
      }
      return nextUndo;
    });
    setRedoMap(new Map());

    for (const pg of pagesToPersist) {
      await persistPage(apiClient, pg);
    }
    await removeNotebookPageLocal(notebook.id, totalPages, apiClient);
    await persistNotebook(apiClient, updatedNb);
    onNotebookUpdated(updatedNb);
  };

  const handleDeleteSelection = async () => {
    if (selectedIds.size === 0) return;
    const page = getPageObj(currentPageNum);
    const remaining = (page.strokes || []).filter((s) => !selectedIds.has(s.id));
    setSelectedIds(new Set());
    await commitPageUpdate({ ...page, strokes: remaining });
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedIds.size > 0) {
        e.preventDefault();
        handleDeleteSelection();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'z' && !e.shiftKey) {
          e.preventDefault();
          handleUndo();
        } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
          e.preventDefault();
          handleRedo();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedIds, currentPageNum, pagesMap, undoMap, redoMap]);

  const togglePencilOnly = () => {
    setPencilOnly((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(PENCIL_ONLY_KEY, next ? '1' : '0');
        if (next) {
          localStorage.removeItem(PENCIL_ONLY_MANUAL_OFF_KEY);
        } else {
          localStorage.setItem(PENCIL_ONLY_MANUAL_OFF_KEY, '1');
        }
      } catch (_) {}
      return next;
    });
  };

  const handlePenStateChange = (isDown: boolean) => {
    lastPenTimeRef.current = Date.now();
    activePenCountRef.current = isDown ? 1 : 0;
    if (isDown) {
      setShapesOpen(false);
      setColorOpen(false);
      setTemplateMenuOpen(false);
      setViewMenuOpen(false);
    }
  };

  const handleAutoPencilOnly = (pointerType?: string) => {
    if (shouldAutoEnablePencilOnly({ pointerType }, pencilOnly, loadPencilOnlyManualOff())) {
      setPencilOnly(true);
      try {
        localStorage.setItem(PENCIL_ONLY_KEY, '1');
      } catch (_) {}
    }
  };

  const toggleDarkPdf = () => {
    setDarkPdf((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(DARK_PDF_KEY, next ? '1' : '0');
      } catch (_) {}
      return next;
    });
  };

  const bookmarkedPages = Array.from(pagesMap.values())
    .filter((p) => p.bookmarked)
    .sort((a, b) => a.pageNum - b.pageNum);

  const commitRename = async () => {
    setEditingTitle(false);
    const clean = titleDraft.trim();
    if (!clean || clean === notebook.title) {
      setTitleDraft(notebook.title);
      return;
    }
    const updated: Notebook = { ...notebook, title: clean, updatedAt: Date.now() };
    setReadyPdfExport(null);
    await persistNotebook(apiClient, updated);
    onNotebookUpdated(updated);
  };

  const updateColorSlot = (idx: number, hex: string) => {
    const next = colorSlots.map((c, i) => (i === idx ? hex : c));
    setColorSlots(next);
    setColor(hex);
    try {
      localStorage.setItem(COLOR_SLOTS_KEY, JSON.stringify(next));
    } catch (_) {}
  };

  const resetColorSlots = () => {
    const next = [...DEFAULT_COLOR_SLOTS];
    setColorSlots(next);
    setColor(notebook.hasPdf ? next[0] : next[4]);
    try {
      localStorage.setItem(COLOR_SLOTS_KEY, JSON.stringify(next));
    } catch (_) {}
  };

  const handleExportPdf = async () => {
    if (readyPdfExport) {
      const pending = readyPdfExport;
      setReadyPdfExport(null);
      await shareOrDownloadPdf(pending.bytes, pending.filename);
      return;
    }
    setExporting(true);
    try {
      const allPages = Array.from(pagesMap.values());
      const bytes = await exportNotebookToPdfBytes(notebook, allPages, pdfBuffer, pageDimsRef.current);
      const filename = `${notebook.title || 'notes'}_annotated.pdf`;
      const outcome = await shareOrDownloadPdf(bytes, filename);
      if (outcome === 'needs_gesture') {
        setReadyPdfExport({ bytes, filename });
      }
    } finally {
      setExporting(false);
    }
  };

  const isShapeActive = tool === 'line' || tool === 'rect' || tool === 'circle' || tool === 'arrow';
  const toolUsesColor = tool === 'pen' || tool === 'highlighter' || tool === 'text' || isShapeActive;
  const activeTemplateLabel = TEMPLATE_CHOICES.find((c) => c.id === activePage.template)?.label || 'Lined';

  return (
    <div class="notes-editor-shell">
      <header class="notes-editor-topbar">
        <div class="notes-topbar-left">
          <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm" onClick={onBack} aria-label="Back to library" title="Back to library">
            <BackChevronIcon size={14} />
          </button>
          {editingTitle ? (
            <form
              class="notes-title-edit-form"
              onSubmit={(e) => {
                e.preventDefault();
                commitRename();
              }}
            >
              <input
                type="text"
                class="notes-title-edit-input"
                value={titleDraft}
                autoFocus
                onInput={(e) => setTitleDraft((e.target as HTMLInputElement).value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setTitleDraft(notebook.title);
                    setEditingTitle(false);
                  }
                }}
              />
            </form>
          ) : (
            <button
              type="button"
              class="notes-editor-title notes-editor-title-btn"
              title="Click to rename notebook"
              onClick={() => {
                setTitleDraft(notebook.title);
                setEditingTitle(true);
              }}
            >
              {notebook.title}
            </button>
          )}
        </div>

        <div class="notes-topbar-center">
          <button
            type="button"
            class="notes-nav-icon-btn"
            title="Previous page"
            aria-label="Previous page"
            disabled={currentPageNum <= 1}
            onClick={() => scrollToPage(currentPageNum - 1)}
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
          <form
            class="notes-page-jump-form"
            onSubmit={(e) => {
              e.preventDefault();
              commitPageJump();
              (document.activeElement as HTMLElement)?.blur?.();
            }}
          >
            <input
              type="text"
              inputMode="numeric"
              class="notes-page-jump-input"
              aria-label="Jump to page number"
              title="Type page number and press Enter"
              value={pageInput}
              onFocus={(e) => (e.target as HTMLInputElement).select()}
              onInput={(e) => setPageInput((e.target as HTMLInputElement).value.replace(/[^\d]/g, ''))}
              onBlur={commitPageJump}
            />
            <span class="notes-page-total">/ {totalPages}</span>
          </form>
          <button
            type="button"
            class="notes-nav-icon-btn"
            title="Next page"
            aria-label="Next page"
            disabled={currentPageNum >= totalPages}
            onClick={() => scrollToPage(currentPageNum + 1)}
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
          {!readOnly && !notebook.hasPdf && (
            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm" onClick={handleAddPage} title="Append new page">
              + Page
            </button>
          )}
        </div>

        <div class="notes-topbar-right">
          {!readOnly && !notebook.hasPdf && (
            <div class="notes-template-dropdown">
              <button
                type="button"
                class={`tactile-btn tactile-btn-ghost tactile-btn-sm notes-template-trigger ${templateMenuOpen ? 'is-open' : ''}`}
                aria-haspopup="listbox"
                aria-expanded={templateMenuOpen}
                onClick={() => {
                  setViewMenuOpen(false);
                  setTemplateMenuOpen((v) => !v);
                }}
              >
                <span class={`notes-mini-dot notes-thumb-${activePage.template}`} aria-hidden="true" />
                <span>{activeTemplateLabel}</span>
                <svg class="notes-chevron-icon" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>

              {templateMenuOpen && (
                <div class="notes-template-menu" role="listbox" aria-label="Paper template">
                  {TEMPLATE_CHOICES.map((opt) => {
                    const isActive = activePage.template === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        class={`notes-template-menu-item ${isActive ? 'is-active' : ''}`}
                        onClick={() => {
                          setTemplateMenuOpen(false);
                          commitPageUpdate({ ...activePage, template: opt.id });
                        }}
                      >
                        <span class={`notes-mini-dot notes-thumb-${opt.id}`} aria-hidden="true" />
                        <span class="notes-template-menu-label">{opt.label}</span>
                        {isActive && (
                          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div class="notes-template-dropdown">
            <button
              type="button"
              class={`tactile-btn tactile-btn-ghost tactile-btn-sm ${viewMenuOpen ? 'is-panel-open' : ''}`}
              title="Page layout & scroll direction"
              onClick={() => {
                setTemplateMenuOpen(false);
                setViewMenuOpen((v) => !v);
              }}
            >
              <ViewLayoutIcon size={14} />
              <span>View</span>
            </button>
            {viewMenuOpen && (
              <div class="notes-view-menu" role="menu">
                <div class="notes-view-group-label">Pages</div>
                <div class="notes-segmented-control notes-view-seg">
                  <button
                    type="button"
                    class={`notes-seg-btn ${viewMode === 'single' ? 'is-active' : ''}`}
                    onClick={() => setViewMode('single')}
                  >
                    Single
                  </button>
                  <button
                    type="button"
                    class={`notes-seg-btn ${viewMode === 'double' ? 'is-active' : ''}`}
                    onClick={() => setViewMode('double')}
                  >
                    Double
                  </button>
                </div>
                <div class="notes-view-group-label">Scroll</div>
                <div class="notes-segmented-control notes-view-seg">
                  <button
                    type="button"
                    class={`notes-seg-btn ${scrollDir === 'vertical' ? 'is-active' : ''}`}
                    onClick={() => setScrollDir('vertical')}
                  >
                    Vertical
                  </button>
                  <button
                    type="button"
                    class={`notes-seg-btn ${scrollDir === 'horizontal' ? 'is-active' : ''}`}
                    onClick={() => setScrollDir('horizontal')}
                  >
                    Horizontal
                  </button>
                </div>
                {notebook.hasPdf && (
                  <>
                    <div class="notes-view-group-label">PDF Theme</div>
                    <div class="notes-segmented-control notes-view-seg">
                      <button
                        type="button"
                        class={`notes-seg-btn ${!darkPdf ? 'is-active' : ''}`}
                        onClick={() => darkPdf && toggleDarkPdf()}
                      >
                        Paper
                      </button>
                      <button
                        type="button"
                        class={`notes-seg-btn ${darkPdf ? 'is-active' : ''}`}
                        onClick={() => !darkPdf && toggleDarkPdf()}
                      >
                        Dark
                      </button>
                    </div>
                  </>
                )}
                {bookmarkedPages.length > 0 && (
                  <>
                    <div class="notes-view-group-label">Bookmarks</div>
                    <div class="notes-bookmark-jump-list">
                      {bookmarkedPages.map((bp) => (
                        <button
                          key={bp.pageNum}
                          type="button"
                          class={`notes-bookmark-jump-chip ${bp.pageNum === currentPageNum ? 'is-active' : ''}`}
                          onClick={() => {
                            setViewMenuOpen(false);
                            scrollToPage(bp.pageNum);
                          }}
                        >
                          p.{bp.pageNum}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            class={`tactile-btn tactile-btn-ghost tactile-btn-sm ${readOnly ? 'is-panel-open' : ''}`}
            title={readOnly ? 'Exit Read-Only mode' : 'Read-Only mode (hide toolbar)'}
            onClick={() => {
              setReadOnly((v) => !v);
              setViewMenuOpen(false);
              setTemplateMenuOpen(false);
            }}
          >
            <ReadOnlyEyeIcon size={14} locked={readOnly} />
            <span>{readOnly ? 'Reading' : 'Read'}</span>
          </button>

          <button
            type="button"
            class={`tactile-btn tactile-btn-ghost tactile-btn-sm ${scratchOpen ? 'is-panel-open' : ''}`}
            title="Toggle Draft Scratchpad"
            onClick={() => {
              setScratchOpen((v) => !v);
              setDrawerOpen(false);
            }}
          >
            <ScratchpadIcon size={14} />
            <span>Draft</span>
          </button>

          <button
            type="button"
            class={`tactile-btn tactile-btn-ghost tactile-btn-sm ${drawerOpen && drawerMode === 'vocab' ? 'is-panel-open' : ''}`}
            onClick={() => {
              if (drawerOpen && drawerMode === 'vocab') {
                setDrawerOpen(false);
              } else {
                setScratchOpen(false);
                setDrawerMode('vocab');
                setDrawerOpen(true);
              }
            }}
          >
            <VocabSearchIcon size={14} />
            <span>Vocab</span>
          </button>

          {!readOnly && isDesktop && (
            <button
              type="button"
              class={`tactile-btn tactile-btn-ghost tactile-btn-sm ${tool === 'ocr' || (drawerOpen && drawerMode === 'ocr') ? 'is-panel-open' : ''}`}
              onClick={() => {
                setScratchOpen(false);
                setTool('ocr');
                setDrawerMode('ocr');
                setDrawerOpen(true);
              }}
            >
              <OcrScanIcon size={14} />
              <span>OCR</span>
            </button>
          )}

          <button
            type="button"
            class="tactile-btn tactile-btn-primary tactile-btn-sm"
            disabled={exporting}
            onClick={handleExportPdf}
          >
            <DownloadExportIcon size={14} />
            <span>
              {exporting ? 'Exporting...' : readyPdfExport ? 'Save / Share PDF' : 'Export PDF'}
            </span>
          </button>
        </div>
      </header>

      <div class="notes-workspace">
        {!readOnly && (
          <div class="notes-floating-dock-wrap">
            <div class="notes-floating-toolbar" role="toolbar" aria-label="Annotation tools">
              <div class="notes-tool-group">
                {(['pen', 'highlighter', 'eraser', 'text', 'sticky'] as ToolType[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    title={t === 'sticky' ? 'Sticky Note' : t.charAt(0).toUpperCase() + t.slice(1)}
                    aria-label={t === 'sticky' ? 'Sticky Note' : t}
                    class={`notes-tool-btn ${tool === t ? 'is-active' : ''}`}
                    onClick={() => {
                      setTool(t);
                      setShapesOpen(false);
                      setColorOpen(false);
                      setSelectedIds(new Set());
                    }}
                  >
                    <AnimatedToolIcon id={t} />
                  </button>
                ))}

              <div class="notes-popover-anchor">
                <button
                  type="button"
                  title="Shapes"
                  aria-label="Shapes"
                  class={`notes-tool-btn ${isShapeActive ? 'is-active' : ''}`}
                  onClick={() => {
                    if (!isShapeActive) {
                      setTool(lastShape);
                      setSelectedIds(new Set());
                    }
                    setColorOpen(false);
                    setShapesOpen((v) => !v);
                  }}
                >
                  <AnimatedToolIcon id={isShapeActive ? tool : lastShape} />
                </button>
                {shapesOpen && (
                  <div class="notes-tactile-popover" role="menu">
                    {SHAPE_TOOLS.map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        title={st.label}
                        aria-label={st.label}
                        class={`notes-tool-btn ${tool === st.id ? 'is-active' : ''}`}
                        onClick={() => {
                          setTool(st.id);
                          setLastShape(st.id);
                          setShapesOpen(false);
                          setSelectedIds(new Set());
                        }}
                      >
                        <AnimatedToolIcon id={st.id} />
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {((isDesktop ? ['lasso', 'ocr', 'pan'] : ['lasso', 'pan']) as ToolType[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  title={t === 'ocr' ? 'Box OCR' : t.charAt(0).toUpperCase() + t.slice(1)}
                  aria-label={t === 'ocr' ? 'Box OCR' : t}
                  class={`notes-tool-btn ${tool === t ? 'is-active' : ''}`}
                  onClick={() => {
                    setTool(t);
                    setShapesOpen(false);
                    setColorOpen(false);
                    if (t !== 'lasso') setSelectedIds(new Set());
                  }}
                >
                  <AnimatedToolIcon id={t} />
                </button>
              ))}
            </div>

            {tool === 'eraser' && (
              <>
                <div class="notes-tool-divider" />
                <div class="notes-segmented-control notes-eraser-seg" role="group" aria-label="Eraser mode">
                  <button
                    type="button"
                    class={`notes-seg-btn ${eraserMode === 'stroke' ? 'is-active' : ''}`}
                    title="Erase entire stroke"
                    onClick={() => setEraserMode('stroke')}
                  >
                    Stroke
                  </button>
                  <button
                    type="button"
                    class={`notes-seg-btn ${eraserMode === 'pixel' ? 'is-active' : ''}`}
                    title="Partial pixel eraser"
                    onClick={() => setEraserMode('pixel')}
                  >
                    Pixel
                  </button>
                </div>
              </>
            )}

            {toolUsesColor && (
              <>
                <div class="notes-tool-divider" />
                <div class="notes-popover-anchor">
                  <button
                    type="button"
                    class={`notes-color-trigger ${colorOpen ? 'is-open' : ''}`}
                    title="Ink Color"
                    aria-label="Ink Color"
                    onClick={() => {
                      setShapesOpen(false);
                      setColorOpen((v) => !v);
                    }}
                  >
                    <span class="notes-color-swatch" style={{ background: color }} />
                  </button>
                  {colorOpen && (
                    <div class="notes-tactile-popover notes-color-popover" role="menu" aria-label="Choose or customize color slots">
                      <div class="notes-color-slots-row">
                        {colorSlots.map((slotHex, idx) => (
                          <div key={idx} class="notes-color-slot-col">
                            <button
                              type="button"
                              class={`notes-color-dot ${color === slotHex ? 'is-active' : ''}`}
                              style={{ background: slotHex }}
                              title={`Slot ${idx + 1}: ${slotHex}`}
                              aria-label={`Select color slot ${idx + 1}`}
                              onClick={() => {
                                setColor(slotHex);
                                setColorOpen(false);
                              }}
                            />
                            <label
                              class="notes-color-edit-chip"
                              title={`Replace slot ${idx + 1} color`}
                              aria-label={`Pick custom color for slot ${idx + 1}`}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="M12 20h9" />
                                <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
                              </svg>
                              <input
                                type="color"
                                class="notes-color-native-input"
                                value={slotHex}
                                onInput={(e) => updateColorSlot(idx, (e.target as HTMLInputElement).value)}
                              />
                            </label>
                          </div>
                        ))}
                      </div>
                      <div class="notes-color-popover-foot">
                        <span class="notes-color-hint">Tap dot to use, pen to replace</span>
                        <button type="button" class="notes-color-reset-btn" onClick={resetColorSlots}>
                          Reset
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}

            <div class="notes-tool-divider" />

            <div class="notes-width-group">
              {WIDTHS.map((w) => (
                <button
                  key={w.size}
                  type="button"
                  title={`${w.label} (${w.size}px)`}
                  aria-label={`${w.label} stroke`}
                  class={`notes-width-btn ${lineWidth === w.size ? 'is-active' : ''}`}
                  onClick={() => setLineWidth(w.size)}
                >
                  <span
                    class="notes-width-dot"
                    style={{ width: `${w.dot}px`, height: `${w.dot}px` }}
                  />
                </button>
              ))}
            </div>

            <div class="notes-tool-divider" />

            <div class="notes-action-group">
              <button
                type="button"
                class={`notes-tool-btn ${pencilOnly ? 'is-active' : ''}`}
                title={pencilOnly ? 'Apple Pencil Only ON (finger scrolls)' : 'Apple Pencil Only OFF (finger draws)'}
                aria-label="Toggle Apple Pencil only mode"
                aria-pressed={pencilOnly}
                onClick={togglePencilOnly}
              >
                <StylusIcon size={15} />
              </button>
              {selectedIds.size > 0 && (
                <button
                  type="button"
                  class="notes-tool-btn is-active"
                  title="Delete selected strokes (Del)"
                  aria-label="Delete selected strokes"
                  onClick={handleDeleteSelection}
                >
                  <TrashLidIcon size={15} />
                </button>
              )}
              <button type="button" class="notes-tool-btn" title="Undo" aria-label="Undo" onClick={handleUndo}>
                <UndoIcon size={15} />
              </button>
              <button type="button" class="notes-tool-btn" title="Redo" aria-label="Redo" onClick={handleRedo}>
                <RedoIcon size={15} />
              </button>
              <button
                type="button"
                class="notes-tool-btn"
                title="Zoom out"
                aria-label="Zoom out"
                onClick={() => applyAnchoredZoom(zoom - 0.15)}
              >
                -
              </button>
              <button
                ref={zoomLabelRef}
                type="button"
                class="notes-zoom-label"
                title="Reset zoom to 100%"
                onClick={() => applyAnchoredZoom(1)}
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                class="notes-tool-btn"
                title="Zoom in"
                aria-label="Zoom in"
                onClick={() => applyAnchoredZoom(zoom + 0.15)}
              >
                +
              </button>
            </div>
          </div>
          </div>
        )}

        <div
          ref={stageScrollRef}
          class={`notes-stage-scroll ${scrollDir === 'horizontal' ? 'is-horizontal' : ''} ${readOnly ? 'is-readonly' : ''}`}
          onClick={() => {
            if (shapesOpen) setShapesOpen(false);
            if (colorOpen) setColorOpen(false);
            if (templateMenuOpen) setTemplateMenuOpen(false);
            if (viewMenuOpen) setViewMenuOpen(false);
          }}
        >
          <div ref={feedRef} class={`notes-pages-feed ${viewMode === 'double' ? 'is-double' : ''} ${scrollDir === 'horizontal' ? 'is-horizontal' : ''}`}>
            {pageNumbers.map((num) => {
              const inWindow = totalPages <= 12 || Math.abs(num - currentPageNum) <= 5;
              const scaleFactor = viewMode === 'double' ? 0.44 : 0.65;
              if (!inWindow) {
                const knownDims = pageDimsRef.current.get(num) || { width: PAGE_WIDTH, height: PAGE_HEIGHT };
                return (
                  <div
                    key={`${notebook.id}_${num}_ph`}
                    ref={(el) => registerSheetRef(num, el)}
                    class="notes-page-sheet notes-page-placeholder"
                    data-page-num={num}
                  >
                    <div
                      class="notes-page-frame notes-page-placeholder-frame"
                      style={{
                        width: `${Math.round(knownDims.width * scaleFactor * zoom)}px`,
                        aspectRatio: `${knownDims.width} / ${knownDims.height}`
                      }}
                    >
                      <span class="notes-placeholder-label">Page {num}</span>
                    </div>
                    <div class="notes-page-footer">
                      <span>Page {num} of {totalPages}</span>
                    </div>
                  </div>
                );
              }
              return (
                <PageCanvas
                  key={`${notebook.id}_${num}`}
                  pageNum={num}
                  totalPages={totalPages}
                  pageData={getPageObj(num)}
                  hasPdf={Boolean(notebook.hasPdf)}
                  pdfDoc={pdfDoc}
                  tool={tool}
                  color={color}
                  lineWidth={lineWidth}
                  zoom={zoom}
                  scaleFactor={scaleFactor}
                  readOnly={readOnly}
                  pencilOnly={pencilOnly}
                  lastPenTimeRef={lastPenTimeRef}
                  activePenCountRef={activePenCountRef}
                  onPenStateChange={handlePenStateChange}
                  onAutoPencilOnly={handleAutoPencilOnly}
                  eraserMode={eraserMode}
                  darkPdf={darkPdf}
                  selectedIds={selectedIds}
                  onSelectIds={setSelectedIds}
                  onActivatePage={setCurrentPageNum}
                  onCommitPage={commitPageUpdate}
                  onDraftPage={handleDraftPage}
                  onBoxOcr={handleBoxOcr}
                  onDimsKnown={(pNum, dims) => pageDimsRef.current.set(pNum, dims)}
                  onDeletePage={handleDeletePage}
                  registerSheetRef={registerSheetRef}
                />
              );
            })}

            {!readOnly && !notebook.hasPdf && (
              <button type="button" class="notes-add-page-card" onClick={handleAddPage}>
                <PlusRotateIcon size={18} />
                <span>Add Page {totalPages + 1}</span>
              </button>
            )}
          </div>
        </div>

        <ScratchpadDrawer
          isOpen={scratchOpen}
          pencilOnly={pencilOnly}
          lastPenTimeRef={lastPenTimeRef}
          activePenCountRef={activePenCountRef}
          onPenStateChange={handlePenStateChange}
          onAutoPencilOnly={handleAutoPencilOnly}
          onClose={() => setScratchOpen(false)}
        />

        <LookupDrawer
          isOpen={drawerOpen}
          mode={isDesktop ? drawerMode : 'vocab'}
          ocrSupported={isDesktop}
          apiClient={apiClient}
          ocrText={ocrText}
          ocrLoading={ocrLoading}
          ocrTokens={ocrTokens}
          onStartBoxOcr={() => setTool('ocr')}
          onModeChange={setDrawerMode}
          onClose={() => setDrawerOpen(false)}
        />
      </div>
    </div>
  );
}
