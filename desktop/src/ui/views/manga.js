/**
 * Kiroku Note Desktop — Manga Reader View
 * Bookshelf Library with custom folders + Full-Screen Immersion Reader.
 * Client-side PDF (pdf.js) & CBZ (jszip) rendering with IndexedDB persistence,
 * automatic speech bubble detection, dual-page spread (book style),
 * tactile modals for folders & actions, and rich Migaku-style card mining.
 */

import { apiClient } from '../services/api_client.js';
import { escapeHtml } from '../utils/sanitizer.js';
import { getUniversalAnkiDeck } from '../utils/learner.js';
import {
  storeBookFile,
  getBookFileBuffer,
  deleteBookFile,
  storePageAnnotations,
  getPageAnnotations,
  deletePageAnnotations,
  getAllStoredAnnotations,
  verifyBookStorage,
  requestPersistentStorage,
  getAllStoredBooksMetadata,
  storeBookCover,
  getBookCover,
  deleteBookCover,
  enqueueSyncOutbox,
  peekSyncOutbox,
  removeSyncOutbox,
  updateSyncOutboxItem
} from '../services/manga_storage.js';
import { uploadMangaChunks, downloadMangaChunks } from '../services/manga_transfer.js';

const STORAGE_KEY_LIBRARY = 'kiroku.manga.library';
const STORAGE_KEY_FOLDERS = 'kiroku.manga.folders';
const STORAGE_KEY_SPREAD = 'kiroku.manga.spread_mode';
const STORAGE_KEY_AUTO_FOLDER_ZIP = 'kiroku.manga.auto_folder_zip';
const STORAGE_KEY_SYNC_QUEUE = 'kiroku.manga.sync_queue';
const STORAGE_KEY_LAST_SYNC = 'kiroku.manga.last_sync_time';

const ANNOTATION_COLOR_MAP = {
  'vermilion': '#D94B38',
  'var(--vermilion)': '#D94B38',
  'var(--gold-primary)': '#D94B38',
  'cyan': '#4FBBBC',
  'aqua': '#4FBBBC',
  'var(--industrial-aqua)': '#4FBBBC',
  'var(--electric-cyan)': '#4FBBBC',
  'amber': '#F39120',
  'var(--heat-marker)': '#F39120',
  'jade': '#4EBB7B',
  'green': '#4EBB7B',
  'var(--jade)': '#4EBB7B',
  'paper': '#F5F1E8',
  'white': '#F5F1E8',
  'var(--warm-paper)': '#F5F1E8',
  'black': '#141311',
  'var(--ink-black)': '#141311',
  'crimson': '#D94B38',
  'var(--danger)': '#D94B38'
};

function resolveCanvasColor(color) {
  if (!color) return '#D94B38';
  if (ANNOTATION_COLOR_MAP[color]) return ANNOTATION_COLOR_MAP[color];
  if (color.startsWith('#') || color.startsWith('rgb')) return color;
  if (typeof document !== 'undefined') {
    const match = color.match(/var\((--[^,\)]+)\)/);
    if (match) {
      const val = getComputedStyle(document.documentElement).getPropertyValue(match[1]).trim();
      if (val) return val;
    }
  }
  return '#D94B38';
}

function ensurePdfWorker() {
  if (typeof window !== 'undefined' && window.pdfjsLib && window.pdfjsLib.GlobalWorkerOptions) {
    try {
      const origin = (typeof window.location !== 'undefined' && window.location.origin) ? window.location.origin : '';
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = origin
        ? `${origin}/ui/vendor/pdf.worker.min.js`
        : '/ui/vendor/pdf.worker.min.js';
    } catch (_) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = '/ui/vendor/pdf.worker.min.js';
    }
  }
}

function safeArrayBufferToBase64(buffer) {
  if (!buffer) return '';
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(buffer).toString('base64');
  }
  const bytes = new Uint8Array(buffer);
  const CHUNK_SIZE = 0x8000;
  const chunks = [];
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK_SIZE)));
  }
  return btoa(chunks.join(''));
}

const PACMAN_LOADING_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" version="1.1" class="pacman3351" viewBox="50 0 500 300">
  <style>
    .pacman3351-dot {
      fill: currentColor;
    }
    .pacman3351-open,
    .pacman3351-mouth-top,
    .pacman3351-mouth-bottom {
      fill: currentColor;
    }
    .pacman3351-mouth-top,
    .pacman3351-mouth-bottom {
      animation-duration: 175ms;
      animation-timing-function: linear;
      animation-direction: alternate;
      animation-iteration-count: infinite;
      transform-origin: calc(300px/2) 150px;
    }
    .pacman3351-mouth-top {
      animation-name: rotate3351-counterclockwise;
    }
    .pacman3351-mouth-bottom {
      animation-name: rotate3351-clockwise;
    }
    @keyframes rotate3351-counterclockwise {
      100% {
        transform: rotate(-30deg);
      }
    }
    @keyframes rotate3351-clockwise {
      100% {
        transform: rotate(30deg);
      }
    }
    .pacman3351-dot {
      animation-name: dot3351-motion;
      animation-duration: 600ms;
      animation-timing-function: linear;
      animation-iteration-count: infinite;
    }
    @keyframes dot3351-motion {
      100% {
        transform: translateX(-100px);
      }
    }
  </style>
  <circle class="pacman3351-dot" cx="250" cy="50%" r="10"/>
  <circle class="pacman3351-dot" cx="350" cy="50%" r="10"/>
  <circle class="pacman3351-dot" cx="450" cy="50%" r="10"/>
  <circle class="pacman3351-dot" cx="550" cy="50%" r="10"/>
  <circle class="pacman3351-dot" cx="650" cy="50%" r="10"/>
  <path class="pacman3351-mouth-bottom" d="
    M 150,150
    L 220.4,221.0
    A 100 100 0 0 0 250,150
    Z"/>
  <path class="pacman3351-mouth-top" d="
    M 150,150 
    L 220.4,79.0
    A 100 100 0 0 1 250,150
    Z"/>
  <path class="pacman3351-open" d="
    M 150,150
    L 236.6,100
    A 100 100 0 1 0 236.6,200
    Z"/>
</svg>
`;

function katakanaToHiragana(str) {
  if (!str) return '';
  return str.replace(/[\u30a1-\u30f6]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

function safeCoverUrl(url) {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (/^(blob:|data:image\/|https?:\/\/|\/)/i.test(trimmed)) {
    return trimmed;
  }
  return '';
}

function shouldShowReading(word, reading) {
  if (!reading || !word) return false;
  const cleanWord = String(word).trim();
  const cleanReading = String(reading).trim();
  if (!cleanReading || cleanWord === cleanReading) return false;
  if (katakanaToHiragana(cleanWord) === katakanaToHiragana(cleanReading)) return false;
  // Only show separate pronunciation reading if the word contains Kanji characters
  const hasKanji = /[\u4e00-\u9faf]/.test(cleanWord);
  return hasKanji;
}

function formatDefinitionsHtml(captureData) {
  if (!captureData) return '<span class="text-xs text-muted">No definitions found</span>';

  const rawEntries = Array.isArray(captureData.entries) && captureData.entries.length > 0
    ? captureData.entries
    : (Array.isArray(captureData.dictionary_entries) && captureData.dictionary_entries.length > 0 ? captureData.dictionary_entries : []);

  // 1. If structured dictionary entries exist with senses or meanings
  if (rawEntries.length > 0) {
    const rows = [];
    let senseCounter = 1;
    rawEntries.slice(0, 3).forEach((entry) => {
      const senses = Array.isArray(entry.senses) && entry.senses.length > 0
        ? entry.senses
        : (Array.isArray(entry.meanings) ? entry.meanings.map(m => ({ glosses: [m], parts_of_speech: [] })) : []);

      senses.slice(0, 4).forEach((s) => {
        const glossList = Array.isArray(s.glosses) ? s.glosses : (s.gloss ? [s.gloss] : []);
        const glosses = glossList.join('; ');
        if (!glosses) return;
        const pos = Array.isArray(s.parts_of_speech) ? s.parts_of_speech.join(', ') : (s.parts_of_speech || '');
        rows.push(`
          <div class="manga-popover-def-row">
            <div class="manga-popover-def-meta">
              <span class="manga-popover-def-num font-mono">${senseCounter++}.</span>
              ${pos ? `<span class="manga-popover-def-pos">(${escapeHtml(pos)})</span>` : ''}
            </div>
            <div class="manga-popover-def-text">${escapeHtml(glosses)}</div>
          </div>
        `);
      });
    });
    if (rows.length > 0) {
      return `<div class="manga-popover-defs-list">${rows.join('')}</div>`;
    }
  }

  // 2. Fallback to parsing meaning string by newlines or numbered lines (e.g. "1. ...\n2. ..." or "1. ... 2. ...")
  const meaning = captureData.meaning || '';
  if (meaning) {
    const lines = meaning.split(/(?:\n|\s*(?=\b\d+\.\s+))/).map(l => l.trim()).filter(Boolean);
    if (lines.length > 1) {
      const rows = lines.map((line) => {
        const match = line.match(/^(\d+)\.\s*(.*)$/);
        if (match) {
          return `
            <div class="manga-popover-def-row">
              <div class="manga-popover-def-meta">
                <span class="manga-popover-def-num font-mono">${match[1]}.</span>
              </div>
              <div class="manga-popover-def-text">${escapeHtml(match[2])}</div>
            </div>
          `;
        }
        return `
          <div class="manga-popover-def-row">
            <div class="manga-popover-def-text">${escapeHtml(line)}</div>
          </div>
        `;
      });
      return `<div class="manga-popover-defs-list">${rows.join('')}</div>`;
    }
    return `
      <div class="manga-popover-defs-list">
        <div class="manga-popover-def-row">
          <div class="manga-popover-def-text">${escapeHtml(meaning)}</div>
        </div>
      </div>
    `;
  }

  return '<span class="text-xs text-muted">No definitions found</span>';
}

export class MangaView {
  constructor(router, options = {}) {
    this.router = router;
    this.options = options;
    this.apiClient = options.apiClient || apiClient;
    this.container = null;

    // keepAlive flag so switching tabs does not destroy memory / active open books
    this.keepAlive = true;

    // View state: 'library' or 'reader'
    this.activeMode = 'library';

    // Library & Folders State
    this.books = this.loadLibrary();
    this.library = this.books;
    this.folders = this.loadFolders();
    this.activeFolderId = 'all';

    // Cloud Background Sync State & Queue
    this.isSyncing = false;
    this.syncStatus = 'idle'; // 'idle' | 'syncing' | 'synced' | 'error'
    this.syncProgress = { completed: 0, total: 0 };

    // Modal State
    this.activeModal = null; // 'create_folder' | 'rename_folder' | 'delete_folder' | 'book_menu'
    this.modalContext = null;

    // Spread mode: 'single' or 'double' (like actual manga books)
    this.spreadMode = localStorage.getItem(STORAGE_KEY_SPREAD) === 'double' ? 'double' : 'single';

    // Auto-folder on ZIP upload: auto creates a folder named after the zip and unpacks all volumes inside it
    this.autoFolderZip = localStorage.getItem(STORAGE_KEY_AUTO_FOLDER_ZIP) !== 'false'; // default true

    // Current Book State
    this.currentBook = null;
    this.currentPage = 1;
    this.pageCount = 1;
    this.pdfDoc = null;
    this.cbzZip = null;
    this.cbzImageEntries = [];

    // Canvas & Stage State
    this.currentImage = null;
    this.ocrBoxSelection = null;
    this.isSelecting = false;
    this.selectionStart = null;
    this.isAutoDetecting = false;
    this.detectedBubbles = [];
    this.activeCropDataUrl = null;

    // Study Inspector State (Migaku-Style)
    this.inspectorMode = (typeof window !== 'undefined' && window.innerWidth <= 768) ? 'popover' : 'sidebar'; // 'sidebar' | 'popover'
    this.sidebarVisible = false;
    this.recognizedTokens = [];
    this.activeToken = null;
    this.activeCaptureData = null;

    // Floating Popover State
    this.popoverVisible = false;
    this.popoverAnchor = { x: 0, y: 0 };
    this.recognizedText = '';
    this.lastMinedWord = null;

    // Zoom & Inspection State
    this.zoomScale = 1.0;
    this.zoomMode = 'fit'; // 'fit' | 'width' | 'custom'
    this.selectedBubbleIndex = -1;
    this.isFullscreenFocus = false;
    this._detectTimeoutId = null;

    // Bookmarks & Drawer State
    this.bookmarkDrawerOpen = false;

    // Furigana reading toggle (persisted)
    this.furiganaEnabled = localStorage.getItem('manga_furigana_enabled') !== 'false';

    // Pre-Baked OCR Cloud Cache (key: `${bookId}_p${pageNum}` -> Array<Bubble {box, text}>)
    this.prebakedOcrMap = new Map();
    this.isBakingOcr = false;
    this.cancelBakeRequested = false;

    // Auto-OCR Next-Page Pre-fetching Cache & State
    this.prefetchOcrCache = new Map(); // key: `${bookId}_${pageNum}_${spreadMode}` -> boxes
    this.bubbleCache = new Map(); // key: `${bookId}_p${pageNum}_${spreadMode}` -> boxes
    this.ocrTextCache = new Map(); // key: cropKey -> recognized text
    this._tokenizeCache = new Map(); // key: normalizedSentence -> merged tokens
    this._lookupCache = new Map(); // key: term -> normalized lookup/capture payload
    this._ocrSeq = 0;
    this._inspectSeq = 0;
    this._renderSeq = 0;
    this._activeOcrAbort = null;
    this._activeLookupAbort = null;
    this._activePrefetchAbort = null;
    this._activePdfRenderTasks = [];
    this._blobRevokeTimers = new Set();
    this._resizeObserver = null;
    this._resizeRafId = null;
    this.activeTokenIndex = -1;
    this.prefetchTimeout = null;
    this.isPrefetching = false;
    this._saveLibraryDebounceTimer = null;
    this._panRafId = null;

    // Active Interaction Tool: 'move' (pan) | 'select' (OCR box) | 'draw' (pencil) | 'eraser'
    this.activeTool = 'move';
    this.annotationColor = 'var(--vermilion)';
    this.annotationLineWidth = 4;
    this.isDrawing = false;
    this.currentStroke = null;
    this.pageAnnotationsMap = new Map(); // key: `${bookId}_p${pageNum}` -> strokes array
    this.annotationRedoMap = new Map(); // key: `${bookId}_p${pageNum}` -> undone strokes array
    this.cloudBooks = [];
    this.isPanning = false;
    this.panStartX = 0;
    this.panStartY = 0;
    this.panStartScrollLeft = 0;
    this.panStartScrollTop = 0;
    this.isSpacePressed = false;
    this.lastWheelPageTurnTime = 0;
    this.lastWheelZoomTime = 0;

    // Key & Mouse event bindings
    this.boundKeyHandler = (e) => this.handleKeyDown(e);
    this.boundKeyUpHandler = (e) => this.handleKeyUp(e);
    this.boundMouseMoveHandler = (e) => this.handleMouseMove(e);
    this.boundMouseUpHandler = (e) => this.handleMouseUp(e);
    this.activePointers = new Map();
    this.pinchInitialDistance = null;
    this.pinchInitialZoom = null;
    this.boundPointerMoveHandler = (e) => this.handlePointerMove(e);
    this.boundPointerUpHandler = (e) => this.handlePointerUp(e);
    this.boundPointerCancelHandler = (e) => this.handlePointerCancel(e);
    this.boundOnlineHandler = () => this.flushSyncOutbox();
    this.boundVisibilityHandler = () => {
      if (typeof document === 'undefined') return;
      if (document.visibilityState === 'hidden') {
        if (this.activeMode === 'reader') this._readerWasHidden = true;
      } else if (document.visibilityState === 'visible') {
        this.flushSyncOutbox();
        if (this._readerWasHidden && this.activeMode === 'reader' && this.currentBook) {
          this._readerWasHidden = false;
          this.renderCurrentPage();
        }
      }
    };
    this.boundCardsSyncedHandler = () => {
      if (this._handlingCloudSyncRequest) return;
      this.fetchCloudBooks().catch(() => {});
      this.resumePendingSync();
    };
    this.boundCloudSyncRequestHandler = (e) => {
      const p = (async () => {
        this._handlingCloudSyncRequest = true;
        try {
          await this.syncAllToCloud();
        } finally {
          this._handlingCloudSyncRequest = false;
        }
      })();
      if (Array.isArray(e?.detail?.promises)) {
        e.detail.promises.push(p);
      }
    };
    this.boundResizeHandler = () => this._scheduleOverlayResizeSync();
    this.interactionState = 'idle';
    this.pointerEventSupported = false;
    this._isFlushingOutbox = false;
    this._pendingBubbleTap = null;
    this._suppressBubbleClickUntil = 0;

    this.flushSyncOutbox();

    // PWA manga import event listener (File Handling API & Web Share Target)
    this.boundPwaMangaHandler = async (e) => {
      if (e?.detail?.files?.length) {
        await this.openFiles(e.detail.files);
      }
    };
  }

  _setBoundedCache(map, key, value, maxEntries = 100) {
    if (!map) return;
    if (map.has(key)) {
      map.delete(key);
    } else if (map.size >= maxEntries) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) {
        map.delete(oldestKey);
      }
    }
    map.set(key, value);
  }

  _scheduleOverlayResizeSync() {
    if (this.activeMode !== 'reader' || !this.container) return;
    if (this.interactionState === 'two-pointer' || this.pinchInitialDistance) return;
    if (this._resizeRafId) return;
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb) => setTimeout(cb, 16);
    this._resizeRafId = raf(() => {
      this._resizeRafId = null;
      if (this.activeMode !== 'reader' || !this.container) return;
      if (this.interactionState === 'two-pointer' || this.pinchInitialDistance) return;
      if (this.zoomMode === 'width' || this.zoomMode === 'custom' || this.zoomMode === 'fit') {
        this.applyZoom();
      } else if (this.detectedBubbles.length > 0) {
        this.renderBubbleOverlays();
      }
    });
  }

  _clampCanvasDimensions(width, height, maxArea = null, maxDim = null) {
    const isMobileEnv = typeof window !== 'undefined' && (
      window.innerWidth <= 1024 ||
      (typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent || ''))
    );
    const effectiveMaxArea = Number.isFinite(maxArea) && maxArea > 0 ? maxArea : (isMobileEnv ? 4000000 : 12000000);
    const effectiveMaxDim = Number.isFinite(maxDim) && maxDim > 0 ? maxDim : (isMobileEnv ? 2560 : 4096);
    const w = Math.max(1, Number(width) || 1);
    const h = Math.max(1, Number(height) || 1);
    let scale = 1;
    if (w > effectiveMaxDim || h > effectiveMaxDim) {
      scale = Math.min(scale, effectiveMaxDim / w, effectiveMaxDim / h);
    }
    const area = (w * scale) * (h * scale);
    if (area > effectiveMaxArea) {
      scale *= Math.sqrt(effectiveMaxArea / area);
    }
    return {
      width: Math.max(1, Math.floor(w * scale)),
      height: Math.max(1, Math.floor(h * scale)),
      scale
    };
  }

  _cancelActivePdfRenders() {
    if (Array.isArray(this._activePdfRenderTasks) && this._activePdfRenderTasks.length > 0) {
      for (const task of this._activePdfRenderTasks) {
        try { task?.cancel?.(); } catch (_) {}
      }
      this._activePdfRenderTasks = [];
    }
  }

  _cleanupReaderResources() {
    this._renderSeq += 1;
    this._ocrSeq += 1;
    this._inspectSeq += 1;
    this._cancelActivePdfRenders();
    if (this._activeOcrAbort) {
      try { this._activeOcrAbort.abort(); } catch (_) {}
      this._activeOcrAbort = null;
    }
    if (this._activeLookupAbort) {
      try { this._activeLookupAbort.abort(); } catch (_) {}
      this._activeLookupAbort = null;
    }
    if (this._activePrefetchAbort) {
      try { this._activePrefetchAbort.abort(); } catch (_) {}
      this._activePrefetchAbort = null;
    }
    if (this._activeDetectAbort) {
      try { this._activeDetectAbort.abort(); } catch (_) {}
      this._activeDetectAbort = null;
    }
    this.isAutoDetecting = false;
    if (this.prefetchTimeout) {
      clearTimeout(this.prefetchTimeout);
      this.prefetchTimeout = null;
    }
    this.isPrefetching = false;
    if (this._detectTimeoutId) {
      clearTimeout(this._detectTimeoutId);
      this._detectTimeoutId = null;
    }
    if (this._resizeObserver) {
      try { this._resizeObserver.disconnect(); } catch (_) {}
      this._resizeObserver = null;
    }
    if (this._canvasResizeObserver) {
      try { this._canvasResizeObserver.disconnect(); } catch (_) {}
      this._canvasResizeObserver = null;
    }
    if (this.boundLibraryDragOver && this.container) {
      this.container.removeEventListener('dragover', this.boundLibraryDragOver);
    }
    if (this.boundLibraryDrop && this.container) {
      this.container.removeEventListener('drop', this.boundLibraryDrop);
    }
    if (this._resizeRafId) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._resizeRafId);
      else clearTimeout(this._resizeRafId);
      this._resizeRafId = null;
    }
    if (this._blobRevokeTimers.size > 0) {
      for (const timerId of this._blobRevokeTimers) {
        clearTimeout(timerId);
      }
      this._blobRevokeTimers.clear();
    }
    if (this.pdfDoc) {
      try { this.pdfDoc.destroy?.(); } catch (_) {}
      this.pdfDoc = null;
    }
    this.cbzZip = null;
    this.cbzImageEntries = [];
    this.currentImage = null;
    this.activeCropDataUrl = null;
    this.recognizedTokens = [];
    this.activeToken = null;
    this.activeTokenIndex = -1;
    this.activeCaptureData = null;
    this.recognizedText = '';
    this.detectedBubbles = [];
    this.selectedBubbleIndex = -1;
    this._currentSpreadLeftPageWidth = 0;
    this.isPanning = false;
    this.isSpacePressed = false;
    this.isSelecting = false;
    this.isDrawing = false;
    this.currentStroke = null;
    this.activePointers.clear();
  }

  triggerHaptic(type = 'light') {
    if (typeof window === 'undefined') return false;
    try {
      if (window.webAPI?.haptic?.trigger) {
        return Boolean(window.webAPI.haptic.trigger(type));
      }
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        let pattern = 12;
        if (type === 'medium') pattern = 22;
        else if (type === 'heavy') pattern = 40;
        else if (type === 'success') pattern = [15, 30, 20];
        return Boolean(navigator.vibrate(pattern));
      }
      if (window.desktopAPI?.haptic?.trigger) {
        return Boolean(window.desktopAPI.haptic.trigger(type));
      }
    } catch (_) {}
    return false;
  }

  loadLibrary() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_LIBRARY);
      const list = raw ? JSON.parse(raw) : [];
      const books = list.map(b => ({
        ...b,
        ocrCached: Boolean(b.ocrCached),
        ocrPageCount: Number(b.ocrPageCount || 0),
        bubbleDisplay: b.bubbleDisplay || 'show',
        bookmarks: Array.isArray(b.bookmarks) ? b.bookmarks : []
      }));
      this._coversLoadPromise = Promise.resolve().then(() => this.loadBookCoversFromStorage(books));
      return books;
    } catch {
      return [];
    }
  }

  _applyBookCoverToDom(book) {
    if (!this.container || !book?.id || !book?.coverUrl) return;
    const safeUrl = safeCoverUrl(book.coverUrl);
    if (!safeUrl) return;
    const escapedId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(book.id)
      : String(book.id).replace(/"/g, '\\"');
    const card = this.container.querySelector(`.manga-book-card[data-book-id="${escapedId}"]`);
    if (!card) return;
    const existingImg = card.querySelector('.manga-book-cover-img');
    if (existingImg) {
      existingImg.src = safeUrl;
      return;
    }
    const placeholder = card.querySelector('.manga-book-cover-placeholder');
    if (placeholder) {
      const img = document.createElement('img');
      img.src = safeUrl;
      img.className = `manga-book-cover-img${book.isCloudOnly ? ' manga-book-cover-grayscale' : ''}`;
      img.alt = book.title || '';
      placeholder.replaceWith(img);
    }
  }

  async _persistGeneratedCover(book, canvas, coverVersion = 2) {
    if (!book || !canvas) return;
    if (typeof canvas.toBlob === 'function') {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.88));
      if (blob) {
        await storeBookCover(book.id, blob);
        if (book._objectCoverUrl) URL.revokeObjectURL(book._objectCoverUrl);
        book._objectCoverUrl = URL.createObjectURL(blob);
        book.coverUrl = book._objectCoverUrl;
        book.coverVersion = coverVersion;
        this.saveLibrary();
        this._applyBookCoverToDom(book);
        return;
      }
    }
    let dataUrl = '';
    try {
      dataUrl = canvas.toDataURL('image/webp', 0.9);
      if (!dataUrl || !dataUrl.startsWith('data:image/webp')) {
        dataUrl = canvas.toDataURL('image/jpeg', 0.9);
      }
    } catch {
      dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    }
    await storeBookCover(book.id, dataUrl);
    book.coverUrl = dataUrl;
    book.coverVersion = coverVersion;
    this.saveLibrary();
    this._applyBookCoverToDom(book);
  }

  async loadBookCoversFromStorage(targetBooks = this.books) {
    const list = Array.isArray(targetBooks) ? targetBooks : (this.books || []);
    await Promise.all(list.map(async (b) => {
      if (!b?.id) return;
      const hasLiveCover = Boolean(b.coverUrl) && (!b.coverUrl.startsWith('blob:') || Boolean(b._objectCoverUrl));
      if (hasLiveCover) return;
      try {
        const cover = await getBookCover(b.id);
        if (cover) {
          if (cover instanceof Blob) {
            if (b._objectCoverUrl) URL.revokeObjectURL(b._objectCoverUrl);
            b._objectCoverUrl = URL.createObjectURL(cover);
            b.coverUrl = b._objectCoverUrl;
          } else if (typeof cover === 'string') {
            b.coverUrl = cover;
          }
          this._applyBookCoverToDom(b);
        }
      } catch (_) {}
    }));
  }

  async rehydrateLibraryFromStorage() {
    try {
      const stored = await getAllStoredBooksMetadata();
      if (!Array.isArray(stored) || stored.length === 0) return;

      let changed = false;
      for (const item of stored) {
        const bookId = item.bookId || item.id;
        if (!bookId) continue;
        const exists = this.books.some(b => b.id === bookId);
        if (!exists) {
          this.books.push({
            id: bookId,
            title: item.title || item.fileName || 'Imported Manga',
            type: item.type || (/\.(cbz|zip)$/i.test(String(item.fileName || '')) ? 'cbz' : 'pdf'),
            folderId: item.folderId || 'default',
            pageCount: item.pageCount || 1,
            currentPage: item.currentPage || 1,
            coverUrl: item.coverUrl || '',
            coverVersion: 1,
            bookmarks: [],
            updatedAt: item.updatedAt || Date.now()
          });
          changed = true;
        }
      }

      if (changed) {
        this.saveLibrary(true);
        if (this.activeMode === 'library') {
          this.render();
        }
      }
    } catch (err) {
      console.warn('[MangaView] Rehydrate library notice:', err);
    }
  }

  saveLibrary(immediate = false) {
    const doSave = () => {
      try {
        const meta = this.books.map(b => {
          // Do not persist large base64 or blob: URLs into localStorage
          const safeCover = (b.coverUrl && !b.coverUrl.startsWith('blob:') && b.coverUrl.length < 5000) ? b.coverUrl : '';
          return {
            id: b.id,
            title: b.title,
            filename: b.filename || '',
            type: b.type,
            size: Number(b.size || 0),
            folderId: b.folderId || 'default',
            pageCount: b.pageCount,
            totalPages: b.totalPages || b.pageCount || 1,
            currentPage: b.currentPage || 1,
            coverUrl: safeCover,
            coverVersion: b.coverVersion || 1,
            ocrCached: Boolean(b.ocrCached),
            ocrPageCount: Number(b.ocrPageCount || 0),
            bubbleDisplay: b.bubbleDisplay || 'show',
            bookmarks: Array.isArray(b.bookmarks) ? b.bookmarks : [],
            isCloudOnly: Boolean(b.isCloudOnly),
            has_file: b.has_file,
            syncedAt: b.syncedAt || 0,
            lastRead: b.lastRead || 0,
            updatedAt: b.updatedAt || Date.now()
          };
        });
        try {
          localStorage.setItem(STORAGE_KEY_LIBRARY, JSON.stringify(meta));
        } catch (quotaErr) {
          if (quotaErr && (quotaErr.name === 'QuotaExceededError' || quotaErr.code === 22)) {
            // Omit heavy data URL covers to ensure vital book index, reading progress & bookmarks persist
            const safeMeta = meta.map(b => ({ ...b, coverUrl: '' }));
            localStorage.setItem(STORAGE_KEY_LIBRARY, JSON.stringify(safeMeta));
          } else {
            throw quotaErr;
          }
        }
      } catch (e) {
        console.warn('[MangaView] Failed to save library to storage:', e);
      }
    };

    if (immediate) {
      if (this._saveLibraryDebounceTimer) {
        clearTimeout(this._saveLibraryDebounceTimer);
        this._saveLibraryDebounceTimer = null;
      }
      doSave();
      return;
    }

    if (this._saveLibraryDebounceTimer) clearTimeout(this._saveLibraryDebounceTimer);
    this._saveLibraryDebounceTimer = setTimeout(() => {
      this._saveLibraryDebounceTimer = null;
      doSave();
    }, 400);
  }

  loadFolders() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_FOLDERS);
      if (raw) return JSON.parse(raw);
    } catch {
      // ignore
    }
    return [
      { id: 'default', name: 'Textbooks' },
      { id: 'manga', name: 'Manga & Comics' },
      { id: 'stories', name: 'Short Stories' }
    ];
  }

  saveFolders() {
    try {
      localStorage.setItem(STORAGE_KEY_FOLDERS, JSON.stringify(this.folders));
    } catch (e) {
      console.warn('[MangaView] Failed to save folders:', e);
    }
  }

  _attachGlobalListeners() {
    this._detachGlobalListeners();
    window.addEventListener('keydown', this.boundKeyHandler);
    window.addEventListener('keyup', this.boundKeyUpHandler);
    window.addEventListener('mousemove', this.boundMouseMoveHandler);
    window.addEventListener('mouseup', this.boundMouseUpHandler);
    window.addEventListener('pointermove', this.boundPointerMoveHandler);
    window.addEventListener('pointerup', this.boundPointerUpHandler);
    window.addEventListener('pointercancel', this.boundPointerCancelHandler);
    window.addEventListener('resize', this.boundResizeHandler);
    window.addEventListener('online', this.boundOnlineHandler);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.boundVisibilityHandler);
    }
  }

  _attachSyncListeners() {
    window.removeEventListener('kiroku:cards-synced', this.boundCardsSyncedHandler);
    window.addEventListener('kiroku:cards-synced', this.boundCardsSyncedHandler);
    window.removeEventListener('kiroku:cloud-sync-requested', this.boundCloudSyncRequestHandler);
    window.addEventListener('kiroku:cloud-sync-requested', this.boundCloudSyncRequestHandler);
  }

  _detachSyncListeners() {
    window.removeEventListener('kiroku:cards-synced', this.boundCardsSyncedHandler);
    window.removeEventListener('kiroku:cloud-sync-requested', this.boundCloudSyncRequestHandler);
  }

  _detachGlobalListeners() {
    window.removeEventListener('keydown', this.boundKeyHandler);
    window.removeEventListener('keyup', this.boundKeyUpHandler);
    window.removeEventListener('mousemove', this.boundMouseMoveHandler);
    window.removeEventListener('mouseup', this.boundMouseUpHandler);
    window.removeEventListener('pointermove', this.boundPointerMoveHandler);
    window.removeEventListener('pointerup', this.boundPointerUpHandler);
    window.removeEventListener('pointercancel', this.boundPointerCancelHandler);
    window.removeEventListener('resize', this.boundResizeHandler);
    window.removeEventListener('online', this.boundOnlineHandler);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.boundVisibilityHandler);
    }
    if (this._docAnnotateCloseHandler && typeof document !== 'undefined') {
      document.removeEventListener('click', this._docAnnotateCloseHandler);
      this._docAnnotateCloseHandler = null;
    }
  }

  async mount(container) {
    this.container = container;
    this.render();
    this._attachGlobalListeners();
    this._attachSyncListeners();
    window.removeEventListener('kiroku:pwa-manga-import', this.boundPwaMangaHandler);
    window.addEventListener('kiroku:pwa-manga-import', this.boundPwaMangaHandler);
    requestPersistentStorage().catch(() => {});
    this.rehydrateLibraryFromStorage().catch(() => {});
    this.checkSharedMangaPayload();
    this.resumePendingSync();
    this.fetchCloudBooks().catch(() => {});
  }

  onShow() {
    this._attachGlobalListeners();
    this.checkSharedMangaPayload();
    this.fetchCloudBooks().catch(() => {});
    if (this.activeMode === 'reader' && this.currentBook) {
      const viewContainer = this.container?.closest('#view-container') || document.getElementById('view-container');
      if (viewContainer) {
        viewContainer.classList.add('manga-reader-active');
      }
      if (typeof document !== 'undefined' && document.body) {
        document.body.classList.add('manga-reader-active');
      }
      this.renderCurrentPage();
    }
  }

  onHide() {
    this.closePopover();
    this.closeModal();
    if (this.isFullscreenFocus) {
      this.toggleFullscreenFocus(false);
    }
    if (this.activeMode === 'reader') {
      this.exitReaderToLibrary();
    }
    this._detachGlobalListeners();
    if (this._panRafId) {
      cancelAnimationFrame(this._panRafId);
      this._panRafId = null;
    }
    if (this._detectTimeoutId) {
      clearTimeout(this._detectTimeoutId);
      this._detectTimeoutId = null;
    }
    const viewContainer = this.container?.closest('#view-container') || document.getElementById('view-container');
    if (viewContainer) {
      viewContainer.classList.remove('manga-reader-active');
    }
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.remove('manga-reader-active');
      document.body.classList.remove('manga-fullscreen-active');
    }
  }

  unmount() {
    if (this.isFullscreenFocus) {
      this.toggleFullscreenFocus(false);
    }
    if (this._fullScreenCleanup) {
      this._fullScreenCleanup();
      this._fullScreenCleanup = null;
    }
    if (this._saveLibraryDebounceTimer) {
      clearTimeout(this._saveLibraryDebounceTimer);
      this._saveLibraryDebounceTimer = null;
    }
    if (this._panRafId) {
      cancelAnimationFrame(this._panRafId);
      this._panRafId = null;
    }
    if (this._canvasResizeObserver) {
      this._canvasResizeObserver.disconnect();
      this._canvasResizeObserver = null;
    }
    this._cleanupReaderResources();
    this._detachGlobalListeners();
    this._detachSyncListeners();
    if (Array.isArray(this.books)) {
      for (const b of this.books) {
        if (b && b._objectCoverUrl) {
          try { URL.revokeObjectURL(b._objectCoverUrl); } catch (_) {}
          if (b.coverUrl === b._objectCoverUrl) b.coverUrl = '';
          b._objectCoverUrl = null;
        }
      }
    }
    if (this.boundLibraryDragOver && this.container) {
      this.container.removeEventListener('dragover', this.boundLibraryDragOver);
    }
    if (this.boundLibraryDrop && this.container) {
      this.container.removeEventListener('drop', this.boundLibraryDrop);
    }
    if (this.boundMouseBackHandler) {
      window.removeEventListener('mouseup', this.boundMouseBackHandler);
      window.removeEventListener('auxclick', this.boundMouseBackHandler);
      this.boundMouseBackHandler = null;
    }
    if (this.boundPopStateHandler) {
      window.removeEventListener('popstate', this.boundPopStateHandler);
      this.boundPopStateHandler = null;
    }
    window.removeEventListener('kiroku:pwa-manga-import', this.boundPwaMangaHandler);
    const viewContainer = this.container?.closest('#view-container') || document.getElementById('view-container');
    if (viewContainer) {
      viewContainer.classList.remove('manga-reader-active');
    }
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.remove('manga-reader-active');
      document.body.classList.remove('manga-fullscreen-active');
    }
    if (this.container) {
      this.container.innerHTML = '';
      this.container = null;
    }
  }

  /**
   * Check for manga files received via PWA Web Share Target (POST /?action=share-target)
   * which are cached in CacheStorage by service-worker.js.
   */
  async checkSharedMangaPayload() {
    if (typeof window === 'undefined') return;

    // Check for share error in URL parameters
    try {
      const url = new URL(window.location.href);
      const shareErr = url.searchParams.get('share_error');
      if (shareErr) {
        this.showToast(`Import error: ${decodeURIComponent(shareErr)}`, 5000);
        url.searchParams.delete('share_error');
        window.history.replaceState(null, '', url.pathname + url.search + url.hash);
      }
    } catch (_) {}

    if (!('caches' in window)) return;
    try {
      const cache = await caches.open('kiroku-shared-manga');
      const keys = await cache.keys();
      const filesToOpen = [];

      for (const req of keys) {
        const urlStr = req.url || '';
        if (urlStr.includes('/_shared_manga')) {
          const match = await cache.match(req);
          if (match) {
            await cache.delete(req);
            const blob = await match.blob();
            const rawFilename = match.headers.get('X-Manga-Filename');
            let filename = 'shared_manga.pdf';
            if (rawFilename) {
              try {
                filename = decodeURIComponent(rawFilename);
              } catch (_) {
                filename = rawFilename;
              }
            }
            let file;
            if (typeof File !== 'undefined') {
              file = new File([blob], filename, { type: blob.type || 'application/pdf' });
            } else {
              file = blob;
              file.name = filename;
            }
            filesToOpen.push(file);
          }
        }
      }

      if (filesToOpen.length > 0) {
        if (window.location.hash === '#manga-shared') {
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
        }
        await this.openFiles(filesToOpen);
      }
    } catch (err) {
      console.warn('[MangaView] checkSharedMangaPayload error:', err);
      this.showToast(`Failed to open shared manga file: ${err?.message || err}`, 5000);
    }
  }

  render() {
    if (!this.container) return;
    if (this.activeMode === 'library') {
      this.renderLibraryView();
    } else {
      this.renderReaderView();
    }
  }

  /* -------------------------------------------------------------------------
   * Library / Bookshelf View with Folders & Management
   * ------------------------------------------------------------------------- */
  renderLibraryView() {
    const viewContainer = this.container?.closest('#view-container') || document.getElementById('view-container');
    if (viewContainer) {
      viewContainer.classList.remove('manga-reader-active');
    }
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.remove('manga-reader-active');
      document.body.classList.remove('manga-fullscreen-active');
    }

    let activeBooks = this.activeFolderId === 'all'
      ? this.books
      : this.books.filter(b => (b.folderId || 'default') === this.activeFolderId);

    // Natural alphanumerical sort by title so Volume 1 comes before Volume 15
    activeBooks = [...activeBooks].sort((a, b) => {
      const tA = a.title || a.filename || '';
      const tB = b.title || b.filename || '';
      return tA.localeCompare(tB, undefined, { numeric: true, sensitivity: 'base' });
    });

    const allCount = this.books.length;
    const folderPills = [
      { id: 'all', name: 'All Books', count: allCount },
      ...this.folders.map(f => ({
        id: f.id,
        name: f.name,
        count: this.books.filter(b => (b.folderId || 'default') === f.id).length
      }))
    ].map(f => `
      <div class="manga-folder-pill ${this.activeFolderId === f.id ? 'is-active' : ''}" data-folder-id="${escapeHtml(f.id)}">
        <span class="manga-folder-name">${escapeHtml(f.name)}</span>
        <span class="manga-folder-count">(${f.count})</span>
        ${f.id !== 'all' ? `
          <button type="button" class="manga-folder-action-btn btn-folder-rename" data-folder-id="${escapeHtml(f.id)}" title="Rename Folder">
            <svg viewBox="0 0 24 24" width="10" height="10" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>
          </button>
          <button type="button" class="manga-folder-action-btn btn-folder-delete" data-folder-id="${escapeHtml(f.id)}" title="Delete Folder">
            <svg viewBox="0 0 24 24" width="10" height="10" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
          </button>
        ` : ''}
      </div>
    `).join('');

    const bookCards = activeBooks.map(b => {
      const percent = b.pageCount > 0 ? Math.round((b.currentPage / b.pageCount) * 100) : 0;
      const bookmarks = Array.isArray(b.bookmarks) ? b.bookmarks : [];
      const latestBookmark = bookmarks.length > 0 ? bookmarks[bookmarks.length - 1] : null;
      const isCloudOnly = Boolean(b.isCloudOnly);
      return `
        <div class="manga-book-card ${isCloudOnly ? 'is-cloud-only' : ''}" data-book-id="${escapeHtml(b.id)}">
          <div class="manga-book-cover-wrap">
            ${safeCoverUrl(b.coverUrl)
              ? `<img src="${escapeHtml(safeCoverUrl(b.coverUrl))}" class="manga-book-cover-img ${isCloudOnly ? 'manga-book-cover-grayscale' : ''}" alt="${escapeHtml(b.title)}">`
              : `<div class="manga-book-cover-placeholder manga-book-cover-grey-cloud">
                   <div class="manga-grey-cloud-icon">
                     <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor">
                       <path d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM17 13l-5 5-5-5h3V9h4v4h3z"/>
                     </svg>
                   </div>
                   <div class="manga-grey-cloud-title">${escapeHtml(b.title)}</div>
                   <div class="manga-grey-cloud-type">${escapeHtml((b.type || 'PDF').toUpperCase())}</div>
                 </div>`}
            ${isCloudOnly ? `
              <div class="manga-book-cloud-badge" title="Stored in Cloud (Tap to open or download)">
                <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor">
                  <path d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z"/>
                </svg>
                <span>Cloud</span>
              </div>
            ` : (b.syncedAt ? `
              <div class="manga-book-synced-badge" title="Synced to Cloud">
                <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor">
                  <path d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM10 17l-3.5-3.5 1.41-1.41L10 14.17l5.09-5.09L16.5 10.5 10 17z"/>
                </svg>
              </div>
            ` : '')}
            ${b.ocrCached ? `
              <div class="manga-book-ocr-badge" title="OCR Pre-baked & Ready">
                <svg viewBox="0 0 24 24" width="10" height="10" fill="currentColor">
                  <path d="M20 2H4c-1.1 0-1.99.9-1.99 2L2 22l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zM6 9h12v2H6V9zm8 5H6v-2h8v2zm4-6H6V6h12v2z"/>
                </svg>
                OCR
              </div>
            ` : ''}
            <button type="button" class="manga-card-bookmark-btn ${latestBookmark ? 'has-bookmark is-active' : ''}" data-book-id="${escapeHtml(b.id)}" title="${latestBookmark ? `Jump to Bookmark (Page ${latestBookmark.page})` : `Resume from Page ${b.currentPage || 1}`}">
              <svg class="manga-bookmark-svg" viewBox="0 0 24 24" width="15" height="15">
                <path class="manga-bookmark-ribbon" d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>
              </svg>
            </button>
            <div class="manga-book-progress-badge">${percent}%</div>
          </div>
          <div class="manga-book-info">
            <div class="manga-book-title-row">
              <div class="manga-book-title" title="${escapeHtml(b.title)}">${escapeHtml(b.title)}</div>
              <button type="button" class="manga-book-more-btn" data-book-id="${escapeHtml(b.id)}" title="Book Options">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z"/></svg>
              </button>
            </div>
            <div class="manga-book-meta">Page ${b.currentPage || 1} of ${b.pageCount || '?'}</div>
          </div>
        </div>
      `;
    }).join('');

    // Dropzone card inside grid
    const dropzoneCard = `
      <div class="manga-library-dropzone-card" id="manga-library-dropzone" role="button" tabindex="0" title="Tap to select from device or drop files">
        <div class="manga-dropzone-label cursor-pointer">
          <svg viewBox="0 0 24 24" width="32" height="32" fill="currentColor" class="manga-dropzone-icon">
            <path d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM14 13v4h-4v-4H7l5-5 5 5h-3z"/>
          </svg>
          <div class="text-xs font-bold mt-2 text-center text-warm-paper">Upload Manga / PDF</div>
          <div class="text-xs text-muted text-center mt-1">Tap to select or drop files (PDF, CBZ, ZIP)</div>
        </div>
        <input type="file" id="manga-library-file-input" class="manga-file-input-hidden" accept=".pdf,.cbz,.zip,.cbr,application/pdf,application/zip,application/x-zip-compressed,application/x-cbz,application/x-cbr,application/octet-stream,image/*" multiple />
      </div>
    `;

    this.container.innerHTML = `
      <div class="manga-viewer-container">
        <div class="manga-header-row grammar-header-row">
          <div class="grammar-brand-header" aria-label="Manga マンガ">
            <h1 class="grammar-word-title">
              <span class="hero-letter">M</span><span class="hero-letter">A</span><span class="hero-letter">N</span><span class="hero-letter">G</span><span class="hero-letter">A</span>
            </h1>
            <span class="grammar-word-kanji">
              <span class="hero-letter">マ</span><span class="hero-letter">ン</span><span class="hero-letter">ガ</span>
            </span>
          </div>
          <div class="manga-toolbar">
            <button type="button" class="tactile-btn ${this.autoFolderZip ? 'tactile-btn-gold' : 'tactile-btn-ghost'} tactile-btn-sm" id="btn-toggle-auto-folder-zip" title="Auto-create folder for ZIP archives containing multiple volumes">
              <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor">
                <path d="M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/>
              </svg>
              <span id="label-toggle-auto-folder-zip">Auto-folder ZIPs: ${this.autoFolderZip ? 'ON' : 'OFF'}</span>
            </button>
            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm" id="btn-add-folder" title="Create New Folder">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M20 6h-8l-2-2H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2zm0 12H4V8h16v10zm-7-1h2v-3h3v-2h-3V9h-2v3h-3v2h3z"/></svg>
              <span>New Folder</span>
            </button>
            <button type="button" class="tactile-btn tactile-btn-primary tactile-btn-sm cursor-pointer manga-add-btn" id="btn-add-manga" title="Upload manga or PDF from this device">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>
              <span>Upload Manga</span>
            </button>
          </div>
        </div>

        <div class="manga-library-stage">
          <!-- Folder Filter Strip -->
          <div class="manga-folders-strip" id="manga-folders-strip">
            ${folderPills}
          </div>

          <!-- Bookshelf Grid: Real Books + Compact Dropzone on the Right -->
          <div class="manga-bookshelf-section mt-2">
            <div class="manga-section-title">
              <span>Books</span>
              <span class="manga-book-count">(${activeBooks.length})</span>
            </div>
            <div class="manga-bookshelf-grid">
              ${bookCards}
              ${dropzoneCard}
            </div>
          </div>
        </div>

        <!-- Custom Tactile Modal Host -->
        <div id="manga-modal-host" style="display: none;"></div>

        <!-- Pacman Loading Overlay -->
        <div class="manga-loading-overlay" id="manga-loading-overlay" style="display: none;">
          <div class="manga-loading-card">
            <div class="manga-loading-pacman-wrap">
              ${PACMAN_LOADING_SVG}
            </div>
            <div class="manga-loading-text" id="manga-loading-status-text">Loading manga volume...</div>
            <div class="manga-loading-subtext" id="manga-loading-subtext">Reading pages into memory</div>
          </div>
        </div>
      </div>
    `;

    this.setupLibraryEvents();
    this.refreshLibraryCoversIfNeeded();

    if (this.bakeModalMinimized && this.isBakingOcr) {
      const activeBook = this.books.find(b => b.id === this.activeBakeBookId);
      this.renderBakeTopBar(activeBook);
    }
  }

  setupLibraryEvents() {
    const btnToggleZip = this.container.querySelector('#btn-toggle-auto-folder-zip');
    btnToggleZip?.addEventListener('click', () => {
      this.autoFolderZip = !this.autoFolderZip;
      localStorage.setItem(STORAGE_KEY_AUTO_FOLDER_ZIP, this.autoFolderZip ? 'true' : 'false');
      this.render();
    });

    const fileInput = this.container.querySelector('#manga-library-file-input');
    fileInput?.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      if (files.length > 0) {
        await this.openFiles(files);
        fileInput.value = '';
      }
    });

    const btnAddManga = this.container.querySelector('#btn-add-manga');
    btnAddManga?.addEventListener('click', (e) => {
      e.preventDefault();
      fileInput?.click();
    });

    const dropzone = this.container.querySelector('#manga-library-dropzone');
    dropzone?.addEventListener('click', (e) => {
      if (e.target !== fileInput) {
        fileInput?.click();
      }
    });
    dropzone?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fileInput?.click();
      }
    });
    dropzone?.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('is-dragover');
    });
    dropzone?.addEventListener('dragleave', () => {
      dropzone.classList.remove('is-dragover');
    });
    dropzone?.addEventListener('drop', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropzone.classList.remove('is-dragover');
      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length > 0) await this.openFiles(files);
    });

    // Whole view drop listener: dropping anywhere in Manga view opens the file safely
    if (!this.boundLibraryDragOver) {
      this.boundLibraryDragOver = (e) => {
        e.preventDefault();
      };
    }
    if (!this.boundLibraryDrop) {
      this.boundLibraryDrop = async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const files = Array.from(e.dataTransfer?.files || []);
        if (files.length > 0) await this.openFiles(files);
      };
    }
    this.container.removeEventListener('dragover', this.boundLibraryDragOver);
    this.container.addEventListener('dragover', this.boundLibraryDragOver);
    this.container.removeEventListener('drop', this.boundLibraryDrop);
    this.container.addEventListener('drop', this.boundLibraryDrop);

    // Folder navigation & actions
    const foldersStrip = this.container.querySelector('#manga-folders-strip');
    foldersStrip?.addEventListener('click', (e) => {
      const renameBtn = e.target.closest('.btn-folder-rename');
      if (renameBtn && renameBtn.dataset.folderId) {
        e.stopPropagation();
        this.openRenameFolderModal(renameBtn.dataset.folderId);
        return;
      }

      const deleteBtn = e.target.closest('.btn-folder-delete');
      if (deleteBtn && deleteBtn.dataset.folderId) {
        e.stopPropagation();
        this.handleDeleteFolder(deleteBtn.dataset.folderId);
        return;
      }

      const pill = e.target.closest('.manga-folder-pill');
      if (pill && pill.dataset.folderId) {
        this.activeFolderId = pill.dataset.folderId;
        this.render();
      }
    });

    // Create New Folder
    const btnAddFolder = this.container.querySelector('#btn-add-folder');
    btnAddFolder?.addEventListener('click', () => {
      this.openCreateFolderModal();
    });

    // Bookshelf card clicks and book options
    const grid = this.container.querySelector('.manga-bookshelf-grid');
    grid?.addEventListener('click', async (e) => {
      const bookmarkBtn = e.target.closest('.manga-card-bookmark-btn');
      if (bookmarkBtn && bookmarkBtn.dataset.bookId) {
        e.stopPropagation();
        const bookId = bookmarkBtn.dataset.bookId;
        const book = this.books.find(b => b.id === bookId);
        const bookmarks = Array.isArray(book?.bookmarks) ? book.bookmarks : [];
        const targetPage = bookmarks.length > 0
          ? bookmarks[bookmarks.length - 1].page
          : (book?.currentPage || 1);
        await this.loadAndOpenBook(bookId, targetPage);
        return;
      }

      const moreBtn = e.target.closest('.manga-book-more-btn');
      if (moreBtn && moreBtn.dataset.bookId) {
        e.stopPropagation();
        this.openBookMenuModal(moreBtn.dataset.bookId);
        return;
      }

      const card = e.target.closest('.manga-book-card');
      if (card && card.dataset.bookId) {
        await this.loadAndOpenBook(card.dataset.bookId);
      }
    });
  }

  /* -------------------------------------------------------------------------
   * Tactile Modal Dialogs (Pure DOM, zero window.prompt issues)
   * ------------------------------------------------------------------------- */
  openCreateFolderModal() {
    this.showModal(`
      <div class="tactile-modal-backdrop" id="manga-modal-backdrop">
        <div class="tactile-modal-card">
          <h3 class="text-base font-bold text-warm-paper">New Study Folder</h3>
          <p class="text-xs text-muted mt-1">Organize your textbooks, manga series, and readers.</p>
          <div class="mt-3">
            <input type="text" id="modal-folder-name" class="tactile-input-text w-full" placeholder="e.g. Genki Study, JLPT N3, Shonen Jump" autofocus />
          </div>
          <div class="modal-actions-row mt-4">
            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm" id="btn-modal-cancel">Cancel</button>
            <button type="button" class="tactile-btn tactile-btn-primary tactile-btn-sm" id="btn-modal-save">Create</button>
          </div>
        </div>
      </div>
    `, () => {
      const saveBtn = this.container.querySelector('#btn-modal-save');
      const input = this.container.querySelector('#modal-folder-name');
      const doSave = () => {
        const name = input?.value?.trim();
        if (name) {
          const newFolder = { id: 'folder_' + Date.now(), name };
          this.folders.push(newFolder);
          this.saveFolders();
          this.activeFolderId = newFolder.id;
          this.closeModal();
          this.render();
        }
      };
      saveBtn?.addEventListener('click', doSave);
      input?.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSave(); });
    });
  }

  openRenameFolderModal(folderId) {
    const folder = this.folders.find(f => f.id === folderId);
    if (!folder) return;

    this.showModal(`
      <div class="tactile-modal-backdrop" id="manga-modal-backdrop">
        <div class="tactile-modal-card">
          <h3 class="text-base font-bold text-warm-paper">Rename Folder</h3>
          <div class="mt-3">
            <input type="text" id="modal-rename-input" class="tactile-input-text w-full" value="${escapeHtml(folder.name)}" autofocus />
          </div>
          <div class="modal-actions-row mt-4">
            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm" id="btn-modal-cancel">Cancel</button>
            <button type="button" class="tactile-btn tactile-btn-gold tactile-btn-sm" id="btn-modal-save">Rename</button>
          </div>
        </div>
      </div>
    `, () => {
      const saveBtn = this.container.querySelector('#btn-modal-save');
      const input = this.container.querySelector('#modal-rename-input');
      const doSave = () => {
        const name = input?.value?.trim();
        if (name) {
          folder.name = name;
          this.saveFolders();
          this.closeModal();
          this.render();
        }
      };
      saveBtn?.addEventListener('click', doSave);
      input?.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSave(); });
    });
  }

  handleDeleteFolder(folderId) {
    const folder = this.folders.find(f => f.id === folderId);
    if (!folder) return;

    const booksInFolder = this.books.filter(b => (b.folderId || 'default') === folderId);

    // If folder has books, confirm with user
    if (booksInFolder.length > 0) {
      this.showModal(`
        <div class="tactile-modal-backdrop" id="manga-modal-backdrop">
          <div class="tactile-modal-card">
            <h3 class="text-base font-bold text-warm-paper">Delete "${escapeHtml(folder.name)}"?</h3>
            <p class="text-xs text-muted mt-2">
              This folder contains <strong>${booksInFolder.length}</strong> book(s). Deleting the folder will move them to All Books.
            </p>
            <div class="modal-actions-row mt-4">
              <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm" id="btn-modal-cancel">Cancel</button>
              <button type="button" class="tactile-btn tactile-btn-primary tactile-btn-sm" id="btn-modal-confirm-delete">Delete Folder</button>
            </div>
          </div>
        </div>
      `, () => {
        this.container.querySelector('#btn-modal-confirm-delete')?.addEventListener('click', () => {
          booksInFolder.forEach(b => { b.folderId = 'default'; });
          this.folders = this.folders.filter(f => f.id !== folderId);
          this.saveFolders();
          this.saveLibrary();
          if (this.activeFolderId === folderId) this.activeFolderId = 'all';
          this.closeModal();
          this.render();
        });
      });
    } else {
      // Empty folder: instant 1-click delete
      this.folders = this.folders.filter(f => f.id !== folderId);
      this.saveFolders();
      if (this.activeFolderId === folderId) this.activeFolderId = 'all';
      this.render();
    }
  }

  openBookMenuModal(bookId) {
    const book = this.books.find(b => b.id === bookId);
    if (!book) return;

    const folderOptions = this.folders.map(f => `
      <option value="${escapeHtml(f.id)}" ${(book.folderId || 'default') === f.id ? 'selected' : ''}>
        ${escapeHtml(f.name)}
      </option>
    `).join('');

    let prebakeLabel = 'Pre-bake OCR';
    if (this.isBakingOcr && this.activeBakeBookId === book.id) {
      prebakeLabel = 'Baking in Progress...';
    } else if (book.ocrPageCount && book.ocrPageCount > 0 && book.ocrPageCount < (book.pageCount || book.totalPages || 1)) {
      prebakeLabel = `Resume OCR (${book.ocrPageCount}/${book.pageCount || book.totalPages || 1})`;
    } else if (book.ocrCached) {
      prebakeLabel = 'Re-bake OCR';
    }

    this.showModal(`
      <div class="tactile-modal-backdrop" id="manga-modal-backdrop">
        <div class="tactile-modal-card" style="max-width: 460px;">
          <h3 class="text-base font-bold text-warm-paper mb-3">Book Options</h3>
          <div class="flex flex-col gap-3">
            <div>
              <label class="text-xs text-muted font-bold block mb-1">Title</label>
              <input type="text" id="modal-book-title" class="tactile-input-text w-full" value="${escapeHtml(book.title)}" />
            </div>
            <div>
              <label class="text-xs text-muted font-bold block mb-1">Move to Folder</label>
              <select id="modal-book-folder" class="tactile-select w-full">
                ${folderOptions}
              </select>
            </div>
            <div class="pt-3 border-t border-tactile">
              <label class="text-xs text-muted font-bold block mb-2">Cloud & Mobile Sync</label>
              <div class="grid grid-cols-2 gap-2">
                <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm justify-center w-full" id="btn-modal-sync-book" title="Sync this manga and reading progress to cloud">
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" class="inline-block mr-1">
                    <path d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM14 13v4h-4v-4H7l5-5 5 5h-3z"/>
                  </svg>
                  <span id="label-modal-sync-book">${book.syncedAt ? 'Re-sync Cloud' : 'Sync to Cloud'}</span>
                </button>
                <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm text-gold justify-center w-full" id="btn-modal-prebake-ocr" title="Pre-bake speech bubbles and text on PC for instant 0ms reading on mobile">
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" class="inline-block mr-1">
                    <path d="M20 2H4c-1.1 0-1.99.9-1.99 2L2 22l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zM6 9h12v2H6V9zm8 5H6v-2h8v2zm4-6H6V6h12v2z"/>
                  </svg>
                  <span id="label-modal-prebake-ocr">${prebakeLabel}</span>
                </button>
                ${book.ocrCached || (book.ocrPageCount && book.ocrPageCount > 0) ? `
                  <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm text-muted justify-center w-full" id="btn-modal-flush-ocr" title="Flush cached OCR from local and cloud">
                    Flush OCR (${book.ocrPageCount || 0}p)
                  </button>
                ` : `<div class="hidden"></div>`}
              </div>
              ${this.isBakingOcr ? `
                <div class="manga-ocr-active-banner">
                  <span class="manga-ocr-pulse-dot"></span>
                  <span>OCR background job active (${this.activeBakeBookId === bookId ? 'this book' : 'another volume'})</span>
                </div>
              ` : ''}
            </div>
          </div>
          <div class="modal-actions-row mt-4 pt-3 border-t border-tactile justify-between">
            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm text-red" id="btn-modal-delete-book">Remove Book</button>
            <div class="flex items-center gap-2">
              <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm" id="btn-modal-cancel">Cancel</button>
              <button type="button" class="tactile-btn tactile-btn-gold tactile-btn-sm" id="btn-modal-save-book">Save</button>
            </div>
          </div>
        </div>
      </div>
    `, () => {
      this.container.querySelector('#btn-modal-sync-book')?.addEventListener('click', async () => {
        const syncBtn = this.container.querySelector('#btn-modal-sync-book');
        const syncLabel = this.container.querySelector('#label-modal-sync-book');
        if (syncBtn) syncBtn.disabled = true;
        if (syncLabel) syncLabel.textContent = 'Syncing...';
        const ok = await this.syncSingleBookToCloud(bookId);
        if (syncLabel) syncLabel.textContent = ok ? 'Synced!' : 'Sync Failed';
        setTimeout(() => {
          if (this.container && this.activeMode === 'library') {
            this.closeModal();
            this.render();
          }
        }, 700);
      });

      this.container.querySelector('#btn-modal-prebake-ocr')?.addEventListener('click', () => {
        this.closeModal();
        if (this.isBakingOcr) {
          if (this.activeBakeBookId === bookId) {
            this.showBakeProgressModal(bookId);
            return;
          }
          this.showModal(`
            <div class="tactile-modal-backdrop" id="manga-modal-backdrop">
              <div class="tactile-modal-card" style="max-width: 380px;">
                <h3 class="text-base font-bold text-warm-paper">OCR Job Active</h3>
                <p class="text-xs text-muted mt-2">Another OCR job is currently running in the background. Please stop the active job before starting a new one.</p>
                <div class="modal-actions-row mt-4 justify-end">
                  <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm" id="btn-modal-close-alert">OK</button>
                </div>
              </div>
            </div>
          `, () => {
            this.container.querySelector('#btn-modal-close-alert')?.addEventListener('click', () => this.closeModal());
          });
          return;
        }
        this.prebakeBookOcr(bookId);
      });

      this.container.querySelector('#btn-modal-flush-ocr')?.addEventListener('click', () => {
        this.flushBookOcr(bookId);
      });

      this.container.querySelector('#btn-modal-save-book')?.addEventListener('click', () => {
        const titleInput = this.container.querySelector('#modal-book-title');
        const folderSelect = this.container.querySelector('#modal-book-folder');
        if (titleInput?.value?.trim()) {
          book.title = titleInput.value.trim();
        }
        if (folderSelect) {
          book.folderId = folderSelect.value;
        }
        this.saveLibrary();
        this.closeModal();
        this.render();
      });

      this.container.querySelector('#btn-modal-delete-book')?.addEventListener('click', async () => {
        if (book._objectCoverUrl) {
          try { URL.revokeObjectURL(book._objectCoverUrl); } catch (_) {}
          book._objectCoverUrl = null;
        }
        this.books = this.books.filter(b => b.id !== bookId);
        this.library = this.books;
        await deleteBookFile(bookId);
        await deleteBookCover(bookId);
        try { localStorage.removeItem(`kiroku_ocr_pages_${bookId}`); } catch (_) {}
        this.requestCloudApi(`/api/user/manga/${encodeURIComponent(bookId)}`, { method: 'DELETE' }).catch(() => {});
        this.saveLibrary();
        this.closeModal();
        this.render();
      });
    });
  }

  async showModal(html, onMount) {
    const host = this.container?.querySelector('#manga-modal-host');
    if (!host) return;
    host.innerHTML = html;
    host.style.display = 'block';

    const cancelBtn = host.querySelector('#btn-modal-cancel');
    cancelBtn?.addEventListener('click', () => this.closeModal());

    const backdrop = host.querySelector('#manga-modal-backdrop');
    backdrop?.addEventListener('click', (e) => {
      if (e.target === backdrop) this.closeModal();
    });

    if (onMount) {
      return await onMount();
    }
  }

  closeModal() {
    if (this._pendingConfirmResolve) {
      const resolvePending = this._pendingConfirmResolve;
      this._pendingConfirmResolve = null;
      resolvePending(false);
    }
    const host = this.container?.querySelector('#manga-modal-host');
    if (host) {
      host.innerHTML = '';
      host.style.display = 'none';
    }
  }

  showConfirmModal({ title = 'Confirm Action', message = 'Are you sure?', confirmText = 'Confirm', cancelText = 'Cancel', isDanger = false } = {}) {
    return new Promise((resolve) => {
      let settled = false;
      const settle = (val) => {
        if (settled) return;
        settled = true;
        if (this._pendingConfirmResolve === settleFalse) {
          this._pendingConfirmResolve = null;
        }
        resolve(val);
      };
      const settleFalse = () => settle(false);
      this._pendingConfirmResolve = settleFalse;

      this.showModal(`
        <div class="tactile-modal-backdrop" id="manga-modal-backdrop">
          <div class="tactile-modal-card" style="max-width: 380px;">
            <h3 class="text-base font-bold text-warm-paper">${escapeHtml(title)}</h3>
            <p class="text-xs text-muted mt-2">${escapeHtml(message)}</p>
            <div class="modal-actions-row mt-4 flex justify-end gap-2">
              <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm" id="btn-modal-cancel">${escapeHtml(cancelText)}</button>
              <button type="button" class="tactile-btn ${isDanger ? 'tactile-btn-primary' : 'tactile-btn-secondary'} tactile-btn-sm" id="btn-modal-confirm">${escapeHtml(confirmText)}</button>
            </div>
          </div>
        </div>
      `, () => {
        const host = this.container?.querySelector('#manga-modal-host');
        const confirmBtn = host?.querySelector('#btn-modal-confirm');
        const cancelBtn = host?.querySelector('#btn-modal-cancel');
        confirmBtn?.addEventListener('click', () => {
          settle(true);
          this.closeModal();
        });
        cancelBtn?.addEventListener('click', () => {
          settle(false);
          this.closeModal();
        });
      });
    });
  }

  async openSendToPhoneModal(bookId) {
    const book = this.books.find(b => b.id === bookId);
    if (!book) return;

    return await this.showModal(`
      <div class="tactile-modal-backdrop" id="manga-modal-backdrop">
        <div class="tactile-modal-card text-center" style="max-width: 360px;">
          <h3 class="text-base font-bold text-warm-paper">Send to Phone</h3>
          <p class="text-xs text-muted mt-1">Generating direct Wi-Fi transfer ticket for <strong>${escapeHtml(book.title)}</strong>...</p>
          <div class="manga-qr-container my-3 p-3 bg-surface-lowest border border-tactile rounded flex justify-center items-center" id="manga-qr-target" style="min-height: 220px;">
            <span class="text-xs text-muted font-mono">Generating QR code...</span>
          </div>
          <div class="modal-actions-row mt-4 justify-end">
            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm" id="btn-modal-cancel">Cancel</button>
          </div>
        </div>
      </div>
    `, async () => {
      try {
        let streamUrl = '';
        let ticket = '';
        const isRemoteWeb = typeof window !== 'undefined' &&
          window.location &&
          typeof window.location.protocol === 'string' &&
          window.location.protocol.startsWith('http') &&
          window.location.origin &&
          window.location.hostname !== 'localhost' &&
          window.location.hostname !== '127.0.0.1';
        try {
          if (!isRemoteWeb) {
            const info = (this.apiClient && typeof this.apiClient.getBackendInfo === 'function')
              ? await this.apiClient.getBackendInfo()
              : { host: '127.0.0.1', port: 21828 };
            const host = info?.host || '127.0.0.1';
            const port = info?.port || 21828;
            const bookBuf = await getBookFileBuffer(bookId);

            if (bookBuf) {
              try {
                const uploadUrl = `http://${host}:${port}/api/manga/upload?book_id=${encodeURIComponent(bookId)}&filename=${encodeURIComponent(book.filename || book.title || 'manga.pdf')}&title=${encodeURIComponent(book.title || 'Manga')}`;
                await fetch(uploadUrl, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/octet-stream' },
                  body: bookBuf
                });
              } catch (upErr) {
                console.warn('[Manga] Could not pre-upload buffer to backend:', upErr);
              }
            }
          }

          const res = await this.apiClient.request('/api/manga/ticket', {
            method: 'POST',
            body: { book_id: bookId }
          });
          ticket = res?.data?.ticket || res?.ticket || '';
          streamUrl = res?.data?.stream_url || res?.stream_url || '';
        } catch (ticketErr) {
          console.warn('[Manga] Could not issue companion ticket:', ticketErr);
        }

        if (!streamUrl) {
          let lanBase = '';
          try {
            const lanInfo = await this.apiClient.request('/api/manga/lan-info');
            lanBase = lanInfo?.base_url || '';
          } catch (_) {}
          if (!lanBase) {
            if (isRemoteWeb) {
              lanBase = window.location.origin;
            } else if (typeof this.apiClient?.getBackendInfo === 'function') {
              const info = await this.apiClient.getBackendInfo();
              lanBase = `http://${info?.host || '127.0.0.1'}:${info?.port || 21828}`;
            } else {
              lanBase = 'http://127.0.0.1:21828';
            }
          }
          streamUrl = `${lanBase}/api/manga/stream/${encodeURIComponent(bookId)}?ticket=${ticket || 'preview_ticket'}`;
        }

        const qrSvg = await fetchOrGenerateQrSvg(streamUrl, this.apiClient);
        const qrTarget = this.container?.querySelector('#manga-qr-target');
        if (!qrTarget || !qrTarget.isConnected) return;
        qrTarget.innerHTML = qrSvg;

        const modalDesc = this.container?.querySelector('.tactile-modal-card p');
        if (modalDesc) {
          modalDesc.innerHTML = `Scan with your phone camera or inside Kiroku PWA to download <strong>${escapeHtml(book.title)}</strong> directly over local Wi-Fi.`;
        }

        const actionsRow = this.container?.querySelector('.modal-actions-row');
        if (actionsRow) {
          actionsRow.innerHTML = `
            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm" id="btn-copy-stream-url">Copy Link</button>
            <button type="button" class="tactile-btn tactile-btn-primary tactile-btn-sm" id="btn-modal-done">Done</button>
          `;
          let copyResetTimer = null;
          actionsRow.querySelector('#btn-copy-stream-url')?.addEventListener('click', async (e) => {
            const btn = e.currentTarget || e.target;
            try {
              if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(streamUrl);
              }
              btn.textContent = 'Copied!';
              if (copyResetTimer) clearTimeout(copyResetTimer);
              copyResetTimer = setTimeout(() => { btn.textContent = 'Copy Link'; }, 1500);
            } catch (err) {
              console.warn('[Manga] Copy link failed:', err);
            }
          });
          actionsRow.querySelector('#btn-modal-done')?.addEventListener('click', () => {
            this.closeModal();
          });
        }
      } catch (err) {
        console.warn('[Manga] Send to phone error:', err);
      }
    });
  }

  openReceiveFromPcModal() {
    this.showModal(`
      <div class="tactile-modal-backdrop" id="manga-modal-backdrop">
        <div class="tactile-modal-card" style="max-width: 420px;">
          <h3 class="text-base font-bold text-warm-paper">Receive Manga from PC</h3>
          <p class="text-xs text-muted mt-1">Paste the transfer URL from your desktop companion to stream directly into phone storage (OPFS).</p>
          <div class="mt-3">
            <label class="text-xs text-muted block mb-1">Transfer URL</label>
            <input type="text" id="manga-receive-url-input" class="tactile-input-text font-mono text-xs w-full" placeholder="http://192.168.1.X:8000/api/manga/stream/... ?ticket=..." autofocus />
          </div>
          <div class="mt-3" id="manga-receive-progress-container" style="display: none;">
            <div class="flex items-center justify-between text-xs mb-1">
              <span class="text-muted" id="manga-receive-status-label">Downloading stream...</span>
              <span class="font-mono text-gold" id="manga-receive-percent-label">0%</span>
            </div>
            <div class="w-full bg-surface-lowest border border-tactile rounded h-2 overflow-hidden">
              <div class="bg-gold h-full transition-all" id="manga-receive-progress-bar" style="width: 0%;"></div>
            </div>
          </div>
          <div class="modal-actions-row mt-4 justify-between">
            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm" id="btn-modal-cancel">Cancel</button>
            <button type="button" class="tactile-btn tactile-btn-primary tactile-btn-sm" id="btn-start-receive">Download to OPFS</button>
          </div>
        </div>
      </div>
    `, () => {
      const startBtn = this.container?.querySelector('#btn-start-receive');
      const input = this.container?.querySelector('#manga-receive-url-input');
      const progressContainer = this.container?.querySelector('#manga-receive-progress-container');
      const progressBar = this.container?.querySelector('#manga-receive-progress-bar');
      const percentLabel = this.container?.querySelector('#manga-receive-percent-label');
      const statusLabel = this.container?.querySelector('#manga-receive-status-label');

      startBtn?.addEventListener('click', async () => {
        const rawUrl = input?.value?.trim();
        if (!rawUrl) return;

        startBtn.disabled = true;
        startBtn.textContent = 'Connecting...';
        if (progressContainer) progressContainer.style.display = 'block';

        try {
          const resp = await fetch(rawUrl);
          if (!resp.ok) {
            throw new Error(`Transfer failed: HTTP ${resp.status}`);
          }

          const contentLength = Number(resp.headers.get('content-length') || 0);
          const reader = resp.body?.getReader();
          const chunks = [];
          let received = 0;

          if (reader) {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              chunks.push(value);
              received += value.length;
              if (contentLength > 0 && progressBar && percentLabel) {
                const pct = Math.min(100, Math.round((received / contentLength) * 100));
                progressBar.style.width = `${pct}%`;
                percentLabel.textContent = `${pct}%`;
              }
            }
          } else {
            const buf = await resp.arrayBuffer();
            chunks.push(new Uint8Array(buf));
            received = buf.byteLength;
          }

          if (statusLabel) statusLabel.textContent = 'Saving to OPFS storage...';

          let bookId = 'stream_' + Date.now();
          let title = 'Streamed Manga';
          try {
            const parsed = new URL(rawUrl);
            const segments = parsed.pathname.split('/').filter(Boolean);
            const lastSeg = segments[segments.length - 1];
            if (lastSeg) {
              bookId = decodeURIComponent(lastSeg);
              title = bookId.replace(/\.(pdf|cbz|zip)$/i, '');
            }
          } catch {}

          const blob = new Blob(chunks, { type: 'application/octet-stream' });
          const disp = resp.headers.get('content-disposition') || '';
          const dispMatch = disp.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)["']?/i);
          const dispFilename = dispMatch ? dispMatch[1] : '';
          if (dispFilename) {
            title = dispFilename.replace(/\.(pdf|cbz|zip)$/i, '');
          }
          let isPdf = rawUrl.toLowerCase().includes('.pdf') ||
            dispFilename.toLowerCase().endsWith('.pdf') ||
            (resp.headers.get('content-type') || '').includes('pdf');
          if (!isPdf && chunks.length > 0) {
            const headBytes = chunks[0].subarray(0, 5);
            const magic = String.fromCharCode(...headBytes);
            if (magic === '%PDF-') isPdf = true;
          }
          const bookType = isPdf ? 'pdf' : 'cbz';

          await storeBookFile(bookId, blob, { title, type: bookType });

          const existing = this.books.find(b => b.id === bookId);
          if (existing) {
            existing.updatedAt = Date.now();
          } else {
            this.books.push({
              id: bookId,
              title: title,
              type: bookType,
              folderId: this.activeFolderId === 'all' ? 'default' : this.activeFolderId,
              pageCount: 1,
              currentPage: 1,
              coverUrl: '',
              coverVersion: 1,
              updatedAt: Date.now()
            });
          }
          this.saveLibrary();

          this.closeModal();
          this.render();
        } catch (err) {
          console.warn('[Manga] Receive stream error:', err);
          if (statusLabel) statusLabel.textContent = `Error: ${err.message}`;
          startBtn.disabled = false;
          startBtn.textContent = 'Retry';
        }
      });
    });
  }

  showLoading(title = 'Loading volume...', subtext = 'Please wait a moment') {
    const overlay = this.container?.querySelector('#manga-loading-overlay');
    if (!overlay) return;
    const titleEl = overlay.querySelector('#manga-loading-status-text');
    const subtextEl = overlay.querySelector('#manga-loading-subtext');
    if (titleEl) titleEl.textContent = title;
    if (subtextEl) subtextEl.textContent = subtext;
    overlay.style.display = 'flex';
  }

  updateLoadingStatus(title, subtext) {
    const overlay = this.container?.querySelector('#manga-loading-overlay');
    if (!overlay) return;
    const titleEl = overlay.querySelector('#manga-loading-status-text');
    const subtextEl = overlay.querySelector('#manga-loading-subtext');
    if (titleEl && title) titleEl.textContent = title;
    if (subtextEl && subtext !== undefined) subtextEl.textContent = subtext;
  }

  hideLoading() {
    const overlay = this.container?.querySelector('#manga-loading-overlay');
    if (overlay) overlay.style.display = 'none';
  }

  async refreshLibraryCoversIfNeeded() {
    if (this._isRefreshingCovers) return;
    this._isRefreshingCovers = true;
    try {
      if (this._coversLoadPromise) {
        try {
          await this._coversLoadPromise;
        } catch (_) {}
      }
      const outdatedBooks = this.books.filter(b => !b.isCloudOnly && (!b.coverUrl || (b.coverVersion || 0) < 2));
      if (outdatedBooks.length === 0) return;

      for (const book of outdatedBooks) {
        if (!this.container) break;
        let doc = null;
        let page1 = null;
        try {
          const buffer = await getBookFileBuffer(book.id);
          if (!buffer || !this.container) continue;

          if (book.type === 'pdf') {
            ensurePdfWorker();
            if (typeof window.pdfjsLib === 'undefined') continue;
            const loadingTask = window.pdfjsLib.getDocument({ data: buffer });
            doc = await loadingTask.promise;
            page1 = await doc.getPage(1);
            const vp = page1.getViewport({ scale: 1.0 });
            const targetWidth = 720;
            const scale = Math.max(1.5, targetWidth / vp.width);
            const scaledVp = page1.getViewport({ scale });
            const canvas = document.createElement('canvas');
            canvas.width = Math.round(scaledVp.width);
            canvas.height = Math.round(scaledVp.height);
            const ctx = canvas.getContext('2d', { alpha: false });
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            await page1.render({ canvasContext: ctx, viewport: scaledVp }).promise;

            await this._persistGeneratedCover(book, canvas, 2);
          } else if (book.type === 'cbz') {
          if (typeof window.JSZip === 'undefined') continue;
          const zip = new window.JSZip();
          const cbzZip = await zip.loadAsync(buffer);
          const validExts = ['.jpg', '.jpeg', '.png', '.webp', '.avif', '.gif'];
          const imageEntries = [];
          cbzZip.forEach((relPath, entry) => {
            if (!entry.dir && validExts.some(ext => relPath.toLowerCase().endsWith(ext))) {
              imageEntries.push(entry);
            }
          });
          imageEntries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
          if (imageEntries.length > 0) {
            const blob = await imageEntries[0].async('blob');
            const url = URL.createObjectURL(blob);
            await new Promise((resolve) => {
              const img = new Image();
              img.onload = async () => {
                const canvas = document.createElement('canvas');
                const targetWidth = 720;
                const scale = Math.max(1.0, targetWidth / img.width);
                canvas.width = Math.round(img.width * scale);
                canvas.height = Math.round(img.height * scale);
                const ctx = canvas.getContext('2d', { alpha: false });
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

                URL.revokeObjectURL(url);
                try {
                  await this._persistGeneratedCover(book, canvas, 2);
                } catch (_) {}
                resolve();
              };
              img.onerror = () => {
                URL.revokeObjectURL(url);
                resolve();
              };
              img.src = url;
            });
          }
        }
      } catch (err) {
        console.warn('[MangaView] Cover background upgrade error:', book.title, err);
      } finally {
        try { page1?.cleanup?.(); } catch (_) {}
        try { await doc?.destroy?.(); } catch (_) {}
      }
    }
    } finally {
      this._isRefreshingCovers = false;
    }
  }

  /* -------------------------------------------------------------------------
   * Full-Screen Immersion Reader View
   * ------------------------------------------------------------------------- */
  renderReaderView() {
    const bookTitle = this.currentBook?.title || 'Manga Reader';
    const isDouble = this.spreadMode === 'double';
    const displayMode = this.currentBook?.bubbleDisplay || 'show';
    const bookmarks = Array.isArray(this.currentBook?.bookmarks) ? this.currentBook.bookmarks : [];
    const isCurrentPageBookmarked = bookmarks.some(b => b.page === this.currentPage);
    const bookmarksCount = bookmarks.length;

    const viewContainer = this.container?.closest('#view-container') || document.getElementById('view-container');
    if (viewContainer) {
      viewContainer.scrollTop = 0;
      viewContainer.classList.add('manga-reader-active');
    }
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.add('manga-reader-active');
    }

    this.container.innerHTML = `
      <div class="manga-immersion-reader" id="manga-immersion-reader">
        <!-- Reader Navigation Top Bar -->
        <header class="manga-reader-topbar">
          <div class="manga-topbar-left">
            <button type="button" class="manga-pill-btn manga-back-icon-btn" id="btn-reader-back-library" title="Back to Bookshelf" aria-label="Back to Bookshelf">
              <svg class="manga-back-arrow-svg" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path class="manga-back-shaft" d="M19 12H5"/>
                <path class="manga-back-chevron" d="M12 19l-7-7 7-7"/>
              </svg>
            </button>
            <div class="manga-reader-book-title" title="${escapeHtml(bookTitle)}">${escapeHtml(bookTitle)}</div>
          </div>

          <!-- Mobile Compact Touch Actions Bar -->
          <div class="manga-mobile-actions-group">
            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm manga-mobile-btn manga-mobile-zoom-chip" id="btn-mobile-zoom-reset" title="Reset Zoom to Fit" style="display: ${this.zoomMode === 'fit' && this.zoomScale === 1.0 ? 'none' : 'inline-flex'};">
              <span id="label-mobile-zoom">${Math.round(this.zoomScale * 100)}%</span>
            </button>

            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm manga-mobile-btn ${isDouble ? 'is-active' : ''}" id="btn-mobile-spread-toggle" title="Toggle 1-Page / 2-Page View" aria-label="Toggle Page Spread">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M21 5c-1.11-.35-2.33-.5-3.5-.5-1.95 0-4.05.4-5.5 1.5-1.45-1.1-3.55-1.5-5.5-1.5S2.45 4.9 1 6v14.65c0 .25.25.5.5.5.1 0 .15-.05.25-.05C3.1 20.45 5.05 20 6.5 20c1.95 0 4.05.4 5.5 1.5 1.35-.85 3.8-1.5 5.5-1.5 1.65 0 3.35.3 4.75 1.05.1.05.15.05.25.05.25 0 .5-.25.5-.5V6c-.6-.45-1.25-.75-2-1zm-1 13.5c-1.1-.35-2.3-.5-3.5-.5-1.7 0-4.15.65-5.5 1.5V8c1.35-.85 3.8-1.5 5.5-1.5 1.2 0 2.4.15 3.5.5v11.5z"/></svg>
              <span class="manga-mobile-btn-tag">${isDouble ? '2P' : '1P'}</span>
            </button>

            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm manga-mobile-btn ${displayMode === 'show' ? 'tactile-btn-gold is-active' : ''}" id="btn-toggle-bubble-display" title="Speech Bubbles Display Mode (Show / Hidden / Detect)" aria-label="Toggle Speech Bubbles">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm-2 12H6v-2h12v2zm0-3H6V9h12v2zm0-3H6V6h12v2z"/></svg>
              <span class="manga-mobile-btn-tag" id="label-bubble-display-mode">${displayMode === 'show' ? 'ON' : (displayMode === 'hidden' ? 'OFF' : 'AUTO')}</span>
            </button>

            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm manga-mobile-btn manga-reader-bookmark-btn ${isCurrentPageBookmarked ? 'is-active' : ''}" id="btn-mobile-bookmarks" title="Bookmarks & Page Notes" aria-label="Bookmarks">
              <svg class="manga-bookmark-svg ${isCurrentPageBookmarked ? 'is-active' : ''}" viewBox="0 0 24 24" width="14" height="14">
                <path class="manga-bookmark-ribbon" d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>
              </svg>
            </button>

            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm manga-mobile-btn ${this.activeTool === 'draw' || this.activeTool === 'eraser' ? 'tactile-btn-gold is-active' : ''}" id="btn-mobile-toggle-draw" title="Annotate / Drawing Toolbar" aria-label="Draw Annotations">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>
            </button>

            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm manga-mobile-btn ${this.sidebarVisible ? 'is-active' : ''}" id="btn-toggle-study-sidebar-mobile" title="Toggle Study Inspector" aria-label="Toggle Study Inspector">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H14V5h5v14z"/></svg>
            </button>
          </div>

          <div class="manga-topbar-center manga-desktop-only">
            <!-- Spread Mode Toggle (Single vs 2-Page) -->
            <div class="manga-spread-toggle-group">
              <button type="button" class="manga-spread-btn ${!isDouble ? 'is-active' : ''}" id="btn-spread-single" title="Single Page View">
                <span>Single</span>
              </button>
              <button type="button" class="manga-spread-btn ${isDouble ? 'is-active' : ''}" id="btn-spread-double" title="2-Page Book Spread View">
                <span>2-Page</span>
              </button>
            </div>

            <!-- Zoom Controls Group -->
            <div class="manga-zoom-controls">
              <button type="button" class="manga-zoom-btn" id="btn-zoom-out" title="Zoom Out (-)">
                <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M19 13H5v-2h14v2z"/></svg>
              </button>
              <button type="button" class="manga-zoom-btn manga-zoom-val" id="btn-zoom-reset" title="Reset Zoom (0)">
                <span id="label-zoom-percent">100%</span>
              </button>
              <button type="button" class="manga-zoom-btn" id="btn-zoom-in" title="Zoom In (+)">
                <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>
              </button>
            </div>

            <!-- Annotate Dropdown (Move, Select, Pencil, Eraser, Clear Ink) -->
            <div class="manga-annotate-dropdown-wrap" id="manga-annotate-dropdown-wrap">
              <button type="button" class="manga-pill-btn manga-annotate-trigger ${this.activeTool !== 'move' ? 'is-active' : ''}" id="btn-annotate-dropdown" title="Reader & Annotation Tools" aria-expanded="false">
                <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>
                <span>Annotate</span>
                <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z"/></svg>
              </button>
              <div class="manga-annotate-dropdown-menu" id="manga-annotate-dropdown-menu" style="display: none;">
                <button type="button" class="manga-dropdown-item ${this.activeTool === 'move' ? 'is-active' : ''}" id="btn-tool-move" title="Pan / Move Tool (Hold Space or press H)">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M10 9h4V6h3l-5-5-5 5h3v3zm-1 1H6V7l-5 5 5 5v-3h3v-4zm14 2l-5-5v3h-3v4h3v3l5-5zm-9 3h-4v3H7l5 5 5-5h-3v-3z"/></svg>
                  <span>Move</span>
                </button>
                <button type="button" class="manga-dropdown-item ${this.activeTool === 'select' ? 'is-active' : ''}" id="btn-tool-select" title="OCR Box Selection Tool (Press S / Shift+Drag)">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M3 5v4h2V5h4V3H5c-1.1 0-2 .9-2 2zm2 10H3v4c0 1.1.9 2 2 2h4v-2H5v-4zm14 4h-4v2h4c1.1 0 2-.9 2-2v-4h-2v4zm0-16h-4v2h4v4h2V5c0-1.1-.9-2-2-2z"/></svg>
                  <span>Select</span>
                </button>
                <button type="button" class="manga-dropdown-item ${this.activeTool === 'draw' ? 'is-active' : ''}" id="btn-tool-draw" title="Pencil / Annotation Tool (Press P)">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>
                  <span>Pencil</span>
                </button>
                <button type="button" class="manga-dropdown-item ${this.activeTool === 'eraser' ? 'is-active' : ''}" id="btn-tool-eraser" title="Eraser Tool (Press E)">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M15.14 3c-.51 0-1.02.2-1.41.59L2.59 14.73c-.78.78-.78 2.05 0 2.83L5.03 20H2v2h8.97l8.44-8.44c.78-.78.78-2.05 0-2.83l-2.86-2.86c-.39-.39-.9-.59-1.41-.59zm-1.41 3.41l2.86 2.86-2.03 2.03-2.86-2.86 2.03-2.03z"/></svg>
                  <span>Eraser</span>
                </button>
                <div class="manga-dropdown-divider"></div>
                <button type="button" class="manga-dropdown-item is-danger" id="btn-clear-annotations-menu" title="Clear page annotations">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M16 9v10H8V9h8m-1.5-6h-5l-1 1H5v2h14V4h-3.5l-1-1zM18 7H6v12c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7z"/></svg>
                  <span>Clear Ink</span>
                </button>
              </div>
            </div>
          </div>

          <div class="manga-topbar-right manga-desktop-only">
            <!-- Tactile Bubble Detection Controls -->
            <button type="button" class="manga-pill-btn manga-pill-coral is-active" id="btn-detect-bubbles" title="Detect Speech Bubbles via AI">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm-2 12H6v-2h12v2zm0-3H6V9h12v2zm0-3H6V6h12v2z"/></svg>
              <span id="label-detect-bubbles">AI Bubbles</span>
            </button>

            <!-- Bookmarks Drawer Toggle Button -->
            <button type="button" class="manga-pill-btn manga-reader-bookmark-btn ${isCurrentPageBookmarked ? 'is-active' : ''}" id="btn-reader-bookmarks" title="Bookmarks & Page Notes">
              <svg class="manga-bookmark-svg ${isCurrentPageBookmarked ? 'is-active' : ''}" viewBox="0 0 24 24" width="14" height="14">
                <path class="manga-bookmark-ribbon" d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>
              </svg>
              <span id="label-bookmarks-count">${bookmarksCount > 0 ? `Bookmarks (${bookmarksCount})` : 'Bookmarks'}</span>
            </button>

            <!-- Study Sidebar Toggle Button -->
            <button type="button" class="manga-pill-btn manga-pill-sidebar ${this.sidebarVisible ? 'is-active' : ''}" id="btn-toggle-study-sidebar" title="Toggle Study Inspector Sidebar">
              <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H14V5h5v14z"/></svg>
              <span>Sidebar</span>
            </button>

            <!-- Fullscreen Focus Mode Button -->
            <button type="button" class="manga-pill-btn ${this.isFullscreenFocus ? 'is-active' : ''}" id="btn-reader-fullscreen" title="Toggle Fullscreen Focus Mode (F)">
              <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/></svg>
              <span id="label-reader-fullscreen">${this.isFullscreenFocus ? 'Exit Focus' : 'Focus'}</span>
            </button>
          </div>
        </header>

        <!-- Bookmark Slide-out Drawer -->
        <div class="manga-bookmark-drawer" id="manga-bookmark-drawer" style="display: ${this.bookmarkDrawerOpen ? 'flex' : 'none'};">
          <div class="manga-bookmark-drawer-header">
            <div class="flex items-center gap-2">
              <svg class="manga-bookmark-svg is-active" viewBox="0 0 24 24" width="14" height="14">
                <path class="manga-bookmark-ribbon" d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>
              </svg>
              <span class="text-xs font-bold text-warm-paper">Bookmarks (${bookmarksCount})</span>
            </div>
            <button type="button" class="manga-drawer-close-btn" id="btn-close-bookmark-drawer" title="Close Drawer">
              <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
            </button>
          </div>
          <div class="manga-bookmark-drawer-actions">
            <button type="button" class="tactile-btn tactile-btn-sm w-full ${isCurrentPageBookmarked ? 'tactile-btn-gold is-active' : 'tactile-btn-primary'}" id="btn-toggle-bookmark-page">
              <svg class="manga-bookmark-svg ${isCurrentPageBookmarked ? 'is-active' : ''}" viewBox="0 0 24 24" width="13" height="13">
                <path class="manga-bookmark-ribbon" d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>
              </svg>
              <span id="label-toggle-bookmark">${isCurrentPageBookmarked ? `Remove Bookmark (Page ${this.currentPage})` : `Bookmark Page ${this.currentPage}`}</span>
            </button>
          </div>
          <div class="manga-bookmarks-list" id="manga-bookmarks-list">
            <!-- Rendered by renderBookmarksList() -->
          </div>
        </div>

        <!-- Reader Workspace (Canvas Stage + Study Inspector Sidebar) -->
        <div class="manga-reader-workspace" id="manga-reader-workspace">
          <!-- Floating Tactile Annotation Toolbar -->
          <div class="manga-annotation-toolbar" id="manga-annotation-toolbar" style="display: ${this.activeTool === 'draw' || this.activeTool === 'eraser' ? 'inline-flex' : 'none'};">
            <!-- Mode Switch: Pencil vs Eraser -->
            <div class="manga-annot-group manga-annot-tools">
              <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm ${this.activeTool === 'draw' ? 'tactile-btn-gold is-active' : ''}" id="btn-annot-pencil" title="Pencil Mode">
                <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>
                <span>Pencil</span>
              </button>
              <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm ${this.activeTool === 'eraser' ? 'tactile-btn-gold is-active' : ''}" id="btn-annot-eraser" title="Eraser Mode">
                <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M15.14 3c-.51 0-1.02.2-1.41.59L2.59 14.73c-.78.78-.78 2.05 0 2.83L5.03 20H2v2h8.97l8.44-8.44c.78-.78.78-2.05 0-2.83l-2.86-2.86c-.39-.39-.9-.59-1.41-.59zm-1.41 3.41l2.86 2.86-2.03 2.03-2.86-2.86 2.03-2.03z"/></svg>
                <span>Eraser</span>
              </button>
              <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm manga-annot-settings-toggle" id="btn-annot-settings-toggle" title="Brush Color & Size">
                <span class="manga-annot-color-dot" id="manga-annot-color-dot" style="background: ${this.annotationColor};"></span>
                <span class="manga-annot-size-label" id="manga-annot-size-label">${this.annotationLineWidth}px</span>
              </button>
            </div>

            <div class="manga-topbar-divider"></div>

            <!-- Collapsible on mobile, inline on desktop: Color Swatches & Stroke Sizes -->
            <div class="manga-annot-settings-tray" id="manga-annot-settings-tray">
              <!-- Color Swatches & Custom Color Picker -->
              <div class="manga-annot-group manga-annot-colors" id="manga-draw-palette">
                <button type="button" class="manga-color-swatch ${this.annotationColor === 'var(--vermilion)' ? 'is-active' : ''}" data-color="var(--vermilion)" style="background: var(--vermilion);" title="Vermilion Red"></button>
                <button type="button" class="manga-color-swatch ${this.annotationColor === 'var(--industrial-aqua)' ? 'is-active' : ''}" data-color="var(--industrial-aqua)" style="background: var(--industrial-aqua);" title="Cyan Blue"></button>
                <button type="button" class="manga-color-swatch ${this.annotationColor === 'var(--heat-marker)' ? 'is-active' : ''}" data-color="var(--heat-marker)" style="background: var(--heat-marker);" title="Amber Orange"></button>
                <button type="button" class="manga-color-swatch ${this.annotationColor === 'var(--jade)' ? 'is-active' : ''}" data-color="var(--jade)" style="background: var(--jade);" title="Jade Green"></button>
                <button type="button" class="manga-color-swatch ${this.annotationColor === 'var(--warm-paper)' ? 'is-active' : ''}" data-color="var(--warm-paper)" style="background: var(--warm-paper);" title="Cream White"></button>
                <button type="button" class="manga-color-swatch ${this.annotationColor === 'var(--ink-black)' ? 'is-active' : ''}" data-color="var(--ink-black)" style="background: var(--ink-black);" title="Ink Black"></button>

                <!-- Custom Color Picker -->
                <label class="manga-color-picker-label" title="Custom Color Picker">
                  <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><path d="M12 3c-4.97 0-9 4.03-9 9 0 2.12.74 4.07 1.97 5.61L4.35 19.4c-.39.39-.39 1.02 0 1.41.39.39 1.02.39 1.41 0l1.9-1.9C9.23 19.64 10.57 20 12 20c4.97 0 9-4.03 9-9s-4.03-9-9-9zm0 2c3.87 0 7 3.13 7 7s-3.13 7-7 7c-1.15 0-2.23-.28-3.18-.77l3.47-3.47c.39-.39.39-1.02 0-1.41-.39-.39-1.02-.39-1.41 0l-3.47 3.47C6.91 16.87 6.5 15.5 6.5 14c0-3.87 3.13-7 7-7z"/></svg>
                  <input type="color" id="manga-color-picker-input" class="manga-hidden-color-input" />
                </label>
              </div>

              <div class="manga-topbar-divider"></div>

              <!-- Pencil Stroke Width Size Picker -->
              <div class="manga-annot-group manga-annot-sizes" id="manga-size-picker">
                <button type="button" class="manga-size-btn ${this.annotationLineWidth === 2 ? 'is-active' : ''}" data-size="2" title="Fine Stroke (2px)">
                  <span class="manga-size-dot manga-size-dot-sm"></span>
                </button>
                <button type="button" class="manga-size-btn ${this.annotationLineWidth === 4 ? 'is-active' : ''}" data-size="4" title="Medium Stroke (4px)">
                  <span class="manga-size-dot manga-size-dot-md"></span>
                </button>
                <button type="button" class="manga-size-btn ${this.annotationLineWidth === 8 ? 'is-active' : ''}" data-size="8" title="Bold Stroke (8px)">
                  <span class="manga-size-dot manga-size-dot-lg"></span>
                </button>
                <button type="button" class="manga-size-btn ${this.annotationLineWidth === 14 ? 'is-active' : ''}" data-size="14" title="Marker / Highlighter (14px)">
                  <span class="manga-size-dot manga-size-dot-xl"></span>
                </button>
              </div>
            </div>

            <div class="manga-topbar-divider"></div>

            <!-- Undo & Redo (SVG ONLY, NO TEXT) -->
            <div class="manga-annot-group manga-annot-history">
              <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm manga-icon-only-btn" id="btn-annotation-undo" title="Undo Stroke (Ctrl+Z)">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M12.5 8c-2.65 0-5.05.99-6.9 2.6L2 7v9h9l-3.62-3.62c1.39-1.2 3.16-1.88 5.12-1.88 3.54 0 6.55 2.31 7.6 5.5l2.37-.78C21.08 11.03 17.15 8 12.5 8z"/></svg>
              </button>
              <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm manga-icon-only-btn" id="btn-annotation-redo" title="Redo Stroke (Ctrl+Y)">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M18.4 10.6C16.55 8.99 14.15 8 11.5 8c-4.65 0-8.58 3.03-9.96 7.22L3.9 16c1.05-3.19 4.05-5.5 7.6-5.5 1.95 0 3.73.68 5.12 1.88L13 16h9V7l-3.6 3.6z"/></svg>
              </button>
            </div>

            <div class="manga-topbar-divider"></div>

            <!-- Clear Notes Button -->
            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm text-danger" id="btn-clear-annotations" title="Clear page annotations">
              <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M16 9v10H8V9h8m-1.5-6h-5l-1 1H5v2h14V4h-3.5l-1-1zM18 7H6v12c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7z"/></svg>
              <span>Clear</span>
            </button>

            <!-- Done / Close Annotations Button -->
            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm text-gold" id="btn-close-annotation-toolbar" title="Done Annotating">
              <span>Done</span>
            </button>
          </div>

          <!-- Canvas Stage -->
          <div class="manga-stage-card" id="manga-stage-card">
            <div class="manga-canvas-wrapper ${this.activeTool === 'select' ? 'is-selecting-mode' : (this.activeTool === 'draw' ? 'is-drawing-mode' : (this.activeTool === 'eraser' ? 'is-eraser-mode' : ''))}" id="manga-canvas-wrapper">
              <canvas class="manga-canvas" id="manga-canvas"></canvas>
              <canvas class="manga-annotation-canvas" id="manga-annotation-canvas"></canvas>
              <div class="manga-bubble-overlay-layer" id="manga-bubble-overlay-layer"></div>
              <div class="manga-selection-box" id="manga-selection-box" style="display: none;"></div>
            </div>
            <div class="manga-stage-scroll-spacer" aria-hidden="true"></div>
          </div>

          <!-- Tactile Study Inspector Sidebar (Migaku-Style) -->
          <aside class="manga-study-sidebar" id="manga-study-sidebar" style="${this.sidebarVisible ? '' : 'display: none;'}">
            <div class="manga-sidebar-header">
              <div class="flex items-center gap-2">
                <span class="manga-sidebar-badge font-mono text-gold">STUDY INSPECTOR</span>
              </div>
              <div class="flex items-center gap-1">
                <button type="button" class="manga-sidebar-tool-btn" id="btn-switch-inspector-mode" title="Switch between Sidebar and Floating Popover">
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5V5h14v14z"/></svg>
                </button>
                <button type="button" class="manga-sidebar-tool-btn" id="btn-close-study-sidebar" title="Close Sidebar">
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
                </button>
              </div>
            </div>

            <!-- Active Bubble Dialogue Card -->
            <div class="manga-sidebar-sentence-card" id="manga-sidebar-sentence-card">
              <div class="manga-sidebar-sentence-header">
                <span class="manga-active-bubble-badge font-mono" id="manga-active-bubble-label">ACTIVE BUBBLE · #01</span>
              </div>
              <div class="manga-sentence-words-flow font-japanese ${!this.furiganaEnabled ? 'hide-furigana' : ''}" id="manga-sidebar-sentence-text">
                <span class="text-xs text-muted">Click any speech bubble or drag-select on manga to inspect</span>
              </div>
              <div class="manga-sidebar-sentence-actions">
                <button type="button" class="manga-tool-btn ${this.furiganaEnabled ? 'is-active' : ''}" id="btn-toggle-furigana" title="Toggle Furigana Readings">
                  <span>Furigana</span>
                  <span class="manga-furigana-state text-gold">${this.furiganaEnabled ? 'ON' : 'OFF'}</span>
                </button>
                <button type="button" class="manga-tool-btn" id="btn-copy-sentence" title="Copy Japanese Sentence">
                  <svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor"><path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/></svg>
                  <span>Copy</span>
                </button>
              </div>
            </div>

            <!-- Cream Dictionary Card (Matches Reference UI) -->
            <div class="manga-sidebar-cream-card" id="manga-sidebar-cream-card">
              <!-- Hero Target Word Card -->
              <div class="manga-sidebar-hero-word-wrap" id="manga-sidebar-hero-word-wrap">
                <span class="manga-hero-word-reading font-japanese" id="manga-target-reading"></span>
                <span class="manga-hero-word-expression font-japanese" id="manga-target-expression">—</span>
                <div class="manga-hero-word-meta">
                  <span class="manga-jlpt-badge" id="manga-target-jlpt" style="display: none;">N5</span>
                </div>
              </div>

              <!-- 1-Click Save Flashcard Button -->
              <button type="button" class="tactile-btn tactile-btn-gold w-full manga-mine-btn" id="btn-sidebar-mine-card">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>
                <span id="label-sidebar-mine-card">Save</span>
              </button>

              <div class="manga-sidebar-body">
                <!-- Definitions / Glosses -->
                <div class="manga-sidebar-section" id="manga-definitions-section" style="display: none;">
                  <div class="manga-section-subhead">
                    <span>Definitions</span>
                  </div>
                  <div class="manga-definitions-list" id="manga-definitions-list"></div>
                </div>

                <!-- Kanji Breakdown -->
                <div class="manga-sidebar-section" id="manga-kanji-section" style="display: none;">
                  <div class="manga-section-subhead">
                    <span>Kanji Breakdown</span>
                  </div>
                  <div class="manga-kanji-cards-grid" id="manga-kanji-cards-grid"></div>
                </div>
              </div>
            </div>
          </aside>
        </div>

        <!-- Floating Tactile Popover (Solid Ink Surface, Draggable) -->
        <div class="manga-floating-popover" id="manga-floating-popover" style="display: none;">
          <div class="manga-popover-header" id="manga-popover-header" title="Drag to move popover">
            <div class="manga-popover-drag-title">
              <svg class="manga-popover-drag-icon" viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M9 3H7v2h2V3zm4 0h-2v2h2V3zm4 0h-2v2h2V3zM9 7H7v2h2V7zm4 0h-2v2h2V7zm4 0h-2v2h2V7zM9 11H7v2h2v-2zm4 0h-2v2h2v-2zm4 0h-2v2h2v-2zm-8 4H7v2h2v-2zm4 0h-2v2h2v-2zm4 0h-2v2h2v-2zm-8 4H7v2h2v-2zm4 0h-2v2h2v-2zm4 0h-2v2h2v-2z"/></svg>
              <span class="manga-popover-badge font-mono text-gold">INSPECTOR</span>
            </div>
            <div class="flex items-center gap-1">
              <button type="button" class="manga-sidebar-tool-btn" id="btn-switch-popover-mode" title="Switch to Docked Sidebar">
                <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H14V5h5v14z"/></svg>
              </button>
              <button type="button" class="manga-popover-close-btn" id="btn-close-popover" aria-label="Close Popover">
                <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
              </button>
            </div>
          </div>
          <div class="manga-popover-sentence ${!this.furiganaEnabled ? 'hide-furigana' : ''}" id="manga-popover-sentence">
            <span class="text-xs text-muted">Running OCR...</span>
          </div>
          <div class="manga-popover-divider"></div>
          <div class="manga-popover-lookup" id="manga-popover-lookup">
            <span class="text-xs text-muted">Looking up dictionary...</span>
          </div>
        </div>

        <!-- Floating Reader Bottom Navigation Bar -->
        <footer class="manga-reader-bottombar">
          <div class="manga-nav-pill-container">
            <button type="button" class="manga-nav-btn" id="btn-reader-prev" title="Previous Page" aria-label="Previous Page">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M15.41 7.41L14 6l-6 6 6 6 1.41-1.41L10.83 12z"/></svg>
            </button>

            <div class="manga-page-stepper">
              <input type="number" id="manga-page-input" class="manga-page-input" min="1" max="${this.pageCount}" value="${this.currentPage}">
              <span class="manga-page-total font-mono">/ ${this.pageCount}</span>
            </div>

            <button type="button" class="manga-nav-btn" id="btn-reader-next" title="Next Page" aria-label="Next Page">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/></svg>
            </button>
          </div>
        </footer>

        <!-- Pacman Loading Overlay -->
        <div class="manga-loading-overlay" id="manga-loading-overlay" style="display: none;">
          <div class="manga-loading-card">
            <div class="manga-loading-pacman-wrap">
              ${PACMAN_LOADING_SVG}
            </div>
            <div class="manga-loading-text" id="manga-loading-status-text">Loading volume...</div>
            <div class="manga-loading-subtext" id="manga-loading-subtext">Reading pages into memory</div>
          </div>
        </div>
      </div>
    `;

    this.setupReaderEvents();
    this.renderCurrentPage();
  }

  exitReaderToLibrary() {
    if (this.activeMode !== 'reader') return;
    if (this.isFullscreenFocus) {
      this.toggleFullscreenFocus(false);
    }
    const viewContainer = this.container?.closest('#view-container') || document.getElementById('view-container');
    if (viewContainer) {
      viewContainer.classList.remove('manga-reader-active');
    }
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.remove('manga-reader-active');
      document.body.classList.remove('manga-fullscreen-active');
    }
    this.closePopover();
    this.closeSidebar();
    this.clearBubbleOverlays();
    this.resetZoom();
    this.bookmarkDrawerOpen = false;
    if (this._canvasResizeObserver) {
      this._canvasResizeObserver.disconnect();
      this._canvasResizeObserver = null;
    }
    this._cleanupReaderResources();
    if (this._docAnnotateCloseHandler && typeof document !== 'undefined') {
      document.removeEventListener('click', this._docAnnotateCloseHandler);
      this._docAnnotateCloseHandler = null;
    }
    this.prefetchOcrCache.clear();
    this.currentBook = null;
    this.activeMode = 'library';
    this.render();
  }

  setupReaderEvents() {
    const btnBackLib = this.container.querySelector('#btn-reader-back-library');
    btnBackLib?.addEventListener('click', () => {
      this.exitReaderToLibrary();
    });

    if (!this.boundMouseBackHandler) {
      this.boundMouseBackHandler = (e) => {
        if (e.button === 3 && this.activeMode === 'reader') {
          e.preventDefault();
          e.stopPropagation();
          this.exitReaderToLibrary();
        }
      };
      window.addEventListener('mouseup', this.boundMouseBackHandler);
      window.addEventListener('auxclick', this.boundMouseBackHandler);
    }

    if (!this.boundPopStateHandler) {
      this.boundPopStateHandler = () => {
        if (this.activeMode === 'reader') {
          this.exitReaderToLibrary();
        }
      };
      window.addEventListener('popstate', this.boundPopStateHandler);
    }

    const btnFullscreen = this.container.querySelector('#btn-reader-fullscreen');
    btnFullscreen?.addEventListener('click', () => {
      this.toggleFullscreenFocus();
    });

    if (!this._fullScreenCleanup) {
      const handleFs = (isFull) => {
        if (this.activeMode === 'reader' && this.isFullscreenFocus !== isFull) {
          this.isFullscreenFocus = isFull;
          this._syncFullscreenFocusUI();
        }
      };
      if (window.desktopAPI?.onFullScreenChange) {
        this._fullScreenCleanup = window.desktopAPI.onFullScreenChange(handleFs);
      } else if (typeof document !== 'undefined') {
        const handler = () => handleFs(Boolean(document.fullscreenElement));
        document.addEventListener('fullscreenchange', handler);
        this._fullScreenCleanup = () => document.removeEventListener('fullscreenchange', handler);
      }
    }

    const btnNext = this.container.querySelector('#btn-reader-next');
    btnNext?.addEventListener('click', () => this.nextPage());

    const btnPrev = this.container.querySelector('#btn-reader-prev');
    btnPrev?.addEventListener('click', () => this.prevPage());

    const pageInput = this.container.querySelector('#manga-page-input');
    pageInput?.addEventListener('change', (e) => {
      const pageNum = parseInt(e.target.value, 10);
      if (!isNaN(pageNum) && pageNum >= 1 && pageNum <= this.pageCount) {
        this.goToPage(pageNum);
      }
    });
    pageInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const pageNum = parseInt(e.target.value, 10);
        if (!isNaN(pageNum) && pageNum >= 1 && pageNum <= this.pageCount) {
          this.goToPage(pageNum);
          pageInput.blur();
        }
      }
    });

    // Bookmarks Drawer & Toggle
    const toggleBookmarksDrawer = () => {
      this.bookmarkDrawerOpen = !this.bookmarkDrawerOpen;
      const drawer = this.container.querySelector('#manga-bookmark-drawer');
      if (drawer) {
        drawer.style.display = this.bookmarkDrawerOpen ? 'flex' : 'none';
        if (this.bookmarkDrawerOpen) {
          this.renderBookmarksList();
        }
      }
    };
    const btnBookmarks = this.container.querySelector('#btn-reader-bookmarks');
    btnBookmarks?.addEventListener('click', toggleBookmarksDrawer);
    const btnMobileBookmarks = this.container.querySelector('#btn-mobile-bookmarks');
    btnMobileBookmarks?.addEventListener('click', toggleBookmarksDrawer);

    const btnCloseDrawer = this.container.querySelector('#btn-close-bookmark-drawer');
    btnCloseDrawer?.addEventListener('click', () => {
      this.bookmarkDrawerOpen = false;
      const drawer = this.container.querySelector('#manga-bookmark-drawer');
      if (drawer) drawer.style.display = 'none';
    });

    const btnToggleBmPage = this.container.querySelector('#btn-toggle-bookmark-page');
    btnToggleBmPage?.addEventListener('click', () => {
      this.toggleBookmarkCurrentPage();
    });

    // Furigana Readings Toggle
    const btnFurigana = this.container.querySelector('#btn-toggle-furigana');
    btnFurigana?.addEventListener('click', () => {
      this.furiganaEnabled = !this.furiganaEnabled;
      localStorage.setItem('manga_furigana_enabled', this.furiganaEnabled ? 'true' : 'false');
      this.updateFuriganaUI();
    });

    const btnSingle = this.container.querySelector('#btn-spread-single');
    const btnDouble = this.container.querySelector('#btn-spread-double');

    const rehydrateInspectorAfterRender = () => {
      if (this.recognizedText && Array.isArray(this.recognizedTokens) && this.recognizedTokens.length > 0) {
        this.renderSentenceWords(this.recognizedTokens, this.recognizedText);
        if (this.activeToken) {
          this.inspectToken(this.activeToken, { skipMobileDrawer: true });
        }
      }
    };

    btnSingle?.addEventListener('click', () => {
      if (this.spreadMode !== 'single') {
        this.spreadMode = 'single';
        localStorage.setItem(STORAGE_KEY_SPREAD, 'single');
        this.render();
        rehydrateInspectorAfterRender();
      }
    });

    btnDouble?.addEventListener('click', () => {
      if (this.spreadMode !== 'double') {
        this.spreadMode = 'double';
        localStorage.setItem(STORAGE_KEY_SPREAD, 'double');
        this.render();
        rehydrateInspectorAfterRender();
      }
    });

    const btnMobileSpread = this.container.querySelector('#btn-mobile-spread-toggle');
    btnMobileSpread?.addEventListener('click', () => {
      this.spreadMode = this.spreadMode === 'double' ? 'single' : 'double';
      localStorage.setItem(STORAGE_KEY_SPREAD, this.spreadMode);
      this.render();
      rehydrateInspectorAfterRender();
    });

    const btnBubbleToggle = this.container.querySelector('#btn-toggle-bubble-display');
    btnBubbleToggle?.addEventListener('click', () => this.toggleBubbleDisplay());

    const btnMobileDraw = this.container.querySelector('#btn-mobile-toggle-draw');
    btnMobileDraw?.addEventListener('click', () => {
      if (this.activeTool === 'draw' || this.activeTool === 'eraser') {
        this.setActiveTool('move');
      } else {
        this.setActiveTool('draw');
      }
    });

    const btnToggleSidebarMobile = this.container.querySelector('#btn-toggle-study-sidebar-mobile');
    btnToggleSidebarMobile?.addEventListener('click', () => this.toggleSidebar());

    const btnMobileZoomReset = this.container.querySelector('#btn-mobile-zoom-reset');
    btnMobileZoomReset?.addEventListener('click', () => this.resetZoom());

    const btnAnnotPencil = this.container.querySelector('#btn-annot-pencil');
    btnAnnotPencil?.addEventListener('click', () => this.setActiveTool('draw'));

    const btnAnnotEraser = this.container.querySelector('#btn-annot-eraser');
    btnAnnotEraser?.addEventListener('click', () => this.setActiveTool('eraser'));

    const btnCloseAnnot = this.container.querySelector('#btn-close-annotation-toolbar');
    btnCloseAnnot?.addEventListener('click', () => this.setActiveTool('move'));

    const btnZoomIn = this.container.querySelector('#btn-zoom-in');
    btnZoomIn?.addEventListener('click', () => this.zoomIn());

    const btnZoomOut = this.container.querySelector('#btn-zoom-out');
    btnZoomOut?.addEventListener('click', () => this.zoomOut());

    const btnZoomReset = this.container.querySelector('#btn-zoom-reset');
    btnZoomReset?.addEventListener('click', () => this.resetZoom());

    const btnZoomFitWidth = this.container.querySelector('#btn-zoom-fit-width');
    btnZoomFitWidth?.addEventListener('click', () => this.fitWidth());

    // Annotate Dropdown Menu Toggle
    const btnAnnotateDropdown = this.container.querySelector('#btn-annotate-dropdown');
    const annotateMenu = this.container.querySelector('#manga-annotate-dropdown-menu');
    const closeAnnotateMenu = () => {
      if (annotateMenu) annotateMenu.style.display = 'none';
      if (btnAnnotateDropdown) btnAnnotateDropdown.setAttribute('aria-expanded', 'false');
    };
    btnAnnotateDropdown?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!annotateMenu) return;
      const isOpen = annotateMenu.style.display !== 'none';
      annotateMenu.style.display = isOpen ? 'none' : 'flex';
      btnAnnotateDropdown.setAttribute('aria-expanded', isOpen ? 'false' : 'true');
    });
    if (this._docAnnotateCloseHandler) {
      document.removeEventListener('click', this._docAnnotateCloseHandler);
    }
    this._docAnnotateCloseHandler = (e) => {
      const wrap = this.container?.querySelector('#manga-annotate-dropdown-wrap');
      if (wrap && !wrap.contains(e.target)) {
        closeAnnotateMenu();
      }
    };
    document.addEventListener('click', this._docAnnotateCloseHandler);

    // Move vs Select vs Draw vs Eraser Interaction Tools
    const btnToolMove = this.container.querySelector('#btn-tool-move');
    btnToolMove?.addEventListener('click', () => { this.setActiveTool('move'); closeAnnotateMenu(); });

    const btnToolSelect = this.container.querySelector('#btn-tool-select');
    btnToolSelect?.addEventListener('click', () => { this.setActiveTool('select'); closeAnnotateMenu(); });

    const btnToolDraw = this.container.querySelector('#btn-tool-draw');
    btnToolDraw?.addEventListener('click', () => { this.setActiveTool('draw'); closeAnnotateMenu(); });

    const btnToolEraser = this.container.querySelector('#btn-tool-eraser');
    btnToolEraser?.addEventListener('click', () => { this.setActiveTool('eraser'); closeAnnotateMenu(); });

    const btnClearNotesMenu = this.container.querySelector('#btn-clear-annotations-menu');
    btnClearNotesMenu?.addEventListener('click', () => { this.clearCurrentPageAnnotations(); closeAnnotateMenu(); });

    // Color Swatches, Color Picker & Size Controls
    const btnAnnotSettingsToggle = this.container.querySelector('#btn-annot-settings-toggle');
    btnAnnotSettingsToggle?.addEventListener('click', (e) => {
      e.stopPropagation();
      const tb = this.container?.querySelector('#manga-annotation-toolbar');
      tb?.classList.toggle('is-settings-open');
    });

    const colorSwatches = this.container.querySelectorAll('.manga-color-swatch');
    colorSwatches?.forEach(btn => {
      btn.addEventListener('click', () => {
        const color = btn.getAttribute('data-color');
        if (color) {
          this.annotationColor = color;
          colorSwatches.forEach(b => b.classList.toggle('is-active', b === btn));
          const dot = this.container?.querySelector('#manga-annot-color-dot');
          if (dot) dot.style.background = color;
          const pickerInput = this.container?.querySelector('#manga-color-picker-input');
          if (pickerInput) {
            pickerInput.value = resolveCanvasColor(color);
          }
          const pickerLabel = this.container?.querySelector('.manga-color-picker-label');
          if (pickerLabel) {
            pickerLabel.style.borderColor = 'var(--tactile-stroke)';
          }
          if (this.activeTool !== 'draw' && this.activeTool !== 'eraser') {
            this.setActiveTool('draw');
          }
          this.container?.querySelector('#manga-annotation-toolbar')?.classList.remove('is-settings-open');
        }
      });
    });

    const colorPickerInput = this.container.querySelector('#manga-color-picker-input');
    colorPickerInput?.addEventListener('input', (e) => {
      const customHex = e.target.value;
      if (customHex) {
        this.annotationColor = customHex;
        colorSwatches.forEach(b => b.classList.remove('is-active'));
        const dot = this.container?.querySelector('#manga-annot-color-dot');
        if (dot) dot.style.background = customHex;
        const pickerLabel = this.container?.querySelector('.manga-color-picker-label');
        if (pickerLabel) {
          pickerLabel.style.borderColor = customHex;
        }
        if (this.activeTool !== 'draw' && this.activeTool !== 'eraser') {
          this.setActiveTool('draw');
        }
      }
    });

    const sizeBtns = this.container.querySelectorAll('.manga-size-btn');
    sizeBtns?.forEach(btn => {
      btn.addEventListener('click', () => {
        const size = parseInt(btn.getAttribute('data-size'), 10) || 4;
        this.annotationLineWidth = size;
        sizeBtns.forEach(b => b.classList.toggle('is-active', b === btn));
        const sizeLabel = this.container?.querySelector('#manga-annot-size-label');
        if (sizeLabel) sizeLabel.textContent = `${size}px`;
        this.container?.querySelector('#manga-annotation-toolbar')?.classList.remove('is-settings-open');
      });
    });

    // Undo & Redo (SVG icon only, no text)
    const btnUndo = this.container.querySelector('#btn-annotation-undo');
    btnUndo?.addEventListener('click', () => this.undoAnnotationStroke());

    const btnRedo = this.container.querySelector('#btn-annotation-redo');
    btnRedo?.addEventListener('click', () => this.redoAnnotationStroke());

    const btnClearNotes = this.container.querySelector('#btn-clear-annotations');
    btnClearNotes?.addEventListener('click', () => this.clearCurrentPageAnnotations());

    const stageCard = this.container.querySelector('#manga-stage-card');
    stageCard?.addEventListener('wheel', (e) => {
      // 1. Ctrl / Meta + Wheel: Zooming with smooth throttle
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const now = Date.now();
        if (now - this.lastWheelZoomTime > 50) {
          this.lastWheelZoomTime = now;
          if (e.deltaY < 0) {
            this.zoomIn();
          } else {
            this.zoomOut();
          }
        }
        return;
      }

      // 2. Normal Wheel Scrolling
      const canScrollVertically = stageCard.scrollHeight > stageCard.clientHeight + 10;
      const canScrollHorizontally = stageCard.scrollWidth > stageCard.clientWidth + 10;

      if (canScrollVertically || canScrollHorizontally) {
        // Content overflows: allow natural smooth scroll throughout the page without interruption!
        // Never hijack scrolling to prematurely turn the page while reading!
        return;
      }

      // 3. Page fits in window (no scrollbars): wheel down = Next Page, wheel up = Prev Page
      if (Math.abs(e.deltaY) > 25) {
        e.preventDefault();
        const now = Date.now();
        if (now - this.lastWheelPageTurnTime > 350) {
          this.lastWheelPageTurnTime = now;
          if (e.deltaY > 0) {
            this.nextPage();
          } else {
            this.prevPage();
          }
        }
      }
    }, { passive: false });

    // Drag-to-Pan & OCR Selection Pointer Events (with fallback)
    if (typeof window !== 'undefined' && 'PointerEvent' in window) {
      stageCard?.addEventListener('pointerdown', (e) => this.handlePointerDown(e));
      stageCard?.addEventListener('pointercancel', (e) => this.handlePointerCancel(e));
    } else {
      stageCard?.addEventListener('mousedown', (e) => this.handleMouseDown(e));
    }

    const btnDetect = this.container.querySelector('#btn-detect-bubbles');
    btnDetect?.addEventListener('click', () => {
      if (this.detectedBubbles.length > 0) {
        this.clearBubbleOverlays();
      } else {
        this.detectBubblesOnCurrentPage();
      }
    });

    const btnToggleSidebar = this.container.querySelector('#btn-toggle-study-sidebar');
    btnToggleSidebar?.addEventListener('click', () => this.toggleSidebar());

    const btnCloseSidebar = this.container.querySelector('#btn-close-study-sidebar');
    btnCloseSidebar?.addEventListener('click', () => this.closeSidebar());

    const btnSwitchInspector = this.container.querySelector('#btn-switch-inspector-mode');
    btnSwitchInspector?.addEventListener('click', () => this.switchInspectorMode());

    const btnSwitchPopover = this.container.querySelector('#btn-switch-popover-mode');
    btnSwitchPopover?.addEventListener('click', () => this.switchInspectorMode());

    const btnClosePop = this.container.querySelector('#btn-close-popover');
    btnClosePop?.addEventListener('click', () => this.closePopover());

    const btnCopySentence = this.container.querySelector('#btn-copy-sentence');
    btnCopySentence?.addEventListener('click', () => this.copySentence());

    const btnMineCard = this.container.querySelector('#btn-sidebar-mine-card');
    btnMineCard?.addEventListener('click', () => this.mineActiveWord());

    const kanjiGrid = this.container.querySelector('#manga-kanji-cards-grid');
    kanjiGrid?.addEventListener('click', (e) => {
      const card = e.target.closest('.manga-kanji-card');
      if (card && card.dataset.character) {
        this.openKanjiInTab(card.dataset.character);
      }
    });

    this.setupPopoverDrag();

    if (this._resizeObserver) {
      try { this._resizeObserver.disconnect(); } catch (_) {}
      this._resizeObserver = null;
    }
    if (this._canvasResizeObserver) {
      try { this._canvasResizeObserver.disconnect(); } catch (_) {}
      this._canvasResizeObserver = null;
    }
    if (this.boundLibraryDragOver && this.container) {
      this.container.removeEventListener('dragover', this.boundLibraryDragOver);
    }
    if (this.boundLibraryDrop && this.container) {
      this.container.removeEventListener('drop', this.boundLibraryDrop);
    }
    const mainCanvas = this.container.querySelector('#manga-canvas');
    if (mainCanvas && typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => {
        this._scheduleOverlayResizeSync();
      });
      this._resizeObserver.observe(mainCanvas);
    }

    const wrapper = this.container.querySelector('#manga-canvas-wrapper');
    wrapper?.addEventListener('dragover', (e) => e.preventDefault());
    wrapper?.addEventListener('drop', async (e) => {
      e.preventDefault();
      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length > 0) await this.openFiles(files);
    });

    const popoverLookup = this.container.querySelector('#manga-popover-lookup');
    popoverLookup?.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-manga-mine-word');
      if (btn && btn.dataset.word) {
        this.mineWord(btn.dataset.word, btn.dataset.reading, btn.dataset.meaning, btn);
      }
    });

    this.updateCursorState();
  }

  /* -------------------------------------------------------------------------
   * File Loading & IndexedDB Persistence
   * ------------------------------------------------------------------------- */
  async openFiles(files) {
    if (!files || files.length === 0) return;
    if (files.length === 1) {
      await this.openFile(files[0], true, true);
      return;
    }

    this.showLoading('Adding Manga to Library...', `${files.length} volumes selected`);
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      this.updateLoadingStatus(`Processing ${file.name}...`, `Volume ${i + 1} of ${files.length}`);
      await new Promise(r => setTimeout(r, 25));
      await this.openFile(file, false, false);
    }
    this.hideLoading();
    this.activeMode = 'library';
    this.render();
  }

  /**
   * Inspect a ZIP archive to detect whether it contains multiple manga volumes
   * (nested PDFs, CBZs, or chapter/volume image directories).
   */
  async analyzeZipContents(arrayBuffer) {
    if (typeof window.JSZip === 'undefined') {
      return { isBundle: false, isMultiVolume: false, items: [] };
    }

    try {
      const zip = new window.JSZip();
      const loadedZip = await zip.loadAsync(arrayBuffer);

      const validMangaExts = ['.pdf', '.cbz', '.cbr', '.zip'];
      const validImgExts = ['.jpg', '.jpeg', '.png', '.webp', '.avif', '.gif'];

      const nestedMangaFiles = [];
      const imageEntries = [];

      loadedZip.forEach((relPath, entry) => {
        if (entry.dir) return;
        // Skip Mac metadata and hidden dot-files
        if (relPath.startsWith('__MACOSX/') || relPath.includes('/.') || relPath.startsWith('.')) return;

        const lower = relPath.toLowerCase();
        if (validMangaExts.some(ext => lower.endsWith(ext))) {
          nestedMangaFiles.push({ relPath, entry });
        } else if (validImgExts.some(ext => lower.endsWith(ext))) {
          imageEntries.push({ relPath, entry });
        }
      });

      // 1. If the ZIP contains nested manga documents (.pdf, .cbz, .zip)
      if (nestedMangaFiles.length > 0) {
        nestedMangaFiles.sort((a, b) => a.relPath.localeCompare(b.relPath, undefined, { numeric: true, sensitivity: 'base' }));
        const items = nestedMangaFiles.map(f => {
          const parts = f.relPath.split('/');
          const filename = parts[parts.length - 1];
          const title = filename.replace(/\.[^/.]+$/, '').trim();
          const ext = filename.split('.').pop()?.toLowerCase();
          return {
            type: ext === 'pdf' ? 'pdf' : 'cbz',
            title,
            entry: f.entry,
            isNestedFile: true
          };
        });

        return {
          isBundle: true,
          isMultiVolume: items.length > 1,
          items
        };
      }

      // 2. If the ZIP contains images, check if they are organized into multiple subdirectories
      if (imageEntries.length > 0) {
        const pathPartsList = imageEntries.map(e => e.relPath.split('/'));
        let commonPrefixLength = 0;
        if (pathPartsList.length > 0 && pathPartsList[0].length > 2) {
          const firstParts = pathPartsList[0];
          for (let i = 0; i < firstParts.length - 1; i++) {
            const seg = firstParts[i];
            if (pathPartsList.every(parts => parts.length > i + 1 && parts[i] === seg)) {
              commonPrefixLength = i + 1;
            } else {
              break;
            }
          }
        }

        const volumeMap = new Map();
        for (const img of imageEntries) {
          const parts = img.relPath.split('/');
          const relativeParts = parts.slice(commonPrefixLength);
          let volName = 'Root';
          if (relativeParts.length > 1) {
            volName = relativeParts[0].trim();
          }

          if (!volumeMap.has(volName)) {
            volumeMap.set(volName, []);
          }
          volumeMap.get(volName).push({
            relPath: img.relPath,
            entry: img.entry,
            localName: relativeParts.slice(1).join('/') || parts[parts.length - 1]
          });
        }

        const volumeNames = Array.from(volumeMap.keys()).filter(k => k !== 'Root' || volumeMap.size === 1);
        if (volumeMap.size > 1 && !volumeMap.has('Root')) {
          const items = [];
          volumeNames.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
          for (const volName of volumeNames) {
            const imgs = volumeMap.get(volName) || [];
            imgs.sort((a, b) => a.localName.localeCompare(b.localName, undefined, { numeric: true, sensitivity: 'base' }));
            items.push({
              type: 'cbz_folder',
              title: volName,
              images: imgs,
              isNestedFile: false
            });
          }

          return {
            isBundle: true,
            isMultiVolume: true,
            items
          };
        }
      }
    } catch (err) {
      console.warn('[MangaView] Error during zip analysis:', err);
    }

    return { isBundle: false, isMultiVolume: false, items: [] };
  }

  async importZipBundle(file, arrayBuffer, analysis, createFolder = true) {
    const rawName = file.name.replace(/\.[^/.]+$/, '').trim();
    const folderName = rawName || 'Manga Bundle';

    let targetFolderId = this.activeFolderId === 'all' ? 'default' : this.activeFolderId;

    if (createFolder) {
      let targetFolder = this.folders.find(f => f.name.toLowerCase() === folderName.toLowerCase());
      if (!targetFolder) {
        targetFolder = {
          id: 'folder_' + Date.now(),
          name: folderName
        };
        this.folders.push(targetFolder);
        this.saveFolders();
      }
      targetFolderId = targetFolder.id;
    }

    const totalItems = analysis.items.length;
    this.showLoading(`Unpacking ${escapeHtml(folderName)}...`, `Found ${totalItems} manga volumes`);

    try {
      for (let i = 0; i < totalItems; i++) {
        const item = analysis.items[i];
        this.updateLoadingStatus(
          `Extracting ${item.title}...`,
          `Volume ${i + 1} of ${totalItems}`
        );
        await new Promise(r => setTimeout(r, 25));

        let itemBuffer;
        if (item.isNestedFile) {
          itemBuffer = await item.entry.async('arraybuffer');
        } else if (item.type === 'cbz_folder') {
          const volZip = new window.JSZip();
          for (const img of item.images) {
            const bytes = await img.entry.async('uint8array');
            volZip.file(img.localName, bytes);
          }
          itemBuffer = await volZip.generateAsync({ type: 'arraybuffer' });
        }

        if (!itemBuffer) continue;

        const volType = item.type === 'pdf' ? 'pdf' : 'cbz';
        const existingIdx = this.books.findIndex(b => b.title === item.title && (b.folderId || 'default') === targetFolderId);
        const bookId = existingIdx >= 0
          ? this.books[existingIdx].id
          : ('book_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6));

        const stored = await storeBookFile(bookId, itemBuffer, {
          title: item.title,
          filename: `${item.title}.${volType}`,
          type: volType
        });
        if (!stored) {
          throw new Error(`Failed to save "${item.title}" to persistent storage.`);
        }
        const verifyStatus = await verifyBookStorage(bookId);
        if (!verifyStatus || !verifyStatus.verified) {
          await deleteBookFile(bookId);
          throw new Error(`Storage verification failed for "${item.title}".`);
        }

        const newBook = {
          id: bookId,
          title: item.title,
          filename: `${item.title}.${volType}`,
          size: itemBuffer.byteLength,
          type: volType,
          folderId: targetFolderId,
          pageCount: 1,
          currentPage: existingIdx >= 0 ? (this.books[existingIdx].currentPage || 1) : 1,
          coverUrl: '',
          coverVersion: 2,
          updatedAt: Date.now() + (totalItems - i) * 1000
        };

        if (newBook.type === 'pdf') {
          await this.initPdfFromBuffer(newBook, itemBuffer);
        } else {
          await this.initCbzFromBuffer(newBook, itemBuffer);
        }

        await this.generateCrispCover(newBook, true);
        await new Promise(r => setTimeout(r, 20));

        if (existingIdx >= 0) {
          this.books[existingIdx] = newBook;
        } else {
          this.books.push(newBook);
        }
      }

      this.books.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      this.saveLibrary();

      // Free parsing memory so unread volumes are not held in RAM
      this.pdfDoc = null;
      this.cbzZip = null;
      this.cbzImageEntries = [];

      if (createFolder) {
        this.activeFolderId = targetFolderId;
      }
      this.activeMode = 'library';
      this.render();
    } catch (err) {
      console.error('[MangaView] Failed to import zip bundle:', err);
      this.showToast(`Failed to import ZIP bundle: ${err?.message || err}`);
    } finally {
      this.pdfDoc = null;
      this.cbzZip = null;
      this.cbzImageEntries = [];
      this.hideLoading();
    }
  }

  showZipImportModal(file, arrayBuffer, analysis) {
    const rawName = file.name.replace(/\.[^/.]+$/, '').trim();
    const folderName = rawName || 'Manga Bundle';

    this.showModal(`
      <div class="tactile-modal-backdrop" id="manga-modal-backdrop">
        <div class="tactile-modal-card">
          <h3 class="text-base font-bold text-warm-paper">ZIP Bundle Detected</h3>
          <p class="text-xs text-muted mt-2">
            "<strong>${escapeHtml(file.name)}</strong>" contains <strong>${analysis.items.length}</strong> manga volume(s).
          </p>
          <p class="text-xs text-muted mt-1">
            Would you like to auto-create folder "<strong>${escapeHtml(folderName)}</strong>" with all volumes inside?
          </p>
          <div class="modal-actions-row mt-4">
            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm" id="btn-modal-import-current">Import to Current Folder</button>
            <button type="button" class="tactile-btn tactile-btn-primary tactile-btn-sm" id="btn-modal-create-folder">Create Folder & Import All</button>
          </div>
        </div>
      </div>
    `, () => {
      const btnCreate = this.container.querySelector('#btn-modal-create-folder');
      const btnCurrent = this.container.querySelector('#btn-modal-import-current');

      btnCreate?.addEventListener('click', () => {
        this.closeModal();
        this.importZipBundle(file, arrayBuffer, analysis, true);
      });

      btnCurrent?.addEventListener('click', () => {
        this.closeModal();
        this.importZipBundle(file, arrayBuffer, analysis, false);
      });
    });
  }

  async openFile(file, autoOpen = true, shouldRender = true) {
    if (!file) return;

    const extension = file.name.split('.').pop()?.toLowerCase();

    // Check if uploaded file is a ZIP bundle containing multiple mangas or manga files
    if (extension === 'zip') {
      try {
        const arrayBuffer = await file.arrayBuffer();
        const analysis = await this.analyzeZipContents(arrayBuffer);

        if (analysis.isBundle) {
          if (this.autoFolderZip) {
            await this.importZipBundle(file, arrayBuffer, analysis, true);
            return;
          } else {
            this.showZipImportModal(file, arrayBuffer, analysis);
            return;
          }
        }
      } catch (err) {
        console.warn('[MangaView] ZIP bundle analysis fallback to normal:', err);
      }
    }

    if (shouldRender) {
      this.showLoading('Adding Manga to Library...', file.name);
    }

    try {
      const title = file.name.replace(/\.[^/.]+$/, '');
      const targetFolderId = this.activeFolderId === 'all' ? 'default' : this.activeFolderId;
      const existingBook = this.books.find(b => b.title === title && (b.folderId || 'default') === targetFolderId);
      const bookId = existingBook ? existingBook.id : ('book_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6));

      let type = 'image';
      if (extension === 'pdf') type = 'pdf';
      else if (extension === 'cbz' || extension === 'zip') type = 'cbz';

      this.updateLoadingStatus('Reading file bytes...', file.name);
      await new Promise(r => setTimeout(r, 20));
      const arrayBuffer = await file.arrayBuffer();

      this.updateLoadingStatus('Saving to offline storage...', 'Storing in persistent storage');
      const stored = await storeBookFile(bookId, arrayBuffer, { title, filename: file.name, type });
      if (!stored) {
        throw new Error('Failed to save book to persistent storage. Storage quota may be exceeded.');
      }

      const verifyStatus = await verifyBookStorage(bookId);
      if (!verifyStatus || !verifyStatus.verified) {
        await deleteBookFile(bookId);
        throw new Error('Storage verification failed. The book could not be safely verified on disk.');
      }

      const newBook = {
        id: bookId,
        title,
        filename: file.name,
        size: arrayBuffer.byteLength,
        type,
        folderId: this.activeFolderId === 'all' ? 'default' : this.activeFolderId,
        pageCount: 1,
        currentPage: 1,
        coverUrl: '',
        coverVersion: 2,
        updatedAt: Date.now()
      };

      this.updateLoadingStatus('Preparing pages...', 'Reading document structure');
      await new Promise(r => setTimeout(r, 20));
      if (type === 'pdf') {
        await this.initPdfFromBuffer(newBook, arrayBuffer);
      } else if (type === 'cbz') {
        await this.initCbzFromBuffer(newBook, arrayBuffer);
      } else {
        newBook.pageCount = 1;
        newBook.currentPage = 1;
      }

      const existingIdx = this.books.findIndex(b => b.title === title && b.folderId === newBook.folderId);
      if (existingIdx >= 0) {
        newBook.id = this.books[existingIdx].id;
        newBook.currentPage = this.books[existingIdx].currentPage || 1;
        newBook.folderId = this.books[existingIdx].folderId || newBook.folderId;
        this.books[existingIdx] = newBook;
      } else {
        this.books.unshift(newBook);
      }

      if (autoOpen) {
        this.currentBook = newBook;
        this.currentPage = newBook.currentPage || 1;
        this.pageCount = newBook.pageCount || 1;
      }

      this.updateLoadingStatus('Generating crisp cover...', 'Rendering high-resolution thumbnail');
      await new Promise(r => setTimeout(r, 20));
      await this.generateCrispCover(newBook, true);

      if (!autoOpen) {
        if (this.pdfDoc) {
          try { await this.pdfDoc.destroy?.(); } catch (_) {}
          this.pdfDoc = null;
        }
        this.cbzZip = null;
        this.cbzImageEntries = [];
      }

      this.saveLibrary();

      if (shouldRender) {
        if (autoOpen) {
          this.activeMode = 'reader';
        } else {
          this.activeMode = 'library';
        }
        this.render();
      }
    } catch (err) {
      console.error('[MangaView] Failed to open file:', err);
      this.showToast(`Failed to import ${file.name}: ${err?.message || err}`);
    } finally {
      if (shouldRender) {
        this.hideLoading();
      }
    }
  }

  async loadAndOpenBook(bookId, initialPage = null) {
    const book = this.books.find(b => b.id === bookId);
    if (!book) return;

    let buffer = this._memoryBookBuffers?.get(bookId) || null;
    if (!buffer) {
      buffer = await getBookFileBuffer(bookId);
    }
    if (!buffer || buffer.byteLength === 0) {
      if (buffer && buffer.byteLength === 0) {
        await deleteBookFile(bookId);
      }
      // Cloud book: immediately present transfer options without showing/flashing downloading spinner
      this.showCloudBookHelpModal(book);
      return;
    } else {
      this.showLoading('Opening Volume...', book.title);
    }

    try {
      this.updateLoadingStatus('Initializing pages...', 'Parsing volume contents');
      if (this._canvasResizeObserver) {
      this._canvasResizeObserver.disconnect();
      this._canvasResizeObserver = null;
    }
    this._cleanupReaderResources();
      // Sniff magic bytes to guarantee cbz vs pdf detection
      if (buffer && buffer.byteLength >= 4) {
        const header = new Uint8Array(buffer, 0, 4);
        if (header[0] === 0x50 && header[1] === 0x4B && header[2] === 0x03 && header[3] === 0x04) {
          book.type = 'cbz';
        } else if (header[0] === 0x25 && header[1] === 0x50 && header[2] === 0x44 && header[3] === 0x46) {
          book.type = 'pdf';
        }
      }
      if (book.type === 'pdf') {
        await this.initPdfFromBuffer(book, buffer);
        if (!this.pdfDoc) {
          throw new Error('Could not initialize PDF document');
        }
      } else if (book.type === 'cbz') {
        await this.initCbzFromBuffer(book, buffer);
        if (!Array.isArray(this.cbzImageEntries) || this.cbzImageEntries.length === 0) {
          throw new Error('No readable pages found in CBZ archive');
        }
      } else if (book.type === 'image') {
        this._imageBuffer = buffer;
        book.pageCount = 1;
        book.totalPages = 1;
      }

      // Upgrade cover thumbnail if missing or older low-res version
      if (!book.coverUrl || book.coverVersion !== 4) {
        this.updateLoadingStatus('Rendering crisp cover...', 'Updating thumbnail');
        await this.generateCrispCover(book, true);
      }

      this.currentBook = book;
      this.loadPrebakedOcrForBook(book.id).catch(() => {});
      if (!Array.isArray(this.currentBook.bookmarks)) {
        this.currentBook.bookmarks = [];
      }
      this.currentPage = (initialPage !== null && !isNaN(initialPage)) ? initialPage : (book.currentPage || 1);
      this.pageCount = book.pageCount || 1;
      this.activeMode = 'reader';
      try {
        if (typeof window !== 'undefined' && window.history?.pushState) {
          window.history.pushState({ kirokuMode: 'manga-reader', bookId: book.id }, '', window.location.href);
        }
      } catch (_) {}
      this.render();
    } catch (err) {
      console.error('[MangaView] Failed to load book:', err);
      this.activeMode = 'library';
      this.currentBook = null;
      this.showToast(`Failed to open "${book.title || 'volume'}": ${err?.message || 'Unable to render pages'}`);
    } finally {
      this.hideLoading();
    }
  }

  showToast(msg) {
    if (!this.container) return;
    let toast = this.container.querySelector('#manga-toast-notice');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'manga-toast-notice';
      toast.className = 'manga-toast-notice';
      this.container.appendChild(toast);
    }
    toast.textContent = msg;
    toast.style.display = 'block';
    if (this._toastTimer) clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      if (toast) toast.style.display = 'none';
    }, 4000);
  }

  async downloadBookToFile(book, buffer, customSaver = null) {
    try {
      const filename = book.filename || `${book.title || 'manga'}.${book.type || 'cbz'}`;
      const mime = (book.type === 'pdf' || filename.endsWith('.pdf')) ? 'application/pdf' : 'application/zip';
      const blob = new Blob([buffer], { type: mime });

      if (typeof customSaver === 'function') {
        customSaver(blob, filename);
        return true;
      }

      // 1. Check for File System Access API (Desktop / Chromium browsers)
      if (typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function') {
        try {
          const ext = filename.includes('.') ? '.' + filename.split('.').pop() : (book.type === 'pdf' ? '.pdf' : '.cbz');
          const handle = await window.showSaveFilePicker({
            suggestedName: filename,
            types: [{
              description: 'Manga Volume',
              accept: { [mime]: [ext] }
            }]
          });
          const writable = await handle.createWritable();
          await writable.write(blob);
          await writable.close();
          return true;
        } catch (pickerErr) {
          if (pickerErr?.name === 'AbortError') {
            return false; // User cancelled the picker dialog
          }
          // Otherwise fall through to standard anchor download
        }
      }

      // 2. Fallback: standard DOM download anchor for iPhone Safari, iOS Chrome, Android and all browsers
      if (typeof document !== 'undefined') {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.style.display = 'none';
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
          try {
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
          } catch (_) {}
        }, 60000);
        return true;
      }
    } catch (err) {
      console.warn('[Manga] downloadBookToFile error:', err);
    }
    return false;
  }

  showCloudBookHelpModal(book) {
    const isCloudOnly = Boolean(book.isCloudOnly);
    const hasCloudFile = book.has_file !== false;
    const sizeMb = book.size ? (book.size / (1024 * 1024)).toFixed(1) + ' MB' : '';

    this.showModal(`
      <div class="tactile-modal-backdrop" id="manga-modal-backdrop">
        <div class="tactile-modal-card manga-cloud-book-modal" style="max-width: 440px; padding: 1.5rem;">
          <div class="flex items-center justify-between mb-3">
            <div class="flex items-center gap-2">
              <svg viewBox="0 0 24 24" width="22" height="22" fill="var(--gold)">
                <path d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM17 13l-5 5-5-5h3V9h4v4h3z"/>
              </svg>
              <h3 class="text-base font-bold text-warm-paper">Cloud Manga Library</h3>
            </div>
            <button type="button" class="manga-modal-close-btn" id="btn-modal-header-close" aria-label="Close">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
            </button>
          </div>

          <div class="mb-3">
            <div class="font-bold text-sm text-warm-paper mb-1">${escapeHtml(book.title)}</div>
            <div class="text-xs text-muted flex items-center gap-2">
              <span>${book.totalPages || book.pageCount || 1} pages</span>
              ${sizeMb ? `<span>• ${sizeMb}</span>` : ''}
              ${hasCloudFile ? '<span class="manga-pill-badge manga-pill-badge-gold">Cloud File</span>' : '<span class="manga-pill-badge">Metadata Synced</span>'}
            </div>
          </div>

          <div class="bg-surface-lowest border border-tactile rounded p-3 mb-4 text-xs text-muted leading-relaxed">
            ${!hasCloudFile ? `
              <div class="text-warm-paper font-semibold mb-1">Pages Not in Cloud</div>
              <div>Your reading progress, bookmarks, and cover are synced, but book pages are not stored on the cloud server.</div>
              <div class="mt-2 text-warm-paper font-medium">To read on this device:</div>
              <div class="mt-1">• <strong>Cloud Sync:</strong> On your PC, click the header <strong>Sync</strong> button to upload pages to cloud storage.</div>
              <div class="mt-1">• <strong>Local File:</strong> Tap Select File to open the PDF/CBZ from disk.</div>
            ` : `
              <div class="text-warm-paper font-semibold mb-1">To view on this device:</div>
              <div>• <strong>Download:</strong> Fetch this book directly from cloud storage.</div>
              <div class="mt-1">• <strong>Local File:</strong> Select the PDF/CBZ file from your device files.</div>
            `}
          </div>

          <div class="manga-cloud-actions flex flex-col gap-2">
            ${hasCloudFile ? `
              <button type="button" class="tactile-btn tactile-btn-primary w-full py-2 flex items-center justify-center gap-2" id="btn-cloud-download-now">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM17 13l-5 5-5-5h3V9h4v4h3z"/></svg>
                Download from Cloud
              </button>
            ` : ''}
            <button type="button" class="tactile-btn ${hasCloudFile ? 'tactile-btn-ghost' : 'tactile-btn-primary'} w-full py-2 flex items-center justify-center gap-2" id="btn-cloud-pick-file">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
              Select File from Device
            </button>
            <button type="button" class="tactile-btn tactile-btn-ghost w-full py-2 text-muted text-xs mt-1" id="btn-modal-cancel">
              Cancel
            </button>
          </div>
        </div>
      </div>
    `);

    this.container?.querySelector('#btn-modal-header-close')?.addEventListener('click', () => {
      this.closeModal();
    });
    this.container?.querySelector('#btn-modal-cancel')?.addEventListener('click', () => {
      this.closeModal();
    });

    this.container?.querySelector('#btn-cloud-download-now')?.addEventListener('click', async () => {
      const btn = this.container?.querySelector('#btn-cloud-download-now');
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Downloading (0%)...';
      }
      const res = await this.downloadAndOpenCloudBook(book.id, (current, total) => {
        if (btn) {
          const safeCurrent = Math.min(current, total);
          const pct = Math.min(100, Math.round((safeCurrent / total) * 100));
          btn.textContent = `Downloading ${pct}% (${safeCurrent}/${total})...`;
        }
      });
      if (res && (res === true || res.success)) {
        this.closeModal();
        await this.loadAndOpenBook(book.id);
      } else {
        if (res && res.notFound) {
          book.has_file = false;
          this.saveLibrary();
        }
        if (btn) {
          btn.disabled = false;
          btn.textContent = 'Download from Cloud';
        }
        this.showToast(res?.notFound
          ? 'Book pages are not stored in cloud (metadata only). Select file from device or sync from PC.'
          : 'Cloud download failed. Please check your connection and try again.');
        this.showCloudBookHelpModal(book);
      }
    });
    this.container?.querySelector('#btn-cloud-pick-file')?.addEventListener('click', () => {
      this.closeModal();
      const fileInput = this.container?.querySelector('#manga-library-file-input');
      fileInput?.click();
    });
  }

  async ensurePdfJsLoaded() {
    if (typeof window !== 'undefined' && window.pdfjsLib) {
      ensurePdfWorker();
      return true;
    }
    if (typeof document !== 'undefined') {
      let attempts = 0;
      while (!window.pdfjsLib && attempts < 30) {
        await new Promise(r => setTimeout(r, 100));
        attempts++;
      }
      if (!window.pdfjsLib) {
        await new Promise((resolve) => {
          const script = document.createElement('script');
          const origin = window.location.origin || '';
          script.src = origin ? `${origin}/ui/vendor/pdf.min.js` : '/ui/vendor/pdf.min.js';
          script.onload = () => resolve();
          script.onerror = () => resolve();
          document.head.appendChild(script);
        });
      }
    }
    ensurePdfWorker();
    return Boolean(window.pdfjsLib);
  }

  async initPdfFromBuffer(book, arrayBuffer) {
    await this.ensurePdfJsLoaded();
    if (typeof window.pdfjsLib === 'undefined') {
      throw new Error('PDF viewer engine unavailable.');
    }
    ensurePdfWorker();
    const useWorker = typeof window !== 'undefined' && window.location?.protocol !== 'file:';
    const dataCopy = arrayBuffer.slice ? arrayBuffer.slice(0) : new Uint8Array(arrayBuffer).buffer;
    try {
      const loadingTask = window.pdfjsLib.getDocument({
        data: dataCopy,
        disableAutoFetch: true,
        disableStream: true,
        disableWorker: !useWorker
      });
      this.pdfDoc = await loadingTask.promise;
    } catch (workerErr) {
      if (!useWorker) throw workerErr;
      console.warn('[MangaView] Worker load failed, trying fallback without worker:', workerErr);
      const fallbackCopy = arrayBuffer.slice ? arrayBuffer.slice(0) : new Uint8Array(arrayBuffer).buffer;
      const fallbackTask = window.pdfjsLib.getDocument({
        data: fallbackCopy,
        disableAutoFetch: true,
        disableStream: true,
        disableWorker: true
      });
      this.pdfDoc = await fallbackTask.promise;
    }
    book.pageCount = this.pdfDoc.numPages;
  }

  async ensureJSZipLoaded() {
    if (typeof window !== 'undefined' && window.JSZip) {
      return true;
    }
    if (typeof document !== 'undefined') {
      let attempts = 0;
      while (!window.JSZip && attempts < 30) {
        await new Promise(r => setTimeout(r, 100));
        attempts++;
      }
      if (!window.JSZip) {
        await new Promise((resolve) => {
          const script = document.createElement('script');
          const origin = window.location.origin || '';
          script.src = origin ? `${origin}/ui/vendor/jszip.min.js` : '/ui/vendor/jszip.min.js';
          script.onload = () => resolve();
          script.onerror = () => resolve();
          document.head.appendChild(script);
        });
      }
    }
    return Boolean(window.JSZip);
  }

  async initCbzFromBuffer(book, arrayBuffer) {
    await this.ensureJSZipLoaded();
    if (typeof window.JSZip === 'undefined') {
      throw new Error('Archive viewer engine (JSZip) unavailable.');
    }
    const zip = new window.JSZip();
    this.cbzZip = await zip.loadAsync(arrayBuffer);

    const validExts = ['.jpg', '.jpeg', '.png', '.webp', '.avif', '.gif'];
    const imageEntries = [];

    this.cbzZip.forEach((relativePath, zipEntry) => {
      if (!zipEntry.dir) {
        const lower = relativePath.toLowerCase();
        if (validExts.some(ext => lower.endsWith(ext))) {
          imageEntries.push(zipEntry);
        }
      }
    });

    imageEntries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    this.cbzImageEntries = imageEntries;
    book.pageCount = Math.max(1, imageEntries.length);
  }

  async generateCrispCover(book, force = false) {
    if (!force && book.coverUrl && book.coverVersion === 4) return;
    ensurePdfWorker();

    try {
      const thumbCanvas = document.createElement('canvas');
      const MAX_THUMB_DIM = 480; // Crisp 480px thumbnail stored as WebP in IndexedDB

      if (book.type === 'pdf' && this.pdfDoc) {
        let page1 = null;
        try {
          page1 = await this.pdfDoc.getPage(1);
          const vp = page1.getViewport({ scale: 1.0 });
          const scale = Math.min(MAX_THUMB_DIM / vp.width, MAX_THUMB_DIM / vp.height);
          const scaledVp = page1.getViewport({ scale });
          thumbCanvas.width = Math.round(scaledVp.width);
          thumbCanvas.height = Math.round(scaledVp.height);
          const ctx = thumbCanvas.getContext('2d', { alpha: false });
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          await page1.render({ canvasContext: ctx, viewport: scaledVp }).promise;

          // Store as Blob in IndexedDB
          if (typeof thumbCanvas.toBlob === 'function') {
            await new Promise((resolve) => {
              thumbCanvas.toBlob(async (blob) => {
                try {
                  if (blob) {
                    await storeBookCover(book.id, blob);
                    if (book._objectCoverUrl) URL.revokeObjectURL(book._objectCoverUrl);
                    book._objectCoverUrl = URL.createObjectURL(blob);
                    book.coverUrl = book._objectCoverUrl;
                    book.coverVersion = 4;
                    this.saveLibrary();
                    const escapedId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
                      ? CSS.escape(book.id)
                      : String(book.id).replace(/"/g, '\\"');
                    const cardImg = this.container?.querySelector(`[data-book-id="${escapedId}"] .manga-book-cover-img`);
                    if (cardImg && book.coverUrl) cardImg.src = book.coverUrl;
                  }
                } finally {
                  resolve();
                }
              }, 'image/webp', 0.85);
            });
          } else {
            const dataUrl = thumbCanvas.toDataURL('image/jpeg', 0.85);
            await storeBookCover(book.id, dataUrl);
            book.coverUrl = dataUrl;
            book.coverVersion = 4;
            this.saveLibrary();
          }
        } finally {
          try { page1?.cleanup?.(); } catch (_) {}
        }
      } else if (book.type === 'cbz' && this.cbzImageEntries.length > 0) {
        const entry = this.cbzImageEntries[0];
        const blob = await entry.async('blob');
        const url = URL.createObjectURL(blob);
        await new Promise((resolve) => {
          const img = new Image();
          img.onload = () => {
            const scale = Math.min(MAX_THUMB_DIM / img.width, MAX_THUMB_DIM / img.height);
            thumbCanvas.width = Math.round(img.width * scale);
            thumbCanvas.height = Math.round(img.height * scale);
            const ctx = thumbCanvas.getContext('2d', { alpha: false });
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(img, 0, 0, thumbCanvas.width, thumbCanvas.height);

            if (typeof thumbCanvas.toBlob === 'function') {
              thumbCanvas.toBlob(async (coverBlob) => {
                if (coverBlob) {
                  await storeBookCover(book.id, coverBlob);
                  if (book._objectCoverUrl) URL.revokeObjectURL(book._objectCoverUrl);
                  book._objectCoverUrl = URL.createObjectURL(coverBlob);
                  book.coverUrl = book._objectCoverUrl;
                  book.coverVersion = 4;
                  this.saveLibrary();
                  const escapedBookId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
                    ? CSS.escape(book.id)
                    : String(book.id).replace(/"/g, '\\"');
                  const cardImg = this.container?.querySelector(`[data-book-id="${escapedBookId}"] .manga-book-cover-img`);
                  if (cardImg && book.coverUrl) cardImg.src = book.coverUrl;
                }
                URL.revokeObjectURL(url);
                resolve();
              }, 'image/webp', 0.85);
            } else {
              const dataUrl = thumbCanvas.toDataURL('image/jpeg', 0.85);
              storeBookCover(book.id, dataUrl).then(() => {
                book.coverUrl = dataUrl;
                book.coverVersion = 4;
                this.saveLibrary();
                URL.revokeObjectURL(url);
                resolve();
              });
            }
          };
          img.onerror = () => {
            URL.revokeObjectURL(url);
            resolve();
          };
          img.src = url;
        });
      } else if (book.type === 'image') {
        const imgBuf = this._imageBuffer || await getBookFileBuffer(book.id);
        if (imgBuf) {
          const blob = new Blob([imgBuf]);
          const url = URL.createObjectURL(blob);
          await new Promise((resolve) => {
            const img = new Image();
            img.onload = () => {
              const scale = Math.min(MAX_THUMB_DIM / img.width, MAX_THUMB_DIM / img.height);
              thumbCanvas.width = Math.max(1, Math.round(img.width * scale));
              thumbCanvas.height = Math.max(1, Math.round(img.height * scale));
              const ctx = thumbCanvas.getContext('2d', { alpha: false });
              ctx.imageSmoothingEnabled = true;
              ctx.imageSmoothingQuality = 'high';
              ctx.drawImage(img, 0, 0, thumbCanvas.width, thumbCanvas.height);
              if (typeof thumbCanvas.toBlob === 'function') {
                thumbCanvas.toBlob(async (coverBlob) => {
                  if (coverBlob) {
                    await storeBookCover(book.id, coverBlob);
                    if (book._objectCoverUrl) URL.revokeObjectURL(book._objectCoverUrl);
                    book._objectCoverUrl = URL.createObjectURL(coverBlob);
                    book.coverUrl = book._objectCoverUrl;
                    book.coverVersion = 4;
                    this.saveLibrary();
                    const escapedBookId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
                      ? CSS.escape(book.id)
                      : String(book.id).replace(/"/g, '\\"');
                    const cardImg = this.container?.querySelector(`[data-book-id="${escapedBookId}"] .manga-book-cover-img`);
                    if (cardImg && book.coverUrl) cardImg.src = book.coverUrl;
                  }
                  URL.revokeObjectURL(url);
                  resolve();
                }, 'image/webp', 0.85);
              } else {
                URL.revokeObjectURL(url);
                resolve();
              }
            };
            img.onerror = () => { URL.revokeObjectURL(url); resolve(); };
            img.src = url;
          });
        }
      }
    } catch (e) {
      console.warn('[MangaView] Crisp cover generation error:', e);
    }
  }

  /* -------------------------------------------------------------------------
   * Page Navigation & Rendering (Supporting 2-Page Book Spreads)
   * ------------------------------------------------------------------------- */
  isEffectiveDoubleSpread() {
    const isMobile = typeof window !== 'undefined' && window.innerWidth <= 768;
    const isPortraitTablet = typeof window !== 'undefined' && window.innerWidth <= 1024 && window.innerHeight > window.innerWidth;
    if (isMobile || isPortraitTablet || this.spreadMode !== 'double') {
      return false;
    }
    return true;
  }

  getNavigationStep() {
    return this.isEffectiveDoubleSpread() ? 2 : 1;
  }

  nextPage(step = null) {
    if (step === null) {
      step = this.getNavigationStep();
    }
    if (this.currentPage + step <= this.pageCount) {
      this.triggerHaptic('light');
      this.goToPage(this.currentPage + step);
    } else if (this.currentPage < this.pageCount) {
      this.triggerHaptic('light');
      this.goToPage(this.pageCount);
    }
  }

  prevPage(step = null) {
    if (step === null) {
      step = this.getNavigationStep();
    }
    if (this.currentPage - step >= 1) {
      this.triggerHaptic('light');
      this.goToPage(this.currentPage - step);
    } else if (this.currentPage > 1) {
      this.triggerHaptic('light');
      this.goToPage(1);
    }
  }

  goToPage(pageNum) {
    this.currentPage = Math.max(1, Math.min(this.pageCount, pageNum));
    if (this.currentBook) {
      this.currentBook.currentPage = this.currentPage;
      this.currentBook.lastRead = Date.now();
      this.saveLibrary();
      // Enqueue to durable sync outbox & attempt immediate flush
      enqueueSyncOutbox({
        id: `progress_${this.currentBook.id}`,
        type: 'reading_progress',
        bookId: this.currentBook.id,
        payload: {
          manga_id: this.currentBook.id,
          chapter_number: 1.0,
          page_number: this.currentPage,
          completed: this.currentPage >= this.pageCount ? 1 : 0,
          last_read_at: Math.floor(Date.now() / 1000)
        }
      }).then(() => this.flushSyncOutbox()).catch(() => {});
    }
    this._visibleSpreadStrokesHistory = [];
    this.clearBubbleOverlays();
    this.closePopover();

    const pageInput = this.container?.querySelector('#manga-page-input');
    if (pageInput) pageInput.value = this.currentPage;

    this.renderCurrentPage();
    this.updateBookmarkButtonState();
  }

  async renderCurrentPage() {
    const canvas = this.container?.querySelector('#manga-canvas');
    if (!canvas || !this.currentBook) return;

    const renderSeq = ++this._renderSeq;
    const targetPage = this.currentPage;
    this._cancelActivePdfRenders();

    if (this.currentBook?.type === 'pdf' && this.pdfDoc) {
      await this.renderPdfPages(targetPage, canvas, renderSeq);
    } else if (this.currentBook?.type === 'cbz' && this.cbzImageEntries.length > 0) {
      await this.renderCbzPages(targetPage, canvas, renderSeq);
    } else if (this.currentBook?.file) {
      await this.renderSingleImageFile(this.currentBook.file, canvas, renderSeq);
    } else if (this.currentBook?.type === 'image') {
      const imgBuf = this._imageBuffer || await getBookFileBuffer(this.currentBook.id);
      if (imgBuf) {
        this._imageBuffer = imgBuf;
        await this.renderSingleImageFile(new Blob([imgBuf]), canvas, renderSeq);
      }
    }
    if (renderSeq !== this._renderSeq || this.activeMode !== 'reader') return;

    this.applyZoom();

    // Resolve prebaked OCR or cached bubbles for current spread (handles both single & 2-page spreads)
    const displayMode = this.currentBook?.bubbleDisplay || 'show';
    if (displayMode === 'hidden') {
      this.clearBubbleOverlays();
    } else {
      this.detectedBubbles = this.resolveBubblesForCurrentPage(canvas);
      if (this.detectedBubbles && this.detectedBubbles.length > 0) {
        const cacheKey = `${this.currentBook?.id}_p${this.currentPage}_${this.spreadMode}`;
        this._setBoundedCache(this.bubbleCache, cacheKey, this.detectedBubbles, 40);
        this.renderBubbleOverlays();
      } else {
        this.clearBubbleOverlays();
      }
    }

    // Sync and render in-viewer annotations (CSS width/height: 100% keeps it aligned at all zooms)
    const annotCanvas = this.container?.querySelector('#manga-annotation-canvas');
    if (annotCanvas && canvas) {
      annotCanvas.width = canvas.width;
      annotCanvas.height = canvas.height;
      annotCanvas.style.width = '';
      annotCanvas.style.height = '';
      await this.loadAndRenderPageAnnotations();
    }
    if (renderSeq !== this._renderSeq || this.activeMode !== 'reader') return;

    this.scheduleNextPagePrefetch();
  }

  _syncZoomScaleFromWidthMode() {
    if (this.zoomMode === 'width') {
      const canvas = this.container?.querySelector('#manga-canvas');
      const stage = this.container?.querySelector('#manga-stage-card');
      if (canvas && stage) {
        const fit = this._computeFitCanvasSize(stage, canvas);
        const rectW = canvas.getBoundingClientRect?.().width || parseFloat(canvas.style.width) || fit.width;
        if (fit.width > 0 && rectW > 0) {
          this.zoomScale = Math.min(4.0, Math.max(0.5, Math.round((rectW / fit.width) * 100) / 100));
        }
      }
    }
  }

  zoomIn() {
    this._syncZoomScaleFromWidthMode();
    this.zoomMode = 'custom';
    this.zoomScale = Math.min(4.0, Math.round((this.zoomScale + 0.15) * 100) / 100);
    this.applyZoom();
    this.updateCursorState();
  }

  zoomOut() {
    this._syncZoomScaleFromWidthMode();
    this.zoomMode = 'custom';
    this.zoomScale = Math.max(0.5, Math.round((this.zoomScale - 0.15) * 100) / 100);
    this.applyZoom();
    this.updateCursorState();
  }

  resetZoom() {
    this.zoomMode = 'fit';
    this.zoomScale = 1.0;
    this.applyZoom();
    this.updateCursorState();
  }

  fitWidth() {
    this.zoomMode = 'width';
    this.applyZoom();
    this.updateCursorState();
  }

  updateZoomDisplay() {
    const label = this.container?.querySelector('#label-zoom-percent');
    const mobileChip = this.container?.querySelector('#btn-mobile-zoom-reset');
    const mobileLabel = this.container?.querySelector('#label-mobile-zoom');
    const isFit = this.zoomMode === 'fit' && Math.abs((this.zoomScale || 1.0) - 1.0) < 0.01;
    const text = this.zoomMode === 'width'
      ? 'Width'
      : `${Math.round((this.zoomScale || 1.0) * 100)}%`;

    if (label) label.textContent = text;
    if (mobileLabel) mobileLabel.textContent = isFit ? '100%' : text;
    if (mobileChip) mobileChip.style.display = isFit ? 'none' : 'inline-flex';
  }

  _computeFitCanvasSize(stage, canvas) {
    const stageRect = stage ? stage.getBoundingClientRect() : null;
    const availW = Math.max(240, (stageRect?.width || window.innerWidth || 360) - 16);
    const availH = Math.max(240, (stageRect?.height || (window.innerHeight - 140)) - 24);
    const natW = canvas.width || availW;
    const natH = canvas.height || availH;
    const ratio = Math.min(availW / natW, availH / natH);
    return {
      width: Math.max(120, Math.round(natW * ratio)),
      height: Math.max(120, Math.round(natH * ratio))
    };
  }

  applyZoom(focalAnchor = null) {
    const canvas = this.container?.querySelector('#manga-canvas');
    const wrapper = this.container?.querySelector('#manga-canvas-wrapper');
    const stage = this.container?.querySelector('#manga-stage-card');
    if (!canvas) return;

    const isZoomed = this.zoomMode === 'width' || (this.zoomMode === 'custom' && Math.abs((this.zoomScale || 1.0) - 1.0) >= 0.01);
    if (wrapper) {
      wrapper.classList.toggle('is-zoomed', isZoomed);
    }

    if (this.zoomMode === 'width') {
      const availWidth = stage ? (stage.clientWidth - 24) : window.innerWidth;
      canvas.style.width = `${Math.max(300, availWidth)}px`;
      canvas.style.height = 'auto';
      canvas.style.maxWidth = 'none';
      canvas.style.maxHeight = 'none';
    } else if (!isZoomed) {
      this.zoomMode = 'fit';
      this.zoomScale = 1.0;
      canvas.style.width = 'auto';
      canvas.style.height = 'auto';
      canvas.style.maxWidth = '';
      canvas.style.maxHeight = '';
    } else {
      const fit = this._computeFitCanvasSize(stage, canvas);
      const targetW = Math.round(fit.width * this.zoomScale);
      const targetH = Math.round(fit.height * this.zoomScale);
      canvas.style.width = `${targetW}px`;
      canvas.style.height = `${targetH}px`;
      canvas.style.maxWidth = 'none';
      canvas.style.maxHeight = 'none';
    }

    if (focalAnchor && stage && wrapper) {
      const targetScrollLeft = Math.max(0, wrapper.offsetLeft + focalAnchor.fracX * wrapper.offsetWidth - focalAnchor.viewX);
      const targetScrollTop = Math.max(0, wrapper.offsetTop + focalAnchor.fracY * wrapper.offsetHeight - focalAnchor.viewY);
      stage.scrollLeft = targetScrollLeft;
      stage.scrollTop = targetScrollTop;
    }

    this.updateZoomDisplay();
    this.renderBubbleOverlays();
  }

  /* PDF Rendering (Single or 2-Page Book Spread) */
  async renderPdfPages(pageNumber, canvas, renderSeq = null) {
    const isDouble = this.isEffectiveDoubleSpread() && pageNumber < this.pageCount;
    const isMainCanvas = !this.container || canvas === this.container?.querySelector('#manga-canvas');
    const isStale = () => (renderSeq !== null && renderSeq !== this._renderSeq) || !this.pdfDoc;

    let page = null;
    let rightPage = null;
    let leftPage = null;
    try {
      if (!isDouble) {
        // Single Page
        page = await this.pdfDoc.getPage(pageNumber);
        if (isStale()) return;
        const baseVp = page.getViewport({ scale: 1.0 });
        const clamped = this._clampCanvasDimensions(baseVp.width * 2.0, baseVp.height * 2.0);
        const renderScale = 2.0 * clamped.scale;
        const viewport = page.getViewport({ scale: renderScale });
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas 2D context unavailable');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        const renderTask = page.render({ canvasContext: ctx, viewport });
        if (isMainCanvas) this._activePdfRenderTasks.push(renderTask);
        await renderTask.promise;
        if (isStale()) return;
        if (isMainCanvas) {
          this._currentSpreadLeftPageWidth = 0;
          this._currentSpreadLeftPageHeight = 0;
          this._currentSpreadRightPageHeight = 0;
          this.currentImage = canvas;
        }
      } else {
        rightPage = await this.pdfDoc.getPage(pageNumber);
        if (isStale()) return;
        leftPage = await this.pdfDoc.getPage(pageNumber + 1);
        if (isStale()) return;

        const baseVpR = rightPage.getViewport({ scale: 1.0 });
        const baseVpL = leftPage.getViewport({ scale: 1.0 });
        const rawW = (baseVpR.width + baseVpL.width) * 2.0;
        const rawH = Math.max(baseVpR.height, baseVpL.height) * 2.0;
        const clamped = this._clampCanvasDimensions(rawW, rawH);
        const renderScale = 2.0 * clamped.scale;

        const vpR = rightPage.getViewport({ scale: renderScale });
        const vpL = leftPage.getViewport({ scale: renderScale });

        const totalWidth = Math.max(1, Math.round(vpR.width + vpL.width));
        const maxHeight = Math.max(1, Math.round(Math.max(vpR.height, vpL.height)));

        const offCanvasL = document.createElement('canvas');
        offCanvasL.width = Math.max(1, Math.round(vpL.width));
        offCanvasL.height = Math.max(1, Math.round(vpL.height));
        const offCtxL = offCanvasL.getContext('2d');
        if (!offCtxL) throw new Error('Canvas 2D context unavailable');
        offCtxL.fillStyle = '#ffffff';
        offCtxL.fillRect(0, 0, offCanvasL.width, offCanvasL.height);
        const taskL = leftPage.render({ canvasContext: offCtxL, viewport: vpL });
        if (isMainCanvas) this._activePdfRenderTasks.push(taskL);

        const offCanvasR = document.createElement('canvas');
        offCanvasR.width = Math.max(1, Math.round(vpR.width));
        offCanvasR.height = Math.max(1, Math.round(vpR.height));
        const offCtxR = offCanvasR.getContext('2d');
        if (!offCtxR) throw new Error('Canvas 2D context unavailable');
        offCtxR.fillStyle = '#ffffff';
        offCtxR.fillRect(0, 0, offCanvasR.width, offCanvasR.height);
        const taskR = rightPage.render({ canvasContext: offCtxR, viewport: vpR });
        if (isMainCanvas) this._activePdfRenderTasks.push(taskR);

        await Promise.all([taskL.promise, taskR.promise]);
        if (isStale()) {
          offCanvasL.width = 0; offCanvasL.height = 0;
          offCanvasR.width = 0; offCanvasR.height = 0;
          return;
        }

        const leftW = offCanvasL.width;
        const leftH = offCanvasL.height;
        const rightH = offCanvasR.height;

        canvas.width = totalWidth;
        canvas.height = maxHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas 2D context unavailable');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(offCanvasL, 0, 0);
        ctx.drawImage(offCanvasR, leftW, 0);

        offCanvasL.width = 0; offCanvasL.height = 0;
        offCanvasR.width = 0; offCanvasR.height = 0;

        if (isMainCanvas) {
          this._currentSpreadLeftPageWidth = leftW || Math.round(vpL.width);
          this._currentSpreadLeftPageHeight = leftH || Math.round(vpL.height);
          this._currentSpreadRightPageHeight = rightH || Math.round(vpR.height);
          this.currentImage = canvas;
        }
      }
    } catch (err) {
      if (err?.name === 'RenderingCancelledException') return;
      console.error('[MangaView] Failed to render PDF spread:', err);
      if (isMainCanvas) {
        this.showToast(`Failed to render PDF page ${pageNumber}: ${err?.message || 'Canvas error'}`);
      }
    } finally {
      try { page?.cleanup?.(); } catch (_) {}
      try { rightPage?.cleanup?.(); } catch (_) {}
      try { leftPage?.cleanup?.(); } catch (_) {}
    }
  }

  /* CBZ Rendering (Single or 2-Page Book Spread) */
  async renderCbzPages(pageNumber, canvas, renderSeq = null) {
    const isDouble = this.isEffectiveDoubleSpread() && pageNumber < this.cbzImageEntries.length;
    const isMainCanvas = !this.container || canvas === this.container?.querySelector('#manga-canvas');
    const isStale = () => renderSeq !== null && renderSeq !== this._renderSeq;

    try {
      const loadImgFromEntry = async (entry) => {
        if (!entry) throw new Error('No zip entry provided');
        const ext = (entry.name || '').split('.').pop().toLowerCase();
        let mime = 'image/jpeg';
        if (ext === 'png') mime = 'image/png';
        else if (ext === 'webp') mime = 'image/webp';
        else if (ext === 'avif') mime = 'image/avif';
        else if (ext === 'gif') mime = 'image/gif';

        // 1. Try Blob first
        let blobUrl = null;
        try {
          const u8 = await entry.async('uint8array');
          const blob = new Blob([u8], { type: mime });
          blobUrl = URL.createObjectURL(blob);
          const img = await new Promise((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = reject;
            el.src = blobUrl;
          });
          return {
            img,
            cleanup: () => {
              if (blobUrl) {
                try { URL.revokeObjectURL(blobUrl); } catch (_) {}
                blobUrl = null;
              }
            }
          };
        } catch (blobErr) {
          if (blobUrl) {
            try { URL.revokeObjectURL(blobUrl); } catch (_) {}
            blobUrl = null;
          }
          // 2. Fallback to base64 Data URL (100% reliable on iOS WebKit)
          const b64 = await entry.async('base64');
          const dataUrl = `data:${mime};base64,${b64}`;
          const img = await new Promise((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = reject;
            el.src = dataUrl;
          });
          return { img, cleanup: () => {} };
        }
      };

      if (!isDouble) {
        const entry = this.cbzImageEntries[pageNumber - 1];
        if (!entry) throw new Error(`Page ${pageNumber} entry not found in CBZ`);
        const { img, cleanup } = await loadImgFromEntry(entry);
        if (isStale()) {
          cleanup();
          return;
        }
        const natW = img.naturalWidth || img.width;
        const natH = img.naturalHeight || img.height;
        const clamped = this._clampCanvasDimensions(natW, natH);
        canvas.width = clamped.width;
        canvas.height = clamped.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas 2D context unavailable');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        cleanup();
        if (isMainCanvas) {
          this._currentSpreadLeftPageWidth = 0;
          this._currentSpreadLeftPageHeight = 0;
          this._currentSpreadRightPageHeight = 0;
          this.currentImage = canvas;
        }
      } else {
        const entryR = this.cbzImageEntries[pageNumber - 1];
        const entryL = this.cbzImageEntries[pageNumber];
        const [resR, resL] = await Promise.allSettled([
          loadImgFromEntry(entryR),
          loadImgFromEntry(entryL)
        ]);
        if (resR.status === 'rejected' || resL.status === 'rejected') {
          if (resR.status === 'fulfilled') resR.value.cleanup?.();
          if (resL.status === 'fulfilled') resL.value.cleanup?.();
          throw (resR.status === 'rejected' ? resR.reason : resL.reason);
        }
        const { img: imgRight, cleanup: cleanR } = resR.value;
        const { img: imgLeft, cleanup: cleanL } = resL.value;
        if (isStale()) {
          cleanR();
          cleanL();
          return;
        }

        const wR = imgRight.naturalWidth || imgRight.width;
        const hR = imgRight.naturalHeight || imgRight.height;
        const wL = imgLeft.naturalWidth || imgLeft.width;
        const hL = imgLeft.naturalHeight || imgLeft.height;

        const totalWidth = wL + wR;
        const maxHeight = Math.max(hL, hR);
        const clamped = this._clampCanvasDimensions(totalWidth, maxHeight);
        const drawScale = clamped.scale;
        const scaledWL = Math.max(1, Math.round(wL * drawScale));
        const scaledHL = Math.max(1, Math.round(hL * drawScale));
        const scaledWR = Math.max(1, Math.round(wR * drawScale));
        const scaledHR = Math.max(1, Math.round(hR * drawScale));

        canvas.width = scaledWL + scaledWR;
        canvas.height = Math.max(scaledHL, scaledHR);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas 2D context unavailable');
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        ctx.drawImage(imgLeft, 0, 0, scaledWL, scaledHL);
        ctx.drawImage(imgRight, scaledWL, 0, scaledWR, scaledHR);
        cleanR();
        cleanL();

        if (isMainCanvas) {
          this._currentSpreadLeftPageWidth = scaledWL;
          this._currentSpreadLeftPageHeight = scaledHL;
          this._currentSpreadRightPageHeight = scaledHR;
          this.currentImage = canvas;
        }
      }
    } catch (err) {
      console.error('[MangaView] Failed to render CBZ spread:', err);
      if (isMainCanvas) {
        this.showToast(`Failed to render page ${pageNumber}: ${err?.message || 'Canvas error'}`);
      }
    }
  }

  async renderSingleImageFile(file, canvas, renderSeq = null) {
    this._currentSpreadLeftPageWidth = 0;
    this._currentSpreadLeftPageHeight = 0;
    this._currentSpreadRightPageHeight = 0;
    const isStale = () => (renderSeq !== null && renderSeq !== this._renderSeq) || this.activeMode !== 'reader';
    const objUrl = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(file)
      : null;
    if (objUrl) {
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          try { URL.revokeObjectURL(objUrl); } catch (_) {}
          if (isStale()) return resolve();
          const natW = img.naturalWidth || img.width;
          const natH = img.naturalHeight || img.height;
          const clamped = this._clampCanvasDimensions(natW, natH);
          canvas.width = clamped.width;
          canvas.height = clamped.height;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          }
          this.currentImage = canvas;
          resolve();
        };
        img.onerror = () => {
          try { URL.revokeObjectURL(objUrl); } catch (_) {}
          resolve();
        };
        img.src = objUrl;
      });
    }
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        if (isStale()) return resolve();
        const img = new Image();
        img.onload = () => {
          if (isStale()) return resolve();
          const natW = img.naturalWidth || img.width;
          const natH = img.naturalHeight || img.height;
          const clamped = this._clampCanvasDimensions(natW, natH);
          canvas.width = clamped.width;
          canvas.height = clamped.height;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          }
          this.currentImage = canvas;
          resolve();
        };
        img.onerror = () => resolve();
        img.src = e.target.result;
      };
      reader.onerror = () => resolve();
      reader.readAsDataURL(file);
    });
  }

  handleKeyDown(e) {
    if (this.activeMode !== 'reader') return;
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

    if (e.code === 'Space' && !this.isSpacePressed) {
      this.isSpacePressed = true;
      this.updateCursorState();
      e.preventDefault();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) {
      e.preventDefault();
      if (e.shiftKey) {
        this.redoAnnotationStroke();
      } else {
        this.undoAnnotationStroke();
      }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || e.key === 'Y')) {
      e.preventDefault();
      this.redoAnnotationStroke();
      return;
    }

    if (e.ctrlKey || e.metaKey || e.altKey) return;

    if (e.key === 'h' || e.key === 'H' || e.key === 'm' || e.key === 'M') {
      this.setActiveTool('move');
    } else if (e.key === 's' || e.key === 'S' || e.key === 'o' || e.key === 'O') {
      this.setActiveTool('select');
    } else if (e.key === 'p' || e.key === 'P') {
      this.setActiveTool('draw');
    } else if (e.key === 'e' || e.key === 'E') {
      this.setActiveTool('eraser');
    } else if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') {
      this.nextPage();
    } else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') {
      this.prevPage();
    } else if (e.key === '+' || e.key === '=') {
      this.zoomIn();
    } else if (e.key === '-' || e.key === '_') {
      this.zoomOut();
    } else if (e.key === '0') {
      this.resetZoom();
    } else if (e.key === 'f' || e.key === 'F') {
      this.toggleFullscreenFocus();
    } else if (e.key === 'Escape') {
      if (this.isFullscreenFocus) {
        this.toggleFullscreenFocus(false);
      }
      this.closePopover();
      this.closeModal();
    }
  }

  async toggleFullscreenFocus(force) {
    const target = typeof force === 'boolean' ? force : !this.isFullscreenFocus;
    this.isFullscreenFocus = target;

    let success = false;
    if (window.desktopAPI?.setFullScreen) {
      try {
        await window.desktopAPI.setFullScreen(target);
        success = true;
      } catch (err) {
        console.warn('[MangaView] setFullScreen IPC error, falling back to HTML5 requestFullscreen:', err);
      }
    }
    if (!success && typeof document !== 'undefined') {
      try {
        if (target && !document.fullscreenElement) {
          await document.documentElement.requestFullscreen?.().catch(() => {});
        } else if (!target && document.fullscreenElement) {
          await document.exitFullscreen?.().catch(() => {});
        }
      } catch (e) {
        console.debug('[MangaView] HTML5 fullscreen fallback:', e);
      }
    }

    this._syncFullscreenFocusUI();
  }

  _syncFullscreenFocusUI() {
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.toggle('manga-fullscreen-active', this.isFullscreenFocus);
    }
    const label = this.container?.querySelector('#label-reader-fullscreen');
    if (label) {
      label.textContent = this.isFullscreenFocus ? 'Exit Focus' : 'Focus';
    }
    const btn = this.container?.querySelector('#btn-reader-fullscreen');
    if (btn) {
      btn.classList.toggle('is-active', this.isFullscreenFocus);
      btn.title = this.isFullscreenFocus ? 'Exit Fullscreen Focus Mode (Esc, F, or Win)' : 'Toggle Fullscreen Focus Mode (F)';
    }
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        this.applyZoom();
      });
    }
  }

  handleKeyUp(e) {
    if (e.code === 'Space') {
      this.isSpacePressed = false;
      this.updateCursorState();
    }
  }

  setActiveTool(tool) {
    this.activeTool = tool;
    const btnAnnotate = this.container?.querySelector('#btn-annotate-dropdown');
    if (btnAnnotate) btnAnnotate.classList.toggle('is-active', tool !== 'move');
    const btnMove = this.container?.querySelector('#btn-tool-move');
    const btnSelect = this.container?.querySelector('#btn-tool-select');
    const btnDraw = this.container?.querySelector('#btn-tool-draw');
    const btnEraser = this.container?.querySelector('#btn-tool-eraser');
    if (btnMove) btnMove.classList.toggle('is-active', tool === 'move');
    if (btnSelect) btnSelect.classList.toggle('is-active', tool === 'select');
    if (btnDraw) btnDraw.classList.toggle('is-active', tool === 'draw');
    if (btnEraser) btnEraser.classList.toggle('is-active', tool === 'eraser');

    const btnMobileDraw = this.container?.querySelector('#btn-mobile-toggle-draw');
    if (btnMobileDraw) {
      btnMobileDraw.classList.toggle('is-active', tool === 'draw' || tool === 'eraser');
    }
    const btnAnnotPencil = this.container?.querySelector('#btn-annot-pencil');
    const btnAnnotEraser = this.container?.querySelector('#btn-annot-eraser');
    if (btnAnnotPencil) btnAnnotPencil.classList.toggle('is-active', tool === 'draw');
    if (btnAnnotEraser) btnAnnotEraser.classList.toggle('is-active', tool === 'eraser');

    const annotToolbar = this.container?.querySelector('#manga-annotation-toolbar');
    if (annotToolbar) {
      annotToolbar.style.display = (tool === 'draw' || tool === 'eraser') ? 'inline-flex' : 'none';
      if (tool !== 'draw') {
        annotToolbar.classList.remove('is-settings-open');
      }
    }

    this.updateCursorState();
    this.updateUndoRedoButtonState();
  }

  async fetchCloudAnnotations(bookId) {
    if (!bookId || typeof this.requestCloudApi !== 'function') return [];
    try {
      const res = await this.requestCloudApi(`/api/user/manga/${encodeURIComponent(bookId)}/annotations`);
      const list = Array.isArray(res?.annotations) ? res.annotations : [];
      const localUpdatedByPage = new Map();
      try {
        const allLocal = await getAllStoredAnnotations();
        for (const rec of (allLocal || [])) {
          if (rec && rec.bookId === bookId && rec.pageNum) {
            localUpdatedByPage.set(Number(rec.pageNum), Math.floor((rec.updatedAt || 0) / 1000));
          }
        }
      } catch (_) {}
      let didUpdate = false;
      for (const item of list) {
        const pageNum = Number(item.page_number || 0);
        const strokes = Array.isArray(item.strokes)
          ? item.strokes
          : (Array.isArray(item.data) ? item.data : []);
        const cloudUpdatedSec = Number(item.updated_at || 0);
        const localUpdatedSec = localUpdatedByPage.get(pageNum) || 0;
        if (pageNum > 0) {
          const key = `${bookId}_p${pageNum}`;
          let existing = this.pageAnnotationsMap.get(key);
          if (!existing || existing.length === 0) {
            try {
              existing = await getPageAnnotations(bookId, pageNum);
            } catch (_) {}
          }
          const shouldApply = (strokes.length > 0 && (!existing || existing.length === 0))
            || (cloudUpdatedSec > 0 && cloudUpdatedSec > localUpdatedSec);
          if (shouldApply) {
            this.pageAnnotationsMap.set(key, strokes);
            didUpdate = true;
            try {
              await storePageAnnotations(
                bookId,
                pageNum,
                strokes,
                cloudUpdatedSec > 0 ? cloudUpdatedSec * 1000 : null
              );
            } catch (_) {}
          }
        }
      }
      if (didUpdate && this.currentBook?.id === bookId) {
        await this.loadAndRenderPageAnnotations();
      }
      return list;
    } catch (_) {
      return [];
    }
  }

  updateCursorState() {
    const wrapper = this.container?.querySelector('#manga-canvas-wrapper');
    if (!wrapper) return;
    wrapper.classList.toggle('is-selecting-mode', this.activeTool === 'select');
    wrapper.classList.toggle('is-drawing-mode', this.activeTool === 'draw');
    wrapper.classList.toggle('is-eraser-mode', this.activeTool === 'eraser');
    const isMove = this.isSpacePressed || this.activeTool === 'move';
    if (isMove) {
      wrapper.style.cursor = this.isPanning ? 'grabbing' : 'grab';
    } else if (this.activeTool === 'draw') {
      wrapper.style.cursor = 'crosshair';
    } else if (this.activeTool === 'eraser') {
      wrapper.style.cursor = 'cell';
    } else {
      wrapper.style.cursor = 'crosshair';
    }
  }

  /* -------------------------------------------------------------------------
   * Pointer & Touch Gestures: State Machine, Pinch-to-Zoom
   * ------------------------------------------------------------------------- */
  handlePointerDown(e) {
    if (!this.currentImage) return;
    if (e.target.closest('button') || e.target.closest('input') || e.target.closest('textarea') || e.target.closest('.manga-annotation-toolbar') || e.target.closest('.manga-mobile-actions-group') || e.target.closest('.manga-floating-popover') || e.target.closest('.manga-study-sidebar')) {
      return;
    }

    const hitBubble = e.target.closest('.manga-bubble-hitbox');
    this.pointerEventSupported = true;
    // Prune stale pointers if we're idle or if this is a mouse pointer (mouse only has 1 pointer)
    if (this.interactionState === 'idle' || e.pointerType === 'mouse') {
      this.activePointers.clear();
    }
    this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (this.activePointers.size === 1) {
      this.interactionState = 'single-pointer';
      try {
        e.target.setPointerCapture?.(e.pointerId);
      } catch (_) {}
      if (hitBubble) {
        this._pendingBubbleTap = {
          el: hitBubble,
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY
        };
        return;
      }
      this._pendingBubbleTap = null;
      this.handleMouseDown(e);
    } else if (this.activePointers.size >= 2) {
      if (this._pendingBubbleTap) {
        this._pendingBubbleTap = null;
        this._suppressBubbleClickUntil = Date.now() + 450;
      }
      this.interactionState = 'two-pointer';
      // When a second finger arrives, safely finish any in-progress drawing stroke so it is preserved!
      if (this.isDrawing) {
        this.finishAnnotationStroke();
      }
      if (this.isSelecting) {
        this.isSelecting = false;
        const box = this.container?.querySelector('#manga-selection-box');
        if (box) box.style.display = 'none';
      }
      if (this.isPanning) {
        this.isPanning = false;
        const wrapper = this.container?.querySelector('#manga-canvas-wrapper');
        wrapper?.classList.remove('is-grabbing');
        if (typeof document !== 'undefined') document.body.style.cursor = '';
      }
      const pts = Array.from(this.activePointers.values());
      this.pinchInitialDistance = Math.max(12, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
      this.pinchInitialZoom = this.zoomScale || 1.0;
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      this.pinchLastMidX = midX;
      this.pinchLastMidY = midY;

      const wrapper = this.container?.querySelector('#manga-canvas-wrapper');
      const stage = this.container?.querySelector('#manga-stage-card');
      if (wrapper && stage) {
        const wrapRect = wrapper.getBoundingClientRect();
        const stageRect = stage.getBoundingClientRect();
        const fracX = wrapRect.width > 0 ? Math.max(0, Math.min(1, (midX - wrapRect.left) / wrapRect.width)) : 0.5;
        const fracY = wrapRect.height > 0 ? Math.max(0, Math.min(1, (midY - wrapRect.top) / wrapRect.height)) : 0.5;
        this._pinchFocal = {
          fracX,
          fracY,
          viewX: midX - stageRect.left,
          viewY: midY - stageRect.top
        };
        wrapper.style.transformOrigin = `${Math.round(fracX * 1000) / 10}% ${Math.round(fracY * 1000) / 10}%`;
      } else {
        this._pinchFocal = null;
      }
    }
  }

  handlePointerMove(e) {
    if (!this.activePointers.has(e.pointerId)) return;
    this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (this._pendingBubbleTap && this._pendingBubbleTap.pointerId === e.pointerId) {
      const dist = Math.hypot(e.clientX - this._pendingBubbleTap.startX, e.clientY - this._pendingBubbleTap.startY);
      if (dist > 10) {
        // User started dragging/panning from inside a bubble rather than tapping it
        const startX = this._pendingBubbleTap.startX;
        const startY = this._pendingBubbleTap.startY;
        this._pendingBubbleTap = null;
        this._suppressBubbleClickUntil = Date.now() + 350;
        const stage = this.container?.querySelector('#manga-stage-card');
        const wrapper = this.container?.querySelector('#manga-canvas-wrapper');
        if (stage && wrapper && (this.activeTool === 'move' || this.isSpacePressed)) {
          this.isPanning = true;
          this.panStartX = startX;
          this.panStartY = startY;
          this.panStartScrollLeft = stage.scrollLeft;
          this.panStartScrollTop = stage.scrollTop;
          wrapper.classList.add('is-grabbing');
        }
      }
    }

    if (this.interactionState === 'releasing') {
      return;
    }

    if (this.interactionState === 'two-pointer' || this.activePointers.size >= 2) {
      this.handlePinchZoom(e);
      const pts = Array.from(this.activePointers.values());
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const stage = this.container?.querySelector('#manga-stage-card');
      if (this.pinchLastMidX !== undefined && this.pinchLastMidY !== undefined && stage) {
        const dMidX = midX - this.pinchLastMidX;
        const dMidY = midY - this.pinchLastMidY;
        stage.scrollLeft -= dMidX;
        stage.scrollTop -= dMidY;
        if (this._pinchFocal) {
          const stageRect = stage.getBoundingClientRect();
          this._pinchFocal.viewX = midX - stageRect.left;
          this._pinchFocal.viewY = midY - stageRect.top;
        }
      }
      this.pinchLastMidX = midX;
      this.pinchLastMidY = midY;
      if (e.cancelable) e.preventDefault();
    } else if (this.interactionState === 'single-pointer') {
      this.handleMouseMove(e);
    }
  }

  async handlePointerUp(e) {
    if (!this.activePointers.has(e.pointerId)) return;
    try {
      e.target.releasePointerCapture?.(e.pointerId);
    } catch (_) {}

    const wasTwoPointer = this.interactionState === 'two-pointer' || this.activePointers.size >= 2;
    this.activePointers.delete(e.pointerId);

    if (wasTwoPointer) {
      this._suppressBubbleClickUntil = Date.now() + 350;
      if (this.pinchInitialDistance) {
        const wrapper = this.container?.querySelector('#manga-canvas-wrapper');
        if (wrapper) {
          wrapper.style.transform = '';
          wrapper.style.transformOrigin = '';
        }
        this.applyZoom(this._pinchFocal);
        this.pinchInitialDistance = null;
        this.pinchInitialZoom = null;
        this.pinchLastMidX = undefined;
        this.pinchLastMidY = undefined;
        this._pinchFocal = null;
      }
      if (this.activePointers.size > 0) {
        this.interactionState = 'releasing';
      } else {
        this.interactionState = 'idle';
      }
      return;
    }

    if (this.interactionState === 'releasing') {
      if (this.activePointers.size === 0) {
        this.interactionState = 'idle';
      }
      return;
    }

    if (this._pendingBubbleTap && this._pendingBubbleTap.pointerId === e.pointerId) {
      const tapTarget = this._pendingBubbleTap.el;
      this._pendingBubbleTap = null;
      this.interactionState = 'idle';
      if (tapTarget && typeof tapTarget._triggerInspect === 'function' && Date.now() > (this._suppressBubbleClickUntil || 0)) {
        this._suppressBubbleClickUntil = Date.now() + 350;
        tapTarget._triggerInspect();
      }
      return;
    }

    if (this.interactionState === 'single-pointer') {
      await this.handleMouseUp(e);
    }

    if (this.activePointers.size === 0) {
      this.interactionState = 'idle';
    }
  }

  handlePointerCancel(e) {
    if (this.isDrawing) {
      this.finishAnnotationStroke();
    }
    if (this.isPanning) {
      this.isPanning = false;
      const wrapper = this.container?.querySelector('#manga-canvas-wrapper');
      wrapper?.classList.remove('is-grabbing');
      if (typeof document !== 'undefined') document.body.style.cursor = '';
    }
    if (this.isSelecting) {
      this.isSelecting = false;
      const box = this.container?.querySelector('#manga-selection-box');
      if (box) box.style.display = 'none';
    }

    this.activePointers.clear();
    this._pendingBubbleTap = null;
    if (this.pinchInitialDistance) {
      const wrapper = this.container?.querySelector('#manga-canvas-wrapper');
      if (wrapper) {
        wrapper.style.transform = '';
        wrapper.style.transformOrigin = '';
      }
      this.applyZoom(this._pinchFocal);
    } else {
      const wrapper = this.container?.querySelector('#manga-canvas-wrapper');
      if (wrapper) {
        wrapper.style.transform = '';
        wrapper.style.transformOrigin = '';
      }
    }
    this.pinchInitialDistance = null;
    this.pinchInitialZoom = null;
    this.pinchLastMidX = undefined;
    this.pinchLastMidY = undefined;
    this._pinchFocal = null;
    this.interactionState = 'idle';
  }

  handlePinchZoom(e) {
    if (!this.pinchInitialDistance) return;
    const pts = Array.from(this.activePointers.values());
    if (pts.length < 2) return;
    const currentDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    if (currentDist > 10) {
      const factor = currentDist / this.pinchInitialDistance;
      const targetZoom = Math.max(0.5, Math.min(4.0, this.pinchInitialZoom * factor));
      const appliedVisualScale = targetZoom / Math.max(0.5, this.pinchInitialZoom);
      if (targetZoom >= 0.96 && targetZoom <= 1.04) {
        this.zoomScale = 1.0;
        this.zoomMode = 'fit';
      } else {
        this.zoomScale = Math.round(targetZoom * 100) / 100;
        this.zoomMode = 'custom';
      }
      const wrapper = this.container?.querySelector('#manga-canvas-wrapper');
      if (wrapper) {
        wrapper.style.transform = `scale(${appliedVisualScale})`;
      }
      this.updateZoomDisplay();
    }
  }

  /* -------------------------------------------------------------------------
   * Mouse & Touch Interaction: Smooth Canvas Drag-Pan, Selection, Annotations
   * ------------------------------------------------------------------------- */
  handleMouseDown(e) {
    if (!this.currentImage) return;
    // Prevent duplicate processing if triggered via native mousedown when pointer events handled it
    if (e.type === 'mousedown' && this.pointerEventSupported && this.activePointers.size > 0) {
      return;
    }
    const stage = this.container?.querySelector('#manga-stage-card');
    const wrapper = this.container?.querySelector('#manga-canvas-wrapper');
    if (!stage || !wrapper) return;

    if (e.target.closest('.manga-bubble-hitbox') || e.target.closest('button') || e.target.closest('input')) {
      return;
    }

    const clickedOnCanvas = e.target.closest('#manga-canvas-wrapper');

    // In-viewer Drawing Annotation
    if (clickedOnCanvas && (this.activeTool === 'draw' || this.activeTool === 'eraser') && (e.button === 0 || e.touches)) {
      this.startAnnotationStroke(e);
      e.preventDefault();
      return;
    }

    const shouldPan = e.button === 1 || this.isSpacePressed || (this.activeTool === 'move' && !e.shiftKey) || !clickedOnCanvas;

    if (shouldPan) {
      this.isPanning = true;
      this.panStartX = e.clientX;
      this.panStartY = e.clientY;
      this.panStartScrollLeft = stage.scrollLeft;
      this.panStartScrollTop = stage.scrollTop;
      wrapper.classList.add('is-grabbing');
      document.body.style.cursor = 'grabbing';
      e.preventDefault();
      return;
    }

    // OCR Marquee Selection (in 'select' tool or Shift+Drag)
    const wrapRect = wrapper.getBoundingClientRect();
    const x = e.clientX - wrapRect.left;
    const y = e.clientY - wrapRect.top;

    this.isSelecting = true;
    this.selectionStart = { x, y, clientX: e.clientX, clientY: e.clientY };
  }

  handleMouseMove(e) {
    if (this.isDrawing) {
      this.continueAnnotationStroke(e);
      return;
    }

    if (this.isPanning) {
      if (!this._panRafId) {
        const clientX = e.clientX;
        const clientY = e.clientY;
        this._panRafId = requestAnimationFrame(() => {
          this._panRafId = null;
          const stage = this.container?.querySelector('#manga-stage-card');
          if (stage) {
            const dx = clientX - this.panStartX;
            const dy = clientY - this.panStartY;
            stage.scrollLeft = this.panStartScrollLeft - dx;
            stage.scrollTop = this.panStartScrollTop - dy;
          }
        });
      }
      return;
    }

    if (!this.isSelecting || !this.selectionStart) return;
    const wrapper = this.container?.querySelector('#manga-canvas-wrapper');
    const box = this.container?.querySelector('#manga-selection-box');
    if (!wrapper || !box) return;

    const wrapRect = wrapper.getBoundingClientRect();
    const curX = e.clientX - wrapRect.left;
    const curY = e.clientY - wrapRect.top;

    const left = Math.min(this.selectionStart.x, curX);
    const top = Math.min(this.selectionStart.y, curY);
    const width = Math.abs(curX - this.selectionStart.x);
    const height = Math.abs(curY - this.selectionStart.y);

    box.style.display = 'block';
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
    box.style.width = `${width}px`;
    box.style.height = `${height}px`;
  }

  async handleMouseUp(e) {
    if (this.isDrawing) {
      await this.finishAnnotationStroke();
      return;
    }

    if (this._panRafId) {
      cancelAnimationFrame(this._panRafId);
      this._panRafId = null;
    }
    if (this.isPanning) {
      this.isPanning = false;
      const wrapper = this.container?.querySelector('#manga-canvas-wrapper');
      wrapper?.classList.remove('is-grabbing');
      document.body.style.cursor = '';
      this.updateCursorState();
      return;
    }

    if (!this.isSelecting || !this.selectionStart) return;
    this.isSelecting = false;

    const canvas = this.container?.querySelector('#manga-canvas');
    const wrapper = this.container?.querySelector('#manga-canvas-wrapper');
    const box = this.container?.querySelector('#manga-selection-box');
    if (box) box.style.display = 'none';
    if (!canvas || !wrapper) return;

    const canvasRect = canvas.getBoundingClientRect();

    const startClientX = this.selectionStart.clientX;
    const startClientY = this.selectionStart.clientY;
    const endClientX = e.clientX;
    const endClientY = e.clientY;

    const scaleX = canvas.width / canvasRect.width;
    const scaleY = canvas.height / canvasRect.height;

    const relStartX = Math.min(startClientX, endClientX) - canvasRect.left;
    const relStartY = Math.min(startClientY, endClientY) - canvasRect.top;
    const relEndX = Math.max(startClientX, endClientX) - canvasRect.left;
    const relEndY = Math.max(startClientY, endClientY) - canvasRect.top;

    const startX = Math.max(0, Math.min(canvas.width, relStartX * scaleX));
    const startY = Math.max(0, Math.min(canvas.height, relStartY * scaleY));
    const endX = Math.max(0, Math.min(canvas.width, relEndX * scaleX));
    const endY = Math.max(0, Math.min(canvas.height, relEndY * scaleY));

    if (endX - startX > 10 && endY - startY > 10) {
      const anchor = {
        x: Math.max(startClientX, endClientX),
        y: Math.max(startClientY, endClientY) + 8
      };
      await this.performOcrBoxSelection(startX, startY, endX, endY, anchor);
    }
  }

  /* -------------------------------------------------------------------------
   * OCR Box Crop & Recognition
   * ------------------------------------------------------------------------- */
  async performOcrBoxSelection(startX, startY, endX, endY, anchor, prebakedText = null) {
    this.ocrBoxSelection = { startX, startY, endX, endY };
    this.lastAnchor = anchor;
    const ocrSeq = ++this._ocrSeq;
    if (this._activeOcrAbort) {
      try { this._activeOcrAbort.abort(); } catch (_) {}
      this._activeOcrAbort = null;
    }

    // Open UI immediately so the click feels instantaneous; never open floating popover while sidepanel is open
    const usePopover = this.inspectorMode === 'popover' && !this.sidebarVisible;
    if (usePopover) {
      this.openPopover(anchor);
    } else {
      this.openSidebar();
    }

    let cropKey = '';
    const canvas = this.container?.querySelector('#manga-canvas');
    if (canvas) {
      // Add 8% adaptive padding around crop (clamped to 10-14px) for clean OCR margins
      const rawW = Math.round(endX - startX);
      const rawH = Math.round(endY - startY);
      const padX = Math.round(Math.min(rawW * 0.08, 14));
      const padY = Math.round(Math.min(rawH * 0.08, 14));

      const cropX1 = Math.max(0, startX - padX);
      const cropY1 = Math.max(0, startY - padY);
      const cropX2 = Math.min(canvas.width, endX + padX);
      const cropY2 = Math.min(canvas.height, endY + padY);

      const width = Math.round(cropX2 - cropX1);
      const height = Math.round(cropY2 - cropY1);
      if (width <= 0 || height <= 0) {
        this.activeCropDataUrl = null;
        return;
      }

      // Upscale small crops so MangaOCR receives crisp, readable strokes
      const minDim = Math.min(width, height);
      let scale = 1.0;
      if (minDim < 140) {
        scale = Math.min(3.0, 180 / Math.max(1, minDim));
      }
      const targetW = Math.round(width * scale);
      const targetH = Math.round(height * scale);

      const cropCanvas = document.createElement('canvas');
      cropCanvas.width = targetW;
      cropCanvas.height = targetH;
      const cropCtx = cropCanvas.getContext('2d');
      cropCtx.fillStyle = '#FFFFFF';
      cropCtx.fillRect(0, 0, targetW, targetH);
      cropCtx.imageSmoothingEnabled = true;
      cropCtx.imageSmoothingQuality = 'high';
      cropCtx.drawImage(canvas, cropX1, cropY1, width, height, 0, 0, targetW, targetH);

      this.activeCropDataUrl = cropCanvas.toDataURL('image/jpeg', 0.92);
      cropCanvas.width = 0;
      cropCanvas.height = 0;
      cropKey = `${this.currentBook?.id}_p${this.currentPage}_${Math.round(cropX1)}_${Math.round(cropY1)}_${width}x${height}`;
    }

    if (prebakedText && typeof prebakedText === 'string' && prebakedText.trim()) {
      await this.processRecognizedSentence(prebakedText.trim(), anchor, ocrSeq);
      return;
    }

    if (!canvas || !this.activeCropDataUrl) return;
    const base64Data = this.activeCropDataUrl.split(',')[1];
    if (!base64Data) return;

    if (!cropKey) {
      cropKey = `${this.currentBook?.id}_p${this.currentPage}_${base64Data.length}`;
    }
    if (this.ocrTextCache.has(cropKey)) {
      this.recognizedText = this.ocrTextCache.get(cropKey);
      await this.processRecognizedSentence(this.recognizedText, anchor, ocrSeq);
      return;
    }

    if (this.inspectorMode === 'sidebar') {
      const expEl = this.container?.querySelector('#manga-target-expression');
      if (expEl) expEl.textContent = '...';
      const sidebarSentenceEl = this.container?.querySelector('#manga-sidebar-sentence-text');
      if (sidebarSentenceEl) {
        sidebarSentenceEl.innerHTML = `<span class="text-xs text-muted">Running OCR recognition...</span>`;
      }
    } else {
      const sentenceEl = this.container?.querySelector('#manga-popover-sentence');
      if (sentenceEl) {
        sentenceEl.innerHTML = `<span class="text-xs text-muted">Running OCR recognition...</span>`;
      }
    }

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this._activeOcrAbort = controller;

    try {
      const res = await this.apiClient.request('/api/ocr/recognize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: base64Data }),
        timeoutMs: 30000,
        signal: controller?.signal
      });
      if (ocrSeq !== this._ocrSeq) return;

      if (res && res.text) {
        this.recognizedText = res.text.trim();
        this._setBoundedCache(this.ocrTextCache, cropKey, this.recognizedText, 100);
        await this.processRecognizedSentence(this.recognizedText, anchor, ocrSeq);
      } else {
        this.renderOcrError('No text detected in selected region');
      }
    } catch (err) {
      if (err?.name === 'AbortError' || ocrSeq !== this._ocrSeq) return;
      console.warn('[MangaView] OCR recognition failed:', err);
      this.renderOcrError('OCR recognition failed');
    }
  }

  _normalizeJapaneseOcrSpacing(text) {
    if (!text || typeof text !== 'string') return '';
    // Strip OCR-inserted whitespace between Japanese characters and adjacent ASCII digits/letters
    return text
      .replace(/([\u3000-\u303f\u3040-\u309f\u30a0-\u30ff\u4e00-\u9faf\uff01-\uff60])\s+(?=[\u3000-\u303f\u3040-\u309f\u30a0-\u30ff\u4e00-\u9faf\uff01-\uff600-9A-Za-z])/g, '$1')
      .replace(/([0-9A-Za-z])\s+(?=[\u3000-\u303f\u3040-\u309f\u30a0-\u30ff\u4e00-\u9faf\uff01-\uff60])/g, '$1');
  }

  _mergeMangaTokens(tokens) {
    if (!Array.isArray(tokens) || tokens.length === 0) return [];
    const auxTailLemmas = new Set(['てる', 'でる', 'ちゃう', 'じゃう', 'とく', 'どく', 'いる', 'おる', 'ます', 'ない', 'ぬ', 'た', 'だ', 'れる', 'られる', 'せる', 'させる', 'たい', 'そう']);
    const teForms = new Set(['て', 'で', 'てー', 'でー', 'てぇ', 'でぇ']);
    const twoPartParticles = new Set(['かい', 'かな', 'かも', 'よね', 'だよ', 'だね', 'のか', 'のよ', 'のね', 'っけ', 'わよ', 'わね', 'だけど', 'んだ', 'のだ', 'じゃない']);
    const threePartParticles = new Set(['んかい', 'んだけど', 'だよね', 'のかい']);
    const indefProns = new Set(['どこか', 'いつか', 'いつも', 'だれか', '誰か', 'なにか', '何か', 'なんか']);

    const merged = [];
    for (let i = 0; i < tokens.length; i++) {
      const cur = tokens[i];
      const next = tokens[i + 1];
      const next2 = tokens[i + 2];
      const s0 = (cur.surface || cur.text || '').trim();
      const s1 = (next?.surface || next?.text || '').trim();
      const s2 = (next2?.surface || next2?.text || '').trim();
      const pos0 = cur.pos || '';
      const pos1 = next?.pos || '';
      const pos2 = next2?.pos || '';
      const primaryPos0 = pos0.split(',')[0].trim();
      const primaryPos1 = pos1.split(',')[0].trim();

      if (!s0) continue;

      // すみ + ませ + ん -> すみません
      if (s0 === 'すみ' && s1 === 'ませ' && s2 === 'ん') {
        merged.push({ surface: 'すみません', lemma: 'すみません', reading: 'すみません', pos: '感動詞' });
        i += 2;
        continue;
      }
      if (s0 === 'すみ' && s1 === 'ません') {
        merged.push({ surface: 'すみません', lemma: 'すみません', reading: 'すみません', pos: '感動詞' });
        i += 1;
        continue;
      }
      // なん (代名詞) + で (助詞) -> なんで (何で)
      if (s0 === 'なん' && primaryPos0 === '代名詞' && s1 === 'で' && primaryPos1 === '助詞') {
        merged.push({ surface: 'なんで', lemma: '何で', reading: 'ナンデ', pos: '副詞' });
        i += 1;
        continue;
      }
      // 3-part sentence-final compound particles (e.g. ん+か+い -> んかい, ん+だ+けど -> んだけど)
      if (s1 && s2 && threePartParticles.has(s0 + s1 + s2)) {
        const surf = s0 + s1 + s2;
        merged.push({ surface: surf, lemma: surf, reading: (cur.reading || s0) + (next.reading || s1) + (next2.reading || s2), pos: '助詞' });
        i += 2;
        continue;
      }
      // 2-part sentence-final compound particles & indefinite pronouns (e.g. どこ+か -> どこか, か+い -> かい, いつ+も -> いつも)
      if (s1 && (twoPartParticles.has(s0 + s1) || indefProns.has(s0 + s1))) {
        const surf = s0 + s1;
        merged.push({
          surface: surf,
          lemma: surf,
          reading: (cur.reading || s0) + (next.reading || s1),
          pos: indefProns.has(surf) ? (pos0 || '代名詞') : '助詞'
        });
        i += 1;
        continue;
      }
      // Verb / Adjective + contiguous auxiliary/contraction tail (exact POS equality, never substring match)
      if (primaryPos0 === '動詞' || primaryPos0 === '形容詞') {
        let end = i + 1;
        let combinedSurface = s0;
        let combinedReading = cur.reading || s0;
        while (end < tokens.length) {
          const t = tokens[end];
          const ts = (t.surface || t.text || '').trim();
          const tPrimaryPos = (t.pos || '').split(',')[0].trim();
          const tLemma = t.lemma || '';
          if (!ts) break;
          if (tPrimaryPos === '助動詞' || auxTailLemmas.has(tLemma) || teForms.has(ts)) {
            // Do not swallow だ/です after plain verb if it's a clause boundary unless preceded by ん
            if ((ts === 'だ' || ts === 'です') && !combinedSurface.endsWith('ん')) break;
            combinedSurface += ts;
            combinedReading += (t.reading || ts);
            end++;
            continue;
          }
          break;
        }
        if (end > i + 1) {
          merged.push({
            surface: combinedSurface,
            lemma: cur.lemma || combinedSurface,
            reading: combinedReading,
            pos: pos0
          });
          i = end - 1;
          continue;
        }
      }
      // Standalone contraction/auxiliary chains (e.g. ちゃっ + た -> ちゃった, ませ + ん -> ません, なかっ + た -> なかった)
      if (((s0 === 'ちゃっ' || s0 === 'じゃっ') && s1 === 'た' && primaryPos1 === '助動詞')
          || (((s0 === 'ませ' && s1 === 'ん') || (s0 === 'なかっ' && s1 === 'た')) && primaryPos1 === '助動詞')) {
        merged.push({
          surface: s0 + s1,
          lemma: cur.lemma || (s0 === 'ちゃっ' ? 'ちゃう' : s0 === 'じゃっ' ? 'じゃう' : s0 === 'ませ' ? 'ます' : 'ない'),
          reading: (cur.reading || s0) + (next.reading || s1),
          pos: pos0 || '助動詞'
        });
        i += 1;
        continue;
      }
      // Standalone pronoun なん -> lemma 何 so dictionary lookup finds 何 instead of 難
      if (s0 === 'なん' && primaryPos0 === '代名詞' && cur.lemma === 'なん') {
        merged.push({ ...cur, lemma: '何' });
        continue;
      }
      merged.push(cur);
    }
    return merged;
  }

  _mergeExplanatoryCopula(tokens) {
    if (!Array.isArray(tokens) || tokens.length < 2) return tokens;
    const stripProlonged = (s) => (s || '').replace(/[ー〜～―‐–—]+$/g, '');
    const out = [];
    for (let i = 0; i < tokens.length; i++) {
      const t0 = tokens[i];
      const t1 = tokens[i + 1];
      const t2 = tokens[i + 2];
      const s0 = (t0?.surface || t0?.text || '').trim();
      const s1 = (t1?.surface || t1?.text || '').trim();
      const s2 = (t2?.surface || t2?.text || '').trim();
      const p0 = (t0?.pos || '').split(',')[0].trim();
      const p1 = (t1?.pos || '').split(',')[0].trim();
      const p2 = (t2?.pos || '').split(',')[0].trim();
      if (s0 === 'な' && p0 === '助動詞' && s1 === 'ん' && p1 === '助詞' && p2 === '助動詞') {
        const base2 = stripProlonged(s2);
        if (base2 === 'だ' || base2 === 'です' || base2 === 'だろ' || base2 === 'だろう') {
          out.push({
            surface: s0 + s1 + s2,
            lemma: base2 === 'です' ? 'なんです' : 'なんだ',
            reading: (t0.reading || s0) + (t1.reading || s1) + (t2.reading || s2),
            pos: '助動詞'
          });
          i += 2;
          continue;
        }
      }
      if (s0 === 'ん' && p0 === '助詞' && p1 === '助動詞') {
        const base1 = stripProlonged(s1);
        if (base1 === 'だ' || base1 === 'です' || base1 === 'だろ' || base1 === 'だろう') {
          out.push({
            surface: s0 + s1,
            lemma: base1 === 'です' ? 'んです' : 'んだ',
            reading: (t0.reading || s0) + (t1.reading || s1),
            pos: '助動詞'
          });
          i += 1;
          continue;
        }
      }
      out.push(t0);
    }
    return out;
  }

  async processRecognizedSentence(sentence, anchor, ocrSeq = this._ocrSeq) {
    if (!sentence) return;
    const normalizedSentence = this._normalizeJapaneseOcrSpacing(sentence);
    this.recognizedText = normalizedSentence;

    // 1. Check session tokenize cache first for 0ms repeat bubble clicks
    let tokens = [];
    let backendMerged = false;
    const cachedTokens = this._tokenizeCache?.get(normalizedSentence);
    if (Array.isArray(cachedTokens) && cachedTokens.length > 0) {
      tokens = cachedTokens;
      backendMerged = true;
    } else {
      // High-fidelity Morphological Tokenizer (Desktop / Backend SudachiPy + unified merge_morphemes)
      try {
        const tokRes = await this.apiClient.tokenize(normalizedSentence, 'C', { merge: true });
        if (ocrSeq !== this._ocrSeq) return;
        if (tokRes && Array.isArray(tokRes.tokens) && tokRes.tokens.length > 0) {
          backendMerged = tokRes.tokens.some(t => t.merged === true);
          tokens = tokRes.tokens.map(t => {
            const surface = t.surface || t.surface_form || t.text || '';
            const rawLemma = t.dictionary_form || t.lemma || t.normalized || '';
            return {
              surface,
              lemma: (rawLemma && rawLemma !== '*') ? rawLemma : surface,
              reading: t.reading || t.reading_form || '',
              pos: Array.isArray(t.part_of_speech) ? t.part_of_speech.join(', ') : (t.part_of_speech || t.pos || '')
            };
          });
        }
      } catch (tokErr) {
        if (ocrSeq !== this._ocrSeq) return;
        console.debug('[MangaView] tokenize fallback to annotateText:', tokErr);
      }

      // 2. Fallback to Subtitle Annotator API (already merged via merge_morphemes) if tokenize returned empty
      if (!tokens || tokens.length === 0) {
        try {
          const annotateRes = await this.apiClient.annotateText(normalizedSentence);
          if (ocrSeq !== this._ocrSeq) return;
          if (annotateRes && annotateRes.cues && annotateRes.cues[0] && Array.isArray(annotateRes.cues[0].tokens)) {
            tokens = annotateRes.cues[0].tokens;
            backendMerged = true;
          }
        } catch (err) {
          if (ocrSeq !== this._ocrSeq) return;
          console.debug('[MangaView] annotateText fallback:', err);
        }
      }

      if (!backendMerged) {
        tokens = this._mergeMangaTokens(tokens);
      }
      tokens = this._mergeExplanatoryCopula(tokens);
      if (tokens.length > 0 && this._tokenizeCache) {
        this._setBoundedCache(this._tokenizeCache, normalizedSentence, tokens, 150);
      }
    }
    if (ocrSeq !== this._ocrSeq) return;
    this.recognizedTokens = tokens;
    this.renderSentenceWords(tokens, normalizedSentence);

    // Auto-inspect primary word: prefer first token with kanji or length > 1, otherwise tokens[0]
    let primaryToken = tokens.find(t => {
      const surface = t.surface || t.text || '';
      return /[\u4e00-\u9faf]/.test(surface) && surface.length > 0;
    }) || tokens.find(t => {
      const surface = t.surface || t.text || '';
      return surface.trim().length > 1;
    }) || tokens[0];

    if (primaryToken) {
      await this.inspectToken(primaryToken);
    }
  }

  renderSentenceWords(tokens, fullSentence) {
    const sidebarSentenceEl = this.container?.querySelector('#manga-sidebar-sentence-text');
    const popSentenceEl = this.container?.querySelector('#manga-popover-sentence');

    const renderTo = (container) => {
      if (!container) return;
      container.innerHTML = '';
      if (!tokens || tokens.length === 0) {
        container.textContent = fullSentence;
        return;
      }

      tokens.forEach((token, idx) => {
        const surface = (token.surface || token.text || '').trim();
        if (!surface) return;

        const span = document.createElement('span');
        span.className = 'manga-clickable-word';
        if (!span.dataset) span.dataset = {};
        span.dataset.tokenIndex = idx;
        span.dataset.surface = surface;
        span.title = `Click to inspect "${surface}"`;

        const hasKanji = /[\u4e00-\u9faf]/.test(surface);
        const rawReading = token.reading || '';
        const hiraganaReading = rawReading ? katakanaToHiragana(rawReading) : '';

        if (hasKanji && hiraganaReading && hiraganaReading !== surface) {
          span.innerHTML = `<ruby class="manga-ruby">${escapeHtml(surface)}<rt class="manga-ruby-rt">${escapeHtml(hiraganaReading)}</rt></ruby>`;
        } else {
          span.textContent = surface;
        }

        span.addEventListener('click', (e) => {
          e.stopPropagation();
          this.inspectToken(token, span);
        });

        container.appendChild(span);
      });
    };

    renderTo(sidebarSentenceEl);
    renderTo(popSentenceEl);
    this.updateFuriganaUI();
  }

  openEditSentenceModal() {
    if (!this.recognizedText) return;

    this.showModal(`
      <div class="tactile-modal-backdrop" id="manga-modal-backdrop">
        <div class="tactile-modal-card">
          <h3 class="text-base font-bold text-warm-paper">Edit Bubble Text</h3>
          <p class="text-xs text-muted mt-1">
            Fix any OCR character misrecognitions or customize the sentence:
          </p>
          <div class="mt-3">
            <textarea id="modal-sentence-input" class="tactile-input-text w-full font-japanese" rows="3" autofocus>${escapeHtml(this.recognizedText)}</textarea>
          </div>
          <div class="modal-actions-row mt-4 justify-between">
            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm" id="btn-modal-cancel">Cancel</button>
            <button type="button" class="tactile-btn tactile-btn-gold tactile-btn-sm" id="btn-modal-save-sentence">Update Text</button>
          </div>
        </div>
      </div>
    `, () => {
      const saveBtn = this.container.querySelector('#btn-modal-save-sentence');
      const input = this.container.querySelector('#modal-sentence-input');
      const doSave = async () => {
        const text = input?.value?.trim();
        if (text) {
          this.recognizedText = text;
          this.closeModal();
          await this.processRecognizedSentence(this.recognizedText, this.lastAnchor);
        }
      };
      saveBtn?.addEventListener('click', doSave);
      input?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) doSave();
      });
    });
  }

  async inspectToken(token, chipEl = null) {
    if (!token) return;
    this.activeToken = token;
    const tokenIdxFromChip = chipEl?.dataset?.tokenIndex !== undefined ? parseInt(chipEl.dataset.tokenIndex, 10) : -1;
    this.activeTokenIndex = !isNaN(tokenIdxFromChip) && tokenIdxFromChip >= 0
      ? tokenIdxFromChip
      : (Array.isArray(this.recognizedTokens) ? this.recognizedTokens.indexOf(token) : -1);

    const rawLemma = (token.lemma && token.lemma !== '*') ? token.lemma : '';
    const surfaceWord = (token.surface || token.text || '').trim();
    const targetWord = (rawLemma || surfaceWord).trim();
    if (!targetWord) return;

    // Highlight all matching clickable word spans in both sidebar and popover
    const allWords = this.container?.querySelectorAll('.manga-clickable-word') || [];
    allWords.forEach(w => {
      const isMatch = chipEl
        ? w === chipEl || (w.dataset?.tokenIndex !== undefined && w.dataset.tokenIndex === chipEl.dataset?.tokenIndex)
        : (w.dataset?.surface || w.textContent.trim()) === surfaceWord;
      w.classList.toggle('is-active', isMatch);
    });

    // Show Definitions section in Sidebar
    const defSection = this.container?.querySelector('#manga-definitions-section');
    const kanjiSection = this.container?.querySelector('#manga-kanji-section');
    const expEl = this.container?.querySelector('#manga-target-expression');
    const readEl = this.container?.querySelector('#manga-target-reading');
    const jlptEl = this.container?.querySelector('#manga-target-jlpt');
    const defsList = this.container?.querySelector('#manga-definitions-list');
    const kanjiGrid = this.container?.querySelector('#manga-kanji-cards-grid');
    const mineBtn = this.container?.querySelector('#btn-sidebar-mine-card');
    const mineLabel = this.container?.querySelector('#label-sidebar-mine-card');

    if (defSection) defSection.style.display = 'flex';
    if (expEl) expEl.textContent = targetWord;
    if (readEl) {
      if (shouldShowReading(targetWord, token.reading)) {
        readEl.textContent = token.reading;
        readEl.style.display = 'block';
      } else {
        readEl.textContent = '';
        readEl.style.display = 'none';
      }
    }
    if (jlptEl) {
      if (token.jlpt_level) {
        jlptEl.textContent = token.jlpt_level;
        jlptEl.style.display = 'inline-block';
      } else {
        jlptEl.style.display = 'none';
      }
    }

    const isAlreadyKnown = Boolean(this.knownWordsSet?.has(targetWord) || this.lastMinedWord === targetWord);
    if (mineBtn) {
      mineBtn.classList.toggle('is-mined', isAlreadyKnown);
      mineBtn.disabled = isAlreadyKnown;
      if (mineLabel) mineLabel.textContent = isAlreadyKnown ? 'Already Saved' : 'Save';
    }

    if (defsList) {
      defsList.innerHTML = `<span class="text-xs text-muted">Looking up dictionary senses...</span>`;
    }
    if (kanjiGrid && kanjiSection) {
      kanjiSection.style.display = 'none';
      kanjiGrid.innerHTML = '';
    }

    // Also update popover if in popover mode
    const popoverLookup = this.container?.querySelector('#manga-popover-lookup');
    if (popoverLookup) {
      popoverLookup.innerHTML = `<span class="text-xs text-muted">Looking up ${escapeHtml(targetWord)}...</span>`;
    }

    const inspectSeq = ++this._inspectSeq;
    if (this._activeLookupAbort) {
      try { this._activeLookupAbort.abort(); } catch (_) {}
      this._activeLookupAbort = null;
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this._activeLookupAbort = controller;

    const normalizeLookupPayload = (res, fallbackWord) => {
      if (!res) return null;
      const entries = Array.isArray(res.entries) && res.entries.length > 0
        ? res.entries
        : (Array.isArray(res.dictionary_entries) && res.dictionary_entries.length > 0 ? res.dictionary_entries : []);
      const kanjiEntries = Array.isArray(res.kanji_entries) && res.kanji_entries.length > 0
        ? res.kanji_entries
        : (Array.isArray(res.kanji) && res.kanji.length > 0 ? res.kanji : []);
      const first = entries[0] || {};
      const firstSenses = Array.isArray(first.senses) && first.senses.length > 0 ? first.senses : [];
      const firstGloss = firstSenses[0]?.glosses?.[0] || (Array.isArray(first.meanings) ? first.meanings[0] : '') || '';
      return {
        ...res,
        expression: res.expression || first.expression || fallbackWord,
        reading: res.reading || first.reading || '',
        meaning: res.meaning || firstGloss,
        jlpt_level: res.jlpt_level || first.jlpt_level || '',
        entries,
        kanji_entries: kanjiEntries,
      };
    };

    try {
      let captureData = this._lookupCache?.get(targetWord) || null;
      if (!captureData) {
        if (typeof this.apiClient.lookupDictionary === 'function') {
          const lookupRes = await this.apiClient.lookupDictionary(targetWord, { signal: controller?.signal }).catch(() => null);
          const norm = normalizeLookupPayload(lookupRes, targetWord);
          if (norm && (norm.meaning || norm.entries.length > 0)) {
            captureData = norm;
          }
        }
        if (!captureData && surfaceWord && surfaceWord !== targetWord && typeof this.apiClient.lookupDictionary === 'function') {
          const surfaceLookup = await this.apiClient.lookupDictionary(surfaceWord, { signal: controller?.signal }).catch(() => null);
          const normSurf = normalizeLookupPayload(surfaceLookup, surfaceWord);
          if (normSurf && (normSurf.meaning || normSurf.entries.length > 0)) {
            captureData = normSurf;
          }
        }
        if (!captureData) {
          const capRes = await this.apiClient.captureText(targetWord);
          captureData = normalizeLookupPayload(capRes, targetWord) || capRes;
          const hasEntries = captureData && (captureData.meaning || (captureData.entries && captureData.entries.length));
          if (!hasEntries && surfaceWord && surfaceWord !== targetWord) {
            const surfaceCapture = await this.apiClient.captureText(surfaceWord).catch(() => null);
            const normCap = normalizeLookupPayload(surfaceCapture, surfaceWord);
            if (normCap && (normCap.meaning || normCap.entries.length)) {
              captureData = normCap;
            }
          }
        }
        if (captureData && (captureData.meaning || (captureData.entries && captureData.entries.length))) {
          this._setBoundedCache(this._lookupCache, targetWord, captureData, 200);
        }
      }
      if (inspectSeq !== this._inspectSeq) return;
      captureData = captureData || {};
      this.activeCaptureData = captureData;

      const reading = captureData.reading || token.reading || '';
      const meaning = captureData.meaning || '';
      const jlpt = captureData.jlpt_level || token.jlpt_level;

      if (readEl) {
        if (shouldShowReading(targetWord, reading)) {
          readEl.textContent = reading;
          readEl.style.display = 'block';
        } else {
          readEl.textContent = '';
          readEl.style.display = 'none';
        }
      }
      if (jlptEl && jlpt) {
        jlptEl.textContent = jlpt;
        jlptEl.style.display = 'inline-block';
      }

      // Render definitions in Sidebar
      if (defsList) {
        const rawEntries = (Array.isArray(captureData.entries) && captureData.entries.length > 0)
          ? captureData.entries
          : (Array.isArray(captureData.dictionary_entries) && captureData.dictionary_entries.length > 0 ? captureData.dictionary_entries : []);

        if (rawEntries.length > 0) {
          const renderedSenses = [];
          rawEntries.slice(0, 4).forEach((entry) => {
            const senses = (Array.isArray(entry.senses) && entry.senses.length > 0)
              ? entry.senses
              : (Array.isArray(entry.meanings) ? entry.meanings.map(m => ({ glosses: [m], parts_of_speech: [] })) : []);

            senses.forEach((s, sIdx) => {
              const glossList = Array.isArray(s.glosses) ? s.glosses : (s.gloss ? [s.gloss] : []);
              const glosses = glossList.join('; ');
              if (!glosses) return;
              const pos = Array.isArray(s.parts_of_speech) ? s.parts_of_speech.join(', ') : (s.parts_of_speech || '');
              renderedSenses.push(`
                <div class="manga-definition-row">
                  <div class="flex items-center gap-2">
                    <span class="text-xs font-mono text-gold font-bold">${renderedSenses.length + 1}.</span>
                    ${pos ? `<span class="text-xs text-muted">(${escapeHtml(pos)})</span>` : ''}
                  </div>
                  <div class="manga-def-text">${escapeHtml(glosses)}</div>
                </div>
              `);
            });
          });

          defsList.innerHTML = renderedSenses.length > 0
            ? renderedSenses.join('')
            : `<div class="text-xs text-muted">${escapeHtml(meaning || 'No definitions found')}</div>`;
        } else if (meaning) {
          const lines = meaning.split(/(?:\n|\s*(?=\b\d+\.\s+))/).map(l => l.trim()).filter(Boolean);
          defsList.innerHTML = lines.map((l) => {
            const match = l.match(/^(\d+)\.\s*(.*)$/);
            if (match) {
              return `
                <div class="manga-definition-row">
                  <div class="flex items-center gap-2">
                    <span class="text-xs font-mono text-gold font-bold">${match[1]}.</span>
                  </div>
                  <div class="manga-def-text">${escapeHtml(match[2])}</div>
                </div>
              `;
            }
            return `
              <div class="manga-definition-row">
                <div class="manga-def-text">${escapeHtml(l)}</div>
              </div>
            `;
          }).join('');
        } else {
          defsList.innerHTML = `<span class="text-xs text-muted">No dictionary definitions found for "${escapeHtml(targetWord)}"</span>`;
        }
      }

      // Render Kanji Breakdown in Sidebar (Clickable to open Kanji tab without closing reader)
      const normReadingList = (val) => Array.isArray(val)
        ? val
        : (typeof val === 'string' && val.trim() ? val.trim().split(/[\s,、・]+/) : []);
      const normMeanings = (val) => Array.isArray(val)
        ? val
        : (typeof val === 'string' && val.trim() ? [val.trim()] : []);
      if (kanjiGrid && kanjiSection && captureData.kanji_entries && captureData.kanji_entries.length > 0) {
        kanjiSection.style.display = 'flex';
        kanjiGrid.innerHTML = captureData.kanji_entries.map(k => `
          <button type="button" class="manga-kanji-card" data-character="${escapeHtml(k.character)}" title="Open ${escapeHtml(k.character)} in Kanji Tab">
            <div class="manga-kanji-char font-japanese">${escapeHtml(k.character)}</div>
            <div class="manga-kanji-meaning">${escapeHtml(normMeanings(k.meanings).slice(0, 3).join(', '))}</div>
            <div class="manga-kanji-readings font-japanese">${escapeHtml([...normReadingList(k.onyomi), ...normReadingList(k.kunyomi)].slice(0, 3).join(' • '))}</div>
          </button>
        `).join('');
      }

      // Render into floating popover
      if (popoverLookup) {
        const defsHtml = formatDefinitionsHtml(captureData);
        const showPopReading = shouldShowReading(targetWord, reading);
        const popAlreadySaved = Boolean(this.knownWordsSet?.has(targetWord) || this.lastMinedWord === targetWord);
        popoverLookup.innerHTML = `
          <div class="manga-dict-entry">
            <div class="flex items-center justify-between gap-2">
              <div class="flex flex-col min-w-0">
                ${showPopReading ? `<span class="text-xs text-gold font-japanese">${escapeHtml(reading)}</span>` : ''}
                <span class="font-bold text-accent text-base font-japanese" style="overflow-wrap: anywhere;">${escapeHtml(targetWord)}</span>
              </div>
              <button type="button" 
                class="tactile-btn tactile-btn-gold tactile-btn-sm btn-manga-mine-word${popAlreadySaved ? ' is-mined' : ''}" 
                data-word="${escapeHtml(targetWord)}" 
                data-reading="${escapeHtml(reading)}" 
                data-meaning="${escapeHtml(meaning)}"${popAlreadySaved ? ' disabled' : ''}>
                <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><path d="${popAlreadySaved ? 'M9 16.2L4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4L9 16.2z' : 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z'}"/></svg>
                <span>${popAlreadySaved ? 'Already Saved' : 'Save'}</span>
              </button>
            </div>
            ${defsHtml}
          </div>
        `;
      }
    } catch (err) {
      if (err?.name === 'AbortError' || inspectSeq !== this._inspectSeq) return;
      console.warn('[MangaView] captureText error:', err);
      if (defsList) {
        defsList.innerHTML = `<span class="text-xs text-muted">Definitions unavailable</span>`;
      }
      if (popoverLookup) {
        popoverLookup.innerHTML = `<span class="text-xs text-muted">Dictionary lookup unavailable</span>`;
      }
    }
  }

  async _saveMinedCard({ word, reading = '', meaning = '' }) {
    const isDesktop = typeof window !== 'undefined' && Boolean(window.desktopAPI?.isDesktop);
    let targetDeck = await getUniversalAnkiDeck();
    if (!targetDeck) {
      if (isDesktop) {
        throw new Error('No Anki deck selected. Please choose a deck in Settings.');
      }
      targetDeck = 'Default';
    }

    const sentence = this.recognizedText || '';
    const cardPayload = {
      expression: word,
      reading: reading || word,
      meaning: meaning,
      example_sentence: sentence,
      sentence: sentence,
      image_url: this.activeCropDataUrl || '',
      image_data: this.activeCropDataUrl || '',
      source: 'manga',
      source_type: 'manga',
      source_title: this.currentBook?.title || 'Manga',
      deck_name: targetDeck,
      tags: 'kiroku,manga'
    };

    let saveRes = null;
    if (typeof this.apiClient.saveAndSyncCard === 'function') {
      saveRes = await this.apiClient.saveAndSyncCard(cardPayload);
    } else if (typeof this.apiClient.saveCard === 'function') {
      saveRes = await this.apiClient.saveCard(cardPayload);
    } else {
      saveRes = await this.apiClient.request('/api/cards/save', {
        method: 'POST',
        body: cardPayload
      });
    }

    if (!this.knownWordsSet) this.knownWordsSet = new Set();
    this.knownWordsSet.add(word);

    try {
      if (typeof this.apiClient.markKnownWord === 'function') {
        await this.apiClient.markKnownWord(word);
      }
    } catch (err) {
      console.debug('[MangaView] Mark known fallback:', err);
    }

    this.lastMinedWord = word;
    return {
      isDuplicate: Boolean(saveRes?.is_duplicate || saveRes?.status === 'already_saved')
    };
  }

  async mineActiveWord() {
    if (!this.activeToken) return;
    const rawLemma = (this.activeToken.lemma && this.activeToken.lemma !== '*') ? this.activeToken.lemma : '';
    const word = (rawLemma || this.activeToken.surface || this.activeToken.text || '').trim();
    if (!word) return;

    const reading = this.activeCaptureData?.reading || this.activeToken.reading || '';
    const meaning = this.activeCaptureData?.meaning || '';

    const mineBtn = this.container?.querySelector('#btn-sidebar-mine-card');
    const mineLabel = this.container?.querySelector('#label-sidebar-mine-card');
    if (mineBtn) {
      mineBtn.disabled = true;
      if (mineLabel) mineLabel.textContent = 'Saving...';
    }

    try {
      const { isDuplicate } = await this._saveMinedCard({ word, reading, meaning });
      if (mineBtn) {
        mineBtn.classList.add('is-mined');
        mineBtn.disabled = true;
        if (mineLabel) mineLabel.textContent = isDuplicate ? 'Already Saved' : 'Saved';
      }
    } catch (err) {
      console.warn('[MangaView] Mining failed:', err);
      if (mineBtn) {
        mineBtn.disabled = false;
        if (mineLabel) mineLabel.textContent = 'Retry Save';
      }
    }
  }

  speakWord(text = null) {
    const rawLemma = (this.activeToken?.lemma && this.activeToken.lemma !== '*') ? this.activeToken.lemma : '';
    const word = text || (rawLemma || this.activeToken?.surface || this.activeToken?.text || '');
    if (!word || typeof window === 'undefined' || !window.speechSynthesis) return;

    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(word);
      utterance.lang = 'ja-JP';
      utterance.rate = 0.9;
      window.speechSynthesis.speak(utterance);
    } catch (err) {
      console.debug('[MangaView] Speech synthesis error:', err);
    }
  }

  async copySentence() {
    const text = this.recognizedText;
    if (!text) return;
    const btn = this.container?.querySelector('#btn-copy-sentence');
    try {
      await navigator.clipboard.writeText(text);
      if (btn) {
        if (!btn.dataset.originalHtml) {
          btn.dataset.originalHtml = btn.innerHTML;
        }
        if (this._copySentenceTimer) {
          clearTimeout(this._copySentenceTimer);
        }
        btn.innerHTML = `<span>Copied!</span>`;
        this._copySentenceTimer = setTimeout(() => {
          btn.innerHTML = btn.dataset.originalHtml || 'Copy';
          this._copySentenceTimer = null;
        }, 1500);
      }
    } catch (err) {
      console.debug('[MangaView] Clipboard error:', err);
    }
  }

  openSidebar() {
    const wasVisible = this.sidebarVisible;
    this.sidebarVisible = true;
    this.inspectorMode = 'sidebar';
    this.closePopover();
    const sidebar = this.container?.querySelector('#manga-study-sidebar');
    if (sidebar) sidebar.style.display = 'flex';
    const btnSidebar = this.container?.querySelector('#btn-toggle-study-sidebar');
    if (btnSidebar) btnSidebar.classList.add('is-active');
    const btnMobileSidebar = this.container?.querySelector('#btn-toggle-study-sidebar-mobile');
    if (btnMobileSidebar) btnMobileSidebar.classList.add('is-active');
    if (!wasVisible) {
      const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb) => setTimeout(cb, 0);
      raf(() => {
        this.applyZoom();
      });
    }
  }

  closeSidebar() {
    const wasVisible = this.sidebarVisible;
    this.sidebarVisible = false;
    if (typeof window !== 'undefined' && window.innerWidth <= 768) {
      this.inspectorMode = 'popover';
    }
    const sidebar = this.container?.querySelector('#manga-study-sidebar');
    if (sidebar) sidebar.style.display = 'none';
    const btnSidebar = this.container?.querySelector('#btn-toggle-study-sidebar');
    if (btnSidebar) btnSidebar.classList.remove('is-active');
    const btnMobileSidebar = this.container?.querySelector('#btn-toggle-study-sidebar-mobile');
    if (btnMobileSidebar) btnMobileSidebar.classList.remove('is-active');
    if (wasVisible) {
      const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb) => setTimeout(cb, 0);
      raf(() => {
        this.applyZoom();
      });
    }
  }

  toggleSidebar() {
    if (this.sidebarVisible) {
      this.closeSidebar();
    } else {
      this.openSidebar();
    }
  }

  switchInspectorMode() {
    if (this.inspectorMode === 'sidebar') {
      this.inspectorMode = 'popover';
      this.closeSidebar();
      this.openPopover(this.lastAnchor);
      if (this.recognizedText) {
        const popSentenceEl = this.container?.querySelector('#manga-popover-sentence');
        if (popSentenceEl && (!popSentenceEl.children.length || popSentenceEl.querySelector('.text-muted'))) {
          this.renderSentenceWords(this.recognizedTokens, this.recognizedText);
        }
      }
      if (this.activeToken) {
        const activeWordSpan = this.container?.querySelector(`#manga-popover-sentence .manga-clickable-word[data-token-index="${this.activeTokenIndex}"]`);
        this.inspectToken(this.activeToken, activeWordSpan);
      }
    } else {
      this.inspectorMode = 'sidebar';
      this.closePopover();
      this.openSidebar();
      if (this.recognizedText) {
        const sidebarSentenceEl = this.container?.querySelector('#manga-sidebar-sentence-text');
        if (sidebarSentenceEl && (!sidebarSentenceEl.children.length || sidebarSentenceEl.querySelector('.text-muted'))) {
          this.renderSentenceWords(this.recognizedTokens, this.recognizedText);
        }
      }
      if (this.activeToken) {
        const activeWordSpan = this.container?.querySelector(`#manga-sidebar-sentence-text .manga-clickable-word[data-token-index="${this.activeTokenIndex}"]`);
        this.inspectToken(this.activeToken, activeWordSpan);
      }
    }
  }

  renderOcrError(msg) {
    const sentenceEl = this.container?.querySelector('#manga-popover-sentence');
    if (sentenceEl) sentenceEl.innerHTML = `<span class="text-xs text-danger">${escapeHtml(msg)}</span>`;
    const sidebarSentenceEl = this.container?.querySelector('#manga-sidebar-sentence-text');
    if (sidebarSentenceEl) sidebarSentenceEl.innerHTML = `<span class="text-xs text-danger">${escapeHtml(msg)}</span>`;
  }

  /* -------------------------------------------------------------------------
   * Automatic Speech Bubble Detection (AI)
   * ------------------------------------------------------------------------- */
  async detectBubblesOnCurrentPage() {
    const canvas = this.container?.querySelector('#manga-canvas');
    const btn = this.container?.querySelector('#btn-detect-bubbles');
    const label = this.container?.querySelector('#label-detect-bubbles');
    if (!canvas || this.isAutoDetecting) return;

    const cacheKey = `${this.currentBook?.id}_p${this.currentPage}_${this.spreadMode}`;

    // 1. If bubbles are in bubbleCache, prefetchOcrCache, or prebakedOcrMap, restore them immediately
    let candidateBubbles = [];
    if (this.bubbleCache.has(cacheKey) && (this.bubbleCache.get(cacheKey) || []).length > 0) {
      candidateBubbles = this.bubbleCache.get(cacheKey);
    } else {
      candidateBubbles = this.resolveBubblesForCurrentPage(canvas) || [];
    }

    if (candidateBubbles && candidateBubbles.length > 0) {
      this.detectedBubbles = candidateBubbles;
      this.bubbleCache.set(cacheKey, candidateBubbles);
      this.renderBubbleOverlays();
      if (label) {
        label.textContent = `${this.detectedBubbles.length} Bubbles Found`;
      }
      return;
    }

    const isCloud = typeof window !== 'undefined' && Boolean(
      window.location?.hostname?.includes('workers.dev') ||
      window.location?.hostname?.includes('pages.dev') ||
      (!window.desktopAPI?.isDesktop && window.location?.protocol === 'https:')
    );

    // 2. On Cloud / Web PWA: There is no local MangaOCR engine running.
    // Try fetching pre-baked OCR for this book from cloud server if not yet loaded.
    if (isCloud) {
      if (label) label.textContent = 'Checking Cloud...';
      try {
        await this.loadPrebakedOcrForBook(this.currentBook?.id);
        const resolved = this.resolveBubblesForCurrentPage(canvas);
        if (resolved && resolved.length > 0) {
          this.detectedBubbles = resolved;
          this.bubbleCache.set(cacheKey, resolved);
          this.renderBubbleOverlays();
          if (label) label.textContent = `${resolved.length} Bubbles Found`;
          return;
        }
      } catch (_) {}

      if (label) label.textContent = 'No Bubbles Pre-baked';
      this.showToast('No pre-baked OCR bubbles found for this page. Bake OCR on Desktop to view on Cloud.');
      if (this._detectTimeoutId) clearTimeout(this._detectTimeoutId);
      this._detectTimeoutId = setTimeout(() => {
        if (label && !this.isAutoDetecting) label.textContent = 'Detect Bubbles (AI)';
        this._detectTimeoutId = null;
      }, 3000);
      return;
    }

    // 3. On Desktop: Run live OCR bubble detection via local Python backend
    const targetBookId = this.currentBook?.id;
    const targetPage = this.currentPage;
    const targetSpread = this.spreadMode;
    if (this._activeDetectAbort) {
      try { this._activeDetectAbort.abort(); } catch (_) {}
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this._activeDetectAbort = controller;
    this.isAutoDetecting = true;
    if (label) label.textContent = 'Detecting...';
    if (btn) btn.disabled = true;

    let detectCanvas = null;
    try {
      // Downscale detection image to max 1400px (detector resizes to 1024px anyway) for fast encoding/transfer
      const maxDim = Math.max(canvas.width, canvas.height);
      detectCanvas = canvas;
      let detectScale = 1;
      if (maxDim > 1400) {
        detectScale = 1400 / maxDim;
        detectCanvas = document.createElement('canvas');
        detectCanvas.width = Math.max(1, Math.round(canvas.width * detectScale));
        detectCanvas.height = Math.max(1, Math.round(canvas.height * detectScale));
        const dCtx = detectCanvas.getContext('2d');
        if (dCtx) {
          dCtx.imageSmoothingEnabled = true;
          dCtx.imageSmoothingQuality = 'medium';
          dCtx.drawImage(canvas, 0, 0, detectCanvas.width, detectCanvas.height);
        } else {
          detectCanvas = canvas;
          detectScale = 1;
        }
      }
      const fullPageB64 = detectCanvas.toDataURL('image/jpeg', 0.85).split(',')[1];
      if (detectCanvas !== canvas) {
        detectCanvas.width = 0;
        detectCanvas.height = 0;
      }
      const res = await this.apiClient.request('/api/ocr/detect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: fullPageB64, conf_threshold: 0.35 }),
        signal: controller?.signal,
        timeoutMs: 30000
      });

      const isStillSameView = this.activeMode === 'reader' &&
        this.currentBook?.id === targetBookId &&
        this.currentPage === targetPage &&
        this.spreadMode === targetSpread;

      if (res && Array.isArray(res.boxes)) {
        const invScaleX = detectScale < 1 ? (canvas.width / (Math.max(1, Math.round(canvas.width * detectScale)))) : 1;
        const invScaleY = detectScale < 1 ? (canvas.height / (Math.max(1, Math.round(canvas.height * detectScale)))) : 1;
        const scaledBoxes = res.boxes.map((b) => {
          if (detectScale >= 1 || !Array.isArray(b.box) || b.box.length < 4) return b;
          return {
            ...b,
            box: [
              Math.round(b.box[0] * invScaleX * 10) / 10,
              Math.round(b.box[1] * invScaleY * 10) / 10,
              Math.round(b.box[2] * invScaleX * 10) / 10,
              Math.round(b.box[3] * invScaleY * 10) / 10,
            ],
            page_width: canvas.width,
            page_height: canvas.height,
          };
        });
        this._setBoundedCache(this.bubbleCache, cacheKey, scaledBoxes, 40);
        this._setBoundedCache(this.prefetchOcrCache, cacheKey, scaledBoxes, 40);
        if (isStillSameView) {
          this.detectedBubbles = scaledBoxes;
          this.renderBubbleOverlays();
          if (label) {
            label.textContent = scaledBoxes.length > 0 ? `${scaledBoxes.length} Bubbles Found` : 'No Bubbles Found';
          }
        }
      } else if (isStillSameView) {
        if (label) label.textContent = 'No Bubbles Found';
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      console.warn('[MangaView] Bubble detection failed:', err);
      const isStillSameView = this.activeMode === 'reader' &&
        this.currentBook?.id === targetBookId &&
        this.currentPage === targetPage &&
        this.spreadMode === targetSpread;
      if (isStillSameView && label) label.textContent = 'Detection Failed';
    } finally {
      if (this._activeDetectAbort === controller) {
        this._activeDetectAbort = null;
      }
      this.isAutoDetecting = false;
      if (btn) btn.disabled = false;
      if (this._detectTimeoutId) {
        clearTimeout(this._detectTimeoutId);
      }
      this._detectTimeoutId = setTimeout(() => {
        if (label && !this.isAutoDetecting) {
          label.textContent = 'Detect Bubbles (AI)';
        }
        this._detectTimeoutId = null;
      }, 3000);
    }
  }

  resolveBubblesForCurrentPage(canvas) {
    if (!this.currentBook) return [];

    const bookId = this.currentBook.id;
    const isDouble = this.spreadMode === 'double' && this.currentPage < this.pageCount;
    const spreadCacheKey = `${bookId}_p${this.currentPage}_${this.spreadMode}`;

    // 1. If dynamic detection exists for this exact spread mode, prefer it (only if non-empty)
    if (this.bubbleCache.has(spreadCacheKey) && (this.bubbleCache.get(spreadCacheKey) || []).length > 0) {
      return this.bubbleCache.get(spreadCacheKey);
    }
    if (this.prefetchOcrCache.has(spreadCacheKey) && (this.prefetchOcrCache.get(spreadCacheKey) || []).length > 0) {
      return this.prefetchOcrCache.get(spreadCacheKey);
    }

    // 2. Single page mode (or last remaining page of a volume)
    if (!isDouble) {
      const singleKey = `${bookId}_p${this.currentPage}`;
      return this.prebakedOcrMap.get(singleKey) || [];
    }

    // 3. Double page mode (2-Page Spread)
    // In Japanese manga (RTL):
    // Right page is currentPage (read 1st)
    // Left page is currentPage + 1 (read 2nd)
    const rightKey = `${bookId}_p${this.currentPage}`;
    const leftKey = `${bookId}_p${this.currentPage + 1}`;
    const rightBubbles = this.prebakedOcrMap.get(rightKey) || [];
    const leftBubbles = this.prebakedOcrMap.get(leftKey) || [];

    if (rightBubbles.length === 0 && leftBubbles.length === 0) {
      return [];
    }

    const leftPageWidth = this._currentSpreadLeftPageWidth || (canvas ? Math.round(canvas.width / 2) : 0);
    const canvasWidth = canvas?.width || (leftPageWidth * 2);
    const canvasHeight = canvas?.height || 0;
    const rightPageHeight = this._currentSpreadRightPageHeight || canvasHeight;
    const leftPageHeight = this._currentSpreadLeftPageHeight || canvasHeight;

    const mappedBubbles = [];

    // Right page bubbles (read 1st in Japanese manga, offset by leftPageWidth on canvas)
    rightBubbles.forEach(b => {
      const box = Array.isArray(b.box)
        ? b.box
        : (b.box ? [b.box.x, b.box.y, b.box.x + (b.box.w || b.box.width || 0), b.box.y + (b.box.h || b.box.height || 0)]
                 : [b.x || 0, b.y || 0, (b.x || 0) + (b.w || b.width || 0), (b.y || 0) + (b.h || b.height || 0)]);
      const [x1, y1, x2, y2] = box;
      const baseW = b.page_width || (canvasWidth - leftPageWidth);
      const baseH = b.page_height || rightPageHeight;

      const rightPageRenderWidth = canvasWidth - leftPageWidth;
      const scaleX = (baseW > 0 && rightPageRenderWidth > 0) ? (rightPageRenderWidth / baseW) : 1;
      const scaleY = (baseH > 0 && rightPageHeight > 0) ? (rightPageHeight / baseH) : 1;

      mappedBubbles.push({
        ...b,
        box: [
          Math.round(x1 * scaleX + leftPageWidth),
          Math.round(y1 * scaleY),
          Math.round(x2 * scaleX + leftPageWidth),
          Math.round(y2 * scaleY)
        ],
        page_width: canvasWidth,
        page_height: canvasHeight
      });
    });

    // Left page bubbles (read 2nd in Japanese manga, x starts at 0)
    leftBubbles.forEach(b => {
      const box = Array.isArray(b.box)
        ? b.box
        : (b.box ? [b.box.x, b.box.y, b.box.x + (b.box.w || b.box.width || 0), b.box.y + (b.box.h || b.box.height || 0)]
                 : [b.x || 0, b.y || 0, (b.x || 0) + (b.w || b.width || 0), (b.y || 0) + (b.h || b.height || 0)]);
      const [x1, y1, x2, y2] = box;
      const baseW = b.page_width || leftPageWidth;
      const baseH = b.page_height || leftPageHeight;

      const scaleX = (baseW > 0 && leftPageWidth > 0) ? (leftPageWidth / baseW) : 1;
      const scaleY = (baseH > 0 && leftPageHeight > 0) ? (leftPageHeight / baseH) : 1;

      mappedBubbles.push({
        ...b,
        box: [
          Math.round(x1 * scaleX),
          Math.round(y1 * scaleY),
          Math.round(x2 * scaleX),
          Math.round(y2 * scaleY)
        ],
        page_width: canvasWidth,
        page_height: canvasHeight
      });
    });

    return mappedBubbles;
  }

  renderBubbleOverlays(retryCount = 0) {
    const overlayLayer = this.container?.querySelector('#manga-bubble-overlay-layer');
    const canvas = this.container?.querySelector('#manga-canvas');
    if (!overlayLayer || !canvas) return;
    if ((this.currentBook?.bubbleDisplay || 'show') === 'hidden') {
      overlayLayer.innerHTML = '';
      return;
    }

    const rect = canvas.getBoundingClientRect();
    if ((rect.width < 10 || rect.height < 10) && retryCount < 6) {
      requestAnimationFrame(() => this.renderBubbleOverlays(retryCount + 1));
      return;
    }

    if (!this._canvasResizeObserver && typeof ResizeObserver !== 'undefined') {
      this._canvasResizeObserver = new ResizeObserver(() => {
        if (this.interactionState === 'two-pointer' || this.pinchInitialDistance) return;
        if (this.activeMode === 'reader' && this.detectedBubbles?.length > 0 && (this.currentBook?.bubbleDisplay || 'show') !== 'hidden') {
          this.renderBubbleOverlays(0);
        }
      });
      this._canvasResizeObserver.observe(canvas);
    }

    overlayLayer.innerHTML = '';
    const offsetX = canvas.offsetLeft || 0;
    const offsetY = canvas.offsetTop || 0;
    const fragment = document.createDocumentFragment();

    this.detectedBubbles.forEach((bubble, idx) => {
      const box = Array.isArray(bubble.box)
        ? bubble.box
        : (bubble.box
          ? [bubble.box.x, bubble.box.y, bubble.box.x + (bubble.box.w || bubble.box.width || 0), bubble.box.y + (bubble.box.h || bubble.box.height || 0)]
          : [bubble.x || 0, bubble.y || 0, (bubble.x || 0) + (bubble.w || bubble.width || 0), (bubble.y || 0) + (bubble.h || bubble.height || 0)]);
      const [x1, y1, x2, y2] = box;

      const baseW = bubble.page_width || canvas.width;
      const baseH = bubble.page_height || canvas.height;
      const itemScaleX = rect.width / baseW;
      const itemScaleY = rect.height / baseH;

      const left = x1 * itemScaleX;
      const top = y1 * itemScaleY;
      const width = (x2 - x1) * itemScaleX;
      const height = (y2 - y1) * itemScaleY;

      // Visual UI-only padding: expands the visual overlay box so the border breathes
      // around the speech bubble and does not collide with Japanese text.
      // OCR crop coordinates (cropX1, cropY1, cropX2, cropY2) remain exact and unchanged.
      const uiPadX = Math.max(5, Math.min(10, Math.round(width * 0.06)));
      const uiPadY = Math.max(5, Math.min(10, Math.round(height * 0.05)));

      const displayLeft = offsetX + Math.max(0, left - uiPadX);
      const displayTop = offsetY + Math.max(0, top - uiPadY);
      const displayWidth = Math.min(rect.width - Math.max(0, left - uiPadX), width + (uiPadX * 2));
      const displayHeight = Math.min(rect.height - Math.max(0, top - uiPadY), height + (uiPadY * 2));

      const bubbleEl = document.createElement('div');
      bubbleEl.className = 'manga-bubble-hitbox';
      bubbleEl.setAttribute('role', 'button');
      bubbleEl.setAttribute('tabindex', '0');
      if (this.selectedBubbleIndex === idx) {
        bubbleEl.classList.add('is-selected');
      }
      bubbleEl.style.left = `${displayLeft}px`;
      bubbleEl.style.top = `${displayTop}px`;
      bubbleEl.style.width = `${displayWidth}px`;
      bubbleEl.style.height = `${displayHeight}px`;
      // Smaller bubbles get higher z-index so they are never buried under larger overlapping boxes
      const areaBucket = Math.round((displayWidth * displayHeight) / 250);
      bubbleEl.style.zIndex = String(Math.max(16, 900 - Math.min(880, areaBucket)));
      bubbleEl.title = `Bubble ${idx + 1} (${Math.round((bubble.score || 0.95) * 100)}%) — Click to OCR`;

      bubbleEl.innerHTML = `<span class="manga-bubble-tag">${idx + 1}</span>`;

      const triggerInspect = () => {
        this.triggerHaptic('medium');
        this.selectedBubbleIndex = idx;
        const activeBubbleLabel = this.container?.querySelector('#manga-active-bubble-label');
        if (activeBubbleLabel) {
          activeBubbleLabel.textContent = `ACTIVE BUBBLE · #${String(idx + 1).padStart(2, '0')}`;
        }
        overlayLayer.querySelectorAll('.manga-bubble-hitbox').forEach(b => b.classList.remove('is-selected'));
        bubbleEl.classList.add('is-selected');

        const bRect = bubbleEl.getBoundingClientRect();
        const anchor = {
          x: bRect.left,
          y: bRect.bottom + 8
        };
        const cropX1 = (x1 / baseW) * canvas.width;
        const cropY1 = (y1 / baseH) * canvas.height;
        const cropX2 = (x2 / baseW) * canvas.width;
        const cropY2 = (y2 / baseH) * canvas.height;
        this.performOcrBoxSelection(cropX1, cropY1, cropX2, cropY2, anchor, bubble.text);
      };
      bubbleEl._triggerInspect = triggerInspect;

      bubbleEl.addEventListener('click', (e) => {
        e.stopPropagation();
        if (Date.now() < (this._suppressBubbleClickUntil || 0)) return;
        this._suppressBubbleClickUntil = Date.now() + 250;
        triggerInspect();
      });

      fragment.appendChild(bubbleEl);
    });

    overlayLayer.appendChild(fragment);
  }

  clearBubbleOverlays() {
    if (this._detectTimeoutId) {
      clearTimeout(this._detectTimeoutId);
      this._detectTimeoutId = null;
    }
    const label = this.container?.querySelector('#label-detect-bubbles');
    if (label) {
      label.textContent = 'AI Bubbles';
    }
    const btn = this.container?.querySelector('#btn-detect-bubbles');
    if (btn && !this.isAutoDetecting) {
      btn.disabled = false;
      btn.classList.remove('is-active');
    }
    this.detectedBubbles = [];
    this.selectedBubbleIndex = -1;
    const overlayLayer = this.container?.querySelector('#manga-bubble-overlay-layer');
    if (overlayLayer) overlayLayer.innerHTML = '';
  }

  /* -------------------------------------------------------------------------
   * Floating Popover & Yomitan Dictionary Lookup
   * ------------------------------------------------------------------------- */
  openPopover(anchor) {
    if (this.sidebarVisible) {
      this.closeSidebar();
    }
    this.inspectorMode = 'popover';
    const popover = this.container?.querySelector('#manga-floating-popover');
    if (!popover) return;

    this.popoverVisible = true;
    popover.style.display = 'flex';
    popover.style.visibility = 'visible';
    popover.style.opacity = '1';

    if (this._popoverUserMoved && popover.style.left && popover.style.top) {
      return;
    }

    const isMobile = typeof window !== 'undefined' && window.innerWidth <= 768;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 390;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 844;
    const popWidth = isMobile ? Math.min(420, vw - 16) : Math.min(350, vw - 16);
    const popHeight = Math.min(300, Math.round(vh * 0.45));
    popover.style.width = `${popWidth}px`;

    if (isMobile) {
      popover.style.left = `${Math.max(8, Math.round((vw - popWidth) / 2))}px`;
      popover.style.top = 'auto';
      popover.style.right = 'auto';
      popover.style.bottom = 'calc(5.25rem + env(safe-area-inset-bottom, 0px))';
    } else {
      const posX = Math.max(12, Math.min(vw - popWidth - 12, anchor ? anchor.x : 50));
      const posY = Math.max(50, Math.min(vh - popHeight - 60, anchor ? anchor.y : 100));
      popover.style.left = `${posX}px`;
      popover.style.top = `${posY}px`;
      popover.style.right = 'auto';
      popover.style.bottom = 'auto';
    }
  }

  closePopover() {
    this.popoverVisible = false;
    const popover = this.container?.querySelector('#manga-floating-popover');
    if (popover) popover.style.display = 'none';
  }

  setupPopoverDrag() {
    const popover = this.container?.querySelector('#manga-floating-popover');
    const header = this.container?.querySelector('#manga-popover-header');
    if (!popover || !header) return;

    header.style.touchAction = 'none';
    let isDragging = false;
    let startX = 0;
    let startY = 0;
    let initialLeft = 0;
    let initialTop = 0;

    const onPointerDown = (e) => {
      if (e.target.closest('button')) return;
      isDragging = true;
      this._popoverUserMoved = true;
      header.style.cursor = 'grabbing';
      startX = e.clientX;
      startY = e.clientY;
      const rect = popover.getBoundingClientRect();
      initialLeft = rect.left;
      initialTop = rect.top;
      popover.style.right = 'auto';
      popover.style.bottom = 'auto';
      try {
        header.setPointerCapture?.(e.pointerId);
      } catch (_) {}

      const onPointerMove = (ev) => {
        if (!isDragging) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;

        const topBarEl = document.getElementById('top-chrome-container') || this.container?.querySelector('.manga-reader-topbar');
        const minTop = Math.max(48, Math.round(topBarEl?.getBoundingClientRect?.().bottom || 48));
        const maxLeft = Math.max(8, window.innerWidth - popover.offsetWidth - 8);
        const maxTop = Math.max(minTop, window.innerHeight - popover.offsetHeight - 8);

        const newLeft = Math.max(8, Math.min(maxLeft, initialLeft + dx));
        const newTop = Math.max(minTop, Math.min(maxTop, initialTop + dy));

        popover.style.left = `${newLeft}px`;
        popover.style.top = `${newTop}px`;
        if (ev.cancelable) ev.preventDefault();
      };

      const onPointerUp = (ev) => {
        isDragging = false;
        header.style.cursor = 'grab';
        try {
          header.releasePointerCapture?.(ev?.pointerId);
        } catch (_) {}
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);
      };

      window.addEventListener('pointermove', onPointerMove, { passive: false });
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);
      if (e.cancelable) e.preventDefault();
    };

    header.addEventListener('pointerdown', onPointerDown);
  }

  async openKanjiInTab(char) {
    if (!char) return;
    const cleanChar = char.trim()[0];
    if (!cleanChar) return;

    const router = this.router || (typeof window !== 'undefined' && (window.router || window.__desktopApp?.router));
    if (router && typeof router.navigateToTab === 'function') {
      await router.navigateToTab('kanji');
      const kanjiView = router.viewInstances?.get('kanji');
      if (kanjiView && typeof kanjiView.loadKanji === 'function') {
        kanjiView.loadKanji(cleanChar);
      }
    }
  }

  async lookupDictionary(text) {
    const lookupEl = this.container?.querySelector('#manga-popover-lookup');
    if (!lookupEl || !text) return;

    try {
      const res = await this.apiClient.captureText(text);
      if (res && (res.meaning || (res.entries && res.entries.length > 0))) {
        const word = res.expression || text;
        const reading = res.reading || '';
        const glossary = res.meaning || '';
        const showReading = shouldShowReading(word, reading);
        const defsHtml = formatDefinitionsHtml(res);

        lookupEl.innerHTML = `
          <div class="manga-dict-entry mb-2">
            <div class="manga-dict-entry-header">
              <div class="manga-dict-word-group">
                ${showReading ? `<span class="manga-dict-reading font-japanese">${escapeHtml(reading)}</span>` : ''}
                <span class="manga-dict-expression font-japanese">${escapeHtml(word)}</span>
              </div>
              <button type="button" 
                class="tactile-btn tactile-btn-gold tactile-btn-sm btn-manga-mine-word" 
                data-word="${escapeHtml(word)}" 
                data-reading="${escapeHtml(reading || word)}" 
                data-meaning="${escapeHtml(glossary)}">
                <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>
                <span>Save</span>
              </button>
            </div>
            ${defsHtml}
          </div>
        `;
      } else {
        lookupEl.innerHTML = `<span class="text-xs text-muted">No dictionary entries found for "${escapeHtml(text)}"</span>`;
      }
    } catch (err) {
      console.debug('[MangaView] Dictionary lookup fallback:', err);
    }
  }

  /* -------------------------------------------------------------------------
   * Rich Card Mining (Migaku-Style with Cropped Bubble Image)
   * ------------------------------------------------------------------------- */
  async mineWord(word, reading = '', meaning = '', btn = null) {
    if (!word) return;
    this.triggerHaptic('heavy');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<span>Saving...</span>`;
    }

    try {
      const { isDuplicate } = await this._saveMinedCard({ word, reading, meaning });
      if (btn) {
        btn.classList.add('is-mined');
        btn.disabled = true;
        btn.innerHTML = `<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><path d="M9 16.2L4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4L9 16.2z"/></svg><span>${isDuplicate ? 'Already Saved' : 'Saved'}</span>`;
      }
    } catch (err) {
      console.warn('[MangaView] Mine word failed:', err);
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = `<span>Retry Save</span>`;
      }
    }
  }

  /* -------------------------------------------------------------------------
   * Bookmark Management & Drawer Interactions
   * ------------------------------------------------------------------------- */
  toggleBookmarkCurrentPage() {
    if (!this.currentBook) return;
    if (!Array.isArray(this.currentBook.bookmarks)) {
      this.currentBook.bookmarks = [];
    }

    const existingIdx = this.currentBook.bookmarks.findIndex(b => b.page === this.currentPage);
    if (existingIdx >= 0) {
      this.currentBook.bookmarks.splice(existingIdx, 1);
    } else {
      this.currentBook.bookmarks.push({
        id: 'bm_' + Date.now(),
        page: this.currentPage,
        createdAt: Date.now()
      });
      this.currentBook.bookmarks.sort((a, b) => a.page - b.page);
    }

    this.saveLibrary();
    this.updateBookmarkButtonState();
    this.renderBookmarksList();
  }

  updateBookmarkButtonState() {
    const bookmarks = Array.isArray(this.currentBook?.bookmarks) ? this.currentBook.bookmarks : [];
    const isBookmarked = bookmarks.some(b => b.page === this.currentPage);
    const count = bookmarks.length;

    const topBtn = this.container?.querySelector('#btn-reader-bookmarks');
    const mobileBtn = this.container?.querySelector('#btn-mobile-bookmarks');
    const labelCount = this.container?.querySelector('#label-bookmarks-count');
    if (topBtn) {
      topBtn.classList.toggle('is-active', isBookmarked);
      const svg = topBtn.querySelector('.manga-bookmark-svg');
      if (svg) svg.classList.toggle('is-active', isBookmarked);
    }
    if (mobileBtn) {
      mobileBtn.classList.toggle('is-active', isBookmarked);
      const svg = mobileBtn.querySelector('.manga-bookmark-svg');
      if (svg) svg.classList.toggle('is-active', isBookmarked);
    }
    if (labelCount) {
      labelCount.textContent = count > 0 ? `Bookmarks (${count})` : 'Bookmarks';
    }

    const drawerBtn = this.container?.querySelector('#btn-toggle-bookmark-page');
    const drawerLabel = this.container?.querySelector('#label-toggle-bookmark');
    if (drawerBtn) {
      drawerBtn.className = `tactile-btn tactile-btn-sm w-full ${isBookmarked ? 'tactile-btn-gold is-active' : 'tactile-btn-primary'}`;
      const svg = drawerBtn.querySelector('.manga-bookmark-svg');
      if (svg) svg.classList.toggle('is-active', isBookmarked);
    }
    if (drawerLabel) {
      drawerLabel.textContent = isBookmarked ? `Remove Bookmark (Page ${this.currentPage})` : `Bookmark Page ${this.currentPage}`;
    }
  }

  renderBookmarksList() {
    const listEl = this.container?.querySelector('#manga-bookmarks-list');
    if (!listEl) return;

    const bookmarks = Array.isArray(this.currentBook?.bookmarks) ? this.currentBook.bookmarks : [];
    if (bookmarks.length === 0) {
      listEl.innerHTML = `<div class="manga-bookmarks-empty text-xs text-muted text-center py-4">No bookmarks saved yet.<br>Click above to bookmark Page ${this.currentPage}.</div>`;
      return;
    }

    listEl.innerHTML = bookmarks.map(bm => {
      const safePage = Number(bm.page) || 1;
      return `
      <div class="manga-bookmark-item ${safePage === this.currentPage ? 'is-current-page' : ''}" data-bookmark-id="${escapeHtml(bm.id)}" data-page="${safePage}">
        <div class="flex items-center gap-2">
          <svg class="manga-bookmark-svg is-active" viewBox="0 0 24 24" width="12" height="12">
            <path class="manga-bookmark-ribbon" d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>
          </svg>
          <span class="manga-bookmark-page-label">Page ${safePage}</span>
          ${safePage === this.currentPage ? '<span class="manga-bookmark-current-tag">Current</span>' : ''}
        </div>
        <div class="flex items-center gap-1">
          <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-xs btn-jump-bookmark" data-page="${safePage}" title="Jump to Page ${safePage}">
            <span>Jump</span>
          </button>
          <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-xs text-red btn-delete-bookmark" data-bookmark-id="${escapeHtml(bm.id)}" title="Delete Bookmark">
            <svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
          </button>
        </div>
      </div>
    `;
    }).join('');

    listEl.querySelectorAll('.btn-jump-bookmark').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const p = parseInt(btn.dataset.page, 10);
        if (!isNaN(p)) {
          this.goToPage(p);
          this.updateBookmarkButtonState();
          this.renderBookmarksList();
        }
      });
    });

    listEl.querySelectorAll('.btn-delete-bookmark').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const bmId = btn.dataset.bookmarkId;
        if (this.currentBook && Array.isArray(this.currentBook.bookmarks)) {
          this.currentBook.bookmarks = this.currentBook.bookmarks.filter(b => b.id !== bmId);
          this.saveLibrary();
          this.updateBookmarkButtonState();
          this.renderBookmarksList();
        }
      });
    });
  }

  /* -------------------------------------------------------------------------
   * Furigana Visibility Controls
   * ------------------------------------------------------------------------- */
  updateFuriganaUI() {
    const btn = this.container?.querySelector('#btn-toggle-furigana');
    const stateEl = btn?.querySelector('.manga-furigana-state');
    if (btn) btn.classList.toggle('is-active', this.furiganaEnabled);
    if (stateEl) stateEl.textContent = this.furiganaEnabled ? 'ON' : 'OFF';

    const sidebarFlow = this.container?.querySelector('#manga-sidebar-sentence-text');
    const popFlow = this.container?.querySelector('#manga-popover-sentence');
    sidebarFlow?.classList.toggle('hide-furigana', !this.furiganaEnabled);
    popFlow?.classList.toggle('hide-furigana', !this.furiganaEnabled);
  }

  /* -------------------------------------------------------------------------
   * Next-Page Auto-OCR Pre-fetching Engine
   * ------------------------------------------------------------------------- */
  scheduleNextPagePrefetch() {
    if (!this.currentBook || this.isPrefetching) return;
    const isDesktop = typeof window !== 'undefined' && Boolean(window.desktopAPI?.isDesktop);
    if (!isDesktop) return;
    const step = this.getNavigationStep();
    const targetPage = this.currentPage + step;
    if (targetPage > this.pageCount) return;

    if (this.prebakedOcrMap.has(`${this.currentBook.id}_p${targetPage}`)) return;
    const cacheKey = `${this.currentBook.id}_p${targetPage}_${this.spreadMode}`;
    if (this.prefetchOcrCache.has(cacheKey)) return;

    clearTimeout(this.prefetchTimeout);
    this.prefetchTimeout = setTimeout(() => {
      this.runNextPagePrefetch(targetPage, cacheKey);
    }, 600);
  }

  async runNextPagePrefetch(targetPage, cacheKey) {
    if (this.isPrefetching || !this.currentBook || this.activeMode !== 'reader') return;
    const bookId = this.currentBook.id;
    const spreadMode = this.spreadMode;
    this.isPrefetching = true;

    if (this._activePrefetchAbort) {
      try { this._activePrefetchAbort.abort(); } catch (_) {}
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this._activePrefetchAbort = controller;

    const offscreenCanvas = document.createElement('canvas');
    try {
      if (this.currentBook.type === 'pdf' && this.pdfDoc) {
        await this.renderPdfPages(targetPage, offscreenCanvas);
      } else if (this.currentBook.type === 'cbz' && this.cbzImageEntries.length > 0) {
        await this.renderCbzPages(targetPage, offscreenCanvas);
      } else {
        return;
      }

      if (this.activeMode !== 'reader' || this.currentBook?.id !== bookId || controller?.signal?.aborted) return;
      if (!offscreenCanvas.width || !offscreenCanvas.height) return;
      const fullPageB64 = offscreenCanvas.toDataURL('image/jpeg', 0.85).split(',')[1];
      offscreenCanvas.width = 0;
      offscreenCanvas.height = 0;
      if (!fullPageB64) return;

      const res = await this.apiClient.request('/api/ocr/detect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: fullPageB64, conf_threshold: 0.35 }),
        timeoutMs: 30000,
        signal: controller?.signal
      });

      if (this.activeMode !== 'reader' || this.currentBook?.id !== bookId) return;
      if (res && Array.isArray(res.boxes)) {
        this._setBoundedCache(this.prefetchOcrCache, cacheKey, res.boxes, 40);
        this._setBoundedCache(this.bubbleCache, cacheKey, res.boxes, 40);
        const altKey = `${bookId}_p${targetPage}_${spreadMode}`;
        this._setBoundedCache(this.bubbleCache, altKey, res.boxes, 40);
        // If the user arrived at targetPage while prefetch was in-flight, display immediately!
        if (this.currentPage === targetPage && this.spreadMode === spreadMode && this.detectedBubbles.length === 0) {
          this.detectedBubbles = res.boxes;
          this.renderBubbleOverlays();
        }
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.debug('[MangaView] Next-page background prefetch skipped:', err);
      }
    } finally {
      offscreenCanvas.width = 0;
      offscreenCanvas.height = 0;
      if (this._activePrefetchAbort === controller) {
        this._activePrefetchAbort = null;
      }
      this.isPrefetching = false;
    }
  }

  /* -------------------------------------------------------------------------
   * In-Viewer Canvas Annotations & Cloud Sync
   * ------------------------------------------------------------------------- */
  startAnnotationStroke(e) {
    if (this.activeTool !== 'draw' && this.activeTool !== 'eraser') return;
    if (e.touches && e.touches.length === 0 && !e.changedTouches?.length) return;
    const annotCanvas = this.container?.querySelector('#manga-annotation-canvas');
    if (!annotCanvas) return;
    const rect = annotCanvas.getBoundingClientRect();
    const scaleX = annotCanvas.width / (rect.width || 1);
    const scaleY = annotCanvas.height / (rect.height || 1);
    const touch = e.touches?.length > 0 ? e.touches[0] : e.changedTouches?.[0];
    const clientX = touch ? touch.clientX : e.clientX;
    const clientY = touch ? touch.clientY : e.clientY;
    const x = Math.round((clientX - rect.left) * scaleX);
    const y = Math.round((clientY - rect.top) * scaleY);

    const isDouble = this.isEffectiveDoubleSpread() && this.currentPage < this.pageCount && (this._currentSpreadLeftPageWidth || 0) > 0;
    let targetPage = this.currentPage;
    let offsetX = 0;
    if (isDouble) {
      if (x < this._currentSpreadLeftPageWidth) {
        targetPage = this.currentPage + 1;
        offsetX = 0;
      } else {
        targetPage = this.currentPage;
        offsetX = this._currentSpreadLeftPageWidth;
      }
    }

    this.isDrawing = true;
    this.currentStroke = {
      bookId: this.currentBook?.id || null,
      tool: this.activeTool,
      color: this.activeTool === 'eraser' ? 'rgba(0,0,0,1)' : this.annotationColor,
      width: this.activeTool === 'eraser' ? Math.max(24, this.annotationLineWidth * 3) : this.annotationLineWidth,
      targetPage,
      offsetX,
      points: [{ x, y }]
    };

    const ctx = annotCanvas.getContext('2d');
    if (ctx) {
      ctx.save();
      if (this.currentStroke.tool === 'eraser') {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle = 'rgba(0,0,0,1)';
      } else {
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = resolveCanvasColor(this.currentStroke.color);
      }
      ctx.beginPath();
      ctx.arc(x, y, (this.currentStroke.width || 4) / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  continueAnnotationStroke(e) {
    if (!this.isDrawing || !this.currentStroke) return;
    if (e.touches && e.touches.length === 0 && !e.changedTouches?.length) return;
    const annotCanvas = this.container?.querySelector('#manga-annotation-canvas');
    if (!annotCanvas) return;
    const rect = annotCanvas.getBoundingClientRect();
    const scaleX = annotCanvas.width / (rect.width || 1);
    const scaleY = annotCanvas.height / (rect.height || 1);
    const touch = e.touches?.length > 0 ? e.touches[0] : e.changedTouches?.[0];
    const clientX = touch ? touch.clientX : e.clientX;
    const clientY = touch ? touch.clientY : e.clientY;
    const x = Math.round((clientX - rect.left) * scaleX);
    const y = Math.round((clientY - rect.top) * scaleY);

    const pts = this.currentStroke.points;
    const prev = pts[pts.length - 1];
    pts.push({ x, y });

    const ctx = annotCanvas.getContext('2d');
    if (ctx && prev) {
      ctx.save();
      if (this.currentStroke.tool === 'eraser') {
        ctx.globalCompositeOperation = 'destination-out';
      } else {
        ctx.globalCompositeOperation = 'source-over';
        ctx.strokeStyle = resolveCanvasColor(this.currentStroke.color);
      }
      ctx.lineWidth = this.currentStroke.width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(prev.x, prev.y);
      ctx.lineTo(x, y);
      ctx.stroke();
      ctx.restore();
    }
  }

  async finishAnnotationStroke() {
    if (!this.isDrawing || !this.currentStroke) return;
    this.isDrawing = false;
    const stroke = this.currentStroke;
    this.currentStroke = null;

    const targetPage = stroke.targetPage || this.currentPage;
    const offsetX = stroke.offsetX || 0;
    const bookId = stroke.bookId || this.currentBook?.id;

    // Convert stroke points to page-local coordinates for storage
    const localStroke = {
      tool: stroke.tool,
      color: stroke.color,
      width: stroke.width,
      points: stroke.points.map(pt => ({
        x: Math.round(pt.x - offsetX),
        y: Math.round(pt.y)
      }))
    };

    const key = `${bookId}_p${targetPage}`;
    let pageStrokes = this.pageAnnotationsMap.get(key) || [];
    pageStrokes.push(localStroke);
    this.pageAnnotationsMap.set(key, pageStrokes);

    if (!this._visibleSpreadStrokesHistory) {
      this._visibleSpreadStrokesHistory = [];
    }
    this._visibleSpreadStrokesHistory.push({ targetPage, stroke: localStroke });

    // Clear redo history on new stroke
    this.annotationRedoMap.delete(key);
    this.updateUndoRedoButtonState();

    if (bookId) {
      try {
        await storePageAnnotations(bookId, targetPage, pageStrokes);
      } catch (err) {
        console.warn('[MangaView] Failed to save annotation locally:', err);
      }

      enqueueSyncOutbox({
        id: `annot_${bookId}_p${targetPage}`,
        type: 'annotations',
        bookId,
        payload: {
          book_id: bookId,
          page_number: targetPage,
          data_json: JSON.stringify(pageStrokes),
          updated_at: Math.floor(Date.now() / 1000)
        }
      }).then(() => this.flushSyncOutbox()).catch(() => {});
    }
  }

  drawStrokesToCanvas(ctx, strokes, offsetX = 0) {
    if (!strokes || !strokes.length) return;
    for (const s of strokes) {
      if (!s.points || s.points.length === 0) continue;
      ctx.save();
      if (s.tool === 'eraser') {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle = 'rgba(0,0,0,1)';
      } else {
        ctx.globalCompositeOperation = 'source-over';
        const resolved = resolveCanvasColor(s.color);
        ctx.strokeStyle = resolved;
        ctx.fillStyle = resolved;
      }
      const lineWidth = s.width || 4;
      if (s.points.length === 1) {
        ctx.beginPath();
        ctx.arc(s.points[0].x + offsetX, s.points[0].y, lineWidth / 2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.lineWidth = lineWidth;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(s.points[0].x + offsetX, s.points[0].y);
        for (let i = 1; i < s.points.length; i++) {
          ctx.lineTo(s.points[i].x + offsetX, s.points[i].y);
        }
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  async undoAnnotationStroke() {
    if (!this.currentBook) return;
    let targetPage = this.currentPage;
    let popped = null;

    if (this._visibleSpreadStrokesHistory && this._visibleSpreadStrokesHistory.length > 0) {
      const lastAction = this._visibleSpreadStrokesHistory.pop();
      targetPage = lastAction.targetPage;
      const key = `${this.currentBook.id}_p${targetPage}`;
      let pageStrokes = this.pageAnnotationsMap.get(key) || [];
      const idx = pageStrokes.lastIndexOf(lastAction.stroke);
      if (idx !== -1) {
        popped = pageStrokes.splice(idx, 1)[0];
      } else {
        popped = pageStrokes.pop();
      }
      this.pageAnnotationsMap.set(key, pageStrokes);
    } else {
      const key = `${this.currentBook.id}_p${this.currentPage}`;
      let pageStrokes = this.pageAnnotationsMap.get(key) || [];
      popped = pageStrokes.pop();
      this.pageAnnotationsMap.set(key, pageStrokes);
    }

    if (!popped) return;

    const redoKey = `${this.currentBook.id}_p${targetPage}`;
    let redoList = this.annotationRedoMap.get(redoKey) || [];
    redoList.push(popped);
    this.annotationRedoMap.set(redoKey, redoList);

    const pageStrokes = this.pageAnnotationsMap.get(`${this.currentBook.id}_p${targetPage}`) || [];
    try {
      await storePageAnnotations(this.currentBook.id, targetPage, pageStrokes);
    } catch (_) {}

    enqueueSyncOutbox({
      id: `annot_${this.currentBook.id}_p${targetPage}`,
      type: 'annotations',
      bookId: this.currentBook.id,
      payload: {
        book_id: this.currentBook.id,
        page_number: targetPage,
        data_json: JSON.stringify(pageStrokes),
        updated_at: Math.floor(Date.now() / 1000)
      }
    }).then(() => this.flushSyncOutbox()).catch(() => {});

    await this.loadAndRenderPageAnnotations();
  }

  async redoAnnotationStroke() {
    if (!this.currentBook) return;
    const isDouble = this.spreadMode === 'double' && this.currentPage < this.pageCount && (this._currentSpreadLeftPageWidth || 0) > 0;
    const candidatePages = isDouble ? [this.currentPage, this.currentPage + 1] : [this.currentPage];

    let targetPage = null;
    let restored = null;
    for (const p of candidatePages) {
      const redoKey = `${this.currentBook.id}_p${p}`;
      const redoList = this.annotationRedoMap.get(redoKey);
      if (redoList && redoList.length > 0) {
        targetPage = p;
        restored = redoList.pop();
        break;
      }
    }

    if (!restored || targetPage === null) return;

    const key = `${this.currentBook.id}_p${targetPage}`;
    let pageStrokes = this.pageAnnotationsMap.get(key) || [];
    pageStrokes.push(restored);
    this.pageAnnotationsMap.set(key, pageStrokes);

    if (!this._visibleSpreadStrokesHistory) {
      this._visibleSpreadStrokesHistory = [];
    }
    this._visibleSpreadStrokesHistory.push({ targetPage, stroke: restored });

    try {
      await storePageAnnotations(this.currentBook.id, targetPage, pageStrokes);
    } catch (_) {}

    enqueueSyncOutbox({
      id: `annot_${this.currentBook.id}_p${targetPage}`,
      type: 'annotations',
      bookId: this.currentBook.id,
      payload: {
        book_id: this.currentBook.id,
        page_number: targetPage,
        data_json: JSON.stringify(pageStrokes),
        updated_at: Math.floor(Date.now() / 1000)
      }
    }).then(() => this.flushSyncOutbox()).catch(() => {});

    await this.loadAndRenderPageAnnotations();
  }

  redrawAnnotationCanvas(strokes) {
    this.loadAndRenderPageAnnotations();
  }

  updateUndoRedoButtonState() {
    if (!this.currentBook) return;
    const isDouble = this.spreadMode === 'double' && this.currentPage < this.pageCount && (this._currentSpreadLeftPageWidth || 0) > 0;
    const pagesToCheck = isDouble ? [this.currentPage, this.currentPage + 1] : [this.currentPage];

    let hasStrokes = false;
    let hasRedo = false;
    for (const p of pagesToCheck) {
      const pageStrokes = this.pageAnnotationsMap.get(`${this.currentBook.id}_p${p}`) || [];
      if (pageStrokes.length > 0) hasStrokes = true;
      const redoList = this.annotationRedoMap.get(`${this.currentBook.id}_p${p}`) || [];
      if (redoList.length > 0) hasRedo = true;
    }

    const btnUndo = this.container?.querySelector('#btn-annotation-undo');
    const btnRedo = this.container?.querySelector('#btn-annotation-redo');
    if (btnUndo) {
      btnUndo.disabled = !hasStrokes;
      btnUndo.classList.toggle('is-disabled', !hasStrokes);
    }
    if (btnRedo) {
      btnRedo.disabled = !hasRedo;
      btnRedo.classList.toggle('is-disabled', !hasRedo);
    }
  }

  async loadAndRenderPageAnnotations() {
    const annotCanvas = this.container?.querySelector('#manga-annotation-canvas');
    if (!annotCanvas) return;
    const ctx = annotCanvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, annotCanvas.width, annotCanvas.height);

    if (!this.currentBook) return;
    const bookId = this.currentBook.id;
    const pageNum = this.currentPage;
    const isDouble = this.isEffectiveDoubleSpread() && pageNum < this.pageCount && (this._currentSpreadLeftPageWidth || 0) > 0;

    // 1. Right page (currentPage)
    const rightKey = `${bookId}_p${pageNum}`;
    let rightStrokes = this.pageAnnotationsMap.get(rightKey);
    if (!rightStrokes) {
      try {
        const fetchedRight = await getPageAnnotations(bookId, pageNum);
        if (this.currentBook?.id !== bookId || this.currentPage !== pageNum) return;
        const currentRight = this.pageAnnotationsMap.get(rightKey);
        if (currentRight && currentRight.length > 0) {
          rightStrokes = currentRight;
        } else if (fetchedRight && fetchedRight.length) {
          rightStrokes = fetchedRight;
          this.pageAnnotationsMap.set(rightKey, rightStrokes);
        }
      } catch (_) {}
    }

    // 2. Left page (currentPage + 1) if double-page spread
    let leftStrokes = null;
    if (isDouble) {
      const leftKey = `${bookId}_p${pageNum + 1}`;
      leftStrokes = this.pageAnnotationsMap.get(leftKey);
      if (!leftStrokes) {
        try {
          const fetchedLeft = await getPageAnnotations(bookId, pageNum + 1);
          if (this.currentBook?.id !== bookId || this.currentPage !== pageNum) return;
          const currentLeft = this.pageAnnotationsMap.get(leftKey);
          if (currentLeft && currentLeft.length > 0) {
            leftStrokes = currentLeft;
          } else if (fetchedLeft && fetchedLeft.length) {
            leftStrokes = fetchedLeft;
            this.pageAnnotationsMap.set(leftKey, leftStrokes);
          }
        } catch (_) {}
      }
    }

    if (this.currentBook?.id !== bookId || this.currentPage !== pageNum) return;
    ctx.clearRect(0, 0, annotCanvas.width, annotCanvas.height);

    // 3. Render strokes with page offsets
    if (leftStrokes && leftStrokes.length) {
      this.drawStrokesToCanvas(ctx, leftStrokes, 0);
    }
    if (rightStrokes && rightStrokes.length) {
      const offsetX = isDouble ? this._currentSpreadLeftPageWidth : 0;
      this.drawStrokesToCanvas(ctx, rightStrokes, offsetX);
    }

    this.updateUndoRedoButtonState();
  }

  async clearCurrentPageAnnotations() {
    if (!this.currentBook) return;
    const isDouble = this.spreadMode === 'double' && this.currentPage < this.pageCount && (this._currentSpreadLeftPageWidth || 0) > 0;
    const pagesToClear = isDouble ? [this.currentPage, this.currentPage + 1] : [this.currentPage];

    let hasAnyAnnotations = false;
    for (const p of pagesToClear) {
      const strokes = this.pageAnnotationsMap.get(`${this.currentBook.id}_p${p}`);
      if (strokes && strokes.length > 0) {
        hasAnyAnnotations = true;
        break;
      }
    }
    if (!hasAnyAnnotations) return;

    const confirmed = await this.showConfirmModal({
      title: 'Clear Annotations',
      message: isDouble ? 'Clear all annotations on this 2-page spread?' : 'Clear all annotations on this page?',
      confirmText: 'Clear',
      cancelText: 'Cancel',
      isDanger: true
    });
    if (!confirmed) return;

    const deletedPages = [];
    for (const p of pagesToClear) {
      try {
        const ok = await deletePageAnnotations(this.currentBook.id, p);
        if (ok) deletedPages.push(p);
      } catch (err) {
        // Track per-page so successful deletions still stay consistent
      }
    }

    if (deletedPages.length === 0) {
      this.showToast('Failed to delete annotations from storage');
      return;
    }
    if (deletedPages.length < pagesToClear.length) {
      this.showToast('Failed to delete some annotations from storage');
    }

    for (const p of deletedPages) {
      const key = `${this.currentBook.id}_p${p}`;
      const previous = this.pageAnnotationsMap.get(key) || [];
      let redoList = this.annotationRedoMap.get(key) || [];
      redoList.push(...previous);
      this.annotationRedoMap.set(key, redoList);
      this.pageAnnotationsMap.delete(key);

      enqueueSyncOutbox({
        id: `annot_${this.currentBook.id}_p${p}`,
        type: 'annotations',
        bookId: this.currentBook.id,
        payload: {
          book_id: this.currentBook.id,
          page_number: p,
          data_json: '[]',
          updated_at: Math.floor(Date.now() / 1000)
        }
      }).then(() => this.flushSyncOutbox()).catch(() => {});
    }

    this._visibleSpreadStrokesHistory = [];
    const annotCanvas = this.container?.querySelector('#manga-annotation-canvas');
    if (annotCanvas) {
      const ctx = annotCanvas.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, annotCanvas.width, annotCanvas.height);
    }
    this.updateUndoRedoButtonState();
    this.showToast('Annotations cleared');
  }

  toggleBubbleDisplay() {
    if (!this.currentBook) return;
    const current = this.currentBook.bubbleDisplay || 'show';
    const next = current === 'show' ? 'hidden' : (current === 'hidden' ? 'detect' : 'show');
    this.currentBook.bubbleDisplay = next;
    this.saveLibrary();

    enqueueSyncOutbox({
      id: `progress_${this.currentBook.id}`,
      type: 'reading_progress',
      bookId: this.currentBook.id,
      payload: {
        manga_id: this.currentBook.id,
        chapter_number: 1.0,
        page_number: this.currentPage,
        completed: this.currentPage >= this.pageCount ? 1 : 0,
        last_read_at: Math.floor(Date.now() / 1000),
        bubble_display: next
      }
    }).then(() => this.flushSyncOutbox()).catch(() => {});

    this.updateBubbleDisplayUI();
    const canvas = this.container?.querySelector('#manga-canvas');
    if (next === 'show') {
      this.detectedBubbles = this.resolveBubblesForCurrentPage(canvas);
      if (this.detectedBubbles && this.detectedBubbles.length > 0) {
        this.renderBubbleOverlays();
      }
      this.showToast('Speech bubbles: SHOW');
    } else if (next === 'hidden') {
      this.clearBubbleOverlays();
      this.showToast('Speech bubbles: HIDDEN');
    } else if (next === 'detect') {
      this.clearBubbleOverlays();
      this.showToast('Speech bubbles: DETECTING...');
      if (typeof this.detectBubblesOnCurrentPage === 'function') {
        this.detectBubblesOnCurrentPage();
      }
    }
    this.triggerHaptic('light');
  }

  updateBubbleDisplayUI() {
    const mode = this.currentBook?.bubbleDisplay || 'show';
    const label = this.container?.querySelector('#label-bubble-display-mode');
    const btn = this.container?.querySelector('#btn-toggle-bubble-display');
    if (label) {
      label.textContent = mode === 'show' ? 'ON' : (mode === 'hidden' ? 'OFF' : 'AUTO');
    }
    if (btn) {
      btn.classList.toggle('is-active', mode === 'show');
      btn.classList.toggle('tactile-btn-gold', mode === 'show');
      btn.title = `Bubble Mode: ${mode.toUpperCase()} (Click to toggle)`;
    }
  }

  async flushSyncOutbox() {
    if (this._isFlushingOutbox) {
      this._pendingOutboxFlush = true;
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    this._isFlushingOutbox = true;
    const attemptedIds = new Set();
    try {
      for (let batch = 0; batch < 10; batch++) {
        const items = await peekSyncOutbox(25);
        if (!items || items.length === 0) break;
        const pendingItems = items.filter(it => !attemptedIds.has(it.id));
        if (pendingItems.length === 0) break;
        let halted = false;
        for (const item of pendingItems) {
          attemptedIds.add(item.id);
          try {
            let responseData = null;
            if (item.type === 'reading_progress') {
              responseData = await this.requestCloudApi(`/api/user/manga/${encodeURIComponent(item.bookId)}/progress`, {
                method: 'POST',
                body: item.payload
              });
            } else if (item.type === 'annotations') {
              responseData = await this.requestCloudApi(`/api/user/manga/${encodeURIComponent(item.bookId)}/annotations`, {
                method: 'POST',
                body: item.payload
              });
            } else if (item.type === 'delete_annotations') {
              try {
                responseData = await this.requestCloudApi(`/api/user/manga/${encodeURIComponent(item.bookId)}/annotations/${item.payload.pageNum}`, {
                  method: 'DELETE'
                });
              } catch (delErr) {
                // Deletions are idempotent: if server already returned 404 (already deleted), treat as success
                if (delErr?.status === 404) {
                  responseData = { ok: true, deleted: true, idempotent: true };
                } else {
                  throw delErr;
                }
              }
            }

            // Validate server confirmed acknowledgement
            if (responseData && (responseData.ok === true || responseData.success === true || item.type === 'delete_annotations')) {
              await removeSyncOutbox(item.id);
            } else {
              throw new Error(`Server returned unacknowledged payload: ${JSON.stringify(responseData || {})}`);
            }
          } catch (err) {
            const status = err?.status || err?.data?.status;
            // HTTP 400 series error (e.g. invalid payload format): keep record with failure details, do not drop silently
            await updateSyncOutboxItem(item.id, {
              attempts: (item.attempts || 0) + 1,
              lastError: String(err?.message || err),
              lastStatus: status || null,
              updatedAt: Date.now()
            });

            // If network failure or 5xx server error, break batch to retry on next cycle
            if (!status || status >= 500) {
              halted = true;
              break;
            }
          }
        }
        if (halted || items.length < 25) break;
      }
    } catch (_) {}
    finally {
      this._isFlushingOutbox = false;
      if (this._pendingOutboxFlush) {
        this._pendingOutboxFlush = false;
        this.flushSyncOutbox().catch(() => {});
      }
    }
  }

  /* -------------------------------------------------------------------------
   * Cloud Manga Storage & Remote Sync
   * ------------------------------------------------------------------------- */
  async requestCloudApi(endpoint, options = {}) {
    const isDesktop = typeof window !== 'undefined' && Boolean(window.desktopAPI?.isDesktop);

    if (!isDesktop && this.apiClient && typeof this.apiClient.request === 'function') {
      return await this.apiClient.request(endpoint, options);
    }

    const method = (options.method || 'GET').toUpperCase();

    if (isDesktop && typeof window.desktopAPI?.cloudApi?.request === 'function') {
      const ipcRes = await window.desktopAPI.cloudApi.request({
        path: endpoint,
        method,
        body: options.body,
        headers: options.headers,
        timeoutMs: options.timeout || options.timeoutMs || 25000
      });
      if (!ipcRes?.ok) {
        const err = new Error(`Cloud request failed: ${ipcRes?.status || 500} ${ipcRes?.error || ''}`);
        err.status = ipcRes?.status || 500;
        throw err;
      }
      return ipcRes.data || { ok: true };
    }

    const workerHost = (typeof window !== 'undefined' &&
      window.location &&
      typeof window.location.protocol === 'string' &&
      window.location.protocol.startsWith('http') &&
      window.location.origin &&
      !window.location.hostname?.includes('localhost') &&
      !window.location.hostname?.includes('127.0.0.1'))
      ? window.location.origin
      : ((typeof process !== 'undefined' && process.env?.WORKER_URL) || 'https://kiroku-note.rhythmkach.workers.dev');

    let token = '';
    if (typeof window !== 'undefined' && window.desktopAPI?.auth?.getSession) {
      try {
        const s = await window.desktopAPI.auth.getSession();
        token = s?.token || '';
      } catch (_) {}
    }
    if (!token && typeof localStorage !== 'undefined') {
      try {
        token = localStorage.getItem('kiroku_auth_token') || '';
        if (!token) {
          const rawUser = localStorage.getItem('kiroku:auth-user') || localStorage.getItem('kiroku_auth_user');
          if (rawUser) {
            const u = JSON.parse(rawUser);
            token = u?.token || '';
          }
        }
      } catch (_) {}
    }

    const url = `${workerHost}${endpoint}`;
    const headers = {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
      ...(options.headers || {})
    };

    const controller = new AbortController();
    const timeoutMs = options.timeout || options.timeoutMs || 25000;
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    let resp;
    try {
      resp = await fetch(url, {
        method,
        headers,
        body: options.body ? (typeof options.body === 'string' ? options.body : JSON.stringify(options.body)) : undefined,
        signal: controller.signal
      });
    } finally {
      clearTimeout(timeoutId);
    }

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      const err = new Error(`Cloud request failed: ${resp.status} ${errText}`);
      err.status = resp.status;
      throw err;
    }
    return await resp.json().catch(() => ({ ok: true }));
  }

  async uploadBookToCloud(bookId, onProgress = null) {
    const bookList = this.books || this.library || [];
    const book = bookList.find(b => b.id === bookId);
    if (!book) return false;
    const buffer = await getBookFileBuffer(bookId);
    const size = buffer ? buffer.byteLength : (book.size || 0);

    try {
      // 1. Upload book metadata first
      const res = await this.requestCloudApi('/api/user/manga/upload', {
        method: 'POST',
        body: {
          book_id: book.id,
          title: book.title,
          filename: book.filename || `${book.id}.${book.type || 'cbz'}`,
          file_type: book.type || 'cbz',
          size: size,
          total_pages: book.pageCount || book.totalPages || 1,
          cover_url: book.coverUrl || '',
          file_data: ''
        }
      });

      if (!buffer) {
        book.syncStatus = 'local_only';
        this.saveLibrary();
        return Boolean(res && (res.ok || res.book_id));
      }

      // 2. Upload binary chunks to Turso with resumable transfer service
      await uploadMangaChunks(book.id, buffer, {
        requestFn: (ep, opts) => this.requestCloudApi(ep, opts),
        onProgress: (p) => {
          if (typeof onProgress === 'function') onProgress(p.current, p.total);
        }
      });

      book.has_file = true;
      book.syncStatus = 'verified';
      book.syncedAt = Date.now();
      this.saveLibrary();
      return true;
    } catch (err) {
      console.warn('[CloudManga] Upload book error:', err);
      book.syncStatus = 'local_only';
      return false;
    }
  }

  async syncSingleBookToCloud(bookId) {
    const bookList = this.books || this.library || [];
    const book = bookList.find(b => b.id === bookId);
    if (!book) return false;

    try {
      // 1. Upload book file / metadata
      const ok = await this.uploadBookToCloud(bookId);

      // 2. Upload reading progress only if file upload succeeded or metadata registered
      if (ok) {
        await this.requestCloudApi(`/api/user/manga/${encodeURIComponent(book.id)}/progress`, {
          method: 'POST',
          body: {
            chapter_number: 1,
            page_number: book.currentPage || 1,
            completed: (book.currentPage && book.pageCount && book.currentPage >= book.pageCount) ? 1 : 0
          }
        }).catch(() => {});

        book.syncedAt = Date.now();
        book.syncStatus = 'verified';
        this.saveLibrary();
      }
      return ok;
    } catch (err) {
      console.warn('[Manga] Single book sync error:', err);
      return false;
    }
  }

  async loadPrebakedOcrForBook(bookId) {
    if (!bookId) return { ok: false, count: 0 };
    this.fetchCloudAnnotations(bookId).catch(() => {});

    let loadedCount = 0;
    // 1. Try local cache first for instant 0ms hit
    try {
      const localData = localStorage.getItem(`kiroku_ocr_pages_${bookId}`);
      if (localData) {
        const parsed = JSON.parse(localData);
        if (Array.isArray(parsed) && parsed.length > 0) {
          parsed.forEach(p => {
            const pageNum = Number(p.page_number ?? p.page ?? 1);
            this.prebakedOcrMap.set(`${bookId}_p${pageNum}`, p.bubbles || []);
          });
          loadedCount = parsed.length;
          const targetBook = this.books?.find(b => b.id === bookId) || this.currentBook;
          if (targetBook) {
            targetBook.ocrCached = true;
            targetBook.ocrPageCount = loadedCount;
          }
        }
      }
    } catch (_) {}

    // Refresh overlays from local cache immediately if this book is already visible
    if (this.currentBook?.id === bookId && (this.currentBook.bubbleDisplay || 'show') !== 'hidden') {
      const canvas = this.container?.querySelector('#manga-canvas');
      if (canvas) {
        this.detectedBubbles = this.resolveBubblesForCurrentPage(canvas);
        if (this.detectedBubbles.length > 0) {
          this.renderBubbleOverlays();
        }
      }
    }

    // 2. Fetch fresh pre-baked OCR pages from Cloudflare/Turso
    try {
      const res = await this.requestCloudApi(`/api/user/manga/ocr/${encodeURIComponent(bookId)}`);
      if (res && res.ok && Array.isArray(res.pages) && res.pages.length > 0) {
        res.pages.forEach(p => {
          const pageNum = Number(p.page_number ?? p.page ?? 1);
          this.prebakedOcrMap.set(`${bookId}_p${pageNum}`, p.bubbles || []);
        });
        loadedCount = res.pages.length;
        try {
          localStorage.setItem(`kiroku_ocr_pages_${bookId}`, JSON.stringify(res.pages));
        } catch (_) {}

        const targetBook = this.books?.find(b => b.id === bookId) || this.currentBook;
        if (targetBook) {
          targetBook.ocrCached = true;
          targetBook.ocrPageCount = loadedCount;
          this.saveLibrary();
        }

        // If currently open on this book, refresh bubble overlays for current page
        if (this.currentBook?.id === bookId && (this.currentBook.bubbleDisplay || 'show') !== 'hidden') {
          const canvas = this.container?.querySelector('#manga-canvas');
          if (canvas) {
            this.detectedBubbles = this.resolveBubblesForCurrentPage(canvas);
            if (this.detectedBubbles.length > 0) {
              this.renderBubbleOverlays();
            }
          }
        }
        return { ok: true, count: loadedCount, fromCloud: true };
      }
    } catch (err) {
      console.debug('[MangaView] Fetch prebaked OCR skipped:', err);
    }
    return { ok: loadedCount > 0, count: loadedCount, fromLocal: loadedCount > 0 };
  }

  showBakeProgressModal(bookId) {
    const book = this.books.find(b => b.id === bookId);
    if (!book) return;
    this.bakeModalMinimized = false;
    this.hideBakeTopBar();

    const currentPct = this.lastBakePct || 0;
    const currentStatus = this.lastBakeStatus || 'Preparing volume...';

    this.showModal(`
      <div class="tactile-modal-backdrop" id="manga-modal-backdrop">
        <div class="tactile-modal-card" style="max-width: 450px;">
          <div class="flex items-center justify-between">
            <h3 class="text-base font-bold text-warm-paper">Pre-bake & Sync OCR</h3>
            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-xs" id="btn-minimize-bake" title="Run in background and monitor via top bar">Minimize</button>
          </div>
          <p class="text-xs text-muted mt-1">Scanning speech bubbles and transcribing Japanese text on PC. Once synced, reading on iPhone is instantaneous with 0ms delay.</p>
          <div class="ocr-progress-container mt-4">
            <div class="ocr-progress-bar-track" style="height: 8px; background: rgba(255,255,255,0.1); border-radius: 4px; overflow: hidden;">
              <div id="ocr-bake-progress-fill" class="ocr-progress-fill" style="width: ${currentPct}%;"></div>
            </div>
            <div class="flex justify-between text-xs text-muted mt-2">
              <span id="ocr-bake-status-text">${currentStatus}</span>
              <span id="ocr-bake-pct-text">${currentPct}%</span>
            </div>
          </div>
          <div class="modal-actions-row mt-4 justify-between">
            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm" id="btn-minimize-bake-bottom">Run in Background</button>
            <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm text-red" id="btn-cancel-bake">Stop & Save Progress</button>
          </div>
        </div>
      </div>
    `, () => {
      const doMinimize = () => {
        this.bakeModalMinimized = true;
        this.closeModal();
        this.renderBakeTopBar(book);
      };
      this.container.querySelector('#btn-minimize-bake')?.addEventListener('click', doMinimize);
      this.container.querySelector('#btn-minimize-bake-bottom')?.addEventListener('click', doMinimize);
      this.container.querySelector('#btn-cancel-bake')?.addEventListener('click', () => {
        this.cancelBakeRequested = true;
        const statusEl = this.container.querySelector('#ocr-bake-status-text');
        if (statusEl) statusEl.textContent = 'Stopping safely and saving progress...';
      });
    });
  }

  renderBakeTopBar(book) {
    if (!this.container || !this.isBakingOcr) return;
    let bar = this.container.querySelector('#manga-bake-top-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'manga-bake-top-bar';
      bar.className = 'manga-bake-top-bar';
      const mainContainer = this.container.querySelector('.manga-viewer-container') || this.container.querySelector('#manga-library-container') || this.container.firstElementChild;
      if (mainContainer) {
        mainContainer.prepend(bar);
      }
    }
    const pct = this.lastBakePct || 0;
    const status = this.lastBakeStatus || 'Processing...';
    bar.innerHTML = `
      <div class="manga-bake-info-group">
        <svg class="manga-bake-spinner" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
          <circle cx="12" cy="12" r="10" stroke-opacity="0.25"/>
          <path d="M12 2a10 10 0 0 1 10 10"/>
        </svg>
        <div class="manga-bake-text-wrap">
          <div class="manga-bake-book-title">${escapeHtml(book?.title || 'Manga Volume')}</div>
          <div id="top-bar-bake-status" class="manga-bake-status-label">${escapeHtml(status)}</div>
        </div>
      </div>
      <div class="manga-bake-controls-group">
        <div class="manga-bake-progress-track">
          <div id="top-bar-bake-fill" class="manga-bake-progress-fill" style="width: ${pct}%;"></div>
        </div>
        <span id="top-bar-bake-pct" class="manga-bake-pct-text">${pct}%</span>
        <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-xs" id="btn-top-bar-maximize">View</button>
        <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-xs text-red" id="btn-top-bar-stop">Stop</button>
      </div>
    `;
    bar.querySelector('#btn-top-bar-maximize')?.addEventListener('click', () => {
      this.showBakeProgressModal(book.id);
    });
    bar.querySelector('#btn-top-bar-stop')?.addEventListener('click', () => {
      this.cancelBakeRequested = true;
      const statusText = bar.querySelector('#top-bar-bake-status');
      if (statusText) statusText.textContent = 'Stopping safely...';
    });
  }

  hideBakeTopBar() {
    const bar = this.container?.querySelector('#manga-bake-top-bar');
    if (bar) bar.remove();
  }

  updateBakeProgressUI(pct, statusText, book) {
    this.lastBakePct = pct;
    this.lastBakeStatus = statusText;

    const modalFill = this.container?.querySelector('#ocr-bake-progress-fill');
    const modalPct = this.container?.querySelector('#ocr-bake-pct-text');
    const modalStatus = this.container?.querySelector('#ocr-bake-status-text');
    if (modalFill) modalFill.style.width = `${pct}%`;
    if (modalPct) modalPct.textContent = `${pct}%`;
    if (modalStatus) modalStatus.textContent = statusText;

    const topFill = this.container?.querySelector('#top-bar-bake-fill');
    const topPct = this.container?.querySelector('#top-bar-bake-pct');
    const topStatus = this.container?.querySelector('#top-bar-bake-status');
    if (topFill) topFill.style.width = `${pct}%`;
    if (topPct) topPct.textContent = `${pct}%`;
    if (topStatus) topStatus.textContent = statusText;
  }

  async prebakeBookOcr(bookId) {
    const book = this.books.find(b => b.id === bookId);
    if (!book) return;

    if (this.isBakingOcr) {
      this.showBakeProgressModal(bookId);
      return;
    }

    this.isBakingOcr = true;
    this.activeBakeBookId = bookId;
    this.cancelBakeRequested = false;
    this.bakeModalMinimized = false;
    this.lastBakePct = 0;
    this.lastBakeStatus = 'Loading volume...';

    this.showBakeProgressModal(bookId);

    try {
      const buffer = await getBookFileBuffer(bookId);
      if (!buffer) {
        this.updateBakeProgressUI(0, 'Error: Volume file not found in local storage.', book);
        return;
      }

      let doc = null;
      let totalPages = book.pageCount || 1;
      let cbzEntries = [];

      if (book.type === 'pdf') {
        if (typeof window.pdfjsLib === 'undefined') {
          throw new Error('PDF.js engine is not ready.');
        }
        ensurePdfWorker();
        const loadingTask = window.pdfjsLib.getDocument({ data: buffer });
        doc = await loadingTask.promise;
        totalPages = doc.numPages;
      } else if (book.type === 'cbz') {
        if (typeof window.JSZip === 'undefined') {
          throw new Error('JSZip engine is not ready.');
        }
        const zip = new window.JSZip();
        const zipContent = await zip.loadAsync(buffer);
        const validExts = ['.jpg', '.jpeg', '.png', '.webp', '.avif', '.gif'];
        zipContent.forEach((path, entry) => {
          if (!entry.dir && validExts.some(ext => path.toLowerCase().endsWith(ext))) {
            cbzEntries.push(entry);
          }
        });
        cbzEntries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
        totalPages = cbzEntries.length;
      }

      // Check existing cached pages to resume seamlessly
      let existingPages = [];
      try {
        const raw = localStorage.getItem(`kiroku_ocr_pages_${bookId}`);
        if (raw) existingPages = JSON.parse(raw);
        if (!Array.isArray(existingPages)) existingPages = [];
      } catch (_) {
        existingPages = [];
      }

      const existingPageMap = new Map();
      existingPages.forEach(ep => {
        if (ep && typeof ep.page_number === 'number') {
          existingPageMap.set(ep.page_number, ep);
          this.prebakedOcrMap.set(`${bookId}_p${ep.page_number}`, ep.bubbles || []);
        }
      });

      const allPageResults = [];
      for (const [_, ep] of existingPageMap) {
        allPageResults.push(ep);
      }
      allPageResults.sort((a, b) => a.page_number - b.page_number);

      let pendingBatch = [];
      let cloudSyncFailed = false;

      for (let p = 1; p <= totalPages; p++) {
        if (this.cancelBakeRequested) {
          allPageResults.sort((a, b) => a.page_number - b.page_number);
          try {
            localStorage.setItem(`kiroku_ocr_pages_${bookId}`, JSON.stringify(allPageResults));
            book.ocrPageCount = allPageResults.length;
            this.saveLibrary();
          } catch (_) {}
          this.updateBakeProgressUI(this.lastBakePct || 0, 'Stopped safely by user. Progress saved.', book);
          break;
        }

        // Auto-continue: skip pages that already have cached OCR
        if (existingPageMap.has(p)) {
          continue;
        }

        const completedCount = allPageResults.length;
        const pct = Math.round((completedCount / totalPages) * 100);
        this.updateBakeProgressUI(pct, `Scanning page ${p} of ${totalPages}...`, book);

        // Render page to offscreen canvas
        // Scale 2.0 matches reader view canvas resolution for 100% exact bubble coordinates
        const offCanvas = document.createElement('canvas');
        if (book.type === 'pdf' && doc) {
          const page = await doc.getPage(p);
          const viewport = page.getViewport({ scale: 2.0 });
          offCanvas.width = viewport.width;
          offCanvas.height = viewport.height;
          const ctx = offCanvas.getContext('2d');
          await page.render({ canvasContext: ctx, viewport }).promise;
        } else if (book.type === 'cbz' && cbzEntries[p - 1]) {
          const blob = await cbzEntries[p - 1].async('blob');
          const imgUrl = URL.createObjectURL(blob);
          try {
            const img = new Image();
            await new Promise((res, rej) => {
              img.onload = res;
              img.onerror = () => rej(new Error(`Failed to load CBZ page ${p}`));
              img.src = imgUrl;
            });
            offCanvas.width = img.width;
            offCanvas.height = img.height;
            const ctx = offCanvas.getContext('2d');
            ctx.drawImage(img, 0, 0);
          } finally {
            URL.revokeObjectURL(imgUrl);
          }
        }

        const fullPageB64 = offCanvas.toDataURL('image/jpeg', 0.85).split(',')[1];
        if (!fullPageB64) {
          offCanvas.width = 0;
          offCanvas.height = 0;
          continue;
        }

        // Detect bubbles on page
        let bubbles = [];
        try {
          const detectRes = await this.apiClient.request('/api/ocr/detect', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ image: fullPageB64, conf_threshold: 0.35 })
          });
          if (detectRes && Array.isArray(detectRes.boxes)) {
            bubbles = detectRes.boxes;
          }
        } catch (detErr) {
          console.debug(`[Prebake] Page ${p} detect error:`, detErr);
        }

        // Crop all speech bubbles for accelerated batched recognition
        const cropB64List = [];
        const validBubbles = [];
        for (const bubble of bubbles) {
          if (this.cancelBakeRequested) break;
          const box = Array.isArray(bubble.box)
            ? bubble.box
            : [bubble.x || 0, bubble.y || 0, (bubble.x || 0) + (bubble.w || 0), (bubble.y || 0) + (bubble.h || 0)];
          const [bx1, by1, bx2, by2] = box;
          const bw = bx2 - bx1;
          const bh = by2 - by1;
          if (bw <= 0 || bh <= 0) continue;

          const padX = Math.round(Math.min(bw * 0.08, 14));
          const padY = Math.round(Math.min(bh * 0.08, 14));
          const cropX1 = Math.max(0, bx1 - padX);
          const cropY1 = Math.max(0, by1 - padY);
          const cropX2 = Math.min(offCanvas.width, bx2 + padX);
          const cropY2 = Math.min(offCanvas.height, by2 + padY);

          const cropCanvas = document.createElement('canvas');
          cropCanvas.width = Math.max(1, cropX2 - cropX1);
          cropCanvas.height = Math.max(1, cropY2 - cropY1);
          const cropCtx = cropCanvas.getContext('2d');
          cropCtx.drawImage(offCanvas, cropX1, cropY1, cropCanvas.width, cropCanvas.height, 0, 0, cropCanvas.width, cropCanvas.height);

          const cropB64 = cropCanvas.toDataURL('image/jpeg', 0.88).split(',')[1];
          cropCanvas.width = 0;
          cropCanvas.height = 0;
          if (cropB64) {
            cropB64List.push(cropB64);
            validBubbles.push(bubble);
          }
        }

        // Fast Vectorized Batched GPU Recognition on CUDA (with max_new_tokens=64)
        if (cropB64List.length > 0 && !this.cancelBakeRequested) {
          try {
            const batchRes = await this.apiClient.request('/api/ocr/recognize_batch', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ images: cropB64List, max_new_tokens: 64 })
            });
            if (batchRes && Array.isArray(batchRes.results)) {
              batchRes.results.forEach((r, idx) => {
                if (validBubbles[idx] && r && r.text) {
                  validBubbles[idx].text = r.text.trim();
                }
              });
            }
          } catch (batchErr) {
            console.debug(`[Prebake] Batch recognize fallback to sequential for page ${p}:`, batchErr);
            for (let i = 0; i < cropB64List.length; i++) {
              if (this.cancelBakeRequested) break;
              try {
                const recRes = await this.apiClient.request('/api/ocr/recognize', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ image: cropB64List[i] })
                });
                if (recRes && recRes.text) {
                  validBubbles[i].text = recRes.text.trim();
                }
              } catch (_) {}
            }
          }
        }

        // Attach reference page resolution to each bubble for bulletproof scaling on any device
        const pageRefWidth = offCanvas.width;
        const pageRefHeight = offCanvas.height;
        offCanvas.width = 0;
        offCanvas.height = 0;
        bubbles.forEach(b => {
          b.page_width = pageRefWidth;
          b.page_height = pageRefHeight;
        });

        const pageData = {
          page_number: p,
          page_width: pageRefWidth,
          page_height: pageRefHeight,
          bubbles
        };
        allPageResults.push(pageData);
        existingPageMap.set(p, pageData);
        pendingBatch.push(pageData);
        this.prebakedOcrMap.set(`${bookId}_p${p}`, bubbles);

        // Upload in batches of 10 pages to Turso (matching pipelined double-buffered throughput)
        if (pendingBatch.length >= 10 || p === totalPages) {
          // Always commit to persistent local storage BEFORE sending to the cloud
          allPageResults.sort((a, b) => a.page_number - b.page_number);
          try {
            localStorage.setItem(`kiroku_ocr_pages_${bookId}`, JSON.stringify(allPageResults));
            book.ocrPageCount = allPageResults.length;
            this.saveLibrary();
          } catch (_) {}

          try {
            await this.requestCloudApi('/api/user/manga/ocr/batch', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ book_id: bookId, pages: pendingBatch })
            });
            pendingBatch = [];
          } catch (batchErr) {
            cloudSyncFailed = true;
            console.warn('[Prebake] Cloud sync batch failed:', batchErr);
          }
        }
      }

      // Flush remaining batch on cancellation or completion
      if (pendingBatch.length > 0) {
        try {
          await this.requestCloudApi('/api/user/manga/ocr/batch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ book_id: bookId, pages: pendingBatch })
          });
          pendingBatch = [];
        } catch (_) {
          cloudSyncFailed = true;
        }
      }

      // Save local cache with exact page sorting
      allPageResults.sort((a, b) => a.page_number - b.page_number);
      try {
        localStorage.setItem(`kiroku_ocr_pages_${bookId}`, JSON.stringify(allPageResults));
      } catch (_) {}

      book.ocrCached = allPageResults.length >= totalPages;
      book.ocrPageCount = allPageResults.length;
      this.saveLibrary();

      if (!this.cancelBakeRequested) {
        const doneMsg = cloudSyncFailed
          ? 'Pre-bake complete locally (some pages failed cloud sync).'
          : 'Pre-bake complete! All pages synced to cloud.';
        this.updateBakeProgressUI(100, doneMsg, book);
        setTimeout(() => {
          this.hideBakeTopBar();
          this.closeModal();
          this.render();
        }, 1200);
      } else {
        setTimeout(() => {
          this.hideBakeTopBar();
          this.closeModal();
          this.render();
        }, 1500);
      }
    } catch (err) {
      console.error('[Prebake] Error during pre-bake:', err);
      this.updateBakeProgressUI(this.lastBakePct || 0, 'Pre-bake error: ' + err.message, book);
    } finally {
      this.isBakingOcr = false;
      this.activeBakeBookId = null;
      this.cancelBakeRequested = false;
    }
  }

  async flushBookOcr(bookId) {
    const book = this.books.find(b => b.id === bookId);
    if (!book) return;

    const confirmed = await this.showConfirmModal({
      title: 'Flush Cached OCR',
      message: `Flush cached OCR for "${book.title}"? This clears pre-baked bubbles from local storage and the cloud.`,
      confirmText: 'Flush OCR',
      isDanger: true
    });
    if (!confirmed) return;

    try {
      localStorage.removeItem(`kiroku_ocr_pages_${bookId}`);
      for (const k of this.prebakedOcrMap.keys()) {
        if (k.startsWith(`${bookId}_`)) {
          this.prebakedOcrMap.delete(k);
        }
      }
      book.ocrCached = false;
      book.ocrPageCount = 0;
      this.saveLibrary();

      await this.requestCloudApi(`/api/user/manga/ocr/${encodeURIComponent(bookId)}`, {
        method: 'DELETE'
      });

      this.clearBubbleOverlays();
      this.closeModal();
      this.render();
    } catch (err) {
      console.warn('[MangaView] Flush OCR error:', err);
      this.closeModal();
      this.render();
    }
  }

  async fetchCloudBooks() {
    try {
      // Sync cloud library folders, bookmarks & state
      try {
        const stateRes = await this.requestCloudApi('/api/user/manga/library-state', { method: 'GET' });
        if (stateRes && stateRes.ok) {
          if (Array.isArray(stateRes.folders) && stateRes.folders.length > 0) {
            const folderMap = new Map((this.folders || []).map(f => [f.id, f]));
            for (const f of stateRes.folders) {
              if (f && f.id) folderMap.set(f.id, f);
            }
            this.folders = Array.from(folderMap.values());
            this.saveFolders();
          }
          if (stateRes.bookmarks && typeof stateRes.bookmarks === 'object') {
            this._cloudBookmarksByBook = stateRes.bookmarks;
            let anyBmChanged = false;
            for (const b of (this.books || this.library || [])) {
              const cloudBms = stateRes.bookmarks[b.id];
              if (Array.isArray(cloudBms) && cloudBms.length > 0) {
                const existing = Array.isArray(b.bookmarks) ? b.bookmarks : [];
                const seenKeys = new Set(existing.map((bm) => (typeof bm === 'object' ? `${bm.page ?? bm.pageNumber ?? ''}:${bm.label ?? ''}` : String(bm))));
                const merged = [...existing];
                let bookBmChanged = false;
                for (const bm of cloudBms) {
                  const key = typeof bm === 'object' ? `${bm.page ?? bm.pageNumber ?? ''}:${bm.label ?? ''}` : String(bm);
                  if (!seenKeys.has(key)) {
                    seenKeys.add(key);
                    merged.push(bm);
                    bookBmChanged = true;
                    anyBmChanged = true;
                  }
                }
                if (bookBmChanged) b.bookmarks = merged;
              }
            }
            if (anyBmChanged) this.saveLibrary();
          }
        }
      } catch (_) {}

      const res = await this.requestCloudApi('/api/user/manga/list', { method: 'GET' });
      if (res && Array.isArray(res.books)) {
        this.cloudBooks = res.books;
        const bookList = this.books || this.library || [];
        const localMap = new Map(bookList.map(b => [b.id, b]));
        let changed = false;

        for (const cb of res.books) {
          if (!cb || !cb.book_id) continue;
          if (localMap.has(cb.book_id)) {
            const b = localMap.get(cb.book_id);
            if (!b.syncedAt) {
              b.syncedAt = (cb.uploaded_at || cb.last_read_at || 0) * 1000 || Date.now();
              changed = true;
            }
            if (!b.coverUrl && cb.cover_url) {
              b.coverUrl = cb.cover_url;
              changed = true;
            }
            if (cb.has_file !== undefined && b.has_file !== Boolean(cb.has_file)) {
              b.has_file = Boolean(cb.has_file);
              changed = true;
            }
            if ((!b.pageCount || b.pageCount <= 1) && (cb.page_count || cb.total_pages)) {
              b.pageCount = Number(cb.page_count || cb.total_pages);
              b.totalPages = b.pageCount;
              changed = true;
            }
            if (!b.type && (cb.file_type || cb.type)) {
              b.type = cb.file_type || cb.type;
              changed = true;
            }
            if (cb.ocr_page_count !== undefined && (!b.ocrPageCount || b.ocrPageCount === 0)) {
              b.ocrPageCount = Number(cb.ocr_page_count || 0);
              b.ocrCached = b.ocrPageCount > 0;
              changed = true;
            }
            if (cb.bubble_display && (!b.bubbleDisplay || b.bubbleDisplay === 'show')) {
              b.bubbleDisplay = cb.bubble_display;
              changed = true;
            }
            const cloudPage = Number(cb.current_page || 0);
            const cloudLastRead = (cb.last_read_at || 0) * 1000;
            const localLastRead = b.lastRead || 0;
            if (cloudPage > 0 && cloudPage !== b.currentPage) {
              if (cloudLastRead >= localLastRead || !b.lastRead) {
                b.currentPage = cloudPage;
                b.lastRead = cloudLastRead || Date.now();
                changed = true;
              }
            }
          } else {
            // New book from cloud that is not yet in this local browser / PWA!
            const newBook = {
              id: cb.book_id,
              title: cb.title || 'Untitled Manga',
              filename: cb.filename || cb.file_name || `${cb.book_id}.${cb.file_type || cb.type || 'cbz'}`,
              type: cb.file_type || cb.type || ((cb.file_name || cb.filename || '').endsWith('.pdf') ? 'pdf' : 'cbz'),
              size: Number(cb.size || cb.file_size || 0),
              pageCount: Number(cb.page_count || cb.total_pages || 1),
              totalPages: Number(cb.page_count || cb.total_pages || 1),
              currentPage: Number(cb.current_page || 1),
              coverUrl: cb.cover_url || '',
              syncedAt: (cb.uploaded_at || cb.last_read_at || 0) * 1000 || Date.now(),
              ocrCached: Boolean(cb.ocr_cached || (cb.ocr_page_count && cb.ocr_page_count > 0)),
              ocrPageCount: Number(cb.ocr_page_count || 0),
              bubbleDisplay: cb.bubble_display || 'show',
              isCloudOnly: true,
              has_file: cb.has_file !== undefined ? Boolean(cb.has_file) : undefined,
              folderId: 'default',
              bookmarks: Array.isArray(this._cloudBookmarksByBook?.[cb.book_id])
                ? [...this._cloudBookmarksByBook[cb.book_id]]
                : []
            };
            bookList.push(newBook);
            localMap.set(newBook.id, newBook);
            changed = true;
          }
        }

        if (changed) {
          this.books = bookList;
          this.library = bookList;
          this.saveLibrary();
          if (this.activeMode === 'library') {
            this.render();
          }
        }
        return res.books;
      }
    } catch (err) {
      console.debug('[Manga] Fetch cloud books notice:', err?.message || err);
    }
    return [];
  }

  async downloadAndOpenCloudBook(bookId, onProgress = null) {
    try {
      // 1. Resumable chunk download via MangaTransferService
      let downloadSuccess = false;
      try {
        const transferRes = await downloadMangaChunks(bookId, {
          requestFn: (ep, opts) => this.requestCloudApi(ep, opts),
          onProgress: (p) => {
            if (typeof onProgress === 'function') onProgress(p.current, p.total);
          }
        });
        downloadSuccess = Boolean(transferRes && transferRes.verified);
      } catch (chunkErr) {
        console.warn('[MangaTransfer] Chunk transfer error, checking legacy fallback:', chunkErr);
      }

      if (downloadSuccess) {
        const buffer = await getBookFileBuffer(bookId);
        const bookList = this.books || this.library || [];
        this.books = bookList;
        this.library = bookList;
        let existing = bookList.find(b => b.id === bookId);
        if (!existing) {
          const cb = (this.cloudBooks || []).find(b => (b.book_id || b.id) === bookId) || {};
          existing = {
            id: bookId,
            title: cb.title || 'Manga',
            filename: cb.filename || cb.file_name || `${bookId}.${cb.file_type || cb.type || 'pdf'}`,
            type: cb.file_type || cb.type || 'pdf',
            pageCount: Number(cb.page_count || cb.total_pages || 1),
            totalPages: Number(cb.page_count || cb.total_pages || 1),
            currentPage: Number(cb.current_page || 1),
            folderId: 'default',
            bookmarks: [],
            coverUrl: cb.cover_url || ''
          };
          bookList.push(existing);
        }

        existing.isCloudOnly = false;
        existing.has_file = true;
        existing.syncStatus = 'verified';
        this.saveLibrary();
        return { success: true, buffer, book: existing };
      }

      // 2. Fallback to legacy single file_data in user_manga_books
      const res = await this.requestCloudApi(`/api/user/manga/${encodeURIComponent(bookId)}/file`, { method: 'GET' });
      if (res && res.file_data) {
        let buffer;
        if (typeof atob === 'function') {
          const bin = atob(res.file_data);
          const u8 = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
          buffer = u8.buffer;
        } else {
          buffer = Buffer.from(res.file_data, 'base64').buffer;
        }
        if (!this._memoryBookBuffers) this._memoryBookBuffers = new Map();
        this._memoryBookBuffers.set(bookId, buffer);

        try {
          await storeBookFile(bookId, buffer, { title: res.title, filename: res.filename, type: res.file_type });
        } catch (e) {
          console.warn('[Manga] storeBookFile fallback error:', e);
        }
        const bookList = this.books || this.library || [];
        this.books = bookList;
        this.library = bookList;
        let existing = bookList.find(b => b.id === bookId);
        if (!existing) {
          existing = {
            id: bookId,
            title: res.title || 'Manga',
            filename: res.filename || `${bookId}.${res.file_type || 'pdf'}`,
            type: res.file_type || 'pdf',
            pageCount: Number(res.total_pages || 1),
            totalPages: Number(res.total_pages || 1),
            currentPage: 1,
            folderId: 'default',
            bookmarks: [],
            addedAt: Date.now()
          };
          bookList.unshift(existing);
        }
        existing.isCloudOnly = false;
        existing.has_file = true;
        this.saveLibrary();
        return { success: true, buffer, book: existing };
      }
    } catch (err) {
      console.warn('[Manga] Download cloud book error:', err);
    }
    return false;
  }

  /* -------------------------------------------------------------------------
   * Full Background Cloud Sync & Resumable Queue
   * ------------------------------------------------------------------------- */
  async syncAllToCloud() {
    if (this.isSyncing) return;

    this.isSyncing = true;
    this.syncStatus = 'syncing';
    this.updateSyncButtonUI();

    try {
      // 0. Flush any pending offline outbox items (annotations, deletions, progress) first
      await this.flushSyncOutbox().catch(() => {});

      // 1. Fetch cloud books to deduplicate uploads
      const cloudBooksMap = new Map();
      try {
        const cloudList = await this.fetchCloudBooks();
        if (Array.isArray(cloudList)) {
          for (const cb of cloudList) {
            cloudBooksMap.set(cb.book_id, {
              size: Number(cb.size || 0),
              hasFile: Boolean(cb.has_file)
            });
          }
        }
      } catch (err) {
        console.warn('[MangaSync] fetchCloudBooks warning:', err);
      }

      // 2. Build aggregated bookmarks per book
      const bookList = this.books || this.library || [];
      const bookmarksMap = {};
      for (const b of bookList) {
        if (Array.isArray(b.bookmarks) && b.bookmarks.length > 0) {
          bookmarksMap[b.id] = b.bookmarks;
        }
      }

      // 3. Fetch all stored annotations
      let storedAnnotations = [];
      try {
        storedAnnotations = await getAllStoredAnnotations();
      } catch (err) {
        console.warn('[MangaSync] getAllStoredAnnotations warning:', err);
      }

      // 4. Construct pending task queue
      const tasks = [];

      // Task: library state (folders and bookmarks)
      tasks.push({
        type: 'library_state',
        folders: this.folders || [],
        bookmarks: bookmarksMap
      });

      // Tasks: book file uploads & reading progress
      for (const book of bookList) {
        const cloudInfo = cloudBooksMap.get(book.id);
        const localSize = Number(book.size || 0);
        // Queue upload if not on cloud, cloud has no file binary, or size differs significantly
        if (!cloudInfo || !cloudInfo.hasFile || (localSize > 0 && Math.abs(cloudInfo.size - localSize) > 4)) {
          tasks.push({
            type: 'book_file',
            bookId: book.id,
            title: book.title || 'Untitled Manga',
            filename: book.filename || `${book.id}.pdf`,
            fileType: book.type || 'pdf',
            size: localSize,
            totalPages: book.totalPages || 1,
            coverUrl: book.coverUrl || ''
          });
        }

        // Reading progress task (include lastReadAt for LWW conflict safety; skip unstarted cloud-only books)
        if (!book.isCloudOnly || book.lastRead) {
          tasks.push({
            type: 'progress',
            bookId: book.id,
            chapterNumber: 1,
            pageNumber: book.currentPage || 1,
            completed: (book.currentPage && book.totalPages && book.currentPage >= book.totalPages) ? 1 : 0,
            lastReadAt: book.lastRead ? Math.floor(book.lastRead / 1000) : 0
          });
        }
      }

      // Tasks: annotations (include updated_at for conflict-safe cloud upsert)
      for (const annot of storedAnnotations) {
        if (annot.strokes && annot.strokes.length > 0) {
          tasks.push({
            type: 'annotation',
            bookId: annot.bookId,
            pageNumber: annot.pageNum,
            dataJson: JSON.stringify(annot.strokes),
            updatedAt: annot.updatedAt ? Math.floor(annot.updatedAt / 1000) : Math.floor(Date.now() / 1000)
          });
        }
      }

      const queueState = {
        id: `sync_${Date.now()}`,
        startedAt: Date.now(),
        total: tasks.length,
        completed: 0,
        tasks
      };

      localStorage.setItem(STORAGE_KEY_SYNC_QUEUE, JSON.stringify(queueState));
      this.syncProgress = { completed: 0, total: tasks.length };
      this.updateSyncButtonUI();

      this.isSyncing = false;
      await this.processSyncQueue();
    } catch (err) {
      console.warn('[MangaSync] Sync initialization error:', err);
      this.isSyncing = false;
      this.syncStatus = 'error';
      this.updateSyncButtonUI();
    }
  }

  cancelSync() {
    localStorage.removeItem(STORAGE_KEY_SYNC_QUEUE);
    this.isSyncing = false;
    this.syncStatus = 'idle';
    this.updateSyncButtonUI();
  }

  async processSyncQueue() {
    if (this.isSyncing) return;
    let rawQueue = localStorage.getItem(STORAGE_KEY_SYNC_QUEUE);
    if (!rawQueue) {
      this.isSyncing = false;
      this.syncStatus = 'idle';
      this.updateSyncButtonUI();
      return;
    }

    let queue;
    try {
      queue = JSON.parse(rawQueue);
    } catch (_) {
      localStorage.removeItem(STORAGE_KEY_SYNC_QUEUE);
      this.isSyncing = false;
      return;
    }

    // Auto-clear stale queue only if inactive for >15 minutes (large multi-volume syncs can exceed 90s)
    const lastTouch = queue?.updatedAt || queue?.startedAt;
    if (queue && lastTouch && Date.now() - lastTouch > 15 * 60 * 1000) {
      console.warn('[MangaSync] Clearing stale sync queue');
      localStorage.removeItem(STORAGE_KEY_SYNC_QUEUE);
      this.isSyncing = false;
      this.syncStatus = 'idle';
      this.updateSyncButtonUI();
      return;
    }

    if (!queue || !Array.isArray(queue.tasks) || queue.tasks.length === 0) {
      localStorage.removeItem(STORAGE_KEY_SYNC_QUEUE);
      localStorage.setItem(STORAGE_KEY_LAST_SYNC, String(Date.now()));
      this.isSyncing = false;
      this.syncStatus = 'synced';
      this.updateSyncButtonUI();
      setTimeout(() => {
        if (this.syncStatus === 'synced') {
          this.syncStatus = 'idle';
          this.updateSyncButtonUI();
        }
      }, 3000);
      return;
    }

    this.isSyncing = true;
    this.syncProgress = { completed: queue.completed || 0, total: queue.total || queue.tasks.length };
    this.updateSyncButtonUI();

    let hasFailures = false;
    while (queue.tasks.length > 0) {
      const task = queue.tasks[0];
      try {
        if (task.type === 'library_state') {
          await this.requestCloudApi('/api/user/manga/library-state', {
            method: 'POST',
            body: {
              folders: task.folders,
              bookmarks: task.bookmarks
            }
          });
        } else if (task.type === 'book_file') {
          const buffer = await getBookFileBuffer(task.bookId);
          const size = buffer ? buffer.byteLength : (task.size || 0);
          await this.requestCloudApi('/api/user/manga/upload', {
            method: 'POST',
            body: {
              book_id: task.bookId,
              title: task.title,
              filename: task.filename,
              file_type: task.fileType,
              size: size,
              total_pages: task.totalPages || 1,
              cover_url: task.coverUrl || '',
              file_data: ''
            }
          });

          if (buffer) {
            await uploadMangaChunks(task.bookId, buffer, {
              requestFn: (ep, opts) => this.requestCloudApi(ep, opts)
            });
            const localB = (this.books || this.library || []).find(b => b.id === task.bookId);
            if (localB) {
              localB.has_file = true;
              localB.syncStatus = 'verified';
              localB.syncedAt = Date.now();
              this.saveLibrary();
            }
          }
        } else if (task.type === 'progress') {
          const progBody = {
            chapter_number: task.chapterNumber || 1,
            page_number: task.pageNumber || 1,
            completed: task.completed || 0
          };
          if (task.lastReadAt && task.lastReadAt > 0) {
            progBody.last_read_at = task.lastReadAt;
          }
          await this.requestCloudApi(`/api/user/manga/${encodeURIComponent(task.bookId)}/progress`, {
            method: 'POST',
            body: progBody
          });
        } else if (task.type === 'annotation') {
          let strokes = [];
          try {
            const parsed = typeof task.dataJson === 'string' ? JSON.parse(task.dataJson) : task.dataJson;
            if (Array.isArray(parsed)) strokes = parsed;
          } catch (_) {}
          await this.requestCloudApi(`/api/user/manga/${encodeURIComponent(task.bookId)}/annotations`, {
            method: 'POST',
            body: {
              page_number: task.pageNumber,
              strokes,
              updated_at: task.updatedAt || Math.floor(Date.now() / 1000)
            }
          });
        }
      } catch (taskErr) {
        console.warn(`[MangaSync] Task ${task.type} failed:`, taskErr);
        task.retries = (task.retries || 0) + 1;
        if (task.retries < 3) {
          hasFailures = true;
          queue.updatedAt = Date.now();
          localStorage.setItem(STORAGE_KEY_SYNC_QUEUE, JSON.stringify(queue));
          break;
        } else {
          hasFailures = true;
          let failed = [];
          try {
            failed = JSON.parse(localStorage.getItem('kiroku.manga.failed_sync_tasks') || '[]');
          } catch (_) {}
          failed.push({ ...task, failedAt: Date.now(), error: String(taskErr?.message || taskErr) });
          localStorage.setItem('kiroku.manga.failed_sync_tasks', JSON.stringify(failed));
        }
      }

      // Dequeue task and persist immediately for crash resilience
      queue.tasks.shift();
      if (!hasFailures) {
        queue.completed = (queue.completed || 0) + 1;
      }
      queue.updatedAt = Date.now();
      this.syncProgress = { completed: queue.completed, total: queue.total };
      localStorage.setItem(STORAGE_KEY_SYNC_QUEUE, JSON.stringify(queue));
      this.updateSyncButtonUI();

      // Non-blocking micro-delay yielding the main thread
      await new Promise(resolve => setTimeout(resolve, 40));
    }

    if (queue.tasks.length === 0) {
      localStorage.removeItem(STORAGE_KEY_SYNC_QUEUE);
      if (!hasFailures) {
        localStorage.setItem(STORAGE_KEY_LAST_SYNC, String(Date.now()));
        this.isSyncing = false;
        this.syncStatus = 'synced';
        this.updateSyncButtonUI();
        setTimeout(() => {
          if (this.syncStatus === 'synced') {
            this.syncStatus = 'idle';
            this.updateSyncButtonUI();
          }
        }, 3000);
      } else {
        this.isSyncing = false;
        this.syncStatus = 'error';
        this.updateSyncButtonUI();
      }
    } else {
      this.isSyncing = false;
      this.syncStatus = 'error';
      this.updateSyncButtonUI();
    }
  }

  resumePendingSync() {
    const rawQueue = localStorage.getItem(STORAGE_KEY_SYNC_QUEUE);
    if (!rawQueue) return;
    try {
      const queue = JSON.parse(rawQueue);
      if (queue && Array.isArray(queue.tasks) && queue.tasks.length > 0) {
        // Automatically resume in background without UI interruption
        this.processSyncQueue();
      }
    } catch (_) {}
  }

  updateSyncButtonUI() {
    const btn = this.container?.querySelector('#btn-manga-sync-all');
    const label = this.container?.querySelector('#label-manga-sync');
    const icon = btn?.querySelector('.manga-sync-icon');
    if (!btn || !label) return;

    if (this.isSyncing) {
      btn.classList.add('is-syncing');
      icon?.classList.add('is-spinning');
      label.textContent = `Syncing (${this.syncProgress.completed}/${this.syncProgress.total})`;
      btn.title = `Syncing manga to cloud in background (${this.syncProgress.completed}/${this.syncProgress.total})`;
    } else if (this.syncStatus === 'synced') {
      btn.classList.remove('is-syncing');
      icon?.classList.remove('is-spinning');
      label.textContent = 'Synced';
      btn.title = 'All manga, folders, bookmarks and annotations synced to cloud';
    } else if (this.syncStatus === 'error') {
      btn.classList.remove('is-syncing');
      icon?.classList.remove('is-spinning');
      label.textContent = 'Sync Retry';
      btn.title = 'Sync interrupted. Click to retry';
    } else {
      btn.classList.remove('is-syncing');
      icon?.classList.remove('is-spinning');
      label.textContent = 'Sync Cloud';
      btn.title = 'Sync all manga, folders, bookmarks & annotations to cloud';
    }
  }
}
