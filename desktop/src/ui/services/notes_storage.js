/**
 * Kiroku Note — Notes Mode IndexedDB Storage & Offline Sync Outbox
 */

const DB_NAME = 'kiroku_notes_db';
const DB_VERSION = 1;
const STORE_NOTEBOOKS = 'notebooks';
const STORE_PAGES = 'pages';
const STORE_PDFS = 'pdfs';
const STORE_OUTBOX = 'sync_outbox';

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(STORE_NOTEBOOKS)) {
        db.createObjectStore(STORE_NOTEBOOKS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_PAGES)) {
        db.createObjectStore(STORE_PAGES, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_PDFS)) {
        db.createObjectStore(STORE_PDFS, { keyPath: 'notebookId' });
      }
      if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
        db.createObjectStore(STORE_OUTBOX, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        try { db.close(); } catch (_) {}
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

export async function listNotebooks() {
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NOTEBOOKS, 'readonly');
      const req = tx.objectStore(STORE_NOTEBOOKS).getAll();
      req.onsuccess = () => {
        const items = req.result || [];
        items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        resolve(items);
      };
      req.onerror = () => resolve([]);
    });
  } catch (_) {
    return [];
  }
}

export async function saveNotebook(notebook) {
  try {
    const db = await openDB();
    const record = {
      ...notebook,
      updatedAt: notebook.updatedAt || Date.now()
    };
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NOTEBOOKS, 'readwrite');
      tx.objectStore(STORE_NOTEBOOKS).put(record);
      tx.oncomplete = () => resolve(record);
      tx.onerror = () => resolve(null);
    });
  } catch (_) {
    return null;
  }
}

export async function deleteNotebookLocal(notebookId) {
  try {
    const db = await openDB();
    const pages = await listNotebookPages(notebookId);
    return new Promise((resolve) => {
      const tx = db.transaction([STORE_NOTEBOOKS, STORE_PAGES, STORE_PDFS], 'readwrite');
      tx.objectStore(STORE_NOTEBOOKS).delete(notebookId);
      tx.objectStore(STORE_PDFS).delete(notebookId);
      const pageStore = tx.objectStore(STORE_PAGES);
      for (const p of pages) {
        pageStore.delete(p.key);
      }
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    });
  } catch (_) {
    return false;
  }
}

export async function listNotebookPages(notebookId) {
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_PAGES, 'readonly');
      const req = tx.objectStore(STORE_PAGES).getAll();
      req.onsuccess = () => {
        const all = req.result || [];
        const filtered = all
          .filter(p => p && p.notebookId === notebookId)
          .sort((a, b) => (a.pageNum || 1) - (b.pageNum || 1));
        resolve(filtered);
      };
      req.onerror = () => resolve([]);
    });
  } catch (_) {
    return [];
  }
}

export async function getNotebookPage(notebookId, pageNum) {
  try {
    const db = await openDB();
    const key = `${notebookId}_p${pageNum}`;
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_PAGES, 'readonly');
      const req = tx.objectStore(STORE_PAGES).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch (_) {
    return null;
  }
}

export async function saveNotebookPage(notebookId, pageNum, data = {}) {
  try {
    const db = await openDB();
    const key = `${notebookId}_p${pageNum}`;
    const record = {
      key,
      notebookId,
      pageNum: Number(pageNum),
      template: data.template || 'lined',
      strokes: Array.isArray(data.strokes) ? data.strokes : [],
      textBoxes: Array.isArray(data.textBoxes) ? data.textBoxes : [],
      stickyNotes: Array.isArray(data.stickyNotes) ? data.stickyNotes : [],
      bookmarked: Boolean(data.bookmarked),
      updatedAt: data.updatedAt || Date.now()
    };
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_PAGES, 'readwrite');
      tx.objectStore(STORE_PAGES).put(record);
      tx.oncomplete = () => resolve(record);
      tx.onerror = () => resolve(null);
    });
  } catch (_) {
    return null;
  }
}

export async function deleteNotebookPageLocal(notebookId, pageNum) {
  try {
    const db = await openDB();
    const key = `${notebookId}_p${pageNum}`;
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_PAGES, 'readwrite');
      tx.objectStore(STORE_PAGES).delete(key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    });
  } catch (_) {
    return false;
  }
}

export async function storeNotebookPdf(notebookId, buffer) {
  try {
    const db = await openDB();
    let bytes;
    if (buffer instanceof ArrayBuffer) {
      bytes = buffer.slice(0);
    } else if (buffer && ArrayBuffer.isView(buffer)) {
      bytes = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    } else {
      return false;
    }
    if (!bytes || bytes.byteLength === 0) return false;
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_PDFS, 'readwrite');
      tx.objectStore(STORE_PDFS).put({ notebookId, buffer: bytes, updatedAt: Date.now() });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    });
  } catch (err) {
    console.warn('[NotesStorage] storeNotebookPdf failed:', err);
    return false;
  }
}

export async function getNotebookPdf(notebookId) {
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_PDFS, 'readonly');
      const req = tx.objectStore(STORE_PDFS).get(notebookId);
      req.onsuccess = () => {
        const raw = req.result?.buffer;
        if (!raw) {
          resolve(null);
          return;
        }
        if (raw instanceof ArrayBuffer) {
          resolve(raw);
          return;
        }
        if (ArrayBuffer.isView(raw)) {
          resolve(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
          return;
        }
        resolve(null);
      };
      req.onerror = () => resolve(null);
    });
  } catch (_) {
    return null;
  }
}

export async function enqueueNotesOutbox(item) {
  try {
    const db = await openDB();
    const id = item.id || `notes_out_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_OUTBOX, 'readwrite');
      tx.objectStore(STORE_OUTBOX).put({
        ...item,
        id,
        createdAt: item.createdAt || Date.now()
      });
      tx.oncomplete = () => resolve(id);
      tx.onerror = () => resolve(null);
    });
  } catch (_) {
    return null;
  }
}

export async function peekNotesOutbox(limit = 30) {
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_OUTBOX, 'readonly');
      const req = tx.objectStore(STORE_OUTBOX).getAll();
      req.onsuccess = () => {
        const items = req.result || [];
        items.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
        resolve(items.slice(0, limit));
      };
      req.onerror = () => resolve([]);
    });
  } catch (_) {
    return [];
  }
}

export async function removeNotesOutbox(id) {
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_OUTBOX, 'readwrite');
      tx.objectStore(STORE_OUTBOX).delete(id);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    });
  } catch (_) {
    return false;
  }
}

const FOLDERS_STORAGE_KEY = 'kiroku.notes.folders_v1';

function readFoldersRaw() {
  try {
    const raw = localStorage.getItem(FOLDERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function writeFoldersRaw(list) {
  try {
    localStorage.setItem(FOLDERS_STORAGE_KEY, JSON.stringify(list));
    return true;
  } catch (_) {
    return false;
  }
}

export async function listFolders() {
  const list = readFoldersRaw();
  list.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  return list;
}

export async function saveFolder(folder) {
  const list = readFoldersRaw();
  const record = {
    ...folder,
    parentId: folder.parentId || null,
    updatedAt: folder.updatedAt || Date.now()
  };
  const idx = list.findIndex((f) => f && f.id === record.id);
  if (idx >= 0) {
    list[idx] = record;
  } else {
    list.push(record);
  }
  writeFoldersRaw(list);
  return record;
}

export async function deleteFolderLocal(folderId) {
  const list = readFoldersRaw();
  const next = list.filter((f) => f && f.id !== folderId);
  writeFoldersRaw(next);
  return true;
}
