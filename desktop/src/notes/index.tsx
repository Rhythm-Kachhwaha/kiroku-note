import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Library } from './components/Library';
import { Editor } from './components/Editor';
import { PacmanLoader } from './components/PacmanLoader';
import {
  ensureNotebookPdfBuffer,
  flushNotesOutbox,
  loadNotebookPagesWithCloud,
  persistNotebook,
  removeFolderLocal,
  removeNotebook,
  saveFolderLocal,
  syncFoldersWithCloud,
  syncNotebooksWithCloud
} from './sync';
import type { FolderColor, NoteFolder, NotePage, Notebook, NotesHostContext, PaperTemplate } from './types';

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

async function ensurePdfJsLoaded(): Promise<any> {
  if (typeof window !== 'undefined' && (window as any).pdfjsLib) {
    return (window as any).pdfjsLib;
  }
  if (typeof document !== 'undefined') {
    for (let i = 0; i < 30; i++) {
      if ((window as any).pdfjsLib) return (window as any).pdfjsLib;
      await new Promise((r) => setTimeout(r, 100));
    }
    await new Promise<void>((resolve) => {
      const script = document.createElement('script');
      const origin = window.location?.origin || '';
      script.src = origin ? `${origin}/ui/vendor/pdf.min.js` : '/ui/vendor/pdf.min.js';
      script.onload = () => resolve();
      script.onerror = () => resolve();
      document.head.appendChild(script);
    });
  }
  return typeof window !== 'undefined' ? (window as any).pdfjsLib : null;
}

async function openPdfDocumentSafely(pdfjs: any, buffer: ArrayBuffer) {
  const useWorker = typeof window !== 'undefined' && window.location?.protocol !== 'file:';
  if (useWorker && pdfjs.GlobalWorkerOptions && !pdfjs.GlobalWorkerOptions.workerSrc) {
    const origin = window.location?.origin || '';
    pdfjs.GlobalWorkerOptions.workerSrc = origin
      ? `${origin}/ui/vendor/pdf.worker.min.js`
      : '/ui/vendor/pdf.worker.min.js';
  }
  try {
    return await pdfjs.getDocument({
      data: buffer.slice(0),
      disableAutoFetch: true,
      disableStream: true,
      disableWorker: !useWorker
    }).promise;
  } catch (err) {
    if (useWorker) {
      return await pdfjs.getDocument({
        data: buffer.slice(0),
        disableAutoFetch: true,
        disableStream: true,
        disableWorker: true
      }).promise;
    }
    throw err;
  }
}

function NotesRoot({ apiClient }: NotesHostContext) {
  const [notebooks, setNotebooks] = useState<Notebook[]>([]);
  const [folders, setFolders] = useState<NoteFolder[]>([]);
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [activeNotebook, setActiveNotebook] = useState<Notebook | null>(null);
  const [activePages, setActivePages] = useState<NotePage[]>([]);
  const [activePdfBuffer, setActivePdfBuffer] = useState<ArrayBuffer | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [loadingState, setLoadingState] = useState<{ title: string; subtext?: string } | null>(null);
  const [importError, setImportError] = useState('');
  const syncInFlightRef = useRef<Promise<void> | null>(null);

  const refreshLibrary = async ({ throwOnError = false }: { throwOnError?: boolean } = {}) => {
    if (syncInFlightRef.current) {
      if (throwOnError) {
        await syncInFlightRef.current;
      }
      return;
    }
    const run = (async () => {
      setSyncing(true);
      try {
        const [list, folderList] = await Promise.all([
          syncNotebooksWithCloud(apiClient, { throwOnError }),
          syncFoldersWithCloud(apiClient, { throwOnError })
        ]);
        setNotebooks(list);
        setFolders(folderList);
        if (throwOnError) setImportError('');
      } catch (err: any) {
        if (throwOnError) {
          setImportError(err?.message || 'Notes cloud sync failed.');
          throw err;
        }
      } finally {
        syncInFlightRef.current = null;
        setSyncing(false);
      }
    })();
    syncInFlightRef.current = run;
    await run;
  };

  useEffect(() => {
    refreshLibrary().catch(() => {});
    const onOnline = () => {
      refreshLibrary().catch(() => {});
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        refreshLibrary().catch(() => {});
      }
    };
    const onGlobalSync = (e: Event) => {
      const custom = e as CustomEvent<any>;
      const isExplicitHeader = custom?.type === 'kiroku:cloud-sync-requested';
      if (!isExplicitHeader && custom?.detail?.from_header_sync) {
        return;
      }
      const p = refreshLibrary({ throwOnError: isExplicitHeader }).catch((err) => {
        if (isExplicitHeader) throw err;
      });
      if (isExplicitHeader && Array.isArray(custom?.detail?.promises)) {
        custom.detail.promises.push(p);
      }
    };
    const onAuthChanged = () => {
      refreshLibrary().catch(() => {});
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('kiroku:cards-synced', onGlobalSync);
    window.addEventListener('kiroku:cloud-sync-requested', onGlobalSync);
    window.addEventListener('kiroku:auth-changed', onAuthChanged);
    return () => {
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('kiroku:cards-synced', onGlobalSync);
      window.removeEventListener('kiroku:cloud-sync-requested', onGlobalSync);
      window.removeEventListener('kiroku:auth-changed', onAuthChanged);
    };
  }, []);

  const handleCreateNotebook = async (title: string, template: PaperTemplate) => {
    const nb: Notebook = {
      id: `nb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      title,
      template,
      pageCount: 1,
      folderId: currentFolderId || null,
      hasPdf: false,
      updatedAt: Date.now()
    };
    await persistNotebook(apiClient, nb);
    setNotebooks((prev) => [nb, ...prev]);
    openNotebook(nb);
  };

  const handleImportPdf = async (file: File) => {
    setImportError('');
    const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
    setLoadingState({
      title: 'Importing PDF...',
      subtext: `${file.name} (${sizeMb} MB)`
    });
    await nextFrame();

    try {
      const buffer = await file.arrayBuffer();
      if (!buffer || buffer.byteLength === 0) {
        throw new Error('Selected PDF file is empty or unreadable.');
      }
      let pageCount = 1;
      const pdfjs = await ensurePdfJsLoaded();
      if (pdfjs) {
        setLoadingState({
          title: 'Indexing PDF pages...',
          subtext: `${file.name} (${sizeMb} MB)`
        });
        await nextFrame();
        const doc = await openPdfDocumentSafely(pdfjs, buffer);
        pageCount = doc.numPages || 1;
        await doc.destroy();
      }

      setLoadingState({
        title: `Saving ${pageCount} pages...`,
        subtext: file.name
      });
      await nextFrame();

      const nb: Notebook = {
        id: `nb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        title: file.name.replace(/\.pdf$/i, '') || 'Imported PDF',
        template: 'pdf',
        pageCount,
        folderId: currentFolderId || null,
        hasPdf: true,
        pdfFilename: file.name,
        pdfSize: buffer.byteLength,
        updatedAt: Date.now()
      };
      await persistNotebook(apiClient, nb, buffer, { skipAutoFlush: true });
      setNotebooks((prev) => [nb, ...prev]);

      if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        setLoadingState({
          title: 'Syncing PDF to cloud...',
          subtext: `${file.name} (${sizeMb} MB)`
        });
        await nextFrame();
        const flushRes = await flushNotesOutbox(apiClient);
        if (!flushRes.ok && flushRes.lastError && flushRes.lastError?.status !== 401) {
          setImportError(`Saved locally; cloud PDF sync pending: ${flushRes.lastError?.message || 'Retry Sync'}`);
        }
      }

      setActivePdfBuffer(buffer);
      setActivePages([]);
      setActiveNotebook(nb);
    } catch (err: any) {
      setImportError(err?.message || 'Failed to import PDF.');
    } finally {
      setLoadingState(null);
    }
  };

  const openNotebook = async (nb: Notebook) => {
    setImportError('');
    if (nb.hasPdf) {
      setLoadingState({
        title: 'Opening PDF notebook...',
        subtext: `${nb.title} (${nb.pageCount || 1} pages)`
      });
      await nextFrame();
    }
    try {
      const [pages, pdfBuf] = await Promise.all([
        loadNotebookPagesWithCloud(apiClient, nb.id),
        nb.hasPdf
          ? ensureNotebookPdfBuffer(nb, apiClient, (p) => {
              setLoadingState({
                title: `Downloading PDF from cloud... ${p.percent}%`,
                subtext: `${nb.title} (${p.current}/${p.total} chunks)`
              });
            })
          : Promise.resolve(null)
      ]);
      if (nb.hasPdf && !pdfBuf) {
        setImportError(`Could not load PDF "${nb.title}" from local storage or cloud. Check your connection and try the header Sync button.`);
        return;
      }
      setActivePages(pages);
      setActivePdfBuffer(pdfBuf);
      setActiveNotebook(nb);
    } catch (err: any) {
      setImportError(err?.message || 'Failed to open notebook.');
    } finally {
      setLoadingState(null);
    }
  };

  const handleDeleteNotebook = async (nb: Notebook) => {
    await removeNotebook(apiClient, nb.id);
    setNotebooks((prev) => prev.filter((item) => item.id !== nb.id));
  };

  const handleMoveNotebook = async (nb: Notebook, targetFolderId: string | null) => {
    const updated: Notebook = { ...nb, folderId: targetFolderId || null, updatedAt: Date.now() };
    await persistNotebook(apiClient, updated);
    setNotebooks((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
  };

  const handleCreateFolder = async (name: string, color: FolderColor) => {
    const folder: NoteFolder = {
      id: `fld_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name,
      parentId: currentFolderId || null,
      color,
      updatedAt: Date.now()
    };
    await saveFolderLocal(folder, apiClient);
    setFolders((prev) => [...prev, folder].sort((a, b) => a.name.localeCompare(b.name)));
  };

  const handleRenameFolder = async (folder: NoteFolder, nextName: string) => {
    const updated: NoteFolder = { ...folder, name: nextName, updatedAt: Date.now() };
    await saveFolderLocal(updated, apiClient);
    setFolders((prev) =>
      prev.map((f) => (f.id === updated.id ? updated : f)).sort((a, b) => a.name.localeCompare(b.name))
    );
  };

  const handleMoveFolder = async (folder: NoteFolder, targetParentId: string | null) => {
    const updated: NoteFolder = { ...folder, parentId: targetParentId || null, updatedAt: Date.now() };
    await saveFolderLocal(updated, apiClient);
    setFolders((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
  };

  const handleDeleteFolder = async (folder: NoteFolder) => {
    const fallbackParent = folder.parentId || null;
    const childFolders = folders.filter((f) => f.parentId === folder.id);
    const childNotebooks = notebooks.filter((n) => (n.folderId || null) === folder.id);

    for (const cf of childFolders) {
      await saveFolderLocal({ ...cf, parentId: fallbackParent, updatedAt: Date.now() }, apiClient);
    }
    for (const nb of childNotebooks) {
      await persistNotebook(apiClient, { ...nb, folderId: fallbackParent, updatedAt: Date.now() });
    }
    await removeFolderLocal(folder.id, apiClient);

    setFolders((prev) =>
      prev
        .filter((f) => f.id !== folder.id)
        .map((f) => (f.parentId === folder.id ? { ...f, parentId: fallbackParent } : f))
    );
    setNotebooks((prev) =>
      prev.map((n) => ((n.folderId || null) === folder.id ? { ...n, folderId: fallbackParent } : n))
    );
    if (currentFolderId === folder.id) {
      setCurrentFolderId(fallbackParent);
    }
  };

  return (
    <>
      {activeNotebook ? (
        <Editor
          notebook={activeNotebook}
          initialPages={activePages}
          pdfBuffer={activePdfBuffer}
          apiClient={apiClient}
          onNotebookUpdated={(updated) => {
            setActiveNotebook(updated);
            setNotebooks((prev) => prev.map((n) => (n.id === updated.id ? updated : n)));
          }}
          onBack={() => {
            setActiveNotebook(null);
            setActivePdfBuffer(null);
            refreshLibrary();
          }}
        />
      ) : (
        <Library
          notebooks={notebooks}
          folders={folders}
          currentFolderId={currentFolderId}
          errorMsg={importError}
          onNavigateFolder={setCurrentFolderId}
          onCreateFolder={handleCreateFolder}
          onRenameFolder={handleRenameFolder}
          onMoveFolder={handleMoveFolder}
          onDeleteFolder={handleDeleteFolder}
          onMoveNotebook={handleMoveNotebook}
          onCreateNotebook={handleCreateNotebook}
          onImportPdf={handleImportPdf}
          onOpenNotebook={openNotebook}
          onDeleteNotebook={handleDeleteNotebook}
        />
      )}

      {loadingState && <PacmanLoader title={loadingState.title} subtext={loadingState.subtext} />}
    </>
  );
}

export function mountNotesApp(container: HTMLElement, context: NotesHostContext) {
  render(<NotesRoot {...context} />, container);
}

export function unmountNotesApp(container: HTMLElement) {
  render(null, container);
}
