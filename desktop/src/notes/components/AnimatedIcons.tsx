import type { ToolType } from '../types';

export function AnimatedToolIcon({ id }: { id: ToolType }) {
  switch (id) {
    case 'pen':
      return (
        <svg class="anim-icon anim-pen" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path class="anim-pen-body" d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
          <path class="anim-pen-line" d="M4 21h14" stroke-dasharray="14" stroke-dashoffset="14" />
        </svg>
      );
    case 'highlighter':
      return (
        <svg class="anim-icon anim-highlighter" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path class="anim-hl-bar" d="M4 20h15" stroke-width="3" stroke-dasharray="16" stroke-dashoffset="16" />
          <path class="anim-hl-body" d="m9 11-6 6v3h9l3-3" />
          <path class="anim-hl-body" d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
        </svg>
      );
    case 'eraser':
      return (
        <svg class="anim-icon anim-eraser" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <g class="anim-eraser-body">
            <path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" />
            <path d="M5 11.5 12.5 19" />
          </g>
          <path class="anim-eraser-trail" d="M15 21h7" />
        </svg>
      );
    case 'text':
      return (
        <svg class="anim-icon anim-text" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline class="anim-text-top" points="4 7 4 4 20 4 20 7" />
          <line x1="12" y1="4" x2="12" y2="20" />
          <line x1="9" y1="20" x2="15" y2="20" />
          <line class="anim-text-cursor" x1="18" y1="10" x2="18" y2="18" />
        </svg>
      );
    case 'sticky':
      return (
        <svg class="anim-icon anim-sticky" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10l6-6V5a2 2 0 0 0-2-2Z" />
          <path class="anim-sticky-fold" d="M15 21v-6h6" />
        </svg>
      );
    case 'line':
      return (
        <svg class="anim-icon anim-shape" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">
          <line class="anim-shape-draw" x1="5" y1="19" x2="19" y2="5" stroke-dasharray="22" />
        </svg>
      );
    case 'rect':
      return (
        <svg class="anim-icon anim-shape" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect class="anim-shape-draw" x="4" y="5" width="16" height="14" rx="2" stroke-dasharray="64" />
        </svg>
      );
    case 'circle':
      return (
        <svg class="anim-icon anim-shape" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <circle class="anim-shape-draw" cx="12" cy="12" r="8" stroke-dasharray="52" />
        </svg>
      );
    case 'arrow':
      return (
        <svg class="anim-icon anim-arrow" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <line class="anim-arrow-shaft" x1="5" y1="19" x2="19" y2="5" />
          <polyline class="anim-arrow-head" points="9 5 19 5 19 15" />
        </svg>
      );
    case 'lasso':
      return (
        <svg class="anim-icon anim-lasso" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
          <ellipse class="anim-lasso-loop" cx="12" cy="11" rx="8" ry="6" stroke-dasharray="4 3" />
          <path d="M9 17c-1 2-3 2-3 4" />
        </svg>
      );
    case 'ocr':
      return <OcrScanIcon size={16} />;
    case 'pan':
      return (
        <svg class="anim-icon anim-pan" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <g class="anim-pan-hand">
            <path d="M18 11V6a2 2 0 0 0-2-2 2 2 0 0 0-2 2v0" />
            <path d="M14 10V4a2 2 0 0 0-2-2 2 2 0 0 0-2 2v2" />
            <path d="M10 10.5V6a2 2 0 0 0-2-2 2 2 0 0 0-2 2v8" />
            <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
          </g>
        </svg>
      );
  }
}

export function OcrScanIcon({ size = 14 }: { size?: number }) {
  return (
    <svg class="anim-icon anim-ocr" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path class="anim-ocr-tl" d="M3 7V5a2 2 0 0 1 2-2h2" />
      <path class="anim-ocr-tr" d="M17 3h2a2 2 0 0 1 2 2v2" />
      <path class="anim-ocr-br" d="M21 17v2a2 2 0 0 1-2 2h-2" />
      <path class="anim-ocr-bl" d="M7 21H5a2 2 0 0 1-2-2v-2" />
      <line class="anim-ocr-beam" x1="6" y1="12" x2="18" y2="12" />
    </svg>
  );
}

export function VocabSearchIcon({ size = 14 }: { size?: number }) {
  return (
    <svg class="anim-icon anim-search" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <g class="anim-search-glass">
        <circle cx="11" cy="11" r="7" />
        <path d="m21 21-4.35-4.35" />
      </g>
    </svg>
  );
}

export function DownloadExportIcon({ size = 14 }: { size?: number }) {
  return (
    <svg class="anim-icon anim-download" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path class="anim-dl-tray" d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <g class="anim-dl-arrow">
        <polyline points="7 10 12 15 17 10" />
        <line x1="12" y1="15" x2="12" y2="3" />
      </g>
    </svg>
  );
}

export function TrashLidIcon({ size = 14 }: { size?: number }) {
  return (
    <svg class="anim-icon anim-trash" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <g class="anim-trash-lid">
        <path d="M3 6h18" />
        <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
      </g>
      <path class="anim-trash-bin" d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
      <line class="anim-trash-bar" x1="10" y1="11" x2="10" y2="17" />
      <line class="anim-trash-bar" x1="14" y1="11" x2="14" y2="17" />
    </svg>
  );
}

export function UndoIcon({ size = 15 }: { size?: number }) {
  return (
    <svg class="anim-icon anim-undo" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M3 7v6h6" />
      <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" />
    </svg>
  );
}

export function RedoIcon({ size = 15 }: { size?: number }) {
  return (
    <svg class="anim-icon anim-redo" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M21 7v6h-6" />
      <path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3L21 13" />
    </svg>
  );
}

export function SyncIcon({ size = 14 }: { size?: number }) {
  return (
    <svg class="anim-icon anim-sync" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
      <path d="M16 16h5v5" />
    </svg>
  );
}

export function ImportPdfIcon({ size = 14 }: { size?: number }) {
  return (
    <svg class="anim-icon anim-import-pdf" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <g class="anim-pdf-plus">
        <line x1="12" y1="18" x2="12" y2="12" />
        <line x1="9" y1="15" x2="15" y2="15" />
      </g>
    </svg>
  );
}

export function PlusRotateIcon({ size = 14 }: { size?: number }) {
  return (
    <svg class="anim-icon anim-plus" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

export function BackChevronIcon({ size = 14 }: { size?: number }) {
  return (
    <svg class="anim-icon anim-back" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <polyline class="anim-back-head" points="15 18 9 12 15 6" />
    </svg>
  );
}

export function ScratchpadIcon({ size = 14 }: { size?: number }) {
  return (
    <svg class="anim-icon anim-scratchpad" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path class="anim-scratch-wave" d="M7 15c1.5-3 3-3 4.5 0s3 3 5.5-2" />
    </svg>
  );
}

export function ViewLayoutIcon({ size = 14 }: { size?: number }) {
  return (
    <svg class="anim-icon anim-viewlayout" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="8" height="16" rx="1.5" />
      <rect x="13" y="4" width="8" height="16" rx="1.5" />
    </svg>
  );
}

export function ReadOnlyEyeIcon({ size = 14, locked = false }: { size?: number; locked?: boolean }) {
  return (
    <svg class="anim-icon anim-eye" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
      <circle class="anim-eye-pupil" cx="12" cy="12" r={locked ? 3.5 : 2.5} />
    </svg>
  );
}
