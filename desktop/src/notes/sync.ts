import {
  deleteFolderLocal,
  deleteNotebookLocal,
  deleteNotebookPageLocal,
  enqueueNotesOutbox,
  getNotebookPage,
  getNotebookPdf,
  listFolders,
  listNotebookPages,
  listNotebooks,
  peekNotesOutbox,
  removeNotesOutbox,
  saveFolder,
  saveNotebook,
  saveNotebookPage,
  storeNotebookPdf
} from '../ui/services/notes_storage.js';
import { downloadMangaChunks, uploadMangaChunks } from '../ui/services/manga_transfer.js';
import { deleteBookFile, getBookFileBuffer, storeBookFile } from '../ui/services/manga_storage.js';
import type { NoteFolder, NotePage, Notebook } from './types';

const NOTES_PDF_CHUNK_SIZE = 768 * 1024;

const DEFAULT_WORKER_URL = 'https://kiroku-note.rhythmkach.workers.dev';
const SYNCED_FOLDER_IDS_KEY = 'kiroku.notes.synced_folder_ids_v1';
const SYNCED_NOTEBOOK_IDS_KEY = 'kiroku.notes.synced_notebook_ids_v1';

function readSyncedIdSet(storageKey: string): Set<string> {
  try {
    if (typeof localStorage === 'undefined') return new Set();
    const raw = localStorage.getItem(storageKey);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.map(String)) : new Set();
  } catch (_) {
    return new Set();
  }
}

function writeSyncedIdSet(storageKey: string, ids: Set<string>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(storageKey, JSON.stringify(Array.from(ids)));
  } catch (_) {}
}

function notePdfCloudId(notebookId: string): string {
  return `note_${notebookId}`;
}

export async function requestNotesCloudApi(apiClient: any, endpoint: string, options: any = {}): Promise<any> {
  const isDesktop = typeof window !== 'undefined' && Boolean((window as any).desktopAPI?.isDesktop);
  if (!isDesktop && apiClient && typeof apiClient.request === 'function') {
    return apiClient.request(endpoint, options);
  }

  const method = String(options.method || 'GET').toUpperCase();

  if (isDesktop && typeof (window as any).desktopAPI?.cloudApi?.request === 'function') {
    const ipcRes = await (window as any).desktopAPI.cloudApi.request({
      path: endpoint,
      method,
      body: options.body,
      headers: options.headers,
      timeoutMs: options.timeoutMs || options.timeout || 25000
    });
    if (!ipcRes?.ok) {
      const err: any = new Error(ipcRes?.error || `HTTP ${ipcRes?.status || 500}`);
      err.status = ipcRes?.status || 500;
      err.data = ipcRes?.data || null;
      throw err;
    }
    return ipcRes.data;
  }

  const workerHost =
    typeof window !== 'undefined' &&
    window.location?.protocol?.startsWith('http') &&
    window.location.origin &&
    !window.location.hostname?.includes('localhost') &&
    !window.location.hostname?.includes('127.0.0.1')
      ? window.location.origin
      : DEFAULT_WORKER_URL;

  let token = '';
  if (typeof window !== 'undefined' && (window as any).desktopAPI?.auth?.getSession) {
    try {
      const s = await (window as any).desktopAPI.auth.getSession();
      token = s?.token || s?.access_token || '';
    } catch (_) {}
  }
  if (!token && typeof localStorage !== 'undefined') {
    try {
      token = (localStorage.getItem('kiroku_auth_token') || localStorage.getItem('token') || '').replace(/^"|"$/g, '').trim();
      if (!token) {
        const rawSession = localStorage.getItem('kiroku_auth_session');
        if (rawSession) {
          const parsed = JSON.parse(rawSession);
          token = parsed?.token || parsed?.access_token || '';
        }
      }
      if (!token) {
        const rawUser = localStorage.getItem('kiroku:auth-user') || localStorage.getItem('kiroku_auth_user');
        if (rawUser) {
          const u = JSON.parse(rawUser);
          token = u?.token || u?.access_token || '';
        }
      }
    } catch (_) {}
  }

  if (!token) {
    const err: any = new Error('Cloud session not signed in');
    err.status = 401;
    throw err;
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    ...(options.headers || {})
  };

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs || options.timeout || 25000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let resp: Response;
  try {
    resp = await fetch(`${workerHost}${endpoint}`, {
      method,
      headers,
      body: options.body !== undefined && options.body !== null
        ? (typeof options.body === 'string' ? options.body : JSON.stringify(options.body))
        : undefined,
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }

  const text = await resp.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (_) {
    data = text;
  }
  if (!resp.ok) {
    const err: any = new Error(data?.error || data?.message || `HTTP ${resp.status}`);
    err.status = resp.status;
    err.data = data;
    throw err;
  }
  return data;
}

let inFlightFlush: Promise<{ ok: boolean; lastError: any }> | null = null;
let flushRequestedAgain = false;

export async function flushNotesOutbox(apiClient: any): Promise<{ ok: boolean; lastError: any }> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, lastError: new Error('Offline') };
  }
  if (inFlightFlush) {
    flushRequestedAgain = true;
    return inFlightFlush;
  }

  inFlightFlush = (async () => {
    let lastError: any = null;
    try {
      const reqFn = (ep: string, opts?: any) => requestNotesCloudApi(apiClient, ep, opts);
      for (let pass = 0; pass < 25; pass++) {
        flushRequestedAgain = false;
        const items = await peekNotesOutbox(60);
        if (items.length === 0) break;

        let progressed = 0;
        for (const item of items) {
          const snapshotTs = Number(item.createdAt || item.payload?.updatedAt || 0);
          try {
            if (item.type === 'notebook_upsert') {
              await reqFn('/api/user/notes/notebooks', { method: 'POST', body: item.payload });
            } else if (item.type === 'notebook_delete') {
              await reqFn(`/api/user/notes/notebooks/${encodeURIComponent(item.notebookId)}`, { method: 'DELETE' });
            } else if (item.type === 'page_upsert') {
              await reqFn(`/api/user/notes/${encodeURIComponent(item.notebookId)}/pages`, { method: 'POST', body: item.payload });
            } else if (item.type === 'page_delete') {
              await reqFn(
                `/api/user/notes/${encodeURIComponent(item.notebookId)}/pages/${encodeURIComponent(String(item.pageNum || 1))}`,
                { method: 'DELETE' }
              );
            } else if (item.type === 'folder_upsert') {
              await reqFn('/api/user/notes/folders', { method: 'POST', body: item.payload });
            } else if (item.type === 'folder_delete') {
              await reqFn(`/api/user/notes/folders/${encodeURIComponent(item.folderId)}`, { method: 'DELETE' });
            } else if (item.type === 'pdf_upload') {
              const cloudId = notePdfCloudId(item.notebookId);
              let buf = (await getNotebookPdf(item.notebookId)) as ArrayBuffer | null;
              if (!buf || buf.byteLength === 0) {
                buf = (await getBookFileBuffer(cloudId)) as ArrayBuffer | null;
                if (buf && buf.byteLength > 0) {
                  await storeNotebookPdf(item.notebookId, buf).catch(() => {});
                }
              }
              if (!buf || buf.byteLength === 0) {
                const notebooks = (await listNotebooks()) as Notebook[];
                const nb = notebooks.find((n) => n.id === item.notebookId);
                if (nb && nb.hasPdf) {
                  throw new Error(`Local PDF data missing for "${nb.title}"`);
                }
              } else {
                const upRes = await uploadMangaChunks(cloudId, buf, {
                  requestFn: reqFn,
                  chunkSize: NOTES_PDF_CHUNK_SIZE
                } as any);
                if (!upRes?.verified) {
                  throw new Error('PDF chunk upload not verified');
                }
              }
            }
            // Only remove if no newer write overwrote this deterministic ID while in-flight
            const currentOutbox = await peekNotesOutbox(200);
            const currentEntry = currentOutbox.find((x: any) => x.id === item.id);
            const currentTs = Number(currentEntry?.createdAt || currentEntry?.payload?.updatedAt || 0);
            if (!currentEntry || currentTs <= snapshotTs) {
              await removeNotesOutbox(item.id);
            } else {
              flushRequestedAgain = true;
            }
            progressed++;
          } catch (err: any) {
            lastError = err;
            // If the resource is already gone (404) on a delete, drop the outbox item
            if (err?.status === 404 && String(item.type || '').endsWith('_delete')) {
              await removeNotesOutbox(item.id).catch(() => {});
              progressed++;
            }
            continue;
          }
        }
        if (progressed === 0 && !flushRequestedAgain) break;
      }
      return { ok: lastError === null, lastError };
    } finally {
      inFlightFlush = null;
    }
  })();

  return inFlightFlush;
}

export async function listFoldersLocal(): Promise<NoteFolder[]> {
  return (await listFolders()) as NoteFolder[];
}

export async function saveFolderLocal(folder: NoteFolder, apiClient?: any): Promise<NoteFolder> {
  const saved = (await saveFolder(folder)) as NoteFolder;
  await enqueueNotesOutbox({
    id: `fld_${saved.id}`,
    type: 'folder_upsert',
    folderId: saved.id,
    payload: saved,
    createdAt: Date.now()
  });
  flushNotesOutbox(apiClient).catch(() => {});
  return saved;
}

export async function removeFolderLocal(folderId: string, apiClient?: any): Promise<boolean> {
  const ok = Boolean(await deleteFolderLocal(folderId));
  await enqueueNotesOutbox({
    id: `fld_del_${folderId}`,
    type: 'folder_delete',
    folderId
  });
  flushNotesOutbox(apiClient).catch(() => {});
  return ok;
}

export async function syncFoldersWithCloud(
  apiClient: any,
  options: { throwOnError?: boolean } = {}
): Promise<NoteFolder[]> {
  const flushRes = await flushNotesOutbox(apiClient);
  if (options.throwOnError && !flushRes.ok && flushRes.lastError) {
    throw flushRes.lastError;
  }
  const local = (await listFolders()) as NoteFolder[];
  const pendingOutbox = await peekNotesOutbox(100);
  const pendingUpserts = new Set<string>();
  const pendingDeletes = new Set<string>();
  for (const item of pendingOutbox) {
    if (item.type === 'folder_upsert' && item.folderId) pendingUpserts.add(item.folderId);
    if (item.type === 'folder_delete' && item.folderId) pendingDeletes.add(item.folderId);
  }
  const knownSyncedIds = readSyncedIdSet(SYNCED_FOLDER_IDS_KEY);

  try {
    const res = await requestNotesCloudApi(apiClient, '/api/user/notes/folders');
    const cloudList: NoteFolder[] = Array.isArray(res?.folders) ? res.folders : [];
    const cloudIds = new Set(cloudList.map((cf) => cf.id));
    const byId = new Map<string, NoteFolder>();

    for (const f of local) {
      if (pendingDeletes.has(f.id)) continue;
      if (!cloudIds.has(f.id)) {
        // Only treat missing cloud folder as remote-deleted if we previously saw it synced;
        // otherwise it is a local-only or pre-login folder (like newly created folders) — push it now!
        if (knownSyncedIds.has(f.id) && !pendingUpserts.has(f.id)) {
          await deleteFolderLocal(f.id).catch(() => {});
          knownSyncedIds.delete(f.id);
          continue;
        }
        try {
          await requestNotesCloudApi(apiClient, '/api/user/notes/folders', {
            method: 'POST',
            body: f
          });
          cloudIds.add(f.id);
          await removeNotesOutbox(`fld_${f.id}`).catch(() => {});
        } catch (pushErr) {
          await enqueueNotesOutbox({
            id: `fld_${f.id}`,
            type: 'folder_upsert',
            folderId: f.id,
            payload: f
          }).catch(() => {});
          if (options.throwOnError) throw pushErr;
        }
      }
      byId.set(f.id, f);
    }

    for (const cf of cloudList) {
      if (pendingDeletes.has(cf.id)) continue;
      const existing = byId.get(cf.id);
      if (!existing || (cf.updatedAt || 0) > (existing.updatedAt || 0)) {
        await saveFolder(cf);
        byId.set(cf.id, cf);
      } else if ((existing.updatedAt || 0) > (cf.updatedAt || 0)) {
        // Local folder metadata/rename/move is newer than cloud; push update
        try {
          await requestNotesCloudApi(apiClient, '/api/user/notes/folders', {
            method: 'POST',
            body: existing
          });
        } catch (pushErr) {
          await enqueueNotesOutbox({
            id: `fld_${existing.id}`,
            type: 'folder_upsert',
            folderId: existing.id,
            payload: existing,
            createdAt: Date.now()
          }).catch(() => {});
          if (options.throwOnError) throw pushErr;
        }
      }
    }

    const nextSynced = new Set<string>(cloudIds);
    for (const id of pendingUpserts) nextSynced.add(id);
    writeSyncedIdSet(SYNCED_FOLDER_IDS_KEY, nextSynced);
    return Array.from(byId.values()).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  } catch (err) {
    if (options.throwOnError) throw err;
    return local;
  }
}

export async function syncNotebooksWithCloud(
  apiClient: any,
  options: { throwOnError?: boolean } = {}
): Promise<Notebook[]> {
  const flushRes = await flushNotesOutbox(apiClient);
  if (options.throwOnError && !flushRes.ok && flushRes.lastError) {
    throw flushRes.lastError;
  }
  const local = (await listNotebooks()) as Notebook[];
  const pendingOutbox = await peekNotesOutbox(100);
  const pendingUpserts = new Set<string>();
  const pendingDeletes = new Set<string>();
  for (const item of pendingOutbox) {
    if (item.type === 'notebook_upsert' && item.notebookId) pendingUpserts.add(item.notebookId);
    if (item.type === 'notebook_delete' && item.notebookId) pendingDeletes.add(item.notebookId);
  }
  const knownSyncedIds = readSyncedIdSet(SYNCED_NOTEBOOK_IDS_KEY);

  try {
    const res = await requestNotesCloudApi(apiClient, '/api/user/notes/notebooks');
    const cloudList: Notebook[] = Array.isArray(res?.notebooks) ? res.notebooks : [];
    const cloudIds = new Set(cloudList.map((cn) => cn.id));
    const byId = new Map<string, Notebook>();

    for (const n of local) {
      if (pendingDeletes.has(n.id)) continue;
      if (!cloudIds.has(n.id)) {
        if (knownSyncedIds.has(n.id) && !pendingUpserts.has(n.id)) {
          await deleteNotebookLocal(n.id).catch(() => {});
          knownSyncedIds.delete(n.id);
          continue;
        }
        try {
          await requestNotesCloudApi(apiClient, '/api/user/notes/notebooks', {
            method: 'POST',
            body: n
          });
          cloudIds.add(n.id);
          await removeNotesOutbox(`nb_${n.id}`).catch(() => {});
        } catch (pushErr) {
          await enqueueNotesOutbox({
            id: `nb_${n.id}`,
            type: 'notebook_upsert',
            notebookId: n.id,
            payload: n
          }).catch(() => {});
          if (options.throwOnError) throw pushErr;
        }
      }
      byId.set(n.id, n);
    }

    // Reconcile any local PDF notebooks whose PDF binary is not yet verified in cloud
    for (const n of Array.from(byId.values())) {
      if (!n?.hasPdf || pendingDeletes.has(n.id)) continue;
      const cloudId = notePdfCloudId(n.id);
      const localBuf =
        ((await getNotebookPdf(n.id)) as ArrayBuffer | null) ||
        ((await getBookFileBuffer(cloudId)) as ArrayBuffer | null);
      if (!localBuf || localBuf.byteLength === 0) continue;
      try {
        const meta = await requestNotesCloudApi(apiClient, `/api/user/manga/${encodeURIComponent(cloudId)}/chunks`);
        if (!meta?.complete && !meta?.is_verified) {
          await uploadMangaChunks(cloudId, localBuf, {
            requestFn: (ep: string, opts?: any) => requestNotesCloudApi(apiClient, ep, opts),
            chunkSize: NOTES_PDF_CHUNK_SIZE
          } as any);
          await removeNotesOutbox(`pdf_${n.id}`).catch(() => {});
        }
      } catch (pdfErr) {
        await enqueueNotesOutbox({
          id: `pdf_${n.id}`,
          type: 'pdf_upload',
          notebookId: n.id,
          createdAt: Date.now()
        }).catch(() => {});
        if (options.throwOnError) throw pdfErr;
      }
    }
    for (const cn of cloudList) {
      if (pendingDeletes.has(cn.id)) continue;
      const existing = byId.get(cn.id);
      if (!existing || (cn.updatedAt || 0) > (existing.updatedAt || 0)) {
        await saveNotebook(cn);
        byId.set(cn.id, cn);
      } else if ((existing.updatedAt || 0) > (cn.updatedAt || 0)) {
        try {
          await requestNotesCloudApi(apiClient, '/api/user/notes/notebooks', {
            method: 'POST',
            body: existing
          });
        } catch (pushErr) {
          await enqueueNotesOutbox({
            id: `nb_${existing.id}`,
            type: 'notebook_upsert',
            notebookId: existing.id,
            payload: existing,
            createdAt: Date.now()
          }).catch(() => {});
          if (options.throwOnError) throw pushErr;
        }
      }
    }
    const nextSynced = new Set<string>(cloudIds);
    for (const id of pendingUpserts) nextSynced.add(id);
    writeSyncedIdSet(SYNCED_NOTEBOOK_IDS_KEY, nextSynced);
    return Array.from(byId.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  } catch (err) {
    if (options.throwOnError) throw err;
    return local;
  }
}

export async function persistNotebook(
  apiClient: any,
  notebook: Notebook,
  pdfBuffer?: ArrayBuffer | null,
  options: { skipAutoFlush?: boolean } = {}
) {
  const saved = (await saveNotebook(notebook)) as Notebook;
  await enqueueNotesOutbox({
    id: `nb_${notebook.id}`,
    type: 'notebook_upsert',
    notebookId: notebook.id,
    payload: saved,
    createdAt: Date.now()
  });

  if (pdfBuffer && pdfBuffer.byteLength > 0) {
    const cloudId = notePdfCloudId(notebook.id);
    const idbOk = await storeNotebookPdf(notebook.id, pdfBuffer);
    const opfsOk = await storeBookFile(cloudId, pdfBuffer, {
      title: notebook.title,
      filename: notebook.pdfFilename || `${notebook.title}.pdf`,
      type: 'pdf'
    }).catch(() => false);
    if (!idbOk && !opfsOk) {
      throw new Error('Could not save PDF to device storage (storage quota may be full).');
    }
    await enqueueNotesOutbox({
      id: `pdf_${notebook.id}`,
      type: 'pdf_upload',
      notebookId: notebook.id,
      createdAt: Date.now()
    });
  }

  if (!options.skipAutoFlush) {
    flushNotesOutbox(apiClient).catch(() => {});
  }
  return saved;
}

export async function removeNotebook(apiClient: any, notebookId: string) {
  await deleteNotebookLocal(notebookId);
  await deleteBookFile(notePdfCloudId(notebookId)).catch(() => {});
  await removeNotesOutbox(`pdf_${notebookId}`).catch(() => {});
  await removeNotesOutbox(`nb_${notebookId}`).catch(() => {});
  await enqueueNotesOutbox({
    id: `nb_del_${notebookId}`,
    type: 'notebook_delete',
    notebookId
  });
  flushNotesOutbox(apiClient).catch(() => {});
}

export async function removeNotebookPageLocal(notebookId: string, pageNum: number, apiClient?: any) {
  const res = await deleteNotebookPageLocal(notebookId, pageNum);
  await removeNotesOutbox(`pg_${notebookId}_p${pageNum}`).catch(() => {});
  await enqueueNotesOutbox({
    id: `pg_del_${notebookId}_p${pageNum}`,
    type: 'page_delete',
    notebookId,
    pageNum
  });
  flushNotesOutbox(apiClient).catch(() => {});
  return res;
}

export async function persistPage(apiClient: any, page: NotePage) {
  const saved = (await saveNotebookPage(page.notebookId, page.pageNum, page)) as NotePage;
  await enqueueNotesOutbox({
    id: `pg_${page.notebookId}_p${page.pageNum}`,
    type: 'page_upsert',
    notebookId: page.notebookId,
    createdAt: Date.now(),
    payload: {
      pageNum: saved.pageNum,
      template: saved.template,
      strokes: saved.strokes,
      textBoxes: saved.textBoxes,
      stickyNotes: saved.stickyNotes || [],
      bookmarked: Boolean(saved.bookmarked),
      updatedAt: saved.updatedAt
    }
  });
  flushNotesOutbox(apiClient).catch(() => {});
  return saved;
}

export async function loadNotebookPagesWithCloud(
  apiClient: any,
  notebookId: string,
  options: { throwOnError?: boolean } = {}
): Promise<NotePage[]> {
  await flushNotesOutbox(apiClient);
  const localPages = (await listNotebookPages(notebookId)) as NotePage[];
  const pendingOutbox = await peekNotesOutbox(100);
  const pendingDeletes = new Set<number>();
  const pendingUpserts = new Set<number>();
  for (const item of pendingOutbox) {
    if (item.type === 'page_delete' && item.notebookId === notebookId) {
      pendingDeletes.add(Number(item.pageNum));
    }
    if (item.type === 'page_upsert' && item.notebookId === notebookId && item.payload?.pageNum !== undefined) {
      pendingUpserts.add(Number(item.payload.pageNum));
    }
  }
  const syncedPagesKey = `kiroku.notes.synced_pages_${notebookId}`;
  const knownSyncedPages = readSyncedIdSet(syncedPagesKey);

  try {
    const res = await requestNotesCloudApi(apiClient, `/api/user/notes/${encodeURIComponent(notebookId)}/pages`);
    const cloudPages: NotePage[] = Array.isArray(res?.pages) ? res.pages : [];
    const cloudPageNums = new Set(cloudPages.map((cp) => cp.pageNum));
    const byPage = new Map<number, NotePage>();

    for (const p of localPages) {
      if (pendingDeletes.has(p.pageNum)) continue;
      if (!cloudPageNums.has(p.pageNum)) {
        const pageKey = String(p.pageNum);
        if (knownSyncedPages.has(pageKey) && !pendingUpserts.has(p.pageNum)) {
          await deleteNotebookPageLocal(notebookId, p.pageNum).catch(() => {});
          knownSyncedPages.delete(pageKey);
          continue;
        }
        try {
          await requestNotesCloudApi(apiClient, `/api/user/notes/${encodeURIComponent(notebookId)}/pages`, {
            method: 'POST',
            body: {
              pageNum: p.pageNum,
              template: p.template,
              strokes: p.strokes,
              textBoxes: p.textBoxes,
              stickyNotes: p.stickyNotes || [],
              bookmarked: Boolean(p.bookmarked),
              updatedAt: p.updatedAt
            }
          });
          cloudPageNums.add(p.pageNum);
          await removeNotesOutbox(`pg_${notebookId}_p${p.pageNum}`).catch(() => {});
        } catch (pushErr) {
          await enqueueNotesOutbox({
            id: `pg_${notebookId}_p${p.pageNum}`,
            type: 'page_upsert',
            notebookId,
            createdAt: Date.now(),
            payload: {
              pageNum: p.pageNum,
              template: p.template,
              strokes: p.strokes,
              textBoxes: p.textBoxes,
              stickyNotes: p.stickyNotes || [],
              bookmarked: Boolean(p.bookmarked),
              updatedAt: p.updatedAt
            }
          }).catch(() => {});
          if (options.throwOnError) throw pushErr;
        }
      }
      byPage.set(p.pageNum, p);
    }

    for (const cp of cloudPages) {
      if (pendingDeletes.has(cp.pageNum)) continue;
      const existing = byPage.get(cp.pageNum);
      if (!existing || (cp.updatedAt || 0) > (existing.updatedAt || 0)) {
        const merged = { ...cp, notebookId };
        await saveNotebookPage(notebookId, cp.pageNum, merged);
        byPage.set(cp.pageNum, merged);
      } else if ((existing.updatedAt || 0) > (cp.updatedAt || 0)) {
        try {
          await requestNotesCloudApi(apiClient, `/api/user/notes/${encodeURIComponent(notebookId)}/pages`, {
            method: 'POST',
            body: {
              pageNum: existing.pageNum,
              template: existing.template,
              strokes: existing.strokes,
              textBoxes: existing.textBoxes,
              stickyNotes: existing.stickyNotes || [],
              bookmarked: Boolean(existing.bookmarked),
              updatedAt: existing.updatedAt
            }
          });
        } catch (pushErr) {
          await enqueueNotesOutbox({
            id: `pg_${notebookId}_p${existing.pageNum}`,
            type: 'page_upsert',
            notebookId,
            createdAt: Date.now(),
            payload: {
              pageNum: existing.pageNum,
              template: existing.template,
              strokes: existing.strokes,
              textBoxes: existing.textBoxes,
              stickyNotes: existing.stickyNotes || [],
              bookmarked: Boolean(existing.bookmarked),
              updatedAt: existing.updatedAt
            }
          }).catch(() => {});
          if (options.throwOnError) throw pushErr;
        }
      }
    }

    const nextSynced = new Set<string>(Array.from(cloudPageNums).map(String));
    for (const pNum of pendingUpserts) nextSynced.add(String(pNum));
    writeSyncedIdSet(syncedPagesKey, nextSynced);
    return Array.from(byPage.values()).sort((a, b) => a.pageNum - b.pageNum);
  } catch (err) {
    if (options.throwOnError) throw err;
    return localPages;
  }
}

export async function ensureNotebookPdfBuffer(
  notebook: Notebook,
  apiClient?: any,
  onProgress?: (p: { current: number; total: number; percent: number }) => void
): Promise<ArrayBuffer | null> {
  if (!notebook.hasPdf) return null;
  const cloudId = notePdfCloudId(notebook.id);
  const local = (await getNotebookPdf(notebook.id)) as ArrayBuffer | null;
  if (local && local.byteLength > 0) return local;
  const opfsLocal = (await getBookFileBuffer(cloudId)) as ArrayBuffer | null;
  if (opfsLocal && opfsLocal.byteLength > 0) {
    await storeNotebookPdf(notebook.id, opfsLocal).catch(() => {});
    return opfsLocal;
  }

  try {
    const reqFn = (ep: string, opts?: any) => requestNotesCloudApi(apiClient, ep, opts);
    const res = await downloadMangaChunks(cloudId, {
      requestFn: reqFn,
      onProgress
    } as any);
    if (res?.verified) {
      const buf = (await getBookFileBuffer(cloudId)) as ArrayBuffer | null;
      if (buf && buf.byteLength > 0) {
        await storeNotebookPdf(notebook.id, buf).catch(() => {});
        return buf;
      }
    }
  } catch (err) {
    console.warn('[NotesSync] ensureNotebookPdfBuffer failed:', err);
  }
  return null;
}

export async function loadSinglePage(notebookId: string, pageNum: number): Promise<NotePage | null> {
  return (await getNotebookPage(notebookId, pageNum)) as NotePage | null;
}
