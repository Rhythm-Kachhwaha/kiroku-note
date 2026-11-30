import {
  deleteNotebookLocal,
  deleteNotebookPageLocal,
  enqueueNotesOutbox,
  getNotebookPage,
  getNotebookPdf,
  listNotebookPages,
  listNotebooks,
  peekNotesOutbox,
  removeNotesOutbox,
  saveNotebook,
  saveNotebookPage,
  storeNotebookPdf
} from '../ui/services/notes_storage.js';
import { downloadMangaChunks, uploadMangaChunks } from '../ui/services/manga_transfer.js';
import { getBookFileBuffer } from '../ui/services/manga_storage.js';
import type { NotePage, Notebook } from './types';

function notePdfCloudId(notebookId: string): string {
  return `note_${notebookId}`;
}

export async function flushNotesOutbox(apiClient: any) {
  if (!apiClient || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
  const items = await peekNotesOutbox(40);
  for (const item of items) {
    try {
      if (item.type === 'notebook_upsert') {
        await apiClient.request('/api/user/notes/notebooks', { method: 'POST', body: item.payload });
      } else if (item.type === 'notebook_delete') {
        await apiClient.request(`/api/user/notes/notebooks/${encodeURIComponent(item.notebookId)}`, { method: 'DELETE' });
      } else if (item.type === 'page_upsert') {
        await apiClient.request(`/api/user/notes/${encodeURIComponent(item.notebookId)}/pages`, { method: 'POST', body: item.payload });
      }
      await removeNotesOutbox(item.id);
    } catch (_) {
      break;
    }
  }
}

export async function syncNotebooksWithCloud(apiClient: any): Promise<Notebook[]> {
  await flushNotesOutbox(apiClient);
  const local = (await listNotebooks()) as Notebook[];
  if (!apiClient) return local;

  try {
    const res = await apiClient.request('/api/user/notes/notebooks');
    const cloudList: Notebook[] = Array.isArray(res?.notebooks) ? res.notebooks : [];
    const byId = new Map<string, Notebook>();

    for (const n of local) byId.set(n.id, n);
    for (const cn of cloudList) {
      const existing = byId.get(cn.id);
      if (!existing || (cn.updatedAt || 0) > (existing.updatedAt || 0)) {
        await saveNotebook(cn);
        byId.set(cn.id, cn);
      }
    }
    return Array.from(byId.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  } catch (_) {
    return local;
  }
}

export async function persistNotebook(apiClient: any, notebook: Notebook, pdfBuffer?: ArrayBuffer | null) {
  const saved = (await saveNotebook(notebook)) as Notebook;
  if (pdfBuffer) {
    await storeNotebookPdf(notebook.id, pdfBuffer);
    setTimeout(() => {
      uploadMangaChunks(notePdfCloudId(notebook.id), pdfBuffer).catch(() => {});
    }, 1500);
  }
  await enqueueNotesOutbox({
    id: `nb_${notebook.id}`,
    type: 'notebook_upsert',
    notebookId: notebook.id,
    payload: saved
  });
  flushNotesOutbox(apiClient).catch(() => {});
  return saved;
}

export async function removeNotebook(apiClient: any, notebookId: string) {
  await deleteNotebookLocal(notebookId);
  await enqueueNotesOutbox({
    id: `nb_del_${notebookId}`,
    type: 'notebook_delete',
    notebookId
  });
  flushNotesOutbox(apiClient).catch(() => {});
}

export async function removeNotebookPageLocal(notebookId: string, pageNum: number) {
  return deleteNotebookPageLocal(notebookId, pageNum);
}

export async function persistPage(apiClient: any, page: NotePage) {
  const saved = (await saveNotebookPage(page.notebookId, page.pageNum, page)) as NotePage;
  await enqueueNotesOutbox({
    id: `pg_${page.notebookId}_p${page.pageNum}`,
    type: 'page_upsert',
    notebookId: page.notebookId,
    payload: {
      pageNum: saved.pageNum,
      template: saved.template,
      strokes: saved.strokes,
      textBoxes: saved.textBoxes,
      updatedAt: saved.updatedAt
    }
  });
  flushNotesOutbox(apiClient).catch(() => {});
  return saved;
}

export async function loadNotebookPagesWithCloud(apiClient: any, notebookId: string): Promise<NotePage[]> {
  const localPages = (await listNotebookPages(notebookId)) as NotePage[];
  if (!apiClient) return localPages;

  try {
    const res = await apiClient.request(`/api/user/notes/${encodeURIComponent(notebookId)}/pages`);
    const cloudPages: NotePage[] = Array.isArray(res?.pages) ? res.pages : [];
    const byPage = new Map<number, NotePage>();
    for (const p of localPages) byPage.set(p.pageNum, p);
    for (const cp of cloudPages) {
      const existing = byPage.get(cp.pageNum);
      if (!existing || (cp.updatedAt || 0) > (existing.updatedAt || 0)) {
        const merged = { ...cp, notebookId };
        await saveNotebookPage(notebookId, cp.pageNum, merged);
        byPage.set(cp.pageNum, merged);
      }
    }
    return Array.from(byPage.values()).sort((a, b) => a.pageNum - b.pageNum);
  } catch (_) {
    return localPages;
  }
}

export async function ensureNotebookPdfBuffer(notebook: Notebook): Promise<ArrayBuffer | null> {
  if (!notebook.hasPdf) return null;
  const local = (await getNotebookPdf(notebook.id)) as ArrayBuffer | null;
  if (local && local.byteLength > 0) return local;

  try {
    const cloudId = notePdfCloudId(notebook.id);
    const res = await downloadMangaChunks(cloudId, {});
    if (res?.verified) {
      const buf = (await getBookFileBuffer(cloudId)) as ArrayBuffer | null;
      if (buf && buf.byteLength > 0) {
        await storeNotebookPdf(notebook.id, buf);
        return buf;
      }
    }
  } catch (_) {}
  return null;
}

export async function loadSinglePage(notebookId: string, pageNum: number): Promise<NotePage | null> {
  return (await getNotebookPage(notebookId, pageNum)) as NotePage | null;
}
