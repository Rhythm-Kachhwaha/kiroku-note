import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Library } from './components/Library';
import { Editor } from './components/Editor';
import {
  ensureNotebookPdfBuffer,
  loadNotebookPagesWithCloud,
  persistNotebook,
  removeNotebook,
  syncNotebooksWithCloud
} from './sync';
import type { NotePage, Notebook, NotesHostContext, PaperTemplate } from './types';

function NotesRoot({ apiClient }: NotesHostContext) {
  const [notebooks, setNotebooks] = useState<Notebook[]>([]);
  const [activeNotebook, setActiveNotebook] = useState<Notebook | null>(null);
  const [activePages, setActivePages] = useState<NotePage[]>([]);
  const [activePdfBuffer, setActivePdfBuffer] = useState<ArrayBuffer | null>(null);
  const [syncing, setSyncing] = useState(false);

  const refreshLibrary = async () => {
    setSyncing(true);
    try {
      const list = await syncNotebooksWithCloud(apiClient);
      setNotebooks(list);
    } finally {
      setSyncing(false);
    }
  };

  useEffect(() => {
    refreshLibrary();
  }, []);

  const handleCreateNotebook = async (title: string, template: PaperTemplate) => {
    const nb: Notebook = {
      id: `nb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      title,
      template,
      pageCount: 1,
      hasPdf: false,
      updatedAt: Date.now()
    };
    await persistNotebook(apiClient, nb);
    setNotebooks(prev => [nb, ...prev]);
    openNotebook(nb);
  };

  const handleImportPdf = async (file: File) => {
    const buffer = await file.arrayBuffer();
    let pageCount = 1;
    const pdfjs = (window as any).pdfjsLib;
    if (pdfjs) {
      try {
        const doc = await pdfjs.getDocument({ data: buffer.slice(0) }).promise;
        pageCount = doc.numPages || 1;
        await doc.destroy();
      } catch (_) {}
    }

    const nb: Notebook = {
      id: `nb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      title: file.name.replace(/\.pdf$/i, '') || 'Imported PDF',
      template: 'pdf',
      pageCount,
      hasPdf: true,
      pdfFilename: file.name,
      pdfSize: buffer.byteLength,
      updatedAt: Date.now()
    };
    await persistNotebook(apiClient, nb, buffer);
    setNotebooks(prev => [nb, ...prev]);
    setActivePdfBuffer(buffer);
    setActivePages([]);
    setActiveNotebook(nb);
  };

  const openNotebook = async (nb: Notebook) => {
    setActiveNotebook(nb);
    const [pages, pdfBuf] = await Promise.all([
      loadNotebookPagesWithCloud(apiClient, nb.id),
      nb.hasPdf ? ensureNotebookPdfBuffer(nb) : Promise.resolve(null)
    ]);
    setActivePages(pages);
    setActivePdfBuffer(pdfBuf);
  };

  const handleDeleteNotebook = async (nb: Notebook) => {
    await removeNotebook(apiClient, nb.id);
    setNotebooks(prev => prev.filter(item => item.id !== nb.id));
  };

  if (activeNotebook) {
    return (
      <Editor
        notebook={activeNotebook}
        initialPages={activePages}
        pdfBuffer={activePdfBuffer}
        apiClient={apiClient}
        onNotebookUpdated={(updated) => {
          setActiveNotebook(updated);
          setNotebooks(prev => prev.map(n => (n.id === updated.id ? updated : n)));
        }}
        onBack={() => {
          setActiveNotebook(null);
          setActivePdfBuffer(null);
          refreshLibrary();
        }}
      />
    );
  }

  return (
    <Library
      notebooks={notebooks}
      syncing={syncing}
      onSync={refreshLibrary}
      onCreateNotebook={handleCreateNotebook}
      onImportPdf={handleImportPdf}
      onOpenNotebook={openNotebook}
      onDeleteNotebook={handleDeleteNotebook}
    />
  );
}

export function mountNotesApp(container: HTMLElement, context: NotesHostContext) {
  render(<NotesRoot {...context} />, container);
}

export function unmountNotesApp(container: HTMLElement) {
  render(null, container);
}
