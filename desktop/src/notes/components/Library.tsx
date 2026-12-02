import { useRef, useState } from 'preact/hooks';
import type { FolderColor, NoteFolder, Notebook, PaperTemplate } from '../types';
import {
  BackChevronIcon,
  FolderIcon,
  FolderMoveIcon,
  FolderPreviewIcon,
  ImportPdfIcon,
  PlusRotateIcon,
  TrashLidIcon
} from './AnimatedIcons';
import type { FolderPreviewItem } from './AnimatedIcons';

interface LibraryProps {
  notebooks: Notebook[];
  folders: NoteFolder[];
  currentFolderId: string | null;
  errorMsg?: string;
  onNavigateFolder: (folderId: string | null) => void;
  onCreateFolder: (name: string, color: FolderColor) => void;
  onRenameFolder: (folder: NoteFolder, newName: string) => void;
  onMoveFolder: (folder: NoteFolder, targetParentId: string | null) => void;
  onDeleteFolder: (folder: NoteFolder) => void;
  onMoveNotebook: (notebook: Notebook, targetFolderId: string | null) => void;
  onCreateNotebook: (title: string, template: PaperTemplate) => void;
  onImportPdf: (file: File) => void;
  onOpenNotebook: (notebook: Notebook) => void;
  onDeleteNotebook: (notebook: Notebook) => void;
}

const FOLDER_COLORS: Array<{ id: FolderColor; label: string }> = [
  { id: 'ink', label: 'Ink' },
  { id: 'vermilion', label: 'Vermilion' },
  { id: 'amber', label: 'Amber' },
  { id: 'aqua', label: 'Aqua' },
  { id: 'jade', label: 'Jade' }
];

const TEMPLATE_OPTIONS: Array<{ id: PaperTemplate; label: string; desc: string }> = [
  { id: 'lined', label: 'Lined', desc: 'Ruled lines with margin' },
  { id: 'grid', label: 'Grid', desc: 'Kanji & diagram squares' },
  { id: 'dotted', label: 'Dotted', desc: 'Minimal dot-grid matrix' },
  { id: 'blank', label: 'Blank', desc: 'Clean unruled canvas' }
];

function TemplateThumb({ template, hasPdf }: { template: PaperTemplate; hasPdf?: boolean }) {
  const kind = hasPdf ? 'pdf' : template;
  return (
    <div class={`notes-thumb notes-thumb-${kind}`} aria-hidden="true">
      {kind === 'pdf' && (
        <div class="notes-thumb-pdf-doc">
          <span class="notes-thumb-pdf-line is-short" />
          <span class="notes-thumb-pdf-line" />
          <span class="notes-thumb-pdf-line" />
          <span class="notes-thumb-pdf-line is-med" />
        </div>
      )}
    </div>
  );
}

export function Library({
  notebooks,
  folders,
  currentFolderId,
  errorMsg,
  onNavigateFolder,
  onCreateFolder,
  onRenameFolder,
  onMoveFolder,
  onDeleteFolder,
  onMoveNotebook,
  onCreateNotebook,
  onImportPdf,
  onOpenNotebook,
  onDeleteNotebook
}: LibraryProps) {
  const [showNewModal, setShowNewModal] = useState(false);
  const [showFolderModal, setShowFolderModal] = useState(false);
  const [folderName, setFolderName] = useState('');
  const [folderColor, setFolderColor] = useState<FolderColor>('ink');
  const [renamingFolder, setRenamingFolder] = useState<NoteFolder | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [pendingDelete, setPendingDelete] = useState<Notebook | null>(null);
  const [pendingDeleteFolder, setPendingDeleteFolder] = useState<NoteFolder | null>(null);
  const [moveTarget, setMoveTarget] = useState<{ kind: 'notebook'; item: Notebook } | { kind: 'folder'; item: NoteFolder } | null>(null);
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [title, setTitle] = useState('');
  const [template, setTemplate] = useState<PaperTemplate>('lined');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const folderById = new Map<string, NoteFolder>();
  for (const f of folders) folderById.set(f.id, f);

  const activeFolderId = currentFolderId && folderById.has(currentFolderId) ? currentFolderId : null;

  // Build breadcrumb trail from root to activeFolderId
  const breadcrumbs: NoteFolder[] = [];
  {
    const visited = new Set<string>();
    let cursor = activeFolderId;
    while (cursor && !visited.has(cursor)) {
      visited.add(cursor);
      const fld = folderById.get(cursor);
      if (!fld) break;
      breadcrumbs.unshift(fld);
      cursor = fld.parentId || null;
    }
  }

  const cleanSearch = searchQuery.trim().toLowerCase();
  const visibleFolders = cleanSearch
    ? folders.filter((f) => f.name.toLowerCase().includes(cleanSearch))
    : folders.filter((f) => {
        const effectiveParent = f.parentId && folderById.has(f.parentId) ? f.parentId : null;
        return effectiveParent === activeFolderId;
      });
  const visibleNotebooks = cleanSearch
    ? notebooks.filter((n) => n.title.toLowerCase().includes(cleanSearch))
    : notebooks.filter((n) => {
        const effectiveFolder = n.folderId && folderById.has(n.folderId) ? n.folderId : null;
        return effectiveFolder === activeFolderId;
      });

  const getDescendantFolderIds = (rootId: string): Set<string> => {
    const out = new Set<string>([rootId]);
    let added = true;
    while (added) {
      added = false;
      for (const f of folders) {
        if (f.parentId && out.has(f.parentId) && !out.has(f.id)) {
          out.add(f.id);
          added = true;
        }
      }
    }
    return out;
  };

  const buildFolderTree = (
    parentId: string | null = null,
    depth = 0,
    excluded?: Set<string>,
    visited: Set<string> = new Set()
  ): Array<{ folder: NoteFolder; depth: number }> => {
    const children = folders.filter((f) => (f.parentId || null) === parentId);
    const out: Array<{ folder: NoteFolder; depth: number }> = [];
    for (const child of children) {
      if (visited.has(child.id)) continue;
      if (excluded && excluded.has(child.id)) continue;
      visited.add(child.id);
      out.push({ folder: child, depth });
      out.push(...buildFolderTree(child.id, depth + 1, excluded, visited));
    }
    return out;
  };

  const handleCreate = (e: Event) => {
    e.preventDefault();
    const clean = title.trim() || 'Untitled Note';
    onCreateNotebook(clean, template);
    setTitle('');
    setShowNewModal(false);
  };

  const handleCreateFolderSubmit = (e: Event) => {
    e.preventDefault();
    const clean = folderName.trim() || 'New Folder';
    onCreateFolder(clean, folderColor);
    setFolderName('');
    setFolderColor('ink');
    setShowFolderModal(false);
  };

  const handleRenameSubmit = (e: Event) => {
    e.preventDefault();
    if (!renamingFolder) return;
    const clean = renameDraft.trim();
    if (clean && clean !== renamingFolder.name) {
      onRenameFolder(renamingFolder, clean);
    }
    setRenamingFolder(null);
  };

  const handleDropOnFolder = (e: DragEvent, targetFolderId: string | null) => {
    e.preventDefault();
    setDragOverFolderId(null);
    const nbId = e.dataTransfer?.getData('application/x-kiroku-notebook');
    if (nbId) {
      const nb = notebooks.find((n) => n.id === nbId);
      if (nb && (nb.folderId || null) !== targetFolderId) {
        onMoveNotebook(nb, targetFolderId);
      }
      return;
    }
    const fldId = e.dataTransfer?.getData('application/x-kiroku-folder');
    if (fldId && fldId !== targetFolderId) {
      const fld = folderById.get(fldId);
      if (fld && !getDescendantFolderIds(fld.id).has(targetFolderId || '')) {
        onMoveFolder(fld, targetFolderId);
      }
    }
  };

  return (
    <div
      class="notes-library-shell"
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
          e.preventDefault();
        }
      }}
      onDrop={(e) => {
        const file = Array.from(e.dataTransfer?.files || []).find(
          (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '')
        );
        if (file) {
          e.preventDefault();
          onImportPdf(file);
        }
      }}
    >
      <header class="notes-library-header">
        <div class="grammar-brand-header" aria-label="Notes ノート">
          <h1 class="grammar-word-title" aria-label="NOTES">
            <span class="hero-letter">N</span><span class="hero-letter">O</span><span class="hero-letter">T</span><span class="hero-letter">E</span><span class="hero-letter">S</span>
          </h1>
          <span class="grammar-word-kanji" aria-label="ノート">
            <span class="hero-letter">ノ</span><span class="hero-letter">ー</span><span class="hero-letter">ト</span>
          </span>
        </div>

        <div class="notes-library-actions">
          <button
            type="button"
            class="tactile-btn tactile-btn-ghost tactile-btn-sm"
            onClick={() => setShowFolderModal(true)}
          >
            <FolderIcon size={14} />
            <span>New Folder</span>
          </button>
          <button
            type="button"
            class="tactile-btn tactile-btn-ghost tactile-btn-sm"
            onClick={() => fileInputRef.current?.click()}
          >
            <ImportPdfIcon size={14} />
            <span>Import PDF</span>
          </button>
          <button
            type="button"
            class="tactile-btn tactile-btn-primary tactile-btn-sm"
            onClick={() => setShowNewModal(true)}
          >
            <PlusRotateIcon size={14} />
            <span>New Notebook</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.PDF,application/pdf"
            style={{
              position: 'fixed',
              left: '-9999px',
              top: '0',
              width: '1px',
              height: '1px',
              opacity: 0,
              pointerEvents: 'none'
            }}
            onChange={(e) => {
              const input = e.currentTarget as HTMLInputElement;
              const file = input.files?.[0];
              if (file) {
                Promise.resolve(onImportPdf(file)).finally(() => {
                  try {
                    input.value = '';
                  } catch (_) {}
                });
              }
            }}
          />
        </div>
      </header>

      {errorMsg && (
        <div class="notes-error-banner" role="alert">
          {errorMsg}
        </div>
      )}

      {(notebooks.length > 0 || folders.length > 0) && (
        <div class="notes-library-search-bar">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            type="search"
            class="notes-library-search-input"
            placeholder="Search notebooks and folders..."
            aria-label="Search notebooks and folders"
            value={searchQuery}
            onInput={(e) => setSearchQuery((e.target as HTMLInputElement).value)}
          />
          {searchQuery && (
            <button
              type="button"
              class="notes-library-search-clear"
              aria-label="Clear search"
              onClick={() => setSearchQuery('')}
            >
              x
            </button>
          )}
        </div>
      )}

      {activeFolderId && (
        <nav class="notes-breadcrumbs" aria-label="Folder navigation">
          <button
            type="button"
            class="notes-crumb-back"
            onClick={() => {
              const curr = folderById.get(activeFolderId);
              onNavigateFolder(curr?.parentId || null);
            }}
          >
            <BackChevronIcon size={13} />
            <span>Back</span>
          </button>
          <button
            type="button"
            class={`notes-crumb-btn ${dragOverFolderId === '__root__' ? 'is-drag-over' : ''}`}
            onClick={() => onNavigateFolder(null)}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOverFolderId('__root__');
            }}
            onDragLeave={() => setDragOverFolderId(null)}
            onDrop={(e) => handleDropOnFolder(e as any, null)}
          >
            Notes
          </button>
          {breadcrumbs.map((crumb, idx) => {
            const isLast = idx === breadcrumbs.length - 1;
            return (
              <span key={crumb.id} class="notes-crumb-seg">
                <span class="notes-crumb-sep" aria-hidden="true">/</span>
                <button
                  type="button"
                  class={`notes-crumb-btn ${isLast ? 'is-current' : ''} ${dragOverFolderId === crumb.id ? 'is-drag-over' : ''}`}
                  disabled={isLast}
                  onClick={() => onNavigateFolder(crumb.id)}
                  onDragOver={(e) => {
                    if (isLast) return;
                    e.preventDefault();
                    setDragOverFolderId(crumb.id);
                  }}
                  onDragLeave={() => setDragOverFolderId(null)}
                  onDrop={(e) => !isLast && handleDropOnFolder(e as any, crumb.id)}
                >
                  {crumb.name}
                </button>
              </span>
            );
          })}
        </nav>
      )}

      {visibleFolders.length === 0 && visibleNotebooks.length === 0 ? (
        <div class="notes-empty-state">
          <div class="notes-empty-preview-row" aria-hidden="true">
            <TemplateThumb template="lined" />
            <TemplateThumb template="grid" />
            <TemplateThumb template="dotted" />
          </div>
          <div class="notes-empty-title">
            {cleanSearch
              ? 'No matching notebooks or folders'
              : activeFolderId
                ? 'This folder is empty'
                : 'No notebooks yet'}
          </div>
          <p class="notes-empty-sub">
            {cleanSearch
              ? `No results matched "${searchQuery.trim()}". Try another keyword or clear your search.`
              : activeFolderId
                ? 'Create a notebook, subfolder, or import a PDF inside this folder.'
                : 'Create a Lined, Grid, Dotted, or Blank notebook, organize with folders, or import a Japanese PDF.'}
          </p>
          <div class="notes-empty-cta">
            {cleanSearch ? (
              <button type="button" class="tactile-btn tactile-btn-primary" onClick={() => setSearchQuery('')}>
                Clear Search
              </button>
            ) : (
              <>
                <button type="button" class="tactile-btn tactile-btn-primary" onClick={() => setShowNewModal(true)}>
                  {activeFolderId ? 'New Notebook Here' : 'Create First Notebook'}
                </button>
                <button type="button" class="tactile-btn tactile-btn-ghost" onClick={() => setShowFolderModal(true)}>
                  <FolderIcon size={14} />
                  <span>New Folder</span>
                </button>
                <button type="button" class="tactile-btn tactile-btn-ghost" onClick={() => fileInputRef.current?.click()}>
                  Import PDF
                </button>
              </>
            )}
          </div>
        </div>
      ) : (
        <div class="notes-grid">
          {visibleFolders.map((fld) => {
            const childFolders = folders.filter((f) => (f.parentId || null) === fld.id);
            const childNotebooks = notebooks.filter((n) => (n.folderId || null) === fld.id);
            const previewItems: FolderPreviewItem[] = [
              ...childFolders.map((cf) => ({ kind: 'folder' as const, label: cf.name })),
              ...childNotebooks.map((cn) => ({
                kind: cn.hasPdf ? ('pdf' as const) : ('note' as const),
                label: cn.title
              }))
            ].slice(0, 3);

            const countParts: string[] = [];
            if (childFolders.length > 0) countParts.push(`${childFolders.length} ${childFolders.length === 1 ? 'folder' : 'folders'}`);
            if (childNotebooks.length > 0) countParts.push(`${childNotebooks.length} ${childNotebooks.length === 1 ? 'note' : 'notes'}`);
            const countText = countParts.length > 0 ? countParts.join(' · ') : 'Empty folder';

            return (
              <article
                key={fld.id}
                class={`notes-card notes-folder-card ${dragOverFolderId === fld.id ? 'is-drag-over' : ''}`}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer?.setData('application/x-kiroku-folder', fld.id);
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverFolderId(fld.id);
                }}
                onDragLeave={() => setDragOverFolderId(null)}
                onDrop={(e) => handleDropOnFolder(e as any, fld.id)}
                onClick={() => {
                  setSearchQuery('');
                  onNavigateFolder(fld.id);
                }}
              >
                <div class="notes-card-preview notes-folder-preview">
                  <FolderPreviewIcon items={previewItems} accent={fld.color || 'ink'} />
                  {previewItems.length > 0 && (
                    <div class="notes-folder-peek-tags" aria-hidden="true">
                      {previewItems.slice(0, 2).map((pi, i) => (
                        <span key={i} class={`notes-folder-peek-chip is-${pi.kind}`}>
                          {pi.label}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <div class="notes-card-meta">
                  <div class="notes-card-title">{fld.name}</div>
                  <div class="notes-card-sub">
                    <span>{countText}</span>
                    <div class="notes-card-actions">
                      <button
                        type="button"
                        class="notes-card-action-btn"
                        title="Rename folder"
                        aria-label={`Rename ${fld.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setRenamingFolder(fld);
                          setRenameDraft(fld.name);
                        }}
                      >
                        <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="M12 20h9" />
                          <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        class="notes-card-action-btn"
                        title="Move folder"
                        aria-label={`Move ${fld.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setMoveTarget({ kind: 'folder', item: fld });
                        }}
                      >
                        <FolderMoveIcon size={13} />
                      </button>
                      <button
                        type="button"
                        class="notes-card-delete"
                        title="Delete folder"
                        aria-label={`Delete ${fld.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setPendingDeleteFolder(fld);
                        }}
                      >
                        <TrashLidIcon size={14} />
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}

          {visibleNotebooks.map((nb) => (
            <article
              key={nb.id}
              class="notes-card"
              draggable
              onDragStart={(e) => {
                e.dataTransfer?.setData('application/x-kiroku-notebook', nb.id);
              }}
              onClick={() => onOpenNotebook(nb)}
            >
              <div class="notes-card-preview">
                <TemplateThumb template={nb.template} hasPdf={nb.hasPdf} />
                <span class={`notes-card-badge ${nb.hasPdf ? 'is-pdf' : ''}`}>
                  {nb.hasPdf ? 'PDF' : nb.template.toUpperCase()}
                </span>
              </div>
              <div class="notes-card-meta">
                <div class="notes-card-title">{nb.title}</div>
                <div class="notes-card-sub">
                  <span>{nb.pageCount} {nb.pageCount === 1 ? 'page' : 'pages'}</span>
                  <div class="notes-card-actions">
                    <button
                      type="button"
                      class="notes-card-action-btn"
                      title="Move to folder"
                      aria-label={`Move ${nb.title} to folder`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setMoveTarget({ kind: 'notebook', item: nb });
                      }}
                    >
                      <FolderMoveIcon size={13} />
                    </button>
                    <button
                      type="button"
                      class="notes-card-delete"
                      title="Delete notebook"
                      aria-label={`Delete ${nb.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setPendingDelete(nb);
                      }}
                    >
                      <TrashLidIcon size={14} />
                    </button>
                  </div>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {showNewModal && (
        <div class="tactile-modal-backdrop" onClick={() => setShowNewModal(false)}>
          <div class="tactile-modal-card notes-new-modal" onClick={(e) => e.stopPropagation()}>
            <h3 class="notes-modal-title">New Notebook</h3>
            <form onSubmit={handleCreate}>
              <label class="notes-field-label">
                Title
                <input
                  type="text"
                  class="notes-text-input"
                  placeholder="e.g. JLPT N3 Grammar Notes"
                  value={title}
                  onInput={(e) => setTitle((e.target as HTMLInputElement).value)}
                  autoFocus
                />
              </label>

              <div class="notes-field-label">Paper Template</div>
              <div class="notes-template-grid">
                {TEMPLATE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={template === opt.id}
                    class={`notes-template-btn ${template === opt.id ? 'is-selected' : ''}`}
                    onClick={() => setTemplate(opt.id)}
                  >
                    <div class="notes-template-thumb-wrap">
                      <TemplateThumb template={opt.id} />
                    </div>
                    <div class="notes-template-info">
                      <strong>{opt.label}</strong>
                      <span>{opt.desc}</span>
                    </div>
                    {template === opt.id && (
                      <span class="notes-template-check" aria-hidden="true">
                        <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      </span>
                    )}
                  </button>
                ))}
              </div>

              <div class="notes-modal-actions">
                <button type="button" class="tactile-btn tactile-btn-ghost" onClick={() => setShowNewModal(false)}>
                  Cancel
                </button>
                <button type="submit" class="tactile-btn tactile-btn-primary">
                  Create Notebook
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {pendingDelete && (
        <div class="tactile-modal-backdrop" onClick={() => setPendingDelete(null)}>
          <div class="tactile-modal-card notes-delete-modal" onClick={(e) => e.stopPropagation()}>
            <h3 class="notes-modal-title">Delete Notebook?</h3>
            <p class="notes-delete-desc">
              This will remove <strong>{pendingDelete.title}</strong> ({pendingDelete.pageCount}{' '}
              {pendingDelete.pageCount === 1 ? 'page' : 'pages'}) and all its annotations.
            </p>
            <div class="notes-modal-actions">
              <button type="button" class="tactile-btn tactile-btn-ghost" onClick={() => setPendingDelete(null)}>
                Cancel
              </button>
              <button
                type="button"
                class="tactile-btn tactile-btn-primary"
                onClick={() => {
                  const target = pendingDelete;
                  setPendingDelete(null);
                  onDeleteNotebook(target);
                }}
              >
                Delete Notebook
              </button>
            </div>
          </div>
        </div>
      )}

      {showFolderModal && (
        <div class="tactile-modal-backdrop" onClick={() => setShowFolderModal(false)}>
          <div class="tactile-modal-card notes-new-modal" onClick={(e) => e.stopPropagation()}>
            <h3 class="notes-modal-title">
              {activeFolderId ? `New Subfolder in ${folderById.get(activeFolderId)?.name}` : 'New Folder'}
            </h3>
            <form onSubmit={handleCreateFolderSubmit}>
              <label class="notes-field-label">
                Folder Name
                <input
                  type="text"
                  class="notes-text-input"
                  placeholder="e.g. JLPT N3 Grammar"
                  value={folderName}
                  onInput={(e) => setFolderName((e.target as HTMLInputElement).value)}
                  autoFocus
                />
              </label>

              <div class="notes-field-label">Tag Color</div>
              <div class="notes-folder-color-row">
                {FOLDER_COLORS.map((fc) => (
                  <button
                    key={fc.id}
                    type="button"
                    class={`notes-folder-color-pill folder-pill-${fc.id} ${folderColor === fc.id ? 'is-selected' : ''}`}
                    onClick={() => setFolderColor(fc.id)}
                  >
                    <span class={`notes-folder-color-dot folder-dot-${fc.id}`} />
                    <span>{fc.label}</span>
                  </button>
                ))}
              </div>

              <div class="notes-modal-actions">
                <button type="button" class="tactile-btn tactile-btn-ghost" onClick={() => setShowFolderModal(false)}>
                  Cancel
                </button>
                <button type="submit" class="tactile-btn tactile-btn-primary">
                  Create Folder
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {renamingFolder && (
        <div class="tactile-modal-backdrop" onClick={() => setRenamingFolder(null)}>
          <div class="tactile-modal-card notes-delete-modal" onClick={(e) => e.stopPropagation()}>
            <h3 class="notes-modal-title">Rename Folder</h3>
            <form onSubmit={handleRenameSubmit}>
              <input
                type="text"
                class="notes-text-input"
                value={renameDraft}
                onInput={(e) => setRenameDraft((e.target as HTMLInputElement).value)}
                autoFocus
              />
              <div class="notes-modal-actions">
                <button type="button" class="tactile-btn tactile-btn-ghost" onClick={() => setRenamingFolder(null)}>
                  Cancel
                </button>
                <button type="submit" class="tactile-btn tactile-btn-primary">
                  Save Name
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {moveTarget && (
        <div class="tactile-modal-backdrop" onClick={() => setMoveTarget(null)}>
          <div class="tactile-modal-card notes-new-modal" onClick={(e) => e.stopPropagation()}>
            <h3 class="notes-modal-title">
              Move {moveTarget.kind === 'folder' ? `"${moveTarget.item.name}"` : `"${moveTarget.item.title}"`}
            </h3>
            <div class="notes-move-tree">
              <button
                type="button"
                class={`notes-move-option ${(moveTarget.kind === 'folder' ? (moveTarget.item.parentId || null) : (moveTarget.item.folderId || null)) === null ? 'is-current' : ''}`}
                onClick={() => {
                  if (moveTarget.kind === 'notebook') {
                    onMoveNotebook(moveTarget.item, null);
                  } else {
                    onMoveFolder(moveTarget.item, null);
                  }
                  setMoveTarget(null);
                }}
              >
                <FolderIcon size={14} />
                <span>Root (Notes Library)</span>
              </button>
              {buildFolderTree(
                null,
                1,
                moveTarget.kind === 'folder' ? getDescendantFolderIds(moveTarget.item.id) : undefined
              ).map(({ folder, depth }) => {
                const currentParent =
                  moveTarget.kind === 'folder' ? (moveTarget.item.parentId || null) : (moveTarget.item.folderId || null);
                return (
                  <button
                    key={folder.id}
                    type="button"
                    class={`notes-move-option ${currentParent === folder.id ? 'is-current' : ''}`}
                    style={{ paddingLeft: `${0.75 + depth * 1.1}rem` }}
                    onClick={() => {
                      if (moveTarget.kind === 'notebook') {
                        onMoveNotebook(moveTarget.item, folder.id);
                      } else {
                        onMoveFolder(moveTarget.item, folder.id);
                      }
                      setMoveTarget(null);
                    }}
                  >
                    <FolderIcon size={14} />
                    <span>{folder.name}</span>
                  </button>
                );
              })}
            </div>
            <div class="notes-modal-actions">
              <button type="button" class="tactile-btn tactile-btn-ghost" onClick={() => setMoveTarget(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingDeleteFolder && (
        <div class="tactile-modal-backdrop" onClick={() => setPendingDeleteFolder(null)}>
          <div class="tactile-modal-card notes-delete-modal" onClick={(e) => e.stopPropagation()}>
            <h3 class="notes-modal-title">Delete Folder?</h3>
            <p class="notes-delete-desc">
              Remove folder <strong>{pendingDeleteFolder.name}</strong>? Any notebooks or subfolders inside will be safely moved up to the parent folder.
            </p>
            <div class="notes-modal-actions">
              <button type="button" class="tactile-btn tactile-btn-ghost" onClick={() => setPendingDeleteFolder(null)}>
                Cancel
              </button>
              <button
                type="button"
                class="tactile-btn tactile-btn-primary"
                onClick={() => {
                  const target = pendingDeleteFolder;
                  setPendingDeleteFolder(null);
                  onDeleteFolder(target);
                }}
              >
                Delete Folder
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
