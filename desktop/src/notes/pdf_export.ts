import { PDFDocument } from 'pdf-lib';
import {
  PAGE_HEIGHT,
  PAGE_WIDTH,
  renderPaperTemplate,
  renderStickyNotesToCanvas,
  renderStrokesToCanvas,
  renderTextBoxesToCanvas
} from './ink';
import type { NotePage, Notebook } from './types';

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(',')[1] || '';
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export async function exportNotebookToPdfBytes(
  notebook: Notebook,
  pages: NotePage[],
  originalPdfBuffer: ArrayBuffer | null,
  pageDimensions?: Map<number, { width: number; height: number }>
): Promise<Uint8Array> {
  const pageMap = new Map<number, NotePage>();
  for (const p of pages) {
    pageMap.set(p.pageNum, p);
  }

  let pdfDoc: PDFDocument;
  if (notebook.hasPdf && originalPdfBuffer) {
    pdfDoc = await PDFDocument.load(originalPdfBuffer);
  } else {
    pdfDoc = await PDFDocument.create();
    const total = Math.max(1, notebook.pageCount || pages.length || 1);
    for (let i = 1; i <= total; i++) {
      pdfDoc.addPage([PAGE_WIDTH * 0.5, PAGE_HEIGHT * 0.5]);
    }
  }

  const pdfPages = pdfDoc.getPages();
  for (let i = 0; i < pdfPages.length; i++) {
    const pageNum = i + 1;
    const notePage = pageMap.get(pageNum);
    const hasStrokes = Boolean(notePage?.strokes?.length);
    const hasText = Boolean(notePage?.textBoxes?.length);
    const hasSticky = Boolean(notePage?.stickyNotes?.length);
    const isTemplate = !notebook.hasPdf;

    if (!isTemplate && !hasStrokes && !hasText && !hasSticky) continue;

    const pdfPage = pdfPages[i];
    const { width: pdfW, height: pdfH } = pdfPage.getSize();
    const dims = pageDimensions?.get(pageNum) || {
      width: notebook.hasPdf ? Math.round(pdfW * 1.5) : PAGE_WIDTH,
      height: notebook.hasPdf ? Math.round(pdfH * 1.5) : PAGE_HEIGHT
    };

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(dims.width));
    canvas.height = Math.max(1, Math.round(dims.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;

    if (isTemplate) {
      renderPaperTemplate(ctx, notePage?.template || notebook.template, canvas.width, canvas.height, true);
    }
    if (notePage?.strokes?.length) {
      const inkCanvas = document.createElement('canvas');
      inkCanvas.width = canvas.width;
      inkCanvas.height = canvas.height;
      const inkCtx = inkCanvas.getContext('2d');
      if (inkCtx) {
        renderStrokesToCanvas(inkCtx, notePage.strokes, new Set(), isTemplate);
        ctx.drawImage(inkCanvas, 0, 0);
      }
      inkCanvas.width = 0;
      inkCanvas.height = 0;
    }
    if (notePage?.textBoxes?.length) {
      renderTextBoxesToCanvas(ctx, notePage.textBoxes, isTemplate);
    }
    if (notePage?.stickyNotes?.length) {
      renderStickyNotesToCanvas(ctx, notePage.stickyNotes);
    }

    const pngBytes = dataUrlToUint8Array(canvas.toDataURL('image/png'));
    canvas.width = 0;
    canvas.height = 0;

    const pngImage = await pdfDoc.embedPng(pngBytes);
    pdfPage.drawImage(pngImage, {
      x: 0,
      y: 0,
      width: pdfW,
      height: pdfH
    });
  }

  return pdfDoc.save();
}

export function isIosLikeDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iPad|iPhone|iPod/i.test(ua)) return true;
  return /Macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1;
}

export async function shareOrDownloadPdf(
  bytes: Uint8Array,
  filename: string
): Promise<'shared' | 'downloaded' | 'needs_gesture'> {
  const safeName = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: 'application/pdf' });

  if (isIosLikeDevice() && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      const file = new File([blob], safeName, { type: 'application/pdf' });
      const canShareFiles =
        typeof navigator.canShare !== 'function' || navigator.canShare({ files: [file] });
      if (canShareFiles) {
        await navigator.share({ files: [file], title: safeName });
        return 'shared';
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return 'shared';
      if (err?.name === 'NotAllowedError') return 'needs_gesture';
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    try {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (_) {}
  }, 1500);
  return 'downloaded';
}

export function triggerPdfDownload(bytes: Uint8Array, filename: string) {
  void shareOrDownloadPdf(bytes, filename);
}
