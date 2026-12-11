/**
 * Kiroku Note Desktop — API Client
 * Centralized communication with local FastAPI backend via IPC proxy (kiroku:api:request)
 * eliminating browser CORS restrictions under file:// protocol.
 */

export class ApiClient {
  constructor() {
    this._backendInfo = null;
    this._dictLookupCache = new Map();
    this._conjugationsCache = new Map();
    this._pendingLookups = new Map();
  }

  async getBackendInfo() {
    if (this._backendInfo) return this._backendInfo;
    if (typeof window !== 'undefined' && window.desktopAPI?.getBackendInfo) {
      try {
        this._backendInfo = await window.desktopAPI.getBackendInfo();
        return this._backendInfo;
      } catch (err) {
        console.debug('[ApiClient] getBackendInfo fallback:', err);
      }
    }
    return { host: '127.0.0.1', port: 21828 };
  }

  async request(endpoint, options = {}) {
    if (typeof endpoint === 'object' && endpoint !== null) {
      options = endpoint;
      endpoint = options.path || options.url || '';
    }
    const method = (options.method || 'GET').toUpperCase();

    // In Electron Desktop runtime, always route through main process IPC proxy:
    if (typeof window !== 'undefined' && window.desktopAPI?.api?.request) {
      const res = await window.desktopAPI.api.request({
        method,
        path: endpoint,
        query: options.query,
        body: options.body,
        headers: options.headers,
        timeoutMs: options.timeoutMs
      });

      if (!res.success) {
        const errorData = res.data || res.error || {};
        const message = errorData.detail || errorData.message || res.error?.message || `HTTP ${res.status || 500}`;
        const err = new Error(message);
        err.status = res.status || 500;
        err.data = errorData;
        throw err;
      }

      this._notifyMutation(method, endpoint, options);
      return res.data;
    }

    // Direct HTTP fallback (e.g. Node tests / standalone browser fallback)
    const isRemoteWeb = typeof window !== 'undefined' &&
      window.location?.origin &&
      window.location.protocol.startsWith('http') &&
      window.location.hostname !== 'localhost' &&
      window.location.hostname !== '127.0.0.1';

    let url;
    if (isRemoteWeb) {
      // Remote web / PWA origin: use same-origin URL to prevent Private Network Access (localhost) prompt
      url = `${window.location.origin}${endpoint}`;
    } else {
      const info = await this.getBackendInfo();
      const port = info.port || 21828;
      const host = info.host || '127.0.0.1';
      url = `http://${host}:${port}${endpoint}`;
    }
    if (options.query) {
      const qs = new URLSearchParams(options.query).toString();
      if (qs) {
        url += (url.includes('?') ? '&' : '?') + qs;
      }
    }

    const headers = {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      ...(options.headers || {})
    };

    if (!headers['Authorization'] && !headers['authorization'] && typeof localStorage !== 'undefined') {
      try {
        let savedToken = (localStorage.getItem('kiroku_auth_token') || localStorage.getItem('token') || '').replace(/^"|"$/g, '').trim();
        if (!savedToken) {
          const sessionRaw = localStorage.getItem('kiroku_auth_session');
          if (sessionRaw) {
            const session = JSON.parse(sessionRaw);
            if (session?.token) savedToken = String(session.token).trim();
          }
        }
        if (savedToken) {
          headers['Authorization'] = `Bearer ${savedToken}`;
        }
      } catch (_) {}
    }

    let fetchBody = undefined;
    if (options.body !== undefined && options.body !== null) {
      fetchBody = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
    }

    const response = await fetch(url, {
      method,
      headers,
      body: fetchBody
    });

    if (response.status === 401 && isRemoteWeb && !options._retriedAuth && endpoint !== '/auth/me') {
      const recoveredToken = await this._recoverWebAuth();
      if (recoveredToken) {
        return this.request(endpoint, {
          ...options,
          _retriedAuth: true,
          headers: {
            ...(options.headers || {}),
            Authorization: `Bearer ${recoveredToken}`,
          },
        });
      }
    }

    if (!response.ok) {
      let errorData = {};
      try {
        errorData = await response.json();
      } catch (err) {
        console.debug('[ApiClient] getBackendInfo fallback:', err);
      }
      const message = errorData.detail || errorData.message || `HTTP ${response.status} ${response.statusText}`;
      const err = new Error(message);
      err.status = response.status;
      err.data = errorData;
      throw err;
    }

    const contentType = (response.headers?.get('content-type') || '').toLowerCase();
    let data;
    if (contentType.includes('application/json')) {
      data = await response.json();
    } else {
      const text = await response.text();
      const trimmed = text ? text.trimStart() : '';
      if (trimmed.startsWith('<!DOCTYPE') || trimmed.startsWith('<html') || contentType.includes('text/html')) {
        throw new Error(`Service temporarily unavailable (HTTP ${response.status}). Please retry in a few seconds.`);
      }
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          data = JSON.parse(text);
        } catch (_) {
          data = text;
        }
      } else {
        data = text;
      }
    }
    this._notifyMutation(method, endpoint, options);
    return data;
  }

  async _recoverWebAuth() {
    if (this._authRecoveryPromise) {
      return this._authRecoveryPromise;
    }
    this._authRecoveryPromise = (async () => {
      try {
        const res = await fetch(`${window.location.origin}/auth/me`, {
          headers: { 'Accept': 'application/json' },
        });
        if (res.ok) {
          const data = await res.json().catch(() => null);
          if (data?.authenticated && data?.token) {
            try {
              if (typeof localStorage !== 'undefined') {
                localStorage.setItem('kiroku_auth_token', data.token);
                if (data.user) {
                  localStorage.setItem('kiroku:auth-user', JSON.stringify(data.user));
                  localStorage.setItem('kiroku_auth_session', JSON.stringify({ token: data.token, user: data.user }));
                }
              }
              if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && data.user) {
                window.dispatchEvent(new window.CustomEvent('kiroku:auth-changed', { detail: { user: data.user } }));
              }
            } catch (_) {}
            return data.token;
          }
        } else if (res.status === 401) {
          try {
            if (typeof localStorage !== 'undefined') {
              localStorage.removeItem('kiroku:auth-user');
              localStorage.removeItem('kiroku_auth_token');
              localStorage.removeItem('kiroku_auth_session');
              localStorage.removeItem('token');
            }
            if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
              window.dispatchEvent(new window.CustomEvent('kiroku:auth-changed', { detail: { user: null } }));
            }
          } catch (_) {}
        }
      } catch (_) {}
      return null;
    })();
    try {
      return await this._authRecoveryPromise;
    } finally {
      this._authRecoveryPromise = null;
    }
  }

  _notifyMutation(method, endpoint, options = {}) {
    if (options?.skipMutationNotify) return;
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      const isMutation = ['POST', 'PUT', 'DELETE', 'PATCH'].includes(method);
      const nonMutatingEndpoints = [
        '/cloud/sync',
        '/cloud/pull',
        '/api/tokenize',
        '/api/grammar/analyze',
        '/api/subtitle/annotate',
        '/api/llm/test',
        '/api/link/primer',
        '/api/link/episodes/sync',
        '/api/ocr/',
        '/api/manga/ticket',
        '/api/user/progress/'
      ];
      const isSyncOp = nonMutatingEndpoints.some(ep => endpoint.includes(ep));
      if (isMutation && !isSyncOp) {
        window.dispatchEvent(new CustomEvent('kiroku:data-changed', {
          detail: { method, endpoint }
        }));
      }
    }
  }

  // Link & Anime Media Endpoints
  async getLinkSeries(mediaType = null) {
    const query = mediaType ? { media_type: mediaType } : undefined;
    return this.request('/api/link/series', { query });
  }

  async getSeriesCards(seriesName) {
    return this.request(`/api/link/series/${encodeURIComponent(seriesName)}/cards`);
  }

  async updateSeriesCategory(seriesName, mediaType) {
    return this.request(`/api/link/series/${encodeURIComponent(seriesName)}/category`, {
      method: 'PUT',
      body: { media_type: mediaType }
    });
  }

  async getEpisodePrimer(cueHash, learnerLevel = null) {
    const query = learnerLevel ? { learner_level: learnerLevel } : undefined;
    return this.request(`/api/link/primer/${encodeURIComponent(cueHash)}`, { query });
  }

  async getEpisodeInspector(cueHash, learnerLevel = null) {
    const query = learnerLevel ? { learner_level: learnerLevel } : undefined;
    return this.request(`/api/link/episodes/${encodeURIComponent(cueHash)}/inspect`, { query });
  }

  // System Health
  async getHealth() {
    return this.request('/api/health');
  }

  // Cards & Stats
  async getCardStats() {
    return this.request('/api/cards/stats');
  }

  async getCardsMetrics() {
    return this.getCardStats();
  }

  async getCards(params = {}) {
    return this.request('/api/cards', { query: params });
  }

  async getCard(id) {
    return this.request(`/api/cards/${encodeURIComponent(id)}`);
  }

  async saveCard(cardData) {
    return this.request('/api/cards/save', {
      method: 'POST',
      body: cardData
    });
  }

  async clearCardImage(cardId) {
    return this.request(`/api/cards/${encodeURIComponent(cardId)}/clear-image`, {
      method: 'POST'
    });
  }

  /**
   * Persist card to SQLite first, then immediately attempt Anki sync.
   * Never drops the saved card if Anki is offline.
   */
  async saveAndSyncCard(cardData) {
    const saved = await this.saveCard(cardData);
    if (saved && saved.id && typeof saved.id === 'number') {
      try {
        const synced = await this.syncCard(saved.id);
        return {
          ...saved,
          sync_status: synced?.sync_status || saved.sync_status,
          anki_note_id: synced?.anki_note_id ?? saved.anki_note_id,
          sync_error: synced?.error || saved.sync_error,
        };
      } catch (syncErr) {
        return {
          ...saved,
          sync_status: saved.sync_status || 'pending',
          sync_error: syncErr?.message || 'Anki sync pending',
        };
      }
    }
    return saved;
  }

  // Backward compatibility alias for saveCard
  async createCard(cardData) {
    return this.saveCard(cardData);
  }

  async deleteCard(id) {
    return this.request(`/api/cards/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    });
  }

  async syncCard(id) {
    return this.request(`/api/cards/${encodeURIComponent(id)}/sync`, {
      method: 'POST'
    });
  }

  async syncAllPendingCards() {
    return this.request('/api/cards/sync-all', {
      method: 'POST',
      timeout: 120000
    });
  }

  async bulkSyncCards(cardIds) {
    return this.request('/api/cards/bulk-sync', {
      method: 'POST',
      body: { card_ids: cardIds },
      timeout: 60000
    });
  }

  async bulkDeleteCards(cardIds) {
    return this.request('/api/cards/bulk', {
      method: 'DELETE',
      body: { card_ids: cardIds }
    });
  }

  async bulkUpdateDeck(cardIds, deckName) {
    return this.request('/api/cards/bulk-deck', {
      method: 'POST',
      body: { card_ids: cardIds, deck_name: deckName }
    });
  }

  async exportCards(format = 'csv') {
    return this.request('/api/cards/export', { query: { format } });
  }

  // AnkiConnect Integration
  async getAnkiDecks() {
    return this.request('/api/anki/decks');
  }

  async getAnkiModels() {
    return this.request('/api/anki/models');
  }

  async getAnkiStatus(url = null) {
    const query = url ? { url } : undefined;
    return this.request('/api/anki/status', { query });
  }

  async getYomitanStatus() {
    return this.request('/api/yomitan/dictionaries');
  }

  // Dictionary & Capture
  async lookupDictionary(term, opts = {}) {
    if (!term || !term.trim()) return { query: term, entries: [] };
    const cleanTerm = term.trim();
    if (this._dictLookupCache.has(cleanTerm)) {
      return this._dictLookupCache.get(cleanTerm);
    }
    if (!opts.signal && this._pendingLookups.has(cleanTerm)) {
      return this._pendingLookups.get(cleanTerm);
    }
    const promise = (async () => {
      try {
        const res = await this.request('/api/dictionary/lookup', {
          query: { term: cleanTerm },
          signal: opts.signal,
        });
        if (res && (res.entries?.length || res.meaning)) {
          if (this._dictLookupCache.size > 500) {
            const firstKey = this._dictLookupCache.keys().next().value;
            this._dictLookupCache.delete(firstKey);
          }
          this._dictLookupCache.set(cleanTerm, res);
        }
        return res;
      } finally {
        this._pendingLookups.delete(cleanTerm);
      }
    })();
    if (!opts.signal) {
      this._pendingLookups.set(cleanTerm, promise);
    }
    return promise;
  }

  async captureText(text, options = {}) {
    try {
      const res = await this.request('/api/capture', {
        method: 'POST',
        body: { text, ...options }
      });
      if (res && (res.meaning || (res.entries && res.entries.length) || (res.dictionary_entries && res.dictionary_entries.length))) {
        return res;
      }
      const lookup = await this.lookupDictionary(text).catch(() => null);
      if (lookup && Array.isArray(lookup.entries) && lookup.entries.length > 0) {
        return {
          ...res,
          expression: lookup.query || text,
          reading: lookup.reading || res?.reading || '',
          meaning: lookup.meaning || res?.meaning || '',
          entries: lookup.entries,
          dictionary_entries: lookup.entries,
          kanji_entries: lookup.kanji || res?.kanji_entries || []
        };
      }
      return res;
    } catch (err) {
      try {
        const lookup = await this.lookupDictionary(text);
        if (lookup && Array.isArray(lookup.entries) && lookup.entries.length > 0) {
          return {
            expression: lookup.query || text,
            reading: lookup.reading || '',
            meaning: lookup.meaning || '',
            entries: lookup.entries,
            dictionary_entries: lookup.entries,
            kanji_entries: lookup.kanji || []
          };
        }
      } catch (_) {}
      throw err;
    }
  }

  async searchEnglishDictionary(query, opts = {}) {
    if (!query || !query.trim()) return [];
    return this.request('/api/dictionary/search-english', {
      query: { query: query.trim() },
      signal: opts.signal,
    });
  }

  async annotateText(text, learnerLevel = null) {
    return this.request('/api/subtitle/annotate', {
      method: 'POST',
      body: {
        cues: [{ id: 1, text: text || '' }],
        learner_level: learnerLevel
      }
    });
  }

  // Known Words
  async getKnownWords() {
    return this.request('/api/known-words');
  }

  async _getCloudAuthToken() {
    try {
      if (typeof window !== 'undefined' && window.desktopAPI?.auth?.getSession) {
        const session = await window.desktopAPI.auth.getSession().catch(() => null);
        if (session?.token) return String(session.token).trim();
      }
      if (typeof window !== 'undefined' && typeof window.kirokuCloudAuth?.getToken === 'function') {
        const t = window.kirokuCloudAuth.getToken();
        if (t) return String(t).trim();
      }
      if (typeof localStorage !== 'undefined') {
        let saved = (
          localStorage.getItem('kiroku_auth_token') ||
          localStorage.getItem('kiroku_cloud_token') ||
          localStorage.getItem('token') ||
          ''
        ).replace(/^"|"$/g, '').trim();
        if (saved) return saved;
        for (const key of ['kiroku_auth_session', 'kiroku:auth-user']) {
          const raw = localStorage.getItem(key);
          if (raw) {
            try {
              const parsed = JSON.parse(raw);
              if (parsed?.token) return String(parsed.token).trim();
            } catch (_) {}
          }
        }
      }
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        const data = await chrome.storage.local.get(['kiroku_auth_token', 'kiroku.cloud.auth_token']).catch(() => ({}));
        const t = data?.kiroku_auth_token || data?.['kiroku.cloud.auth_token'];
        if (t) return String(t).trim();
      }
    } catch (_) {}
    return '';
  }

  _syncKnownWordsToCloud(path, method, body = null) {
    (async () => {
      try {
        if (typeof window === 'undefined' || !window.desktopAPI?.api?.request) return;
        const token = await this._getCloudAuthToken();
        if (!token || typeof fetch !== 'function') return;
        const workerUrl = (typeof localStorage !== 'undefined' && localStorage.getItem('kiroku_worker_url')) || 'https://kiroku-note.rhythmkach.workers.dev';
        const opts = {
          method,
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          }
        };
        if (body !== null) opts.body = JSON.stringify(body);
        await fetch(`${workerUrl.replace(/\/+$/, '')}${path}`, opts);
      } catch (_) {}
    })();
  }

  async markKnownWord(word) {
    const res = await this.request('/api/known-words/mark', {
      method: 'POST',
      body: { word }
    });
    this._syncKnownWordsToCloud('/api/known-words/mark', 'POST', { word });
    return res;
  }

  async unmarkKnownWord(word) {
    const res = await this.request(`/api/known-words/mark/${encodeURIComponent(word)}`, {
      method: 'DELETE'
    });
    this._syncKnownWordsToCloud(`/api/known-words/mark/${encodeURIComponent(word)}`, 'DELETE');
    return res;
  }

  // Vocab Inventory
  async getVocabInventory(params = {}) {
    return this.request('/api/vocab/inventory', { query: params });
  }

  async getVerbConjugations(expression, reading = '', categories = []) {
    const key = `${expression}_${reading}_${Array.isArray(categories) ? categories.join(',') : ''}`;
    if (this._conjugationsCache.has(key)) {
      return this._conjugationsCache.get(key);
    }
    const query = { expression };
    if (reading) query.reading = reading;
    if (Array.isArray(categories) && categories.length > 0) {
      query.categories = categories.join(',');
    }
    const res = await this.request('/api/vocab/conjugations', { query });
    if (res && res.is_verb) {
      if (this._conjugationsCache.size > 500) {
        const firstKey = this._conjugationsCache.keys().next().value;
        this._conjugationsCache.delete(firstKey);
      }
      this._conjugationsCache.set(key, res);
    }
    return res;
  }

  async bulkSetWordStates(expressions, state) {
    const res = await this.request('/api/vocab/inventory/bulk-state', {
      method: 'POST',
      body: { expressions, state }
    });
    this._syncKnownWordsToCloud('/api/vocab/inventory/bulk-state', 'POST', { expressions, state });
    return res;
  }

  async createWordSet(payload) {
    return this.request('/api/vocab-practice/word-sets', {
      method: 'POST',
      body: payload
    });
  }

  // Grammar Studio
  async analyzeGrammar(sentence) {
    return this.request('/api/grammar/analyze', {
      method: 'POST',
      body: { sentence }
    });
  }

  async getGrammarStats() {
    return this.request('/api/grammar/stats');
  }

  async getGrammarPoints(level = '') {
    const query = level ? { level } : {};
    return this.request('/api/grammar/points', { query });
  }

  async getGrammarSyllabus(params = {}) {
    return this.request('/api/grammar/syllabus', { query: params });
  }

  async updateGrammarPoint(patternKey, data) {
    const res = await this.request(`/api/grammar/points/${encodeURIComponent(patternKey)}`, {
      method: 'PATCH',
      body: data
    });
    this._syncKnownWordsToCloud(`/api/grammar/points/${encodeURIComponent(patternKey)}`, 'PATCH', data);
    return res;
  }

  async getGrammarEncounters(patternKey) {
    return this.request(`/api/grammar/points/${encodeURIComponent(patternKey)}/encounters`);
  }

  async getGrammarPointCard(patternKey) {
    return this.request(`/api/grammar/points/${encodeURIComponent(patternKey)}/card`);
  }

  async getGrammarRoadmapFlow() {
    return this.request('/api/grammar/roadmap/flow');
  }

  async getGrammarConceptualHubs() {
    return this.request('/api/grammar/roadmap/hubs');
  }

  async getGrammarDrillSession(params = {}) {
    return this.request('/api/grammar/drills/session', { query: params });
  }

  async verifyGrammarDrill(body) {
    const res = await this.request('/api/grammar/drills/verify', {
      method: 'POST',
      body
    });
    this._syncKnownWordsToCloud('/api/grammar/drills/verify', 'POST', body);
    return res;
  }

  // Kanji
  async searchKanji(query) {
    return this.request('/api/kanji/search', { query: { q: query } });
  }

  async getKanjiStrokes(character) {
    return this.request(`/api/kanji/strokes/${encodeURIComponent(character)}`, {
      headers: { Accept: 'image/svg+xml, application/json, text/plain' }
    });
  }

  async getKanjiDetails(character) {
    return this.request(`/api/kanji/details/${encodeURIComponent(character)}`);
  }

  async getKanjiCompounds(character, params = {}) {
    return this.request(`/api/kanji/compounds/${encodeURIComponent(character)}`, { query: params });
  }

  async browseKanji(params = {}) {
    return this.request('/api/kanji/browse', { query: params });
  }

  async getKanjiStudyList(params = {}) {
    return this.request('/api/kanji/study-list', { query: params });
  }

  async addCustomCompound(payload) {
    return this.request('/api/kanji/compounds/custom', {
      method: 'POST',
      body: payload
    });
  }

  async deleteCustomCompound(compoundId) {
    return this.request(`/api/kanji/compounds/custom/${encodeURIComponent(compoundId)}`, {
      method: 'DELETE'
    });
  }

  // LLM
  async getLlmConfig() {
    return this.request('/api/llm/config');
  }

  async updateLlmConfig(config) {
    return this.request('/api/llm/config', {
      method: 'PUT',
      body: config
    });
  }

  async testLlm(prompt) {
    return this.request('/api/llm/test', {
      method: 'POST',
      body: { prompt }
    });
  }

  async getLlmStatus() {
    return this.request('/api/llm/status');
  }

  // OCR
  async getOcrStatus() {
    return this.request('/api/ocr/status');
  }

  async startOcr() {
    return this.request('/api/ocr/start', { method: 'POST' });
  }

  async stopOcr() {
    return this.request('/api/ocr/stop', { method: 'POST' });
  }

  // Learner Settings & Study Progress
  async getLearnerSettings() {
    return this.request('/api/learner');
  }

  async updateLearnerSettings(data) {
    return this.request('/api/learner', {
      method: 'PUT',
      body: data
    });
  }

  async getVocabCoverage() {
    return this.request('/api/vocab/coverage');
  }

  async getVocabGaps(level = null, limit = 50) {
    const query = {};
    if (level) query.level = level;
    if (limit) query.limit = limit;
    return this.request('/api/vocab/gaps', { query });
  }

  async getTransitivePairs(params = {}) {
    return this.request('/api/vocab-practice/transitive-pairs', { query: params });
  }

  async getGapBreakdown(level = 'N4', limitPerCategory = 40) {
    return this.request('/api/vocab-practice/gap-breakdown', {
      query: { level, limit_per_category: limitPerCategory }
    });
  }

  async getKeigo(params = {}) {
    return this.request('/api/vocab-practice/keigo', { query: params });
  }

  async getDailyWord(params = {}) {
    return this.request('/api/vocab/daily-word', { query: params });
  }

  async getSeenKanji() {
    return this.request('/api/kanji/seen');
  }

  // Phase 5 Anti-Grind Study Modes (Sentence Scramble & Audio Shadowing)
  async startStudyModeSession(mode, targetCount = 5) {
    return this.request('/api/study-modes/sessions', {
      method: 'POST',
      body: { mode, target_count: targetCount }
    });
  }

  async getStudyModeSession(sessionId) {
    return this.request(`/api/study-modes/sessions/${encodeURIComponent(sessionId)}`);
  }

  async revealStudyModeItem(sessionId, itemIndex) {
    return this.request(`/api/study-modes/sessions/${encodeURIComponent(sessionId)}/reveal`, {
      method: 'POST',
      body: { item_index: itemIndex }
    });
  }

  async submitStudyModeAnswer(sessionId, itemIndex, userAnswer) {
    return this.request(`/api/study-modes/sessions/${encodeURIComponent(sessionId)}/answer`, {
      method: 'POST',
      body: { item_index: itemIndex, user_answer: userAnswer }
    });
  }

  async completeStudyModeSession(sessionId) {
    return this.request(`/api/study-modes/sessions/${encodeURIComponent(sessionId)}/complete`, {
      method: 'POST'
    });
  }

  async getStudyModesConsistency() {
    return this.request('/api/study-modes/consistency');
  }

  // Japanese Morphological Tokenization (Desktop/Sudachi Backend First, Offline Segmenter Fallback)
  async tokenize(text, mode = 'C', options = {}) {
    if (!text || typeof text !== 'string') return { tokens: [] };
    const trimmed = text.trim();
    if (!trimmed) return { tokens: [] };
    const merge = Boolean(options?.merge);

    // 1. Try desktopAPI or webAPI tokenize if platform defines it
    if (typeof window !== 'undefined' && window.desktopAPI?.tokenize) {
      try {
        const res = await window.desktopAPI.tokenize(trimmed, mode, options);
        if (res && Array.isArray(res.tokens) && res.tokens.length > 0) return res;
      } catch (_) {}
    }

    // 2. Try local / remote SudachiPy backend (/api/tokenize)
    try {
      const apiRes = await this.request('/api/tokenize', {
        method: 'POST',
        body: merge ? { text: trimmed, mode, merge: true } : { text: trimmed, mode },
        timeoutMs: 25000
      });
      if (apiRes && Array.isArray(apiRes.tokens) && apiRes.tokens.length > 0) {
        return apiRes;
      }
    } catch (_) {}

    // 3. Try real Sudachi WASM worker if loaded (no regex/rule-based fallback)
    try {
      const wasmMod = await import('../lib/wasm/sudachi_tokenizer.js');
      if (wasmMod && typeof wasmMod.tokenize === 'function') {
        const wasmRes = await wasmMod.tokenize(trimmed, mode);
        if (wasmRes && Array.isArray(wasmRes.tokens) && wasmRes.tokens.length > 0 && wasmRes.source === 'sudachi_wasm') {
          return wasmRes;
        }
      }
    } catch (_) {}

    return { tokens: [] };
  }

  // Smart Cloud Progress Sync (Turso pure references)
  async syncUserProgress(batchPayload = {}) {
    const res = await this.request('/api/user/progress/sync', {
      method: 'POST',
      body: batchPayload
    });
    this._syncKnownWordsToCloud('/api/user/progress/sync', 'POST', batchPayload);
    return res;
  }

  async getUserProgressSummary() {
    return this.request('/api/user/progress/summary');
  }

  async getDueVocabCards(limit = 50, hydrate = true) {
    return this.request('/api/user/progress/vocab/due', {
      query: { limit, hydrate: String(hydrate) }
    });
  }

  async syncAnimePlayback(seriesId, episodeNumber, positionMs, durationMs, completed = false, minedCount = 0) {
    return this.request('/api/user/progress/anime', {
      method: 'POST',
      body: {
        series_id: seriesId,
        episode_number: episodeNumber,
        last_position_ms: positionMs,
        duration_ms: durationMs,
        completed: Boolean(completed),
        mined_card_count: minedCount
      }
    });
  }

  async getAnimeProgress(seriesId) {
    return this.request(`/api/user/progress/anime/${encodeURIComponent(seriesId)}`);
  }
}

export const apiClient = new ApiClient();
