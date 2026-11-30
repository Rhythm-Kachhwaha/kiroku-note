import { useRef, useState } from 'preact/hooks';
import type { Notebook, PaperTemplate } from '../types';

interface LibraryProps {
  notebooks: Notebook[];
  syncing: boolean;
  onSync: () => void;
  onCreateNotebook: (title: string, template: PaperTemplate) => void;
  onImportPdf: (file: File) => void;
  onOpenNotebook: (notebook: Notebook) => void;
  onDeleteNotebook: (notebook: Notebook) => void;
}

const TEMPLATE_OPTIONS: Array<{ id: PaperTemplate; label: string; desc: string }> = [
  { id: 'lined', label: 'Lined', desc: 'Ruled study pages with margin' },
  { id: 'grid', label: 'Grid', desc: 'Kanji & diagram square grid' },
  { id: 'dotted', label: 'Dotted', desc: 'Minimal dot-grid layout' },
  { id: 'blank', label: 'Blank', desc: 'Clean unruled canvas' }
];

export function Library({
  notebooks,
  syncing,
  onSync,
  onCreateNotebook,
  onImportPdf,
  onOpenNotebook,
  onDeleteNotebook
}: LibraryProps) {
  const [showNewModal, setShowNewModal] = useState(false);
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
        <div class="notes-brand-title">
          <span class="notes-title-en">NOTES</span>
          <span class="notes-title-jp">ノート</span>
        </div>

        <div class="notes-library-actions">
          <button
            type="button"
            class={`tactile-btn tactile-btn-ghost tactile-btn-sm ${syncing ? 'is-syncing' : ''}`}
            onClick={onSync}
            disabled={syncing}
          >
            {syncing ? 'Syncing...' : 'Sync Cloud'}
          </button>
          <button
            type="button"
            class="tactile-btn tactile-btn-ghost tactile-btn-sm"
            onClick={() => fileInputRef.current?.click()}
          >
            Import PDF
          </button>
          <button
            type="button"
            class="tactile-btn tactile-btn-primary tactile-btn-sm"
            onClick={() => setShowNewModal(true)}
          >
            + New Notebook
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

      {notebooks.length === 0 ? (
        <div class="notes-empty-state">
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
              <div class={`notes-card-preview template-${nb.template}`}>
                <span class="notes-card-badge">{nb.hasPdf ? 'PDF' : nb.template.toUpperCase()}</span>
              </div>
              <div class="notes-card-meta">
                <div class="notes-card-title">{nb.title}</div>
                <div class="notes-card-sub">
                  <span>{nb.pageCount} {nb.pageCount === 1 ? 'page' : 'pages'}</span>
                  <button
                    type="button"
                    class="notes-card-delete"
                    title="Delete notebook"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteNotebook(nb);
                    }}
                  >
                    Delete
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
                    class={`notes-template-btn ${template === opt.id ? 'is-selected' : ''}`}
                    onClick={() => setTemplate(opt.id)}
                  >
                    <strong>{opt.label}</strong>
                    <span>{opt.desc}</span>
                  </button>
                ))}
              </div>

              <div class="notes-modal-actions">
                <button type="button" class="tactile-btn tactile-btn-ghost" onClick={() => setShowNewModal(false)}>
                  Cancel
                </button>
                <button type="submit" class="tactile-btn tactile-btn-primary">
                  Create
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
