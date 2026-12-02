import { useEffect, useRef, useState } from 'preact/hooks';

interface LookupDrawerProps {
  isOpen: boolean;
  mode: 'vocab' | 'ocr';
  apiClient: any;
  ocrText: string;
  ocrLoading: boolean;
  ocrTokens: Array<{ surface: string; base?: string; reading?: string; meaning?: string }>;
  onStartBoxOcr: () => void;
  onModeChange: (mode: 'vocab' | 'ocr') => void;
  onClose: () => void;
}

interface ParsedSense {
  pos: string;
  gloss: string;
}

function extractSenses(entry: any): ParsedSense[] {
  if (Array.isArray(entry?.senses) && entry.senses.length > 0) {
    const out: ParsedSense[] = [];
    for (const s of entry.senses.slice(0, 4)) {
      const glossList = Array.isArray(s.glosses) ? s.glosses : (s.gloss ? [s.gloss] : []);
      const gloss = glossList.filter(Boolean).join('; ');
      if (!gloss) continue;
      const pos = Array.isArray(s.parts_of_speech)
        ? s.parts_of_speech.filter(Boolean).join(', ')
        : (s.parts_of_speech || '');
      out.push({ pos, gloss });
    }
    if (out.length > 0) return out;
  }

  if (Array.isArray(entry?.definitions) && entry.definitions.length > 0) {
    return entry.definitions.slice(0, 4).map((d: any) => ({
      pos: '',
      gloss: typeof d === 'string' ? d : (d?.gloss || d?.meaning || '')
    })).filter((s: ParsedSense) => Boolean(s.gloss));
  }

  if (Array.isArray(entry?.meanings) && entry.meanings.length > 0) {
    return entry.meanings.slice(0, 4).map((m: any) => ({
      pos: '',
      gloss: typeof m === 'string' ? m : (m?.gloss || m?.meaning || '')
    })).filter((s: ParsedSense) => Boolean(s.gloss));
  }

  const single = entry?.meaning || entry?.gloss || entry?.definition || '';
  if (single) return [{ pos: '', gloss: String(single) }];
  return [];
}

export function LookupDrawer({
  isOpen,
  mode,
  apiClient,
  ocrText,
  ocrLoading,
  ocrTokens,
  onStartBoxOcr,
  onModeChange,
  onClose,
  ocrSupported = true
}: LookupDrawerProps & { ocrSupported?: boolean }) {
  const effectiveMode = ocrSupported ? mode : 'vocab';
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<any[]>([]);
  const [minedTerms, setMinedTerms] = useState<Set<string>>(new Set());
  const [statusMsg, setStatusMsg] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isOpen && effectiveMode === 'vocab') {
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }
  }, [isOpen, effectiveMode]);

  if (!isOpen) return null;

  const runSearch = async (term: string) => {
    const q = term.trim();
    if (!q || !apiClient) return;
    setQuery(q);
    setSearching(true);
    setStatusMsg('');
    try {
      const hasJapanese = /[\u3040-\u30ff\u3400-\u9faf]/.test(q);
      let entries: any[] = [];

      if (hasJapanese) {
        const res = typeof apiClient.lookupDictionary === 'function'
          ? await apiClient.lookupDictionary(q)
          : await apiClient.request('/api/dictionary/lookup', { query: { term: q } });
        entries = Array.isArray(res?.entries) ? res.entries : (Array.isArray(res?.results) ? res.results : []);
        if (entries.length === 0 && res?.meaning) {
          entries = [{ expression: res.query || q, reading: res.reading || '', meaning: res.meaning }];
        }
      } else {
        const engRes = typeof apiClient.searchEnglishDictionary === 'function'
          ? await apiClient.searchEnglishDictionary(q)
          : await apiClient.request('/api/dictionary/search-english', { query: { query: q } });
        entries = Array.isArray(engRes) ? engRes : (Array.isArray(engRes?.entries) ? engRes.entries : (Array.isArray(engRes?.results) ? engRes.results : []));
        if (entries.length === 0 && typeof apiClient.lookupDictionary === 'function') {
          const fallback = await apiClient.lookupDictionary(q).catch(() => null);
          if (Array.isArray(fallback?.entries)) entries = fallback.entries;
        }
      }

      setResults(entries);
      if (entries.length === 0) setStatusMsg('No dictionary matches found.');
    } catch (err: any) {
      setStatusMsg(err?.message || 'Lookup failed');
    } finally {
      setSearching(false);
    }
  };

  const mineWord = async (word: string, reading = '', meaning = '', sentence = '') => {
    if (!apiClient || !word) return;
    try {
      let deckName = '';
      try {
        const stored = localStorage.getItem('kiroku.anki.default_deck') || localStorage.getItem('anki_deck');
        if (stored) deckName = stored;
      } catch (_) {}
      if (!deckName && typeof apiClient.request === 'function') {
        try {
          const settings = await apiClient.request('/api/settings').catch(() => null);
          deckName = settings?.anki_deck || settings?.default_deck || '';
        } catch (_) {}
      }
      const payload = {
        expression: word,
        reading: reading || word,
        meaning,
        example_sentence: sentence || ocrText || word,
        deck_name: deckName || 'Default',
        source_type: 'notes',
        tags: 'kiroku,notes'
      };
      if (typeof apiClient.saveAndSyncCard === 'function') {
        await apiClient.saveAndSyncCard(payload);
      } else {
        await apiClient.request('/api/cards/save', { method: 'POST', body: payload });
      }
      setMinedTerms((prev) => new Set(prev).add(word));
      setStatusMsg(`Added "${word}" to deck`);
    } catch (err: any) {
      setStatusMsg(err?.message || 'Failed to mine word');
    }
  };

  return (
    <aside class="notes-lookup-drawer" aria-label="Vocab Search and Box OCR">
      <div class="notes-drawer-header">
        <div class="notes-segmented-control" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={effectiveMode === 'vocab'}
            class={`notes-seg-btn ${effectiveMode === 'vocab' ? 'is-active' : ''}`}
            onClick={() => onModeChange('vocab')}
          >
            Vocab
          </button>
          {ocrSupported && (
            <button
              type="button"
              role="tab"
              aria-selected={effectiveMode === 'ocr'}
              class={`notes-seg-btn ${effectiveMode === 'ocr' ? 'is-active' : ''}`}
              onClick={() => onModeChange('ocr')}
            >
              OCR
            </button>
          )}
        </div>
        <button type="button" class="notes-drawer-close" onClick={onClose} aria-label="Close drawer">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>

      {effectiveMode === 'ocr' && (
        <div class="notes-ocr-section">
          <div class="notes-ocr-head-row">
            <div class="notes-section-label">Box OCR Capture</div>
            <button
              type="button"
              class="tactile-btn tactile-btn-ghost tactile-btn-sm"
              onClick={() => {
                onStartBoxOcr();
                if (typeof window !== 'undefined' && window.innerWidth <= 1024) {
                  onClose();
                }
              }}
            >
              Select Region
            </button>
          </div>
          {ocrLoading ? (
            <div class="notes-muted">Recognizing Japanese text...</div>
          ) : ocrText ? (
            <>
              <div class="notes-ocr-text">{ocrText}</div>
              {ocrTokens.length > 0 && (
                <div class="notes-token-chips">
                  {ocrTokens.map((tok, idx) => (
                    <button
                      key={`${tok.surface}_${idx}`}
                      type="button"
                      class="notes-token-chip"
                      onClick={() => {
                        onModeChange('vocab');
                        runSearch(tok.base || tok.surface);
                      }}
                    >
                      {tok.surface}
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div class="notes-muted">
              Drag a box over handwritten kanji or PDF text to extract and look up words.
            </div>
          )}
        </div>
      )}

      {effectiveMode === 'vocab' && (
        <form
          class="notes-search-form"
          onSubmit={(e) => {
            e.preventDefault();
            runSearch(query);
          }}
        >
          <input
            ref={searchInputRef}
            type="text"
            class="notes-search-input"
            placeholder="Japanese or English..."
            value={query}
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          />
          <button type="submit" class="tactile-btn tactile-btn-primary tactile-btn-sm" disabled={searching}>
            {searching ? '...' : 'Search'}
          </button>
        </form>
      )}

      {statusMsg && <div class="notes-status-note">{statusMsg}</div>}

      {effectiveMode === 'vocab' && results.length === 0 && !statusMsg && !searching && (
        <div class="notes-drawer-empty">
          Look up kanji, kana, or English words and mine them directly to your study deck.
        </div>
      )}

      <div class="notes-results-list">
        {results.map((entry, idx) => {
          const word = entry.word || entry.term || entry.expression || query;
          const reading = entry.reading || '';
          const senses = extractSenses(entry);
          const flatMeaning = senses.map((s) => s.gloss).join('; ');
          const isMined = minedTerms.has(word);
          return (
            <div key={`${word}_${idx}`} class="notes-dict-card">
              <div class="notes-dict-head">
                <div class="notes-dict-term-wrap">
                  <span class="notes-dict-word">{word}</span>
                  {reading && reading !== word && (
                    <span class="notes-dict-reading">{reading}</span>
                  )}
                </div>
                <button
                  type="button"
                  class={`notes-mine-btn ${isMined ? 'is-mined' : ''}`}
                  disabled={isMined}
                  onClick={() => mineWord(word, reading, flatMeaning)}
                >
                  {isMined ? 'Mined' : '+ Mine'}
                </button>
              </div>
              {senses.length > 0 && (
                <ol class="notes-dict-senses">
                  {senses.map((s, sIdx) => (
                    <li key={sIdx} class="notes-dict-sense-item">
                      {s.pos && <span class="notes-dict-pos">({s.pos}) </span>}
                      <span>{s.gloss}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
