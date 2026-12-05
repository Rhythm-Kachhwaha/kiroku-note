/**
 * Kiroku Note Desktop — Vocab Capture View Controller (Quick Add & Word Desk)
 * Capture | Inventory segments, Quick Add first, headword showcase, WanaKana IME,
 * JMdict pitch-black sense block, live AnkiConnect deck fetching, known-words
 * management, card mining persistence, dirty state indicator (#mining-unsaved-badge),
 * draft retention across tab switches, universal JLPT focus level integration, and a
 * collapsed "Annotate a passage" section. Inventory is the existing history route.
 */

import { apiClient } from '../services/api_client.js';
import { escapeHtml } from '../utils/sanitizer.js';
import * as wanakana from '../lib/wanakana.js';
import { getUniversalJlptLevel, getCachedJlptLevel, getUniversalAnkiDeck, setUniversalAnkiDeck, refreshUniversalAnkiDeck, normalizeDeckList } from '../utils/learner.js';
import { isCloudWebMode } from '../utils/platform.js';
import { VocabInventoryComponent } from './vocab/vocab_inventory.js';
import './vocab_watch.js';

const DRAFT_STORAGE_KEY = 'kiroku:vocab-mining-draft';
const ANNOTATED_STORAGE_KEY = 'kiroku:vocab-annotated-state';

export class VocabMainView {
  constructor(router) {
    this.router = router;
    this.inventoryComponent = new VocabInventoryComponent(router);
    this.keepAlive = true;
    this.activeListenerCount = 0;
    this.container = null;
    this.currentTerm = null;
    this.learnerLevel = getCachedJlptLevel() || '';
    this.searchDebounceTimer = null;
    this.imeMode = 'hiragana';
    this.activeSegment = 'capture'; // 'hiragana' | 'katakana' | 'english'
    this.knownWordsSet = new Set();
    this.savedWordsSet = new Set();
    this._lastCandidateResults = null;
    this.ankiDecks = ['Default'];
    this.isLoading = false;
    this.lastError = null;
    this.isDirty = false;
    this.draftState = null;
    this.cachedAnnotatedState = null;
    this.annotatedFilters = {
      shouldKnow: true,
      known: true
    };
    this.quickAddOpen = (typeof window !== 'undefined' && window.innerWidth <= 768) ? false : true;
    this._levelListener = null;
    this._authListener = null;
    this._deckListener = null;
    this._dataChangedListener = null;
    this._outsideClickListener = null;
    this._lastRefreshAt = 0;
    this._isUnmounted = false;
    this._idleMountHandle = null;
    this._metadataSeq = 0;
    this._searchSeq = 0;
    this._annotateSeq = 0;
    this._imageLookupSeq = 0;
    this._lastImageLookupTerm = null;
    this._irasutoyaCache = new Map();
    this.quickAddImage = null;
    this.quickAddImagePreviewUrl = null;
    this.quickAddImageDismissed = false;
  }

  async mount(container) {
    this._isUnmounted = false;
    this.container = container;
    this.learnerLevel = await getUniversalJlptLevel();
    this.restoreDecksFromCache();
    this.render();
    this.setupEvents();
    this.setupWanakana();
    this.restoreDraft();
    this.restoreAnnotatedState();
    
    // Non-blocking metadata load so view renders and becomes interactive immediately
    this.loadInitialMetadata().catch((err) => {
      console.debug('[VocabMain] loadInitialMetadata background error:', err);
    });

    this._levelListener = (e) => {
      if (e.detail?.level) {
        this.learnerLevel = e.detail.level;
        this.updateFocusLevelDisplay();
      }
    };
    this._authListener = async (e) => {
      this.knownWordsSet.clear();
      this.savedWordsSet.clear();
      this._searchCache?.clear();
      this.currentTerm = null;
      this.clearDraft();
      this.clearAnnotatedState();
      this.learnerLevel = await getUniversalJlptLevel();
      this.updateFocusLevelDisplay();
      this.loadInitialMetadata().catch((err) => {
        console.debug('[VocabMain] auth refresh error:', err);
      });
    };
    this._deckListener = (e) => {
      const nextDeck = e?.detail?.deck;
      if (!nextDeck) return;
      const select = document.getElementById('select-deck');
      if (select) {
        if (!Array.from(select.options).some(o => o.value === nextDeck)) {
          const opt = document.createElement('option');
          opt.value = nextDeck;
          opt.textContent = nextDeck;
          select.appendChild(opt);
        }
        select.value = nextDeck;
      }
    };
    this._dataChangedListener = (e) => {
      const ep = String(e?.detail?.endpoint || '');
      if (!ep || ep.includes('/api/cards') || ep.includes('/api/known-words') || ep.includes('/api/capture')) {
        this._lastRefreshAt = 0;
        this.loadInitialMetadata().catch((err) => {
          console.debug('[VocabMain] data-changed refresh error:', err);
        });
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('kiroku:learner-level-changed', this._levelListener);
      window.addEventListener('kiroku:auth-changed', this._authListener);
      window.addEventListener('kiroku:anki-deck-changed', this._deckListener);
      window.addEventListener('kiroku:data-changed', this._dataChangedListener);
      window.addEventListener('kiroku:cards-synced', this._dataChangedListener);
    }
    this._lastRefreshAt = Date.now();

    // Pre-mount inventory during idle time so segment switching is instantaneous
    const hasIdle = typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function';
    const scheduleIdle = hasIdle
      ? (cb) => window.requestIdleCallback(cb, { timeout: 2000 })
      : (cb) => setTimeout(cb, 250);
    this._idleMountHandle = {
      isIdle: hasIdle,
      id: scheduleIdle(() => {
        this._idleMountHandle = null;
        if (this._isUnmounted) return;
        const invMount = document.getElementById('vocab-inventory-mount');
        if (invMount && !invMount.hasChildNodes()) {
          this.inventoryComponent.mount(invMount).catch((err) => {
            console.debug('[VocabMain] Background inventory mount error:', err);
          });
        }
      })
    };
  }

  restoreDecksFromCache() {
    if (typeof localStorage !== 'undefined') {
      try {
        const cached = localStorage.getItem('kiroku:cached-anki-decks');
        if (cached) {
          const parsed = JSON.parse(cached);
          if (Array.isArray(parsed) && parsed.length > 0) {
            const normalized = normalizeDeckList(parsed);
            if (normalized.length > 0) this.ankiDecks = normalized;
          }
        }
      } catch (err) {
        console.debug('[VocabMain] Cached decks read error:', err);
      }
    }
  }

  onShow() {
    if (typeof window !== 'undefined') {
      if (this._levelListener) {
        window.removeEventListener('kiroku:learner-level-changed', this._levelListener);
        window.addEventListener('kiroku:learner-level-changed', this._levelListener);
      }
      if (this._authListener) {
        window.removeEventListener('kiroku:auth-changed', this._authListener);
        window.addEventListener('kiroku:auth-changed', this._authListener);
      }
      if (this._deckListener) {
        window.removeEventListener('kiroku:anki-deck-changed', this._deckListener);
        window.addEventListener('kiroku:anki-deck-changed', this._deckListener);
      }
      if (this._dataChangedListener) {
        window.removeEventListener('kiroku:data-changed', this._dataChangedListener);
        window.addEventListener('kiroku:data-changed', this._dataChangedListener);
        window.removeEventListener('kiroku:cards-synced', this._dataChangedListener);
        window.addEventListener('kiroku:cards-synced', this._dataChangedListener);
      }
    }
    if (this._outsideClickListener && typeof document !== 'undefined') {
      document.removeEventListener('click', this._outsideClickListener);
      document.addEventListener('click', this._outsideClickListener);
    }
    if (Date.now() - this._lastRefreshAt > 30000) {
      this._lastRefreshAt = Date.now();
      this.loadInitialMetadata().catch((err) => {
        console.debug('[VocabMain] onShow background refresh error:', err);
      });
    }
    if (this.inventoryComponent?.onShow) {
      this.inventoryComponent.onShow();
    }
    this.activeListenerCount = (this._levelListener ? 1 : 0) + (this._authListener ? 1 : 0) + (this._deckListener ? 1 : 0) + (this._dataChangedListener ? 1 : 0) + (this._outsideClickListener ? 1 : 0);
  }

  onHide() {
    if (typeof window !== 'undefined') {
      if (this._levelListener) {
        window.removeEventListener('kiroku:learner-level-changed', this._levelListener);
      }
      if (this._authListener) {
        window.removeEventListener('kiroku:auth-changed', this._authListener);
      }
      if (this._deckListener) {
        window.removeEventListener('kiroku:anki-deck-changed', this._deckListener);
      }
      if (this._dataChangedListener) {
        window.removeEventListener('kiroku:data-changed', this._dataChangedListener);
        window.removeEventListener('kiroku:cards-synced', this._dataChangedListener);
      }
    }
    if (this._outsideClickListener && typeof document !== 'undefined') {
      document.removeEventListener('click', this._outsideClickListener);
    }
    if (this.searchDebounceTimer) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = null;
    }
    if (this._searchAbortController) {
      try { this._searchAbortController.abort(); } catch (_) {}
      this._searchAbortController = null;
    }
    if (this.inventoryComponent?.onHide) {
      this.inventoryComponent.onHide();
    }
    this.activeListenerCount = 0;
  }

  updateFocusLevelDisplay() {
    const badge = document.getElementById('vocab-focus-badge');
    if (badge) {
      badge.textContent = `JLPT ${this.learnerLevel}`;
    }
  }

  render() {
    this.container.innerHTML = `
      <div class="vocab-main-wrapper">
        <div class="vocab-main-container">
          <div class="grammar-header-row">
            <div class="grammar-brand-header" aria-label="Vocab 単語">
              <h1 class="grammar-word-title">
                <span class="hero-letter">V</span><span class="hero-letter">O</span><span class="hero-letter">C</span><span class="hero-letter">A</span><span class="hero-letter">B</span>
              </h1>
              <span class="grammar-word-kanji">
                <span class="hero-letter">単</span><span class="hero-letter">語</span>
              </span>
            </div>
          </div>

          <!-- Capture | Inventory segments -->
          <div class="vocab-top-controls">
            <div class="vocab-segments" role="tablist" aria-label="Vocabulary sections">
              <button type="button" class="vocab-segment-tab is-active" id="vocab-tab-capture" data-segment="capture" role="tab" aria-selected="true">Capture</button>
              <button type="button" class="vocab-segment-tab" id="vocab-tab-inventory" data-segment="inventory" role="tab" aria-selected="false">Inventory</button>
            </div>
          </div>

          <!-- Top Bar: Fixed Neo-Brutalist Search & IME Mode Pills -->
          <div class="vocab-search-section">
            <div class="vocab-search-bar-row">
              <div class="vocab-input-wrap">
                <svg class="search-icon" viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
                  <path d="M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/>
                </svg>
                <input
                  type="text"
                  id="vocab-search-input"
                  class="tactile-input vocab-search-input font-japanese"
                  placeholder="Type Japanese word or romaji to search (e.g. nihon, 日本)..."
                  autocomplete="off"
                  autofocus
                />
              </div>

              <!-- IME Mode Pills -->
              <div class="ime-mode-pills" role="radiogroup" aria-label="Input Mode">
                <button type="button" class="ime-pill ${this.imeMode === 'hiragana' ? 'is-active' : ''}" data-mode="hiragana" title="Hiragana Input">あ</button>
                <button type="button" class="ime-pill ${this.imeMode === 'katakana' ? 'is-active' : ''}" data-mode="katakana" title="Katakana Input">ア</button>
                <button type="button" class="ime-pill ${this.imeMode === 'english' ? 'is-active' : ''}" data-mode="english" title="Direct English">A</button>
              </div>
            </div>

            <!-- Error Banner (visible on network/API failure) -->
            <div class="vocab-error-banner" id="vocab-error-banner" style="display: none;" role="alert">
              <span class="error-msg" id="vocab-error-text">Failed to search dictionary.</span>
            </div>

            <!-- Candidate Autocomplete Dropdown -->
            <div class="candidate-dropdown" id="candidate-dropdown" style="display: none;" role="listbox"></div>
          </div>

          <!-- Workspace Toolbar (Quick Add toggle positioned above dock, below fixed search bar) -->
          <div class="vocab-workspace-toolbar">
            <button type="button" class="vocab-quick-add-toggle-btn ${this.quickAddOpen ? 'is-open' : ''}" id="btn-toggle-quick-add" title="Toggle Quick Add side panel">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                <path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/>
              </svg>
              <span>Quick Add</span>
            </button>
          </div>

          <!-- Two-Column Workspace Split: Word Desk on left, Quick Add dock on right -->
          <div class="vocab-workspace-split">
            <!-- Left Pane: Word Details and collapsed passage annotator -->
            <div class="vocab-main-pane">
              <!-- Mode 1: Word Desk Container -->
              <div id="vocab-word-mode-container" class="vocab-mode-pane">
                <!-- Prominent Captured Word Hero Showcase -->
                <section id="headword-hero" class="word-showcase-card captured-word-hero tactile-card" aria-label="Captured Japanese Word">
                  <div id="hero-reading" class="word-reading-lead hero-reading font-japanese"></div>
                  <div class="hero-expression-row">
                    <ruby class="headword-kanji font-display" id="hero-expression">
                      <span class="text-muted text-base font-sans" style="font-size: 1.1rem; letter-spacing: normal;">Search a word above...</span>
                    </ruby>
                  </div>

                  <!-- Meta & Status Badges Row -->
                  <div class="word-badges-row headword-meta-row" id="headword-meta-row" style="display: none;">
                    <span id="hero-pitch" style="display: none !important;"></span>
                    <span class="kn-badge jlpt font-mono" id="hero-jlpt">JLPT</span>
                    <button type="button" class="tactile-pill font-sans" id="btn-toggle-known">Mark Known</button>
                  </div>

                  <!-- Pure Black JMdict Surface inside Hero (#000000) -->
                  <div class="jmdict-card surface-pitch-black tactile-card" id="jmdict-block">
                    <div class="jmdict-header-row">
                      <span class="jmdict-title font-mono">Dictionary</span>
                      <span class="jmdict-source-tag font-mono text-muted text-xs">JMdict</span>
                    </div>
                    <div class="jmdict-senses-list" id="jmdict-senses"></div>

                    <!-- Example Sentence & Translation -->
                    <div class="jmdict-example-section" id="jmdict-example-section" style="display: none;">
                      <div class="jmdict-section-title font-mono">Example Sentence</div>
                      <div class="jmdict-example-ja font-japanese" id="jmdict-example-ja"></div>
                      <div class="jmdict-example-en font-sans mt-1" id="jmdict-example-en"></div>
                    </div>

                    <!-- Kanji Breakdown -->
                    <div class="jmdict-kanji-section" id="jmdict-kanji-section" style="display: none;">
                      <div class="jmdict-section-title font-mono">Kanji Breakdown</div>
                      <div class="jmdict-kanji-grid" id="jmdict-kanji-grid"></div>
                    </div>
                  </div>
                </section>
              </div>

              <!-- Read a passage full section -->
              <section class="vocab-annotate-section" id="vocab-annotate-section">
                <div class="vocab-annotate-toggle is-open" id="btn-toggle-annotate" role="region" aria-label="Read a passage">
                  <span class="vocab-annotate-title">Read a passage</span>
                  <span class="vocab-annotate-sub">Annotate a passage to inspect known, gap, and new vocabulary.</span>
                </div>

                <div class="vocab-annotate-body" id="vocab-annotate-body">
                  <div class="text-annotate-card tactile-card">
                  <!-- Typing Form: Hidden Once Text Is Annotated -->
                  <div class="text-annotate-composer" id="text-annotate-composer">
                    <textarea
                      id="vocab-text-input"
                      class="tactile-input form-textarea font-japanese"
                      rows="4"
                      placeholder="Paste Japanese text to tokenize and color by learner status..."
                    ></textarea>

                    <div class="text-annotate-actions">
                      <button type="button" class="tactile-btn tactile-btn-primary font-sans" id="btn-annotate-text">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                          <path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/>
                        </svg>
                        <span>Annotate paragraph</span>
                      </button>

                      <div class="annotation-legend font-sans">
                        <span class="legend-item legend-known">
                          <span class="legend-dot"></span>
                          <span>Known</span>
                        </span>
                        <span class="legend-item legend-gap legend-should-know">
                          <span class="legend-dot"></span>
                          <span>Gap</span>
                        </span>
                        <span class="legend-item legend-new legend-unstyled">
                          <span class="legend-dot"></span>
                          <span>New</span>
                        </span>
                      </div>
                    </div>
                  </div>

                  <!-- Reading View (Architectural Cream Box): Active When Text Is Annotated -->
                  <div class="annotated-result-wrapper arch-cream-reading-box tactile-card" id="vocab-text-annotated-result" style="display: none; margin-top: 0;">
                    <div class="annotated-result-toolbar">
                      <div class="annotated-filter-group" role="group" aria-label="Highlight Filters">
                        <button
                          type="button"
                          class="annotated-filter-chip is-active filter-should-know font-sans"
                          id="btn-filter-should-know"
                          data-filter="should-know"
                          title="Toggle Should Know highlights (Vermilion)"
                        >
                          <span class="filter-chip-dot"></span>
                          <span>Should know</span>
                          <span class="filter-chip-count" id="count-should-know">0</span>
                        </button>

                        <button
                          type="button"
                          class="annotated-filter-chip is-active filter-known font-sans"
                          id="btn-filter-known"
                          data-filter="known"
                          title="Toggle Known highlights (Dark Green)"
                        >
                          <span class="filter-chip-dot"></span>
                          <span>Known</span>
                          <span class="filter-chip-count" id="count-known">0</span>
                        </button>
                      </div>

                      <button
                        type="button"
                        class="annotated-clear-btn tactile-btn font-sans"
                        id="btn-clear-annotated"
                        title="Clear text and re-paste"
                        aria-label="Clear annotated text"
                      >
                        <svg class="dustbin-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                          <path d="M3 6h18"/>
                          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/>
                          <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                          <line x1="10" y1="11" x2="10" y2="17"/>
                          <line x1="14" y1="11" x2="14" y2="17"/>
                        </svg>
                        <span>Clear</span>
                      </button>
                    </div>

                    <div class="annotated-tokens-stage font-japanese" id="annotated-tokens-stage"></div>
                    <p class="annotated-reading-hint font-sans">
                      Click any Japanese word to inspect definition on Word Desk and mine to Anki.
                    </p>
                  </div>
                  </div>
                </div>
              </section>
            </div>

            <!-- Right Pane: Dedicated Quick Add Side Panel (matching extension UI) -->
            <aside class="vocab-quick-add-dock ${this.quickAddOpen ? '' : 'is-collapsed'}" id="vocab-quick-add-dock" aria-label="Quick Add Side Panel">
              <div class="quick-add-dock-inner">
                <div class="quick-add-dock-header">
                  <h2 class="dock-title">Quick Add</h2>
                  <button type="button" class="dock-close-btn" id="btn-close-quick-add" title="Close Quick Add Panel" aria-label="Close panel">
                    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
                      <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/>
                    </svg>
                  </button>
                </div>

                <form class="card-mining-form tactile-card" id="card-mining-form">
                  <div class="mining-form-header">
                    <div class="mining-title-group">
                      <div class="mining-script-toggle" id="mining-script-toggle" role="group" aria-label="Card expression script">
                        <button type="button" class="mining-script-btn is-active" data-script="kanji" id="btn-script-kanji" title="Save as Kanji">漢</button>
                        <button type="button" class="mining-script-btn" data-script="kana" id="btn-script-kana" title="Save as Kana">あ</button>
                      </div>
                      <span class="mining-unsaved-badge font-sans" id="mining-unsaved-badge" style="display: none;" title="Unsaved changes in this card">
                        <span class="unsaved-dot"></span>
                        <span>Unsaved</span>
                      </span>
                    </div>
                    <div class="mining-header-right">
                      <div class="quickadd-image-preview-wrap" id="quickadd-image-preview-wrap" style="display: none;">
                        <img id="quickadd-image-preview" class="quickadd-image-preview" alt="Illustration preview" />
                        <button type="button" class="quickadd-image-clear-btn" id="btn-quickadd-clear-image" title="Dismiss illustration" aria-label="Dismiss illustration">
                          <svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor">
                            <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/>
                          </svg>
                        </button>
                      </div>
                      <div class="anki-sync-status-pill font-mono" id="anki-sync-status" style="display: none;"></div>
                    </div>
                  </div>

                  <!-- Hidden inputs for data contracts -->
                  <input type="hidden" id="input-expression" value="" />
                  <input type="hidden" id="input-reading" value="" />

                  <!-- Meaning Field -->
                  <div class="form-field">
                    <label for="input-meaning" class="font-sans">Meaning and gloss</label>
                    <textarea id="input-meaning" class="tactile-input form-textarea font-japanese" rows="3" placeholder="Definition and nuances..."></textarea>
                  </div>

                  <!-- Hint Field -->
                  <div class="form-field">
                    <label for="input-hint" class="font-sans">Hint</label>
                    <input type="text" id="input-hint" class="tactile-input font-sans" placeholder="Mnemonic or memory hook..." />
                  </div>

                  <!-- Sentence Context & Translation -->
                  <div class="form-field">
                    <label for="input-sentence" class="font-sans">Example sentence</label>
                    <textarea id="input-sentence" class="tactile-input form-textarea-sm font-japanese" rows="2" placeholder="Example Japanese sentence..."></textarea>
                  </div>
                  <div class="form-field">
                    <label for="input-translation" class="font-sans">Translation</label>
                    <input type="text" id="input-translation" class="tactile-input font-sans" placeholder="English translation..." />
                  </div>

                  <!-- Personal Study Notes Field -->
                  <div class="form-field">
                    <label for="input-notes" class="font-sans">Notes</label>
                    <textarea id="input-notes" class="tactile-input form-textarea-sm font-sans" rows="2" placeholder="Personal notes or nuances..."></textarea>
                  </div>

                  <!-- Deck Selector & Tags -->
                  <div class="form-row-pair">
                    <div class="form-field">
                      <label for="select-deck" class="font-sans">Target deck</label>
                      <select id="select-deck" class="tactile-input font-sans">
                        <option value="">(Select deck in Settings...)</option>
                      </select>
                    </div>
                    <div class="form-field">
                      <label for="input-tags" class="font-sans">Tags</label>
                      <input type="text" id="input-tags" class="tactile-input font-sans" value="kiroku" />
                    </div>
                  </div>

                  <!-- Action Button Row -->
                  <div class="form-actions-row">
                    <button type="submit" class="tactile-btn tactile-btn-primary card-save-stamp-btn font-sans" id="btn-save-card">
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                        <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 14h-2v-3H8v-2h3V8h2v3h3v2h-3v3z"/>
                      </svg>
                      <span>Save Card</span>
                    </button>
                  </div>
                </form>
              </div>
            </aside>
          </div>

          <!-- Real Inventory Container -->
          <div id="vocab-inventory-mount" class="vocab-inventory-mount" style="display: none;"></div>
        </div>
      </div>
    `;
  }

  showError(message) {
    this.lastError = message;
    const banner = document.getElementById('vocab-error-banner');
    const text = document.getElementById('vocab-error-text');
    if (banner && text) {
      text.textContent = message;
      banner.style.display = 'block';
    }
  }

  hideError() {
    this.lastError = null;
    const banner = document.getElementById('vocab-error-banner');
    if (banner) {
      banner.style.display = 'none';
    }
  }

  setDirty(isDirty) {
    this.isDirty = Boolean(isDirty);
    const badge = document.getElementById('mining-unsaved-badge');
    if (badge) {
      badge.style.display = this.isDirty ? 'inline-flex' : 'none';
    }
  }

  saveDraft() {
    try {
      const draft = {
        expression: document.getElementById('input-expression')?.value || '',
        reading: document.getElementById('input-reading')?.value || '',
        meaning: document.getElementById('input-meaning')?.value || '',
        hint: document.getElementById('input-hint')?.value || '',
        example_sentence: document.getElementById('input-sentence')?.value || '',
        example_translation: document.getElementById('input-translation')?.value || '',
        notes: document.getElementById('input-notes')?.value || '',
        deck_name: document.getElementById('select-deck')?.value || '',
        tags: document.getElementById('input-tags')?.value || 'kiroku',
        isDirty: this.isDirty,
        timestamp: Date.now()
      };
      this.draftState = draft;
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
      }
    } catch (err) {
      console.debug('[VocabMain] Failed to save card draft:', err);
    }
  }

  restoreDraft() {
    try {
      let draft = null;
      if (typeof window !== 'undefined' && window.localStorage) {
        const raw = window.localStorage.getItem(DRAFT_STORAGE_KEY);
        if (raw) {
          draft = JSON.parse(raw);
        }
      }
      if (!draft && this.draftState) {
        draft = this.draftState;
      }
      if (!draft || typeof draft !== 'object') return;

      const hasContent = Boolean(
        draft.expression || draft.reading || draft.meaning ||
        draft.example_sentence || draft.example_translation
      );
      if (!hasContent) return;

      const inputExpr = document.getElementById('input-expression');
      const inputReading = document.getElementById('input-reading');
      const inputMeaning = document.getElementById('input-meaning');
      const inputSentence = document.getElementById('input-sentence');
      const inputTranslation = document.getElementById('input-translation');
      const inputHint = document.getElementById('input-hint');
      const inputNotes = document.getElementById('input-notes');
      const selectDeck = document.getElementById('select-deck');
      const inputTags = document.getElementById('input-tags');

      if (inputExpr && draft.expression !== undefined) inputExpr.value = draft.expression;
      if (inputReading && draft.reading !== undefined) inputReading.value = draft.reading;
      if (inputMeaning && draft.meaning !== undefined) inputMeaning.value = this.sanitizeGlossText(draft.meaning);
      if (inputHint && draft.hint !== undefined) inputHint.value = draft.hint;
      if (inputSentence && draft.example_sentence !== undefined) inputSentence.value = draft.example_sentence;
      if (inputTranslation && draft.example_translation !== undefined) inputTranslation.value = draft.example_translation;
      if (inputNotes && draft.notes !== undefined) inputNotes.value = draft.notes;
      if (inputTags && draft.tags !== undefined) inputTags.value = draft.tags;
      if (selectDeck && draft.deck_name && this.ankiDecks.includes(draft.deck_name)) {
        selectDeck.value = draft.deck_name;
      }

      if (draft.expression || draft.reading) {
        const heroExpr = document.getElementById('hero-expression');
        if (heroExpr) {
          heroExpr.innerHTML = `${escapeHtml(draft.expression || '')}<rt id="hero-reading" class="font-japanese">${escapeHtml(draft.reading || '')}</rt>`;
        }
      }

      if (draft.isDirty) {
        this.setDirty(true);
      }
    } catch (err) {
      console.debug('[VocabMain] Failed to restore card draft:', err);
    }
  }

  sanitizeGlossText(txt) {
    if (!txt || typeof txt !== 'string') return '';
    let trimmed = txt.trim();

    if (trimmed.includes('"structured-content"') || trimmed.includes('"glossary"') || trimmed.startsWith('{') || (trimmed.startsWith('[') && !trimmed.startsWith('[v') && !trimmed.startsWith('[n') && !trimmed.startsWith('[adj'))) {
      let jsonStart = trimmed.indexOf('{"type"');
      if (jsonStart === -1) jsonStart = trimmed.indexOf('[{"');
      if (jsonStart === -1 && (trimmed.startsWith('{') || trimmed.startsWith('['))) jsonStart = 0;

      if (jsonStart !== -1) {
        const prefix = trimmed.slice(0, jsonStart).trim();
        const possibleJson = trimmed.slice(jsonStart);
        try {
          const parsed = JSON.parse(possibleJson);
          const senses = [];

          const walkGlossary = (n) => {
            if (!n) return;
            if (typeof n === 'string') return;
            if (Array.isArray(n)) {
              for (const item of n) walkGlossary(item);
              return;
            }
            if (typeof n === 'object') {
              if (n.data?.content === 'glossary') {
                const items = [];
                const collect = (child) => {
                  if (!child) return;
                  if (typeof child === 'string') {
                    const t = child.trim();
                    if (t && !items.includes(t)) items.push(t);
                    return;
                  }
                  if (Array.isArray(child)) {
                    for (const c of child) collect(c);
                    return;
                  }
                  if (typeof child === 'object') {
                    if (child.tag === 'rt') return;
                    if (child.content) collect(child.content);
                    if (child.text) collect(child.text);
                  }
                };
                collect(n.content);
                if (items.length > 0) senses.push(items.join(', '));
                return;
              }
              if (n.content) walkGlossary(n.content);
            }
          };

          walkGlossary(parsed);

          if (senses.length === 0) {
            const fallbackTexts = [];
            const walkText = (n) => {
              if (!n) return;
              if (typeof n === 'string') {
                const t = n.trim();
                if (t && !fallbackTexts.includes(t)) fallbackTexts.push(t);
                return;
              }
              if (Array.isArray(n)) {
                for (const item of n) walkText(item);
                return;
              }
              if (typeof n === 'object') {
                if (n.tag === 'rt') return;
                if (n.data?.class === 'extra-box' || n.data?.content === 'extra-info') return;
                if (n.content) walkText(n.content);
                if (n.text) walkText(n.text);
              }
            };
            walkText(parsed);
            const filtered = fallbackTexts.filter(t => !/^(structured-content|sense-groups?|glossary|part-of-speech-info|extra-box|example-sentence.*)$/.test(t));
            if (filtered.length > 0) senses.push(filtered.slice(0, 5).join('; '));
          }

          if (senses.length > 0) {
            const glossStr = senses.join('; ');
            return prefix ? `${prefix} ${glossStr}` : glossStr;
          }
        } catch (_) {
          const liMatches = [...possibleJson.matchAll(/"tag"\s*:\s*"li"\s*,\s*"content"\s*:\s*"([^"]+)"/g)].map(m => m[1]);
          if (liMatches.length > 0) {
            const glossStr = liMatches.filter(m => !/^(sense-group|sense)$/.test(m)).slice(0, 5).join('; ');
            if (glossStr) return prefix ? `${prefix} ${glossStr}` : glossStr;
          }
        }
      }
    }
    return trimmed;
  }

  clearDraft() {
    this.draftState = null;
    this.quickAddImage = null;
    this.quickAddImagePreviewUrl = null;
    this.quickAddImageDismissed = false;
    this._lastImageLookupTerm = null;
    this._updateQuickAddImageUi();
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.removeItem(DRAFT_STORAGE_KEY);
      }
    } catch (err) {
      console.debug('[VocabMain] Failed to clear card draft:', err);
    }
    this.setDirty(false);
  }

  async loadInitialMetadata() {
    const metaSeq = ++this._metadataSeq;
    const loadDecksPromise = (async () => {
      try {
        const decksValue = await apiClient.getAnkiDecks();
        if (metaSeq !== this._metadataSeq || this._isUnmounted) return;
        const fetchedDecks = Array.isArray(decksValue) ? decksValue : (decksValue?.decks || []);
        const isConnected = Boolean(decksValue?.connected);

        let cachedDecks = [];
        if (typeof localStorage !== 'undefined') {
          try {
            const raw = localStorage.getItem('kiroku:cached-anki-decks');
            if (raw) cachedDecks = JSON.parse(raw);
          } catch (err) {
            console.debug('[VocabMain] Read cached decks error:', err);
          }
        }

        let preferredDeck = await getUniversalAnkiDeck();
        if (!isConnected && (!preferredDeck || preferredDeck === 'Default')) {
          const refreshedDeck = await refreshUniversalAnkiDeck();
          if (refreshedDeck) preferredDeck = refreshedDeck;
        }
        if (metaSeq !== this._metadataSeq || this._isUnmounted) return;
        const combinedDecks = isConnected
          ? normalizeDeckList(fetchedDecks)
          : normalizeDeckList([...cachedDecks, ...fetchedDecks, ...(preferredDeck ? [preferredDeck] : [])]);
        if (combinedDecks.length > 0) {
          this.ankiDecks = combinedDecks;
          if (isConnected && typeof localStorage !== 'undefined') {
            try {
              localStorage.setItem('kiroku:cached-anki-decks', JSON.stringify(this.ankiDecks));
            } catch (err) {
              console.debug('[VocabMain] Cache write error:', err);
            }
          }
          const select = document.getElementById('select-deck');
          if (select) {
            const previousValue = select.value;
            select.innerHTML = this.ankiDecks.map(d => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join('');

            if (preferredDeck && this.ankiDecks.includes(preferredDeck)) {
              select.value = preferredDeck;
            } else if (previousValue && previousValue !== 'Default' && this.ankiDecks.includes(previousValue)) {
              select.value = previousValue;
            } else if (this.ankiDecks.some(d => d !== 'Default')) {
              select.value = this.ankiDecks.find(d => d !== 'Default');
            } else if (this.ankiDecks.length > 0) {
              select.value = this.ankiDecks[0];
            }
          }
        } else if (preferredDeck) {
          this.ankiDecks = [preferredDeck];
          const select = document.getElementById('select-deck');
          if (select) {
            select.innerHTML = `<option value="${escapeHtml(preferredDeck)}">${escapeHtml(preferredDeck)}</option>`;
            select.value = preferredDeck;
          }
        }
      } catch (err) {
        console.debug('[VocabMain] Failed to load decks:', err);
      }
    })();

    const loadKnownPromise = (async () => {
      try {
        const knownValue = await apiClient.getKnownWords();
        if (metaSeq !== this._metadataSeq || this._isUnmounted) return;
        if (knownValue) {
          const mined = knownValue.mined_words || [];
          const words = [
            ...(knownValue.marked_known || []),
            ...mined
          ];
          this.knownWordsSet = new Set(words);
          this.savedWordsSet = new Set(mined.map((w) => String(w || '').normalize('NFKC').trim()).filter(Boolean));
          this._syncSavedIndicators();
        }
      } catch (err) {
        console.warn('[VocabMain] Failed to load known words:', err);
      }
    })();

    await Promise.allSettled([loadKnownPromise, loadDecksPromise]);
    if (metaSeq === this._metadataSeq) {
      this._lastRefreshAt = Date.now();
    }
  }

  setupWanakana() {
    const input = document.getElementById('vocab-search-input');
    if (!input) return;

    input.addEventListener('input', () => {
      if (this.imeMode === 'hiragana') {
        const converted = wanakana.toHiragana(input.value, { IMEMode: true });
        if (converted !== input.value) {
          input.value = converted;
        }
      } else if (this.imeMode === 'katakana') {
        const converted = wanakana.toKatakana(input.value, { IMEMode: true });
        if (converted !== input.value) {
          input.value = converted;
        }
      }
      this.handleSearchDebounced(input.value);
    });
  }

  setupEvents() {
    // Capture | Inventory | Mined Cards segments
    const tabCapture = document.getElementById('vocab-tab-capture');
    const tabInventory = document.getElementById('vocab-tab-inventory');
    if (tabCapture) {
      tabCapture.addEventListener('click', () => this.handleSegmentSelect('capture'));
    }
    if (tabInventory) {
      tabInventory.addEventListener('click', () => this.handleSegmentSelect('inventory'));
    }

    // Quick Add side panel toggle
    const btnToggleQuickAdd = document.getElementById('btn-toggle-quick-add');
    const btnCloseQuickAdd = document.getElementById('btn-close-quick-add');
    const dockQuickAdd = document.getElementById('vocab-quick-add-dock');

    const toggleQuickAdd = (forceOpen) => {
      this.quickAddOpen = forceOpen !== undefined ? forceOpen : !this.quickAddOpen;
      if (dockQuickAdd) {
        dockQuickAdd.classList.toggle('is-collapsed', !this.quickAddOpen);
      }
      if (btnToggleQuickAdd) {
        btnToggleQuickAdd.classList.toggle('is-open', this.quickAddOpen);
      }
    };

    if (btnToggleQuickAdd) {
      btnToggleQuickAdd.addEventListener('click', () => toggleQuickAdd());
    }
    if (btnCloseQuickAdd) {
      btnCloseQuickAdd.addEventListener('click', () => toggleQuickAdd(false));
    }

    const btnClearQuickAddImage = document.getElementById('btn-quickadd-clear-image');
    if (btnClearQuickAddImage) {
      btnClearQuickAddImage.addEventListener('click', () => {
        this.quickAddImage = null;
        this.quickAddImagePreviewUrl = null;
        this.quickAddImageDismissed = true;
        this._updateQuickAddImageUi();
      });
    }

    // Collapsed "Annotate a passage" section
    const btnToggleAnnotate = document.getElementById('btn-toggle-annotate');
    if (btnToggleAnnotate) {
      btnToggleAnnotate.addEventListener('click', () => {
        const willOpen = btnToggleAnnotate.getAttribute('aria-expanded') !== 'true';
        this.setAnnotatorOpen(willOpen);
        if (willOpen) this.restoreAnnotatedState();
      });
    }

    // Text annotator button
    const btnAnnotate = document.getElementById('btn-annotate-text');
    if (btnAnnotate) {
      btnAnnotate.addEventListener('click', () => this.handleAnnotateParagraph());
    }

    // Text annotator filters & clear button
    const btnFilterShouldKnow = document.getElementById('btn-filter-should-know');
    if (btnFilterShouldKnow) {
      btnFilterShouldKnow.addEventListener('click', () => {
        this.annotatedFilters.shouldKnow = !this.annotatedFilters.shouldKnow;
        btnFilterShouldKnow.classList.toggle('is-active', this.annotatedFilters.shouldKnow);
        const stageEl = document.getElementById('annotated-tokens-stage');
        if (stageEl) {
          stageEl.classList.toggle('hide-should-know', !this.annotatedFilters.shouldKnow);
        }
        if (this.cachedAnnotatedState) {
          this.cachedAnnotatedState.filters = { ...this.annotatedFilters };
          this.saveAnnotatedState();
        }
      });
    }

    const btnFilterKnown = document.getElementById('btn-filter-known');
    if (btnFilterKnown) {
      btnFilterKnown.addEventListener('click', () => {
        this.annotatedFilters.known = !this.annotatedFilters.known;
        btnFilterKnown.classList.toggle('is-active', this.annotatedFilters.known);
        const stageEl = document.getElementById('annotated-tokens-stage');
        if (stageEl) {
          stageEl.classList.toggle('hide-known', !this.annotatedFilters.known);
        }
        if (this.cachedAnnotatedState) {
          this.cachedAnnotatedState.filters = { ...this.annotatedFilters };
          this.saveAnnotatedState();
        }
      });
    }

    const btnClearAnnotated = document.getElementById('btn-clear-annotated');
    if (btnClearAnnotated) {
      btnClearAnnotated.addEventListener('click', () => {
        this.clearAnnotatedState();
      });
    }

    // IME Mode pills
    const pills = this.container.querySelectorAll('.ime-pill');
    if (typeof window !== 'undefined' && window.chrome?.storage?.local) {
      window.chrome.storage.local.get('vocab.imeMode').then((stored) => {
        const mode = stored?.['vocab.imeMode'];
        if (mode && ['hiragana', 'katakana', 'english'].includes(mode)) {
          this.imeMode = mode;
          pills.forEach((p) => p.classList.toggle('is-active', p.dataset.mode === mode));
        }
      }).catch((err) => {
        console.debug('[VocabMain] Failed to restore IME mode preference:', err);
      });
    }

    pills.forEach((pill) => {
      pill.addEventListener('click', () => {
        pills.forEach((p) => p.classList.remove('is-active'));
        pill.classList.add('is-active');
        this.imeMode = pill.dataset.mode;
        if (typeof window !== 'undefined' && window.chrome?.storage?.local) {
          window.chrome.storage.local.set({ 'vocab.imeMode': this.imeMode });
        }
        const input = document.getElementById('vocab-search-input');
        if (input) input.focus();
      });
    });

    const selectDeckEl = document.getElementById('select-deck');
    if (selectDeckEl) {
      selectDeckEl.addEventListener('change', () => {
        this.setDirty(true);
        this.saveDraft();
        if (selectDeckEl.value) {
          setUniversalAnkiDeck(selectDeckEl.value).catch((err) => {
            console.debug('[VocabMain] Set universal deck error:', err);
          });
        }
      });
    }

    // Dirty state tracking on all form inputs
    const miningInputIds = [
      'input-expression',
      'input-reading',
      'input-meaning',
      'input-hint',
      'input-sentence',
      'input-translation',
      'input-notes',
      'input-tags'
    ];
    miningInputIds.forEach((id) => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('input', () => {
          this.setDirty(true);
          this.saveDraft();
        });
      }
    });

    // History Link
    const btnHistory = document.getElementById('btn-vocab-go-history');
    if (btnHistory) {
      btnHistory.addEventListener('click', () => {
        this.router.navigateToTab('vocab-history');
      });
    }

    // Audio button removed per user request

    // Known word toggle button
    const btnKanji = document.getElementById('btn-script-kanji');
    const btnKana = document.getElementById('btn-script-kana');
    if (btnKanji && btnKana) {
      this.miningScriptMode = this.miningScriptMode || 'kanji';
      const setScriptMode = (mode) => {
        this.miningScriptMode = mode === 'kana' ? 'kana' : 'kanji';
        btnKanji.classList.toggle('is-active', this.miningScriptMode === 'kanji');
        btnKana.classList.toggle('is-active', this.miningScriptMode === 'kana');
      };
      btnKanji.addEventListener('click', () => setScriptMode('kanji'));
      btnKana.addEventListener('click', () => setScriptMode('kana'));
    }

    const btnKnown = document.getElementById('btn-toggle-known');
    if (btnKnown) {
      btnKnown.addEventListener('click', async () => {
        if (btnKnown.disabled) return;
        const word = this.currentTerm?.expression ||
          document.getElementById('input-expression')?.value?.trim() ||
          document.getElementById('hero-expression')?.textContent?.trim();
        if (!word) return;

        btnKnown.disabled = true;
        const isCurrentlyKnown = this.knownWordsSet.has(word);
        try {
          if (isCurrentlyKnown) {
            await apiClient.unmarkKnownWord(word);
            this.knownWordsSet.delete(word);
          } else {
            await apiClient.markKnownWord(word);
            this.knownWordsSet.add(word);
          }
          this.updateKnownBadge(word);
          if (this.cachedAnnotatedState?.tokens?.length) {
            this.renderAnnotatedTokens(this.cachedAnnotatedState.tokens);
          }
        } catch (err) {
          this.showError(`Failed to update known status: ${err.message}`);
        } finally {
          btnKnown.disabled = false;
        }
      });
    }

    // Mining Form Submit
    const form = document.getElementById('card-mining-form');
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        await this.handleSaveCard();
      });
    }

    // Dismiss candidate dropdown on outside click
    this._outsideClickListener = (e) => {
      const dropdown = document.getElementById('candidate-dropdown');
      const searchInput = document.getElementById('vocab-search-input');
      if (dropdown && dropdown.style.display !== 'none') {
        if (!dropdown.contains(e.target) && e.target !== searchInput) {
          this.hideCandidateDropdown();
        }
      }
    };
  }

  async handleSegmentSelect(segment) {
    const root = this.container || document;
    const tabCapture = document.getElementById('vocab-tab-capture');
    const tabInventory = document.getElementById('vocab-tab-inventory');
    const workspace = root.querySelector('.vocab-workspace-split');
    const workspaceToolbar = root.querySelector('.vocab-workspace-toolbar');
    const searchSection = root.querySelector('.vocab-search-section');
    const invMount = document.getElementById('vocab-inventory-mount');
    const btnQuickAdd = document.getElementById('btn-toggle-quick-add');

    if (segment === 'inventory') {
      this.activeSegment = 'inventory';
      if (this.container) this.container.classList.add('is-inventory-active');
      if (tabCapture) { tabCapture.classList.remove('is-active'); tabCapture.setAttribute('aria-selected', 'false'); }
      if (tabInventory) { tabInventory.classList.add('is-active'); tabInventory.setAttribute('aria-selected', 'true'); }
      if (workspace) workspace.style.display = 'none';
      if (workspaceToolbar) workspaceToolbar.style.display = 'none';
      if (searchSection) searchSection.style.display = 'none';
      if (btnQuickAdd) btnQuickAdd.style.display = 'none';
      if (invMount) {
        invMount.style.display = 'block';
        if (!invMount.hasChildNodes()) {
          await this.inventoryComponent.mount(invMount);
        } else if (this.inventoryComponent.activeSubView === 'shelves') {
          const isStale = !this.inventoryComponent._lastShelvesLoadAt || (Date.now() - this.inventoryComponent._lastShelvesLoadAt > 30000);
          if (isStale) {
            this.inventoryComponent.loadShelvesData().catch((err) => {
              console.debug('[VocabMain] Shelves refresh error:', err);
            });
          }
          this.inventoryComponent.fetchMetricsOnly();
        } else {
          this.inventoryComponent.loadData().catch((err) => {
            console.debug('[VocabMain] Inventory refresh error:', err);
          });
        }
      }
    } else {
      this.activeSegment = 'capture';
      if (this.container) this.container.classList.remove('is-inventory-active');
      if (tabCapture) { tabCapture.classList.add('is-active'); tabCapture.setAttribute('aria-selected', 'true'); }
      if (tabInventory) { tabInventory.classList.remove('is-active'); tabInventory.setAttribute('aria-selected', 'false'); }
      if (workspace) workspace.style.display = '';
      if (workspaceToolbar) workspaceToolbar.style.display = '';
      if (searchSection) searchSection.style.display = '';
      if (btnQuickAdd) btnQuickAdd.style.display = '';
      if (invMount) invMount.style.display = 'none';
    }
  }

  setAnnotatorOpen(isOpen) {
    const toggle = document.getElementById('btn-toggle-annotate');
    const body = document.getElementById('vocab-annotate-body');
    if (toggle) {
      toggle.classList.toggle('is-open', isOpen);
      toggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    }
    if (body) body.hidden = !isOpen;
  }

  async handleAnnotateParagraph() {
    const inputEl = document.getElementById('vocab-text-input');
    const composer = document.getElementById('text-annotate-composer');
    const resultBox = document.getElementById('vocab-text-annotated-result');
    const btn = document.getElementById('btn-annotate-text');

    const text = inputEl?.value?.trim();
    if (!text) {
      this.showError('Please enter some Japanese text to annotate.');
      return;
    }

    if (btn) btn.disabled = true;
    this.hideError();
    const annotateSeq = ++this._annotateSeq;

    try {
      const res = await apiClient.annotateText(text, this.learnerLevel);
      if (annotateSeq !== this._annotateSeq || this._isUnmounted) return;
      const cue = res?.cues?.[0];
      const tokens = cue?.tokens || [];

      if (!tokens.length) {
        this.showError('Could not tokenize the provided text.');
        return;
      }

      this.cachedAnnotatedState = {
        text,
        tokens,
        filters: { ...this.annotatedFilters }
      };
      this.saveAnnotatedState();

      if (composer) composer.style.display = 'none';
      if (resultBox) resultBox.style.display = 'block';

      this.renderAnnotatedTokens(tokens);
    } catch (err) {
      if (annotateSeq !== this._annotateSeq) return;
      this.showError(`Failed to annotate text: ${err.message}`);
    } finally {
      if (btn && annotateSeq === this._annotateSeq) btn.disabled = false;
    }
  }

  renderAnnotatedTokens(tokens) {
    const stageEl = document.getElementById('annotated-tokens-stage');
    if (!stageEl) return;

    let countShouldKnow = 0;
    let countKnown = 0;

    stageEl.innerHTML = tokens.map((t) => {
      const surface = escapeHtml(t.surface || '');
      const lemma = escapeHtml(t.lemma || t.surface || '');
      const rawStatus = t.status || 'unstyled';

      // Known is the union of marked known words, mined cards, and slice 10 known flag
      const isKnown = Boolean(t.known) ||
                      this.knownWordsSet.has(lemma) ||
                      this.knownWordsSet.has(surface) ||
                      rawStatus === 'mined' ||
                      rawStatus === 'known';

      let effectiveStatus = 'new';
      if (isKnown) {
        effectiveStatus = 'known';
        countKnown++;
      } else if (rawStatus === 'should_know' || t.status === 'should_know') {
        effectiveStatus = 'gap';
        countShouldKnow++;
      } else {
        effectiveStatus = 'new';
      }

      const statusClass = `token-${effectiveStatus} ${effectiveStatus === 'gap' ? 'token-should-know token-gap' : ''} ${effectiveStatus === 'new' ? 'token-unstyled token-new' : ''}`;
      const level = (t.jlpt_level || t.est_level) ? escapeHtml(t.jlpt_level || t.est_level) : '';

      return `
        <span
          class="vocab-annotated-token ${statusClass}"
          data-lemma="${lemma}"
          data-surface="${surface}"
          data-status="${effectiveStatus}"
          data-level="${level}"
          tabindex="0"
          role="button"
          title="${lemma} (${effectiveStatus === 'gap' ? 'Gap' : effectiveStatus === 'known' ? 'Known' : 'New'}${level ? ` · ${level}` : ''}) — Click to inspect"
        >${surface}</span>
      `;
    }).join('');

    // Update filter counts and active states
    const countShouldKnowEl = document.getElementById('count-should-know');
    const countKnownEl = document.getElementById('count-known');
    if (countShouldKnowEl) countShouldKnowEl.textContent = countShouldKnow;
    if (countKnownEl) countKnownEl.textContent = countKnown;

    const btnShouldKnow = document.getElementById('btn-filter-should-know');
    const btnKnown = document.getElementById('btn-filter-known');
    if (btnShouldKnow) btnShouldKnow.classList.toggle('is-active', this.annotatedFilters.shouldKnow);
    if (btnKnown) btnKnown.classList.toggle('is-active', this.annotatedFilters.known);

    stageEl.classList.toggle('hide-should-know', !this.annotatedFilters.shouldKnow);
    stageEl.classList.toggle('hide-known', !this.annotatedFilters.known);

    stageEl.querySelectorAll('.vocab-annotated-token').forEach(tokenEl => {
      const onSelect = () => {
        const lemma = tokenEl.dataset.lemma || tokenEl.dataset.surface;
        if (lemma) this.handleSearchDirect(lemma);
      };

      tokenEl.addEventListener('click', onSelect);
      tokenEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect();
        }
      });
    });
  }

  saveAnnotatedState() {
    try {
      if (this.cachedAnnotatedState && typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(ANNOTATED_STORAGE_KEY, JSON.stringify(this.cachedAnnotatedState));
      }
    } catch (err) {
      console.debug('[VocabMain] Failed to save annotated state:', err);
    }
  }

  restoreAnnotatedState() {
    try {
      let saved = this.cachedAnnotatedState;
      if (!saved && typeof window !== 'undefined' && window.localStorage) {
        const raw = window.localStorage.getItem(ANNOTATED_STORAGE_KEY);
        if (raw) saved = JSON.parse(raw);
      }
      if (!saved || !Array.isArray(saved.tokens) || saved.tokens.length === 0) return;

      this.cachedAnnotatedState = saved;
      const composer = document.getElementById('text-annotate-composer');
      const resultBox = document.getElementById('vocab-text-annotated-result');
      const inputEl = document.getElementById('vocab-text-input');
      if (inputEl && saved.text) inputEl.value = saved.text;

      if (saved.filters) {
        this.annotatedFilters = { ...saved.filters };
      }

      this.setAnnotatorOpen(true);
      this.renderAnnotatedTokens(saved.tokens);
      if (composer) composer.style.display = 'none';
      if (resultBox) resultBox.style.display = 'block';
    } catch (err) {
      console.debug('[VocabMain] Failed to restore annotated state:', err);
    }
  }

  clearAnnotatedState() {
    this.cachedAnnotatedState = null;
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.removeItem(ANNOTATED_STORAGE_KEY);
      }
    } catch (err) {
      console.debug('[VocabMain] Failed to clear annotated state:', err);
    }

    const composer = document.getElementById('text-annotate-composer');
    const resultBox = document.getElementById('vocab-text-annotated-result');
    const stageEl = document.getElementById('annotated-tokens-stage');
    const inputEl = document.getElementById('vocab-text-input');

    if (stageEl) stageEl.innerHTML = '';
    if (resultBox) resultBox.style.display = 'none';
    if (composer) composer.style.display = 'block';
    if (inputEl) {
      inputEl.value = '';
      inputEl.focus();
    }
  }

  async handleSearchDirect(word) {
    if (!word) return;
    const input = document.getElementById('vocab-search-input');
    if (input) input.value = word;
    if (this._searchAbortController) {
      try { this._searchAbortController.abort(); } catch (_) {}
      this._searchAbortController = null;
    }
    const reqSeq = (this._searchSeq = (this._searchSeq || 0) + 1);
    this.isLoading = true;
    this.hideError();

    try {
      // Kiroku's local dictionary path; no Yomitan API fallback.
      const captureRes = await apiClient.captureText(word);
      if (reqSeq !== this._searchSeq || this._isUnmounted) return;

      if (captureRes && (captureRes.expression || captureRes.reading)) {
        this.displayTerm(captureRes);
      } else {
        this.showError('No definition found for this expression.');
      }
    } catch (err) {
      if (reqSeq !== this._searchSeq) return;
      this.showError(`Search failed: ${err.message || 'Dictionary lookup error'}`);
    } finally {
      if (reqSeq === this._searchSeq) {
        this.isLoading = false;
      }
    }
  }

  updateKnownBadge(word) {
    const btnKnown = document.getElementById('btn-toggle-known');
    if (!btnKnown) return;

    const isKnown = this.knownWordsSet.has(word);
    if (isKnown) {
      btnKnown.textContent = 'Known Word';
      btnKnown.classList.add('tactile-pill-jade');
    } else {
      btnKnown.textContent = 'Mark Known';
      btnKnown.classList.remove('tactile-pill-jade');
    }
  }

  handleSearchDebounced(query) {
    if (this.searchDebounceTimer) clearTimeout(this.searchDebounceTimer);
    if (this._searchAbortController) {
      try { this._searchAbortController.abort(); } catch (_) {}
      this._searchAbortController = null;
    }
    const trimmed = query.trim();
    if (!trimmed) {
      this.hideCandidateDropdown();
      this.hideError();
      const heroExpr = document.getElementById('hero-expression');
      const heroReading = document.getElementById('hero-reading');
      const heroMeta = document.getElementById('headword-meta-row');
      const sensesContainer = document.getElementById('jmdict-senses');
      if (heroExpr) {
        heroExpr.innerHTML = '<span class="text-muted text-base font-sans" style="font-size: 1.1rem; letter-spacing: normal;">Search a word above...</span>';
      }
      if (heroReading) heroReading.textContent = '';
      if (heroMeta) heroMeta.style.display = 'none';
      if (sensesContainer) sensesContainer.innerHTML = '';
      const exSection = document.getElementById('jmdict-example-section');
      if (exSection) exSection.style.display = 'none';
      const kanjiSection = document.getElementById('jmdict-kanji-section');
      if (kanjiSection) kanjiSection.style.display = 'none';
      return;
    }

    if (!this._searchCache) this._searchCache = new Map();
    const cached = this._searchCache.get(trimmed);
    if (cached) {
      this.hideError();
      if (cached.entries.length > 0) {
        this.renderCandidates(cached.entries);
      } else {
        this.hideCandidateDropdown();
      }
      if (cached.captureRes && (cached.captureRes.expression || cached.captureRes.reading)) {
        this.displayTerm(cached.captureRes);
      }
      return;
    }

    this.searchDebounceTimer = setTimeout(async () => {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      this._searchAbortController = controller;
      const reqSeq = (this._searchSeq = (this._searchSeq || 0) + 1);
      this.isLoading = true;
      this.hideError();

      try {
        const isEnglish = /^[a-zA-Z0-9\s.,'?!-]+$/.test(trimmed);
        const reqOpts = controller ? { signal: controller.signal } : {};

        // Fire candidate search and exact lookup in parallel and render each as soon as it resolves
        const searchPromise = apiClient.searchEnglishDictionary(trimmed, reqOpts).catch((err) => {
          if (err?.name === 'AbortError') throw err;
          return null;
        }).then((res) => {
          if (controller?.signal?.aborted || reqSeq !== this._searchSeq) return [];
          const entries = res?.entries || (Array.isArray(res) ? res : []);
          if (entries.length > 0) {
            this.renderCandidates(entries);
          } else {
            this.hideCandidateDropdown();
          }
          return entries;
        });

        const lookupPromise = !isEnglish
          ? apiClient.lookupDictionary(trimmed, reqOpts).catch(() => null).then((captureRes) => {
              if (controller?.signal?.aborted || reqSeq !== this._searchSeq) return null;
              if (captureRes && (captureRes.expression || captureRes.reading || captureRes.meaning)) {
                this.displayTerm(captureRes);
                return captureRes;
              }
              return null;
            })
          : Promise.resolve(null);

        const [entries, captureRes] = await Promise.all([searchPromise, lookupPromise]);
        if (controller?.signal?.aborted || reqSeq !== this._searchSeq) return;

        if (entries.length > 0 || captureRes) {
          if (this._searchCache.size >= 100) {
            const firstKey = this._searchCache.keys().next().value;
            if (firstKey !== undefined) this._searchCache.delete(firstKey);
          }
          this._searchCache.set(trimmed, { entries, captureRes });
        }
      } catch (err) {
        if (err?.name === 'AbortError' || controller?.signal?.aborted) return;
        this.showError(`Search failed: ${err.message || 'Dictionary lookup error'}`);
      } finally {
        if (reqSeq === this._searchSeq) {
          this.isLoading = false;
        }
      }
    }, 60);
  }

  _isWordSaved(expr, item = null) {
    if (item && (item.is_duplicate || item.is_saved)) return true;
    const raw = String(expr || '').trim();
    if (!raw || !this.savedWordsSet) return false;
    return this.savedWordsSet.has(raw) || this.savedWordsSet.has(raw.normalize('NFKC').trim());
  }

  _updateSaveButtonState(isAlreadySaved) {
    const saveBtn = document.getElementById('btn-save-card');
    if (!saveBtn) return;
    saveBtn.disabled = isAlreadySaved;
    const label = saveBtn.querySelector('span');
    if (label) {
      label.textContent = isAlreadySaved ? 'Already Saved' : 'Save Card';
    }
  }

  _syncSavedIndicators() {
    const dropdown = document.getElementById('candidate-dropdown');
    if (dropdown && dropdown.style.display === 'block' && Array.isArray(this._lastCandidateResults) && this._lastCandidateResults.length > 0) {
      this.renderCandidates(this._lastCandidateResults);
    }
    if (this.currentTerm) {
      const expr = this.currentTerm.expression || this.currentTerm.word || this.currentTerm.term || '';
      const statusPill = document.getElementById('anki-sync-status');
      const isAlreadySaved = this._isWordSaved(expr, this.currentTerm);
      if (statusPill && isAlreadySaved) {
        statusPill.style.display = 'inline-flex';
        statusPill.innerHTML = `
          <span class="anki-status-dot" style="background: var(--status-amber);"></span>
          <span class="anki-status-text text-warning">Already Saved</span>
        `;
      }
      this._updateSaveButtonState(isAlreadySaved);
      this.updateKnownBadge(expr);
    }
  }

  renderCandidates(results) {
    const dropdown = document.getElementById('candidate-dropdown');
    if (!dropdown) return;

    if (!Array.isArray(results) || results.length === 0) {
      this._lastCandidateResults = null;
      this.hideCandidateDropdown();
      return;
    }
    this._lastCandidateResults = results;

    dropdown.innerHTML = results.slice(0, 6).map((item, index) => {
      const rawExpr = item.expression || item.word || item.term || '';
      const expr = escapeHtml(rawExpr);
      const read = escapeHtml(item.reading || '');
      const jlpt = item.jlpt ? escapeHtml(item.jlpt) : '';
      const gloss = escapeHtml(item.meaning || item.gloss || (item.definitions && item.definitions.join(', ')) || '');
      const isSaved = this._isWordSaved(rawExpr, item);
      return `
        <div class="candidate-row" data-index="${index}" tabindex="0" role="option">
          <div class="candidate-head">
            <span class="candidate-expression font-japanese font-bold">${expr}</span>
            <span class="candidate-reading font-japanese text-muted">${read}</span>
            ${jlpt ? `<span class="tactile-pill tactile-pill-gold font-sans">${jlpt}</span>` : ''}
            ${isSaved ? `<span class="tactile-pill font-sans" style="background: var(--status-amber); color: var(--pure-black);">Already Saved</span>` : ''}
            <button type="button" class="tactile-btn tactile-btn-sm tactile-btn-primary candidate-quickadd-btn" data-qa-index="${index}" ${isSaved ? 'disabled' : ''} title="Quick add and send to Anki in 1 click" style="margin-left: auto;">${isSaved ? 'Already Saved' : '+ Quick Add'}</button>
          </div>
          <div class="candidate-gloss font-sans text-sm text-truncate">${gloss}</div>
        </div>
      `;
    }).join('');

    dropdown.style.display = 'block';

    dropdown.querySelectorAll('.candidate-quickadd-btn').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const idx = parseInt(btn.getAttribute('data-qa-index'), 10);
        const item = results[idx];
        if (!item) return;
        const rawExpr = item.expression || item.word || item.term || '';
        const selectedDeck = document.getElementById('select-deck')?.value || await getUniversalAnkiDeck();
        if (!selectedDeck) {
          this.showError('No Anki deck selected. Please choose a deck in Settings.');
          return;
        }
        btn.disabled = true;
        btn.textContent = 'Sending...';
        try {
          const cachedIra = this._irasutoyaCache?.get(rawExpr);
          const quickAddImg = (cachedIra?.found && isCloudWebMode()) ? (cachedIra.url || cachedIra.filename || '') : '';
          const payload = {
            expression: rawExpr,
            reading: item.reading || rawExpr,
            meaning: item.meaning || item.gloss || (item.definitions && item.definitions.join('; ')) || '',
            example_sentence: item.example_sentence || item.sentence || '',
            example_translation: item.example_translation || item.sentence_translation || '',
            image: quickAddImg,
            deck_name: selectedDeck,
            source_type: 'quick_add',
            tags: 'kiroku,quick_add'
          };
          const res = typeof apiClient.saveAndSyncCard === 'function'
            ? await apiClient.saveAndSyncCard(payload)
            : await apiClient.saveCard(payload);
          this.knownWordsSet.add(rawExpr);
          if (!this.savedWordsSet) this.savedWordsSet = new Set();
          this.savedWordsSet.add(rawExpr.normalize('NFKC').trim());
          this._syncSavedIndicators();
          const isDup = Boolean(res?.is_duplicate || res?.status === 'already_saved');
          btn.textContent = isDup ? 'Already Saved' : (res?.sync_status === 'synced' ? 'Sent to Anki' : 'Saved');
        } catch (err) {
          btn.disabled = false;
          btn.textContent = '+ Quick Add';
          this.showError(`Quick Add failed: ${err.message}`);
        }
      });
    });

    dropdown.querySelectorAll('.candidate-row').forEach((row, i) => {
      row.addEventListener('click', () => {
        this.selectCandidate(results[i]);
      });
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          this.selectCandidate(results[i]);
        }
      });
    });
  }

  hideCandidateDropdown() {
    const dropdown = document.getElementById('candidate-dropdown');
    if (dropdown) dropdown.style.display = 'none';
  }

  selectCandidate(item) {
    this.hideCandidateDropdown();
    if (!item) return;
    const reqSeq = (this._searchSeq = (this._searchSeq || 0) + 1);
    this.displayTerm(item);

    // Enrich with full definitions, example sentences and translations via edge-cached GET
    const expr = item.expression || item.word || item.term;
    if (expr && !item.example_sentence) {
      apiClient.lookupDictionary(expr).then(full => {
        if (reqSeq !== this._searchSeq || this._isUnmounted || this.currentTerm !== item) return;
        if (full && (full.example_sentence || (full.entries && full.entries.length > 0) || full.meaning)) {
          this.displayTerm({ ...item, ...full });
        }
      }).catch(() => {});
    }
  }

  displayTerm(term) {
    this.currentTerm = term;

    // 1. Populate Headword Hero
    const heroExpr = document.getElementById('hero-expression');
    const heroMeta = document.getElementById('headword-meta-row');
    const heroJlpt = document.getElementById('hero-jlpt');

    const expr = term.expression || term.word || term.term || '';
    const reading = term.reading || '';

    if (heroExpr) {
      heroExpr.innerHTML = `${escapeHtml(expr)}<rt id="hero-reading" class="font-japanese">${escapeHtml(reading)}</rt>`;
    }

    if (expr && expr !== this._lastImageLookupTerm) {
      this._lastImageLookupTerm = expr;
      this.quickAddImage = null;
      this.quickAddImagePreviewUrl = null;
      this.quickAddImageDismissed = false;
      this._updateQuickAddImageUi();
      this._fetchQuickAddImage(expr);
    }

    if (heroMeta) heroMeta.style.display = 'flex';
    if (heroJlpt) {
      const rawJlpt = term.jlpt || term.jlpt_level;
      if (rawJlpt) {
        heroJlpt.textContent = rawJlpt.startsWith('JLPT') ? rawJlpt : `JLPT ${rawJlpt}`;
      } else {
        heroJlpt.textContent = 'JLPT N/A';
      }
    }

    this.updateKnownBadge(expr);

    const statusPill = document.getElementById('anki-sync-status');
    const isAlreadySaved = this._isWordSaved(expr, term);
    if (statusPill) {
      if (isAlreadySaved) {
        statusPill.style.display = 'inline-flex';
        statusPill.innerHTML = `
          <span class="anki-status-dot" style="background: var(--status-amber);"></span>
          <span class="anki-status-text text-warning">Already Saved</span>
        `;
      } else {
        statusPill.style.display = 'none';
        statusPill.innerHTML = '';
      }
    }
    this._updateSaveButtonState(isAlreadySaved);

    const sanitizeGloss = (txt) => this.sanitizeGlossText(txt);

    // 2. Populate JMdict Senses
    const sensesContainer = document.getElementById('jmdict-senses');
    if (sensesContainer) {
      let sensesHtml = '';
      if (Array.isArray(term.senses) && term.senses.length > 0) {
        sensesHtml = term.senses.map((s, idx) => {
          const rawGloss = Array.isArray(s.glosses)
            ? s.glosses.join(', ')
            : (s.glosses || s.gloss || s.definition || '');
          return `
          <div class="sense-item">
            <span class="sense-num font-mono">${idx + 1}.</span>
            <span class="sense-pos font-mono text-gold">${s.pos ? `[${escapeHtml(s.pos)}]` : ''}</span>
            <span class="sense-gloss font-japanese">${escapeHtml(sanitizeGloss(rawGloss))}</span>
          </div>
        `;
        }).join('');
      } else if (term.meaning || term.meanings) {
        const rawLines = term.meaning ? term.meaning.split('\n') : (Array.isArray(term.meanings) ? term.meanings : [term.meanings]);
        const lines = rawLines.map(l => String(l).trim()).filter(Boolean);
        sensesHtml = lines.map((l, idx) => {
          const cleanLine = l.replace(/^\s*\d+[\.\)]\s*/, '');
          return `
          <div class="sense-item">
            <span class="sense-num font-mono">${idx + 1}.</span>
            <span class="sense-gloss font-japanese">${escapeHtml(sanitizeGloss(cleanLine))}</span>
          </div>
        `;
        }).join('');
      } else {
        sensesHtml = `<p class="text-muted py-2 font-sans">No detailed definitions found.</p>`;
      }
      sensesContainer.innerHTML = sensesHtml;
    }

    // 2b. Populate Example Sentence & Translation in Dictionary Card
    const exampleSection = document.getElementById('jmdict-example-section');
    const exampleJaEl = document.getElementById('jmdict-example-ja');
    const exampleEnEl = document.getElementById('jmdict-example-en');

    const exJa = term.example_sentence || term.sentence || term.example || (term.examples && term.examples[0]?.ja) || '';
    const exEn = term.example_translation || term.sentence_translation || term.translation || (term.examples && term.examples[0]?.en) || '';

    if (exampleSection && exampleJaEl && exampleEnEl) {
      if (exJa || exEn) {
        exampleJaEl.textContent = exJa;
        exampleEnEl.textContent = exEn;
        exampleSection.style.display = 'block';
      } else {
        exampleJaEl.textContent = '';
        exampleEnEl.textContent = '';
        exampleSection.style.display = 'none';
      }
    }

    // 2c. Populate Kanji Breakdown in Dictionary Card
    const kanjiSection = document.getElementById('jmdict-kanji-section');
    const kanjiGrid = document.getElementById('jmdict-kanji-grid');
    if (kanjiSection && kanjiGrid) {
      const kanjiChars = Array.from(new Set((expr.match(/[\u4e00-\u9faf]/g) || [])));
      if (kanjiChars.length === 0) {
        kanjiGrid.innerHTML = '';
        kanjiSection.style.display = 'none';
      } else {
        kanjiSection.style.display = 'block';
        const knownEntries = (term.kanji_entries || []).reduce((acc, k) => {
          if (k.character) acc[k.character] = k;
          return acc;
        }, {});

        const renderKanjiItem = (k) => {
          const char = escapeHtml(k.character || '');
          const onyomi = Array.isArray(k.onyomi) ? k.onyomi.join(', ') : (k.onyomi || '');
          const kunyomi = Array.isArray(k.kunyomi) ? k.kunyomi.join(', ') : (k.kunyomi || '');
          const readings = [onyomi, kunyomi].filter(Boolean).join(' · ');
          const meanings = Array.isArray(k.meanings) ? k.meanings.join(', ') : (k.meanings || k.meaning || '');
          const level = k.level ? `<span class="kn-badge jlpt kanji-breakdown-level font-mono">${escapeHtml(k.level)}</span>` : '';

          return `
            <div class="kanji-breakdown-card" data-char="${char}">
              <div class="kanji-breakdown-char font-japanese">${char}</div>
              <div class="kanji-breakdown-info">
                <div class="flex items-center gap-1">
                  <span class="kanji-breakdown-readings font-japanese">${escapeHtml(readings || '—')}</span>
                  ${level}
                </div>
                <div class="kanji-breakdown-meanings font-sans" title="${escapeHtml(meanings)}">${escapeHtml(meanings || '—')}</div>
              </div>
            </div>
          `;
        };

        kanjiGrid.innerHTML = kanjiChars.map(c => {
          const entry = knownEntries[c];
          if (entry) return renderKanjiItem(entry);
          return `
            <div class="kanji-breakdown-card" data-char="${escapeHtml(c)}">
              <div class="kanji-breakdown-char font-japanese">${escapeHtml(c)}</div>
              <div class="kanji-breakdown-info">
                <span class="kanji-breakdown-readings font-japanese text-muted text-xs">Loading...</span>
              </div>
            </div>
          `;
        }).join('');

        // Lazily fetch details for any kanji not already in term.kanji_entries
        kanjiChars.forEach(async (c) => {
          if (!knownEntries[c]) {
            try {
              const details = await apiClient.request(`/api/kanji/details/${encodeURIComponent(c)}`, { method: 'GET' });
              if (this.currentTerm !== term || this._isUnmounted) return;
              if (details && details.character === c) {
                const cardEl = kanjiGrid.querySelector(`.kanji-breakdown-card[data-char="${c}"]`);
                if (cardEl) {
                  const tempDiv = document.createElement('div');
                  tempDiv.innerHTML = renderKanjiItem(details);
                  if (tempDiv.firstElementChild) {
                    cardEl.replaceWith(tempDiv.firstElementChild);
                  }
                }
              }
            } catch (_) {}
          }
        });
      }
    }

    // 3. Populate Mining Form Fields
    const inputExpr = document.getElementById('input-expression');
    const inputReading = document.getElementById('input-reading');
    const inputMeaning = document.getElementById('input-meaning');
    const inputHint = document.getElementById('input-hint');
    const inputSentence = document.getElementById('input-sentence');
    const inputTranslation = document.getElementById('input-translation');
    const inputNotes = document.getElementById('input-notes');

    if (inputExpr) inputExpr.value = expr;
    if (inputReading) inputReading.value = reading;
    if (inputMeaning) inputMeaning.value = sanitizeGloss(term.meaning || term.gloss || '');
    if (inputHint) inputHint.value = term.hint || '';
    if (inputSentence) inputSentence.value = term.example_sentence || term.sentence || term.example || (term.examples && term.examples[0]?.ja) || '';
    if (inputTranslation) inputTranslation.value = term.example_translation || term.sentence_translation || term.translation || (term.examples && term.examples[0]?.en) || '';
    if (inputNotes) inputNotes.value = term.notes || '';

    // Freshly loaded dictionary term is pristine
    this.setDirty(false);
    this.saveDraft();
  }

  async handleSaveCard() {
    const btn = document.getElementById('btn-save-card');
    const statusPill = document.getElementById('anki-sync-status');

    const selectedDeck = document.getElementById('select-deck')?.value || await getUniversalAnkiDeck();
    if (!selectedDeck) {
      this.showError('No Anki deck selected. Please choose a deck in Settings.');
      return;
    }

    const rawExpr = document.getElementById('input-expression')?.value?.trim() || '';
    const rawReading = document.getElementById('input-reading')?.value?.trim() || rawExpr;
    const useKana = this.miningScriptMode === 'kana' && Boolean(rawReading);
    const expr = useKana ? rawReading : rawExpr;
    const cardPayload = {
      expression: expr,
      reading: rawReading,
      meaning: document.getElementById('input-meaning')?.value?.trim() || '',
      hint: document.getElementById('input-hint')?.value?.trim() || '',
      example_sentence: document.getElementById('input-sentence')?.value?.trim() || '',
      example_translation: document.getElementById('input-translation')?.value?.trim() || '',
      notes: document.getElementById('input-notes')?.value?.trim() || '',
      image: this.quickAddImage || '',
      skip_auto_image: Boolean(this.quickAddImageDismissed),
      deck_name: selectedDeck,
      tags: document.getElementById('input-tags')?.value?.trim() || 'kiroku'
    };

    if (!cardPayload.expression) {
      this.showError('Expression is required to save a card.');
      return;
    }

    if (this._isWordSaved(cardPayload.expression, this.currentTerm)) {
      if (statusPill) {
        statusPill.style.display = 'inline-flex';
        statusPill.innerHTML = `
          <span class="anki-status-dot" style="background: var(--status-amber);"></span>
          <span class="anki-status-text text-warning">Already Saved (${escapeHtml(cardPayload.expression)})</span>
        `;
      }
      this._updateSaveButtonState(true);
      return;
    }

    if (btn) {
      btn.disabled = true;
      btn.classList.add('is-stamping');
    }

    let savedOrDup = false;
    try {
      const result = await apiClient.saveCard(cardPayload);
      this.knownWordsSet.add(cardPayload.expression);
      if (!this.savedWordsSet) this.savedWordsSet = new Set();
      this.savedWordsSet.add(cardPayload.expression.normalize('NFKC').trim());
      savedOrDup = true;
      const isDup = Boolean(result?.is_duplicate || result?.status === 'already_saved');
      const isSynced = result?.sync_status === 'synced';
      const statusLabel = isDup
        ? `Already Saved (${escapeHtml(result?.expression || cardPayload.expression)})`
        : (isSynced
          ? `Sent to Anki (${escapeHtml(result?.expression || cardPayload.expression)})`
          : `Saved (${escapeHtml(result?.expression || cardPayload.expression)})`);
      const dotColor = isDup ? 'var(--status-amber)' : 'var(--status-green)';
      const textClass = isDup ? 'text-warning' : 'text-green';
      if (statusPill) {
        statusPill.style.display = 'inline-flex';
        statusPill.innerHTML = `
          <span class="anki-status-dot" style="background: ${dotColor};"></span>
          <span class="anki-status-text ${textClass}">${statusLabel}</span>
        `;
      }
      this._updateSaveButtonState(true);
      this.clearDraft();

      // Sync to Anki in the background so Quick Add never blocks on AnkiConnect
      if (!isDup && !isSynced && result?.id && typeof result.id === 'number' && typeof apiClient.syncCard === 'function') {
        apiClient.syncCard(result.id).then((synced) => {
          if (this._isUnmounted || !statusPill) return;
          if (synced?.sync_status === 'synced') {
            statusPill.innerHTML = `
              <span class="anki-status-dot" style="background: var(--status-green);"></span>
              <span class="anki-status-text text-green">Sent to Anki (${escapeHtml(result?.expression || cardPayload.expression)})</span>
            `;
          }
        }).catch(() => {});
      }
    } catch (err) {
      this.showError(`Save Failed: ${err.message}`);
      if (statusPill) {
        statusPill.style.display = 'inline-flex';
        statusPill.innerHTML = `
          <span class="anki-status-dot" style="background: var(--status-red);"></span>
          <span class="anki-status-text text-red">Save Failed</span>
        `;
      }
    } finally {
      if (btn) {
        btn.classList.remove('is-stamping');
        if (!savedOrDup) btn.disabled = false;
      }
    }
  }

  _updateQuickAddImageUi() {
    const wrap = document.getElementById('quickadd-image-preview-wrap');
    const img = document.getElementById('quickadd-image-preview');
    if (!wrap || !img) return;
    if (this.quickAddImagePreviewUrl && !this.quickAddImageDismissed) {
      img.onerror = () => {
        wrap.style.display = 'none';
      };
      img.src = this.quickAddImagePreviewUrl;
      wrap.style.display = 'flex';
    } else {
      img.removeAttribute('src');
      wrap.style.display = 'none';
    }
  }

  async _fetchQuickAddImage(term) {
    const clean = String(term || '').trim();
    if (!clean) return;
    const seq = ++this._imageLookupSeq;
    try {
      let data = this._irasutoyaCache.get(clean);
      if (!data) {
        data = await apiClient.request('/api/irasutoya/lookup', {
          query: { term: clean },
          timeoutMs: 3000
        });
        if (data) {
          if (this._irasutoyaCache.size >= 100) {
            const firstKey = this._irasutoyaCache.keys().next().value;
            this._irasutoyaCache.delete(firstKey);
          }
          this._irasutoyaCache.set(clean, data);
        }
      }
      if (
        this._isUnmounted ||
        seq !== this._imageLookupSeq ||
        this.quickAddImageDismissed ||
        !data?.found ||
        (!data.filename && !data.url)
      ) {
        return;
      }
      if (isCloudWebMode()) {
        this.quickAddImage = data.url || data.filename || '';
        this.quickAddImagePreviewUrl = data.url || data.media_url || '';
      } else {
        const info = await apiClient.getBackendInfo().catch(() => ({ host: '127.0.0.1', port: 21828 }));
        const base = `http://${info?.host || '127.0.0.1'}:${info?.port || 21828}`;
        this.quickAddImage = data.filename || data.url || '';
        this.quickAddImagePreviewUrl = data.media_url ? `${base}${data.media_url}` : (data.url || '');
      }
      this._updateQuickAddImageUi();
    } catch (_) {
      // Non-critical preview lookup; card saving still works without image
    }
  }

  unmount() {
    this._isUnmounted = true;
    if (this._idleMountHandle) {
      if (this._idleMountHandle.isIdle && typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(this._idleMountHandle.id);
      } else {
        clearTimeout(this._idleMountHandle.id);
      }
      this._idleMountHandle = null;
    }
    this.saveDraft();
    this.onHide();
    this.inventoryComponent?.unmount?.();
    this._levelListener = null;
    this._authListener = null;
    this._deckListener = null;
    this._dataChangedListener = null;
    this._outsideClickListener = null;
    if (this.container) {
      this.container.innerHTML = '';
    }
  }
}
