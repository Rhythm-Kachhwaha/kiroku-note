import { useState } from 'preact/hooks';

interface LookupDrawerProps {
  isOpen: boolean;
  apiClient: any;
  ocrText: string;
  ocrLoading: boolean;
  ocrTokens: Array<{ surface: string; base?: string; reading?: string; meaning?: string }>;
  onClose: () => void;
}

export function LookupDrawer({
  isOpen,
  apiClient,
  ocrText,
  ocrLoading,
  ocrTokens,
  onClose
}: LookupDrawerProps) {
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<any[]>([]);
  const [minedTerms, setMinedTerms] = useState<Set<string>>(new Set());
  const [statusMsg, setStatusMsg] = useState('');

  if (!isOpen) return null;

  const runSearch = async (term: string) => {
    const q = term.trim();
    if (!q || !apiClient) return;
    setQuery(q);
    setSearching(true);
    setStatusMsg('');
    try {
      const res = await apiClient.get(`/api/dictionary/lookup?q=${encodeURIComponent(q)}`);
      const entries = Array.isArray(res?.entries) ? res.entries : (Array.isArray(res?.results) ? res.results : []);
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
      await apiClient.post('/api/cards', {
        term: word,
        reading,
        meaning,
        sentence: sentence || ocrText || word,
        source: 'notes'
      });
      setMinedTerms(prev => new Set(prev).add(word));
      setStatusMsg(`Mined "${word}"`);
    } catch (err: any) {
      setStatusMsg(err?.message || 'Failed to mine word');
    }
  };

  return (
    <aside class="notes-lookup-drawer" aria-label="Vocab Search and Box OCR">
      <div class="notes-drawer-header">
        <span class="notes-drawer-title">Vocab &amp; OCR</span>
        <button type="button" class="tactile-btn tactile-btn-ghost tactile-btn-sm" onClick={onClose}>
          Close
        </button>
      </div>

      <form
        class="notes-search-form"
        onSubmit={(e) => {
          e.preventDefault();
          runSearch(query);
        }}
      >
        <input
          type="text"
          class="notes-search-input"
          placeholder="Search Japanese or English..."
          value={query}
          onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
        />
        <button type="submit" class="tactile-btn tactile-btn-primary tactile-btn-sm" disabled={searching}>
          {searching ? '...' : 'Search'}
        </button>
      </form>

      {(ocrLoading || ocrText) && (
        <div class="notes-ocr-section">
          <div class="notes-section-label">Box OCR Capture</div>
          {ocrLoading ? (
            <div class="notes-muted">Running OCR on selected region...</div>
          ) : (
            <>
              <div class="notes-ocr-text">{ocrText}</div>
              {ocrTokens.length > 0 && (
                <div class="notes-token-chips">
                  {ocrTokens.map((tok, idx) => (
                    <button
                      key={`${tok.surface}_${idx}`}
                      type="button"
                      class="notes-token-chip"
                      onClick={() => runSearch(tok.base || tok.surface)}
                    >
                      {tok.surface}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {statusMsg && <div class="notes-status-note">{statusMsg}</div>}

      <div class="notes-results-list">
        {results.map((entry, idx) => {
          const word = entry.word || entry.term || entry.expression || query;
          const reading = entry.reading || '';
          const meaning = Array.isArray(entry.meanings)
            ? entry.meanings.join('; ')
            : (entry.meaning || entry.gloss || '');
          const isMined = minedTerms.has(word);
          return (
            <div key={`${word}_${idx}`} class="notes-dict-card">
              <div class="notes-dict-head">
                <div>
                  <span class="notes-dict-word">{word}</span>
                  {reading && <span class="notes-dict-reading">{reading}</span>}
                </div>
                <button
                  type="button"
                  class={`tactile-btn tactile-btn-sm ${isMined ? 'tactile-btn-ghost' : 'tactile-btn-primary'}`}
                  disabled={isMined}
                  onClick={() => mineWord(word, reading, meaning)}
                >
                  {isMined ? 'Mined' : 'Mine'}
                </button>
              </div>
              {meaning && <div class="notes-dict-meaning">{meaning}</div>}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
