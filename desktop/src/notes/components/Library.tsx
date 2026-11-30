import { useRef, useState } from 'preact/hooks';
import type { Notebook, PaperTemplate } from '../types';
import { ImportPdfIcon, PlusRotateIcon, SyncIcon, TrashLidIcon } from './AnimatedIcons';

interface LibraryProps {
  notebooks: Notebook[];
  syncing: boolean;
  errorMsg?: string;
  onSync: () => void;
  onCreateNotebook: (title: string, template: PaperTemplate) => void;
  onImportPdf: (file: File) => void;
  onOpenNotebook: (notebook: Notebook) => void;
  onDeleteNotebook: (notebook: Notebook) => void;
}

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
  syncing,
  errorMsg,
  onSync,
  onCreateNotebook,
  onImportPdf,
  onOpenNotebook,
  onDeleteNotebook
}: LibraryProps) {
  const [showNewModal, setShowNewModal] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<Notebook | null>(null);
  const [title, setTitle] = useState('');
  const [template, setTemplate] = useState<PaperTemplate>('lined');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleCreate = (e: Event) => {
    e.preventDefault();
    const clean = title.trim() || 'Untitled Note';
    onCreateNotebook(clean, template);
    setTitle('');
    setShowNewModal(false);
  };

  return (
    <div class="notes-library-shell">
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
            class={`tactile-btn tactile-btn-ghost tactile-btn-sm ${syncing ? 'is-syncing' : ''}`}
            onClick={onSync}
            disabled={syncing}
          >
            <SyncIcon size={14} />
            <span>{syncing ? 'Syncing...' : 'Sync Cloud'}</span>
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
            accept="application/pdf,.pdf"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = (e.target as HTMLInputElement).files?.[0];
              if (file) onImportPdf(file);
              (e.target as HTMLInputElement).value = '';
            }}
          />
        </div>
      </header>

      {errorMsg && (
        <div class="notes-error-banner" role="alert">
          {errorMsg}
        </div>
      )}

      {notebooks.length === 0 ? (
        <div class="notes-empty-state">
          <div class="notes-empty-preview-row" aria-hidden="true">
            <TemplateThumb template="lined" />
            <TemplateThumb template="grid" />
            <TemplateThumb template="dotted" />
          </div>
          <div class="notes-empty-title">No notebooks yet</div>
          <p class="notes-empty-sub">
            Create a Lined, Grid, Dotted, or Blank notebook, or import a Japanese PDF textbook to annotate and mine.
          </p>
          <div class="notes-empty-cta">
            <button type="button" class="tactile-btn tactile-btn-primary" onClick={() => setShowNewModal(true)}>
              Create First Notebook
            </button>
            <button type="button" class="tactile-btn tactile-btn-ghost" onClick={() => fileInputRef.current?.click()}>
              Import PDF
            </button>
          </div>
        </div>
      ) : (
        <div class="notes-grid">
          {notebooks.map((nb) => (
            <article
              key={nb.id}
              class="notes-card"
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
    </div>
  );
}
