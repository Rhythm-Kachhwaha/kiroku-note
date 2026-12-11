/**
 * Kiroku Note Desktop — Kanji Studio View Controller
 * Kanji search, real KanjiVG stroke order player, On/Kun readings matrix,
 * radical breakdowns, universal JLPT level sync, level browsing and common compounds with 1-click card mining.
 */

import { apiClient } from '../services/api_client.js';
import { renderAssetSlot } from '../assets_map.js';
import { getUniversalJlptLevel, getCachedJlptLevel, getUniversalAnkiDeck, setUniversalAnkiDeck, normalizeDeckList } from '../utils/learner.js';

export class KanjiView {
  constructor(router) {
    this.router = router;
    this.keepAlive = true;
    this.container = null;
    this.currentChar = '静';
    this.currentStrokes = 0;
    this.isPlaying = false;
    this.strokeAnimations = new Set();
    this.strokePlayToken = 0;
    this.currentStrokeIndex = 0;
    this.strokePaths = [];
    this.strokeNumbers = [];
    const storedLevel = getCachedJlptLevel();
    this.activeLevel = storedLevel || '';
    this.isBrowseOpen = false;
    this.browseLimit = '36';
    this.browseLoadedLevel = null;
    this.browseLoadedLimit = null;

    // List View & Study List state
    this.viewMode = 'grid'; // 'grid' | 'list'
    this.isCoverMode = false;
    this.listLevel = storedLevel || '';
    this.listItems = [];
    this.listTotalCount = 0;
    this.listOffset = 0;
    this.listLimit = 2500;
    this.isLoadingList = false;
    this.listSearchQuery = '';
    this.knownWordsSet = new Set();
    this.activeInspectorCompound = null;
    this.activePopoverKanji = null;
    this.availableDecks = ['Default'];
    this._scrollListener = null;
    this._keydownListener = null;
    this._scrollTicking = false;
    this._levelListener = null;
    this._authListener = null;
    this._dataChangeListener = null;
    this._globalListenersBound = false;
    this._isMounted = false;
    this._isVisible = false;
    this._kanjiLoadToken = 0;
    this._browseLoadToken = 0;
    this._listLoadToken = 0;
    this._reviewStartToken = 0;
    this._isStartingReview = false;
    this._listRenderRafId = null;
    this._mineCloseTimer = null;
    this._popoverFocusTimer = null;
    this.kanjiReviewSession = null;
    this._kanjiReviewKeyHandler = null;
  }

  updateLevelPillsInDom(level) {
    const pills = this.container?.querySelectorAll('.kanji-level-filters .level-pill');
    if (pills) {
      pills.forEach((p) => {
        p.classList.toggle('is-active', (p.dataset.level || '') === (level || ''));
      });
    }
    const listPills = this.container?.querySelectorAll('.kanji-list-level-pill');
    if (listPills) {
      listPills.forEach((p) => {
        p.classList.toggle('is-active', (p.dataset.listLevel || '') === (level || ''));
      });
    }
  }

  async loadAvailableDecks() {
    const decks = new Set(['Default']);

    // 1. Restore cached decks from localStorage
    if (typeof localStorage !== 'undefined') {
      try {
        const cached = localStorage.getItem('kiroku:cached-anki-decks');
        if (cached) {
          const parsed = JSON.parse(cached);
          if (Array.isArray(parsed)) {
            normalizeDeckList(parsed).forEach((d) => decks.add(d));
          }
        }
      } catch (err) {
        console.debug('[Kanji] Error reading cached decks from localStorage:', err);
      }
    }

    // 2. Fetch live AnkiConnect decks from backend
    let isConnected = false;
    try {
      const res = await apiClient.getAnkiDecks();
      const fetched = Array.isArray(res) ? res : (res?.decks || []);
      isConnected = Boolean(res?.connected);
      if (isConnected) {
        decks.clear();
      }
      if (Array.isArray(fetched) && fetched.length > 0) {
        normalizeDeckList(fetched).forEach((d) => decks.add(d));
      }
    } catch (err) {
      console.debug('[Kanji] Failed to fetch live Anki decks (offline):', err);
    }

    // 3. Resolve universal deck
    let preferredDeck = await getUniversalAnkiDeck();
    if (preferredDeck && !isConnected) {
      decks.add(preferredDeck);
    }

    this.availableDecks = Array.from(decks);

    // Persist all known decks in localStorage so they survive restarts and offline mode
    if (isConnected && typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem('kiroku:cached-anki-decks', JSON.stringify(this.availableDecks));
      } catch (err) {
        console.debug('[Kanji] Error saving cached decks to localStorage:', err);
      }
    }

    return {
      decks: this.availableDecks,
      preferredDeck: preferredDeck || (this.availableDecks.find((d) => d.toLowerCase() !== 'default') || this.availableDecks[0] || '')
    };
  }

  async persistSelectedDeck(deckName) {
    if (!deckName) return;
    await setUniversalAnkiDeck(deckName);
  }

  async getTargetDeck() {
    const universal = await getUniversalAnkiDeck();
    if (universal) return universal;
    const { preferredDeck } = await this.loadAvailableDecks();
    return preferredDeck || '';
  }

  async mount(container) {
    this.container = container;
    this._isMounted = true;
    this._isVisible = true;
    if (typeof localStorage !== 'undefined') {
      try {
        const lvl = localStorage.getItem('learner_jlpt_level') || localStorage.getItem('learner.jlptLevel');
        if (lvl) this.activeLevel = lvl;
      } catch (err) {
        console.debug('[Kanji] LocalStorage level notice:', err);
      }
    }

    this.render();
    this.setupEvents();
    this.loadKanji(this.currentChar);
    this.openBrowseAccordion();

    getUniversalJlptLevel().then((univLevel) => {
      if (!this._isMounted) return;
      if (univLevel && univLevel !== this.activeLevel) {
        this.activeLevel = univLevel;
        this.listLevel = univLevel;
        this.updateLevelPillsInDom(univLevel);
        this.updateBrowseLabels();
        if (this.isBrowseOpen) {
          this.loadLevelBrowse(this.activeLevel);
        }
      }
    }).catch((err) => {
      console.debug('[Kanji] Resolve universal level error:', err);
    });

    this._levelListener = (e) => {
      if (e.detail?.level) {
        this.activeLevel = e.detail.level;
        this.listLevel = e.detail.level;
        this.updateLevelPillsInDom(e.detail.level);
        this.updateBrowseLabels();
        if (this.isBrowseOpen) {
          this.loadLevelBrowse(this.activeLevel);
        }
        if (this.viewMode === 'list') {
          this.loadStudyList(this.listLevel, 0);
        }
      }
    };
    this._authListener = async () => {
      this.knownWordsSet.clear();
      const univLevel = await getUniversalJlptLevel();
      if (!this._isMounted) return;
      if (univLevel) {
        this.activeLevel = univLevel;
        this.listLevel = univLevel;
        this.updateLevelPillsInDom(univLevel);
        this.updateBrowseLabels();
      }
      this.loadAvailableDecks().catch(() => {});
      if (this.isBrowseOpen) {
        this.loadLevelBrowse(this.activeLevel);
      }
      if (this.viewMode === 'list') {
        this.loadStudyList(this.listLevel, 0);
      }
    };
    this._dataChangeListener = (e) => {
      const endpoint = e?.detail?.endpoint || '';
      if (endpoint.includes('/api/known-words/mark')) {
        // Known-words mutations from list view are already handled optimistically;
        // avoid full list reload, scroll jump, and screen flash.
        return;
      }
      if (this.isBrowseOpen) {
        this.loadLevelBrowse(this.activeLevel);
      }
      if (this.viewMode === 'list') {
        this.loadStudyList(this.listLevel, 0);
      }
    };
    this._bindGlobalListeners();

    this.loadAvailableDecks().catch((err) => {
      console.debug('[Kanji] Background decks load notice:', err);
    });
  }

  render() {
    this.container.innerHTML = `
      <div class="kanji-view-wrapper">
        <div class="kanji-view-container">
          <div class="grammar-header-row kanji-header-controls">
            <div class="grammar-brand-header" aria-label="Kanji 漢字">
              <h1 class="grammar-word-title">
                <span class="hero-letter">K</span><span class="hero-letter">A</span><span class="hero-letter">N</span><span class="hero-letter">J</span><span class="hero-letter">I</span>
              </h1>
              <span class="grammar-word-kanji">
                <span class="hero-letter">漢</span><span class="hero-letter">字</span>
              </span>
            </div>
            <div class="kanji-header-actions">
              <div class="kanji-view-toggle tactile-segmented" role="tablist" aria-label="Kanji Display Mode">
                <button type="button" class="kanji-toggle-btn ${this.viewMode === 'grid' ? 'is-active' : ''}" id="btn-view-grid" data-mode="grid" role="tab" aria-selected="${this.viewMode === 'grid'}">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
                    <path d="M4 11h5V5H4v6zm0 7h5v-6H4v6zm6 0h5v-6h-5v6zm6 0h5v-6h-5v6zm-6-7h5V5h-5v6zm6-6v6h5V5h-5z"/>
                  </svg>
                  <span>Grid View</span>
                </button>
                <button type="button" class="kanji-toggle-btn ${this.viewMode === 'list' ? 'is-active' : ''}" id="btn-view-list" data-mode="list" role="tab" aria-selected="${this.viewMode === 'list'}">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
                    <path d="M4 14h4v-4H4v4zm0 5h4v-4H4v4zM4 9h4V5H4v4zm5 5h12v-4H9v4zm0 5h12v-4H9v4zM9 5v4h12V5H9z"/>
                  </svg>
                  <span>List View</span>
                </button>
              </div>
              <button type="button" class="tactile-btn tactile-btn-sm tactile-btn-primary kanji-review-launch-btn" id="btn-kanji-grid-review" title="Review kanji flashcards for selected JLPT level">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
                  <path d="M8 5v14l11-7z"/>
                </svg>
                <span>Review</span>
              </button>
            </div>
          </div>

          <!-- Grid View Container -->
          <div class="kanji-grid-view" id="kanji-grid-view" style="${this.viewMode === 'list' ? 'display: none;' : ''}">
            <!-- Top Search & JLPT Level Filters -->
          <div class="kanji-search-card tactile-card">
            <div class="kanji-search-row">
              <div class="kanji-input-wrap">
                <input
                  type="text"
                  id="kanji-search-input"
                  class="tactile-input kanji-search-input"
                  placeholder="Enter Kanji, English, or Reading (e.g. 静, quiet, せい)..."
                  value="${this.currentChar}"
                />
                <button type="button" class="kanji-search-submit-btn" id="btn-kanji-lookup" title="Lookup Kanji" aria-label="Lookup Kanji">
                  <svg class="kanji-search-anim-svg" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
                    <circle cx="11" cy="11" r="7"/>
                    <line x1="21" y1="21" x2="16.65" y2="16.65"/>
                  </svg>
                </button>
              </div>
            </div>

            <!-- JLPT Filter Pills -->
            <div class="kanji-level-filters" role="radiogroup" aria-label="JLPT Level">
              ${['N5', 'N4', 'N3', 'N2', 'N1'].map(lvl => `
                <button class="level-pill ${lvl === this.activeLevel ? 'is-active' : ''}" data-level="${lvl}">${lvl}</button>
              `).join('')}
              <button class="level-pill ${this.activeLevel === 'joyo' ? 'is-active' : ''}" data-level="joyo">Joyo</button>
            </div>

            <!-- Kanji Quick Browse Row with Dropdown & Option to View All -->
            <!-- FINAL:KANJI-MASTERY-MARKUP START -->
            <div class="kanji-browse-row">
              <div class="kanji-browse-toggle-bar">
                <button
                  type="button"
                  class="kanji-accordion-trigger"
                  id="btn-toggle-kanji-browse"
                  aria-expanded="false"
                  aria-controls="kanji-accordion-panel"
                >
                  <svg class="kanji-chevron-icon" viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                    <path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z"/>
                  </svg>
                  <span class="kanji-accordion-title" id="kanji-accordion-title">Show ${this.activeLevel} Kanji Mastery</span>
                  <span class="tactile-pill tactile-pill-peach text-xs" id="kanji-total-count-badge">Mastery</span>
                  <span class="text-xs text-muted kanji-trigger-hint" id="kanji-trigger-hint">Click to expand</span>
                </button>

                <div class="kanji-limit-wrap" id="kanji-limit-wrap">
                  <label for="kanji-limit-select" class="text-xs text-muted font-mono">View:</label>
                  <div class="kanji-select-custom-wrapper">
                    <select id="kanji-limit-select" class="tactile-select kanji-limit-select" aria-label="Kanji view limit">
                      <option value="36" ${this.browseLimit === '36' ? 'selected' : ''}>First 36</option>
                      <option value="100" ${this.browseLimit === '100' ? 'selected' : ''}>Top 100</option>
                      <option value="all" id="kanji-limit-opt-all" ${this.browseLimit === 'all' ? 'selected' : ''}>All ${this.activeLevel} Kanji</option>
                    </select>
                    <svg class="kanji-select-chevron" viewBox="0 0 24 24" width="12" height="12" fill="currentColor">
                      <path d="M7 10l5 5 5-5z"/>
                    </svg>
                  </div>
                </div>
              </div>

              <!-- Animated Accordion Dropdown Panel -->
              <div class="kanji-accordion-panel" id="kanji-accordion-panel" aria-hidden="true">
                <div class="kanji-accordion-panel-inner" id="kanji-browse-chips">
                  <div class="text-xs text-muted py-2 text-center">Click dropdown to reveal ${this.activeLevel} kanji mastery.</div>
                </div>
              </div>
            </div>
            <!-- FINAL:KANJI-MASTERY-MARKUP END -->
          </div>

          <!-- Visible Error Banner -->
          <div class="kanji-error-banner" id="kanji-error-banner" style="display: none;">
            <span class="error-msg" id="kanji-error-msg"></span>
            <button type="button" class="btn-dismiss-error" id="btn-dismiss-kanji-error" aria-label="Dismiss error"><svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg></button>
          </div>

          <!-- Main Layout Grid: Stroke Canvas & Hero (Left) + Readings & Compounds (Right) -->
          <div class="kanji-content-grid">
            <!-- Left Column: Hero Glyph & KanjiVG Stroke Canvas -->
            <div class="kanji-left-column">
              <!-- Mandatory Pitch-Black Stroke Player Surface (#000000) -->
              <div class="kanji-stroke-card surface-pitch-black tactile-card">
                <div class="stroke-header-row">
                  <span class="stroke-title">Stroke Order</span>
                  <span class="stroke-counter-tag font-mono text-gold" id="stroke-counter">Stroke -- of --</span>
                </div>

                <!-- Vector SVG Canvas Container -->
                <div class="stroke-canvas-container" id="stroke-canvas">
                  <div class="text-muted text-sm py-8 text-center" id="stroke-loading">Loading stroke vector...</div>
                </div>

                <!-- Stroke Player Controls Bar -->
                <div class="stroke-controls-bar">
                  <button type="button" class="tactile-btn tactile-btn-sm" id="btn-stroke-replay" title="Replay from start" aria-label="Replay stroke order">
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                      <path d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"/>
                    </svg>
                  </button>
                  <button type="button" class="tactile-btn tactile-btn-sm tactile-btn-primary" id="btn-stroke-play" title="Play animation" aria-label="Play stroke order">
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                      <path d="M8 5v14l11-7z"/>
                    </svg>
                  </button>
                  <input type="range" id="stroke-slider" min="1" max="1" value="1" class="stroke-scrubber" />
                </div>
              </div>

            </div>

            <!-- Right Column: Hero Character, Readings Matrix & Compounds -->
            <div class="kanji-right-column">
              <!-- Hero Character Info Card -->
              <div class="kanji-info-card tactile-card">
                <div class="kanji-hero-row">
                  <span class="kanji-hero-glyph" id="kanji-glyph">${this.currentChar}</span>
                  <div class="kanji-hero-meta">
                    <div class="flex items-center gap-2">
                      <span class="tactile-pill tactile-pill-gold" id="kanji-jlpt">JLPT --</span>
                    </div>
                    <h2 class="kanji-meanings-list" id="kanji-meanings">Loading meanings...</h2>
                    <span class="kanji-freq-rank text-xs text-muted" id="kanji-meta-rank">--</span>
                  </div>
                </div>

                <!-- Readings Matrix Table -->
                <div class="readings-matrix-box">
                  <table class="readings-table">
                    <tbody>
                      <tr>
                        <th class="reading-type">On'yomi</th>
                        <td class="reading-value font-bold text-gold" id="kanji-onyomi">--</td>
                      </tr>
                      <tr>
                        <th class="reading-type">Kun'yomi</th>
                        <td class="reading-value text-warm-paper" id="kanji-kunyomi">--</td>
                      </tr>
                      <tr>
                        <th class="reading-type">Radical</th>
                        <td class="reading-value text-secondary" id="kanji-radical">--</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              <!-- High-Frequency Compounds Table -->
              <div class="compounds-card tactile-card">
                <div class="compounds-header-row">
                  <span class="compounds-title">Common Compounds</span>
                </div>
                <div class="compounds-list" id="compounds-list">
                  <div class="text-muted text-sm py-4 text-center">Loading compounds...</div>
                </div>
              </div>
            </div>
          </div>
        </div> <!-- end kanji-grid-view -->

        <!-- Full-Screen Textbook List View -->
        <div class="kanji-list-view-container" id="kanji-list-view-container" style="${this.viewMode === 'grid' ? 'display: none;' : ''}">
          <div class="kanji-list-toolbar tactile-card">
            <div class="kanji-list-toolbar-left">
              <!-- JLPT Level Pills for List View -->
              <div class="kanji-level-filters" role="radiogroup" aria-label="Study List JLPT Level">
                ${['N5', 'N4', 'N3', 'N2', 'N1'].map(lvl => `
                  <button type="button" class="level-pill kanji-list-level-pill ${lvl === this.listLevel ? 'is-active' : ''}" data-list-level="${lvl}">${lvl}</button>
                `).join('')}
              </div>
              <!-- Subtle Real-Time Search Filter -->
              <div class="kanji-list-search-wrap">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
                  <path d="M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/>
                </svg>
                <input
                  type="text"
                  id="kanji-list-search-input"
                  class="tactile-input kanji-list-search-input"
                  placeholder="Filter kanji, reading, or meaning..."
                  value="${escapeHtml(this.listSearchQuery)}"
                />
              </div>
            </div>

            <div class="kanji-list-toolbar-right">
              <!-- Cover Mode (Blur Readings) Toggle -->
              <button
                type="button"
                class="tactile-btn tactile-btn-sm kanji-cover-toggle ${this.isCoverMode ? 'is-active' : ''}"
                id="btn-toggle-cover-mode"
                title="Toggle blur on readings for self-testing"
                aria-pressed="${this.isCoverMode}"
              >
                <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor">
                  <path d="M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z"/>
                </svg>
                <span>${this.isCoverMode ? 'Readings Blurred' : 'Blur Readings'}</span>
              </button>
              <button
                type="button"
                class="tactile-btn tactile-btn-sm tactile-btn-primary kanji-review-launch-btn"
                id="btn-kanji-list-review"
                title="Review kanji flashcards for ${this.listLevel}"
              >
                <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
                  <path d="M8 5v14l11-7z"/>
                </svg>
                <span>Review</span>
              </button>
            </div>
          </div>

          <!-- List Count Summary -->
          <div class="kanji-list-summary text-xs text-muted mb-2 font-mono" id="kanji-list-summary">
            Loading ${this.listLevel} study list...
          </div>

          <!-- High-Density Textbook Study List Rows -->
          <div class="kanji-textbook-list ${this.isCoverMode ? 'kanji-cover-active' : ''}" id="kanji-textbook-list">
            <!-- Dynamically populated rows -->
          </div>
          <div class="kanji-list-loading text-center py-4 text-xs text-muted font-mono" id="kanji-list-loading" style="display: none;">
            Loading more kanji...
          </div>
        </div>

        <!-- Slide-Over Card Inspector Drawer & Backdrop -->
        <div class="kanji-inspector-backdrop" id="kanji-inspector-backdrop" style="display: none;"></div>
        <aside class="kanji-inspector-drawer tactile-card" id="kanji-card-inspector" role="dialog" aria-modal="true" aria-hidden="true" aria-label="Kanji Compound Inspector">
          <div class="kanji-inspector-header">
            <h3 class="kanji-inspector-title">Card Inspector</h3>
            <button type="button" class="kanji-inspector-close-btn" id="btn-close-kanji-inspector" aria-label="Close inspector">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/>
              </svg>
            </button>
          </div>
          <div class="kanji-inspector-body" id="kanji-inspector-body">
            <!-- Hero Card Showcase View -->
            <div class="kanji-insp-hero-card">
              <div class="kanji-insp-hero-reading font-japanese" id="kanji-insp-hero-reading">—</div>
              <h2 class="kanji-insp-hero-expression font-japanese" id="kanji-insp-hero-expression">—</h2>
              <div class="kanji-insp-hero-meaning text-secondary" id="kanji-insp-hero-meaning"></div>
            </div>

            <!-- Hidden Inputs for form data preservation -->
            <input type="hidden" id="kanji-insp-term" />
            <input type="hidden" id="kanji-insp-reading" />
            <input type="hidden" id="kanji-insp-meaning" />

            <div class="kanji-inspector-field">
              <label class="kanji-inspector-label" for="kanji-insp-tags">Tags</label>
              <input type="text" id="kanji-insp-tags" class="tactile-input font-mono text-xs" />
            </div>
            <div class="kanji-inspector-field">
              <label class="kanji-inspector-label" for="kanji-insp-notes">Study Notes / Mnemonic</label>
              <textarea id="kanji-insp-notes" class="tactile-input text-sm" rows="3" placeholder="Add custom notes or mnemonic..."></textarea>
            </div>
            <div class="kanji-inspector-field">
              <label class="kanji-inspector-label" for="kanji-insp-deck">Target Deck</label>
              <select id="kanji-insp-deck" class="tactile-select text-sm">
                ${this.availableDecks.map(d => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join('')}
              </select>
            </div>
            <div class="kanji-inspector-actions mt-2">
              <button type="button" class="tactile-btn tactile-btn-primary w-full" id="btn-kanji-insp-mine">
                Save
              </button>
            </div>
            <div class="kanji-insp-feedback text-xs text-center font-mono mt-1" id="kanji-insp-feedback" style="display: none;"></div>
          </div>
        </aside>

        <!-- Compact Add Custom Compound Popover -->
        <div class="kanji-add-popover tactile-card" id="kanji-add-popover" style="display: none;">
          <div class="kanji-add-popover-header">
            <h4 class="kanji-add-popover-title" id="kanji-add-popover-title">Add Compound</h4>
            <button type="button" class="kanji-add-popover-close" id="btn-close-custom-compound" title="Close" aria-label="Close">×</button>
          </div>
          <div class="kanji-inspector-field">
            <label class="kanji-inspector-label" for="kanji-add-term">Term</label>
            <input type="text" id="kanji-add-term" class="tactile-input font-japanese text-sm" placeholder="e.g. 正確" />
          </div>
          <div class="kanji-inspector-field">
            <label class="kanji-inspector-label" for="kanji-add-reading">Reading</label>
            <input type="text" id="kanji-add-reading" class="tactile-input font-japanese text-sm" placeholder="e.g. せいかく" />
          </div>
          <div class="kanji-inspector-field">
            <label class="kanji-inspector-label" for="kanji-add-meaning">Meaning</label>
            <input type="text" id="kanji-add-meaning" class="tactile-input text-sm" placeholder="e.g. accurate, correct" />
          </div>
          <div class="kanji-add-popover-actions">
            <button type="button" class="tactile-btn tactile-btn-sm" id="btn-cancel-custom-compound">Cancel</button>
            <button type="button" class="tactile-btn tactile-btn-sm tactile-btn-primary" id="btn-save-custom-compound">Add</button>
          </div>
        </div>
        <!-- Kanji Flashcard Review Overlay -->
        <div id="kanji-review-overlay" class="shelf-review-overlay" style="display: none;"></div>
      </div>
    </div>
  `;
  }

  setupEvents() {
    const btnLookup = document.getElementById('btn-kanji-lookup');
    const inputKanji = document.getElementById('kanji-search-input');
    const btnDismiss = document.getElementById('btn-dismiss-kanji-error');

    if (btnDismiss) {
      btnDismiss.addEventListener('click', () => this.clearError());
    }

    if (btnLookup && inputKanji) {
      btnLookup.addEventListener('click', () => {
        const char = inputKanji.value.trim();
        if (char) this.loadKanji(char);
      });

      inputKanji.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          const char = inputKanji.value.trim();
          if (char) this.loadKanji(char);
        }
      });
    }

    // Level Filter Pills
    const levelPills = this.container.querySelectorAll('.kanji-level-filters .level-pill');
    if (typeof window !== 'undefined' && window.chrome?.storage?.local) {
      window.chrome.storage.local.get('kanji.activeLevel').then((stored) => {
        const lvl = stored?.['kanji.activeLevel'];
        if (lvl && ['N5', 'N4', 'N3', 'N2', 'N1', 'joyo'].includes(lvl)) {
          this.activeLevel = lvl;
          levelPills.forEach((p) => p.classList.toggle('is-active', p.dataset.level === lvl));
          this.updateBrowseLabels();
        }
      }).catch((err) => {
        console.debug('[Kanji] Failed to restore activeLevel preference:', err);
      });
    }

    levelPills.forEach((pill) => {
      pill.addEventListener('click', () => {
        levelPills.forEach((p) => p.classList.remove('is-active'));
        pill.classList.add('is-active');
        this.activeLevel = pill.dataset.level;
        if (typeof window !== 'undefined' && window.chrome?.storage?.local) {
          window.chrome.storage.local.set({ 'kanji.activeLevel': this.activeLevel });
        }
        this.updateBrowseLabels();
        this.openBrowseAccordion();
      });
    });

    // Accordion Dropdown Toggle
    const toggleBtn = document.getElementById('btn-toggle-kanji-browse');
    const panel = document.getElementById('kanji-accordion-panel');
    const hint = document.getElementById('kanji-trigger-hint');

    if (toggleBtn && panel) {
      toggleBtn.addEventListener('click', () => {
        this.isBrowseOpen = !this.isBrowseOpen;
        toggleBtn.classList.toggle('is-open', this.isBrowseOpen);
        panel.classList.toggle('is-open', this.isBrowseOpen);
        toggleBtn.setAttribute('aria-expanded', String(this.isBrowseOpen));
        panel.setAttribute('aria-hidden', String(!this.isBrowseOpen));

        if (hint) {
          hint.textContent = this.isBrowseOpen ? 'Click to collapse' : 'Click to expand';
        }
        this.updateBrowseLabels();

        if (this.isBrowseOpen) {
          if (this.browseLoadedLevel !== this.activeLevel || this.browseLoadedLimit !== this.browseLimit) {
            this.loadLevelBrowse(this.activeLevel);
          }
        }
      });
    }

    // Limit Dropdown Selection
    const limitSelect = document.getElementById('kanji-limit-select');
    if (limitSelect) {
      limitSelect.addEventListener('change', (e) => {
        this.browseLimit = e.target.value;
        if (!this.isBrowseOpen && toggleBtn && panel) {
          this.isBrowseOpen = true;
          toggleBtn.classList.add('is-open');
          panel.classList.add('is-open');
          toggleBtn.setAttribute('aria-expanded', 'true');
          panel.setAttribute('aria-hidden', 'false');
          if (hint) hint.textContent = 'Click to collapse';
          this.updateBrowseLabels();
        }
        this.loadLevelBrowse(this.activeLevel);
      });
    }

    // Stroke Replay & Play buttons
    const btnPlay = document.getElementById('btn-stroke-play');
    const btnReplay = document.getElementById('btn-stroke-replay');
    const slider = document.getElementById('stroke-slider');

    if (btnPlay) {
      btnPlay.addEventListener('click', () => this.toggleStrokePlay());
    }
    if (btnReplay) {
      btnReplay.addEventListener('click', () => this.replayStrokes());
    }
    if (slider) {
      slider.addEventListener('input', () => {
        this.pauseStrokes();
        const idx = Math.max(0, parseInt(slider.value, 10) - 1);
        this.renderStrokeStep(idx);
      });
    }

    // View Mode Toggle (Grid vs List)
    const btnViewGrid = document.getElementById('btn-view-grid');
    const btnViewList = document.getElementById('btn-view-list');
    if (btnViewGrid) {
      btnViewGrid.addEventListener('click', () => this.setViewMode('grid'));
    }
    if (btnViewList) {
      btnViewList.addEventListener('click', () => this.setViewMode('list'));
    }

    // List View JLPT Level Pills
    const listLevelPills = this.container.querySelectorAll('.kanji-list-level-pill');
    listLevelPills.forEach((pill) => {
      pill.addEventListener('click', () => {
        this.setListLevel(pill.dataset.listLevel);
      });
    });

    // Real-Time Subtle Search Filter for List View
    const listSearchInput = document.getElementById('kanji-list-search-input');
    if (listSearchInput) {
      listSearchInput.addEventListener('input', (e) => {
        this.filterList(e.target.value);
      });
    }

    // Cover Mode (Blur Readings) Toggle
    const btnCover = document.getElementById('btn-toggle-cover-mode');
    if (btnCover) {
      btnCover.addEventListener('click', () => this.toggleCoverMode());
    }

    // Kanji Flashcard Review Mode triggers
    const btnGridReview = document.getElementById('btn-kanji-grid-review');
    if (btnGridReview) {
      btnGridReview.addEventListener('click', () => this.startKanjiReview(this.activeLevel));
    }
    const btnListReview = document.getElementById('btn-kanji-list-review');
    if (btnListReview) {
      btnListReview.addEventListener('click', () => this.startKanjiReview(this.listLevel));
    }

    // Event delegation for Textbook Study List
    const textbookList = document.getElementById('kanji-textbook-list');
    if (textbookList) {
      textbookList.addEventListener('click', (e) => {
        // 1. Click large kanji glyph -> toggle known status
        const charEl = e.target.closest('.kanji-list-char');
        if (charEl && charEl.dataset.char) {
          e.preventDefault();
          e.stopPropagation();
          const char = charEl.dataset.char;
          const isCurrentlyKnown = this.knownWordsSet.has(char);
          if (isCurrentlyKnown) {
            this.knownWordsSet.delete(char);
            charEl.classList.remove('is-known');
            charEl.title = `${char} (Click to mark known)`;
            apiClient.unmarkKnownWord(char).catch((err) => {
              console.error('[Kanji] Failed to unmark known kanji:', err);
              this.knownWordsSet.add(char);
              charEl.classList.add('is-known');
              charEl.title = `${char} (Marked known · Click to unmark)`;
            });
          } else {
            this.knownWordsSet.add(char);
            charEl.classList.add('is-known');
            charEl.title = `${char} (Marked known · Click to unmark)`;
            apiClient.markKnownWord(char).then(() => {
              apiClient.syncUserProgress?.({
                kanji_practices: [{ kanji_char: char, mastery_flags: 1, accuracy_percent: 100 }]
              }).catch(() => {});
            }).catch((err) => {
              console.error('[Kanji] Failed to mark known kanji:', err);
              this.knownWordsSet.delete(char);
              charEl.classList.remove('is-known');
              charEl.title = `${char} (Click to mark known)`;
            });
          }
          return;
        }

        // 1b. Click list index -> inspect in slide-out Kanji Drawer
        const indexEl = e.target.closest('.kanji-list-index');
        if (indexEl) {
          const row = indexEl.closest('.kanji-list-row');
          const char = row?.dataset?.char;
          if (char) {
            window.kirokuUi?.openKanji?.(char);
            return;
          }
        }

        // 2. Click compound chip -> open right-side Card Inspector
        const chipEl = e.target.closest('.kanji-compound-chip');
        if (chipEl) {
          const term = chipEl.dataset.term;
          const reading = chipEl.dataset.reading;
          const meaning = chipEl.dataset.meaning;
          const char = chipEl.dataset.char;
          this.openCardInspector({ term, reading, meaning, char });
          return;
        }

        // 3. Click add custom compound button (+)
        const addBtn = e.target.closest('.kanji-compound-add-btn');
        if (addBtn) {
          const char = addBtn.dataset.char;
          this.openAddPopover(char, addBtn);
          return;
        }

        // 4. Click blurred readings box to unblur locally
        const readingsBox = e.target.closest('.kanji-reading-blur');
        if (readingsBox) {
          readingsBox.classList.toggle('is-unblurred');
          return;
        }
      });
    }

    // Infinite scroll for List View (rAF throttled to prevent touch/scroll jank)
    this._scrollListener = () => {
      if (this.viewMode !== 'list' || this.isLoadingList) return;
      if (this.listItems.length >= this.listTotalCount) return;
      if (this._scrollTicking) return;

      this._scrollTicking = true;
      requestAnimationFrame(() => {
        this._scrollTicking = false;
        if (this.viewMode !== 'list' || this.isLoadingList) return;
        if (this.listItems.length >= this.listTotalCount) return;

        const viewEl = document.getElementById('view-container');
        if (viewEl) {
          const scrollRemaining = viewEl.scrollHeight - viewEl.clientHeight - viewEl.scrollTop;
          if (scrollRemaining < 450) {
            this.loadStudyList(this.listLevel, this.listOffset + this.listLimit, true);
          }
        } else {
          const scrollRemaining = document.documentElement.scrollHeight - window.innerHeight - window.scrollY;
          if (scrollRemaining < 450) {
            this.loadStudyList(this.listLevel, this.listOffset + this.listLimit, true);
          }
        }
      });
    };
    const viewContainer = document.getElementById('view-container');
    if (viewContainer && this._globalListenersBound) {
      viewContainer.addEventListener('scroll', this._scrollListener, { passive: true });
    }

    // Card Inspector Drawer Events
    const btnCloseInsp = document.getElementById('btn-close-kanji-inspector');
    const backdropInsp = document.getElementById('kanji-inspector-backdrop');
    const btnMineInsp = document.getElementById('btn-kanji-insp-mine');
    const deckSelectInsp = document.getElementById('kanji-insp-deck');

    if (btnCloseInsp) {
      btnCloseInsp.addEventListener('click', () => this.closeCardInspector());
    }
    if (backdropInsp) {
      backdropInsp.addEventListener('click', () => this.closeCardInspector());
    }
    if (btnMineInsp) {
      btnMineInsp.addEventListener('click', () => this.mineCurrentCard());
    }
    if (deckSelectInsp) {
      deckSelectInsp.addEventListener('change', (e) => {
        this.persistSelectedDeck(e.target.value);
      });
    }

    // Add Compound Popover Events
    const btnClosePop = document.getElementById('btn-close-custom-compound');
    const btnCancelPop = document.getElementById('btn-cancel-custom-compound');
    const btnSavePop = document.getElementById('btn-save-custom-compound');
    const termPopInput = document.getElementById('kanji-add-term');
    const readingPopInput = document.getElementById('kanji-add-reading');
    const meaningPopInput = document.getElementById('kanji-add-meaning');

    if (btnClosePop) {
      btnClosePop.addEventListener('click', () => this.closeAddPopover());
    }
    if (btnCancelPop) {
      btnCancelPop.addEventListener('click', () => this.closeAddPopover());
    }
    if (btnSavePop) {
      btnSavePop.addEventListener('click', () => this.saveCustomCompound());
    }
    if (readingPopInput) {
      readingPopInput.addEventListener('input', () => { this._addCompoundManualReading = true; });
    }
    if (meaningPopInput) {
      meaningPopInput.addEventListener('input', () => { this._addCompoundManualMeaning = true; });
    }
    if (termPopInput) {
      termPopInput.addEventListener('input', () => {
        const val = termPopInput.value.trim();
        if (this._compoundLookupTimer) clearTimeout(this._compoundLookupTimer);
        if (!val) return;
        this._compoundLookupTimer = setTimeout(() => this._autofillCustomCompound(val), 280);
      });
    }

    if (this._popoverDocClickListener) {
      document.removeEventListener('click', this._popoverDocClickListener);
    }
    this._popoverDocClickListener = (e) => {
      if (!this.activePopoverKanji) return;
      const popover = document.getElementById('kanji-add-popover');
      if (popover && !popover.contains(e.target) && !e.target.closest('.kanji-compound-add-btn')) {
        this.closeAddPopover();
      }
    };
    document.addEventListener('click', this._popoverDocClickListener);

    // Global Keydown Handler (Escape closes inspector and popover)
    this._keydownListener = (e) => {
      if (e.key === 'Escape') {
        if (this.activePopoverKanji) {
          this.closeAddPopover();
        } else if (this.activeInspectorCompound) {
          this.closeCardInspector();
        }
      }
    };
  }

  showError(message) {
    const banner = document.getElementById('kanji-error-banner');
    const msg = document.getElementById('kanji-error-msg');
    if (banner && msg) {
      msg.textContent = message;
      banner.style.display = 'flex';
    }
  }

  clearError() {
    const banner = document.getElementById('kanji-error-banner');
    if (banner) {
      banner.style.display = 'none';
    }
  }

  openBrowseAccordion() {
    this.isBrowseOpen = true;
    const toggleBtn = document.getElementById('btn-toggle-kanji-browse');
    const panel = document.getElementById('kanji-accordion-panel');
    const hint = document.getElementById('kanji-trigger-hint');
    if (toggleBtn) {
      toggleBtn.classList.add('is-open');
      toggleBtn.setAttribute('aria-expanded', 'true');
    }
    if (panel) {
      panel.classList.add('is-open');
      panel.setAttribute('aria-hidden', 'false');
    }
    if (hint) hint.textContent = 'Click to collapse';
    this.updateBrowseLabels();
    if (this.browseLoadedLevel !== this.activeLevel || this.browseLoadedLimit !== this.browseLimit) {
      this.loadLevelBrowse(this.activeLevel);
    }
  }

  async loadKanji(rawInput) {
    if (!rawInput || !rawInput.trim()) return;
    const trimmed = rawInput.trim();
    const token = ++this._kanjiLoadToken;
    this.clearError();
    this.pauseStrokes();

    // 1. If input contains a Kanji character (e.g. "静", "静か", "食べる"), extract the first Kanji:
    const kanjiMatch = trimmed.match(/[\u4e00-\u9faf]/);
    let targetChar = kanjiMatch ? kanjiMatch[0] : null;

    // 2. If no Kanji character was in the input (e.g. user typed "quiet", "water", "ta", "mizu", "sei"):
    if (!targetChar) {
      try {
        const searchRes = await apiClient.searchKanji(trimmed);
        if (token !== this._kanjiLoadToken || !this._isMounted) return;
        const results = searchRes?.results || [];
        if (results.length > 0 && results[0].character) {
          targetChar = results[0].character;
        }
      } catch (err) {
        if (token !== this._kanjiLoadToken || !this._isMounted) return;
        console.debug('[Kanji] Search fallback error:', err);
      }
    }

    if (token !== this._kanjiLoadToken || !this._isMounted) return;

    if (!targetChar) {
      this.showError(`No kanji found for "${trimmed}". Try searching by English meaning (e.g. "quiet", "water") or enter a kanji.`);
      return;
    }

    const cleanChar = targetChar;
    this.currentChar = cleanChar;

    const input = document.getElementById('kanji-search-input');
    if (input) input.value = cleanChar;

    const glyphEl = document.getElementById('kanji-glyph');
    if (glyphEl) glyphEl.textContent = cleanChar;

    // Fetch details, stroke order SVG, and compounds in parallel
    const [detailsRes, strokesRes, compoundsRes] = await Promise.allSettled([
      apiClient.getKanjiDetails(cleanChar),
      apiClient.getKanjiStrokes(cleanChar),
      apiClient.getKanjiCompounds(cleanChar, { limit: 15 })
    ]);

    if (token !== this._kanjiLoadToken || !this._isMounted) return;

    if (detailsRes.status === 'fulfilled') {
      this.renderKanjiDetails(cleanChar, detailsRes.value);
    } else {
      const err = detailsRes.reason;
      console.warn('[Kanji] Get details failed:', err);
      this.showError(`Details for "${cleanChar}" not found: ` + (err?.message || 'Network error'));
    }

    if (strokesRes.status === 'fulfilled') {
      this.renderStrokeCanvas(strokesRes.value);
    } else {
      console.warn('[Kanji] Get strokes failed:', strokesRes.reason);
      const canvas = document.getElementById('stroke-canvas');
      if (canvas) {
        canvas.innerHTML = `<div class="text-sm text-muted py-8 text-center">Stroke diagram unavailable for ${escapeHtml(cleanChar)}</div>`;
      }
    }

    if (compoundsRes.status === 'fulfilled') {
      this.renderCompounds(compoundsRes.value?.compounds || []);
    } else {
      console.warn('[Kanji] Get compounds failed:', compoundsRes.reason);
      const list = document.getElementById('compounds-list');
      if (list) {
        list.innerHTML = `<div class="text-sm text-error py-4 text-center">Failed to load compounds.</div>`;
      }
    }
  }

  renderKanjiDetails(char, details) {
    if (!details) return;

    const jlptTag = document.getElementById('kanji-jlpt');
    const meaningsEl = document.getElementById('kanji-meanings');
    const rankEl = document.getElementById('kanji-meta-rank');
    const onyomiEl = document.getElementById('kanji-onyomi');
    const kunyomiEl = document.getElementById('kanji-kunyomi');
    const radicalEl = document.getElementById('kanji-radical');

    const level = details.level || '--';
    const freq = details.freq ? `Frequency Rank #${details.freq}` : 'Rare';
    const strokes = details.strokes ? `${details.strokes} Strokes` : '';
    const meanings = (details.meanings || []).join(' · ') || 'No English meaning';

    if (jlptTag) jlptTag.textContent = `JLPT ${level}`;
    if (meaningsEl) meaningsEl.textContent = meanings;
    if (rankEl) rankEl.textContent = `${freq} · ${strokes}`;

    if (onyomiEl) {
      const on = Array.isArray(details.onyomi) ? details.onyomi.join(', ') : (details.onyomi || '--');
      onyomiEl.textContent = on || 'None';
    }
    if (kunyomiEl) {
      const kun = Array.isArray(details.kunyomi) ? details.kunyomi.join(', ') : (details.kunyomi || '--');
      kunyomiEl.textContent = kun || 'None';
    }
    if (radicalEl) {
      radicalEl.textContent = details.radical || 'None';
    }
  }

  renderStrokeCanvas(svgInput) {
    const canvas = document.getElementById('stroke-canvas');
    if (!canvas) return;

    const svgText = typeof svgInput === 'string' ? svgInput : (svgInput?.svg || '');
    if (!svgText || !svgText.includes('<svg')) {
      canvas.innerHTML = `<div class="text-sm text-muted py-8 text-center">Stroke diagram unavailable for ${this.currentChar || ''}</div>`;
      return;
    }

    canvas.innerHTML = svgText;
    const svgEl = canvas.querySelector('svg');
    if (svgEl) {
      svgEl.setAttribute('id', 'kanjivg-svg');
      svgEl.setAttribute('class', 'kanjivg-svg');
      svgEl.setAttribute('width', '220');
      svgEl.setAttribute('height', '220');
    }

    // Extract stroke paths and stroke order numbers
    this.strokePaths = Array.from(canvas.querySelectorAll('path'));
    this.strokeNumbers = Array.from(canvas.querySelectorAll('text'));
    this.currentStrokes = this.strokePaths.length;
    this.currentStrokeIndex = 0;

    // Style stroke number text elements for pitch-black canvas
    this.strokeNumbers.forEach((t) => {
      t.style.fontFamily = 'var(--font-mono)';
      t.style.fontSize = '10px';
      t.style.fill = 'var(--text-muted)';
      t.style.userSelect = 'none';
    });

    const slider = document.getElementById('stroke-slider');
    if (slider) {
      slider.min = '1';
      slider.max = String(this.currentStrokes || 1);
      slider.value = '1';
    }

    const playBtn = document.getElementById('btn-stroke-play');
    if (playBtn) {
      playBtn.disabled = this.strokePaths.length === 0;
      this.updateHeroPlayButton();
    }

    this.renderStrokeStep(0, false);
  }

  updateHeroPlayButton() {
    const btn = document.getElementById('btn-stroke-play');
    if (!btn) return;
    if (this.isPlaying) {
      btn.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>`;
      btn.setAttribute('aria-label', 'Pause stroke animation');
      btn.setAttribute('title', 'Pause animation');
    } else {
      btn.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>`;
      btn.setAttribute('aria-label', 'Play stroke animation');
      btn.setAttribute('title', 'Play animation');
    }
  }

  renderStrokeStep(index, isAnimating = false) {
    if (!this.strokePaths || this.strokePaths.length === 0) return;
    this.currentStrokeIndex = Math.max(0, Math.min(index, this.strokePaths.length - 1));

    this.strokePaths.forEach((path, i) => {
      const length = (typeof path.getTotalLength === 'function') ? path.getTotalLength() : 100;
      path.style.strokeDasharray = `${length}px ${length}px`;
      path.style.fill = 'none';

      if (i < this.currentStrokeIndex) {
        path.style.stroke = 'var(--warm-paper)';
        path.style.opacity = '1';
        path.style.strokeWidth = '3';
        path.style.strokeDashoffset = '0px';
      } else if (i === this.currentStrokeIndex) {
        path.style.stroke = 'var(--gold-eye)';
        path.style.opacity = '1';
        path.style.strokeWidth = '4.5';
        path.style.strokeDashoffset = isAnimating ? `${length}px` : '0px';
      } else {
        path.style.stroke = 'var(--tactile-stroke)';
        path.style.opacity = '0.2';
        path.style.strokeWidth = '2';
        path.style.strokeDashoffset = '0px';
      }
    });

    // Progressive stroke order numbers
    this.strokeNumbers.forEach((numEl, i) => {
      if (i <= this.currentStrokeIndex) {
        numEl.style.display = 'block';
        numEl.style.fill = (i === this.currentStrokeIndex) ? 'var(--gold-eye)' : 'var(--text-muted)';
        numEl.style.fontWeight = (i === this.currentStrokeIndex) ? '700' : '400';
      } else {
        numEl.style.display = 'none';
      }
    });

    const counter = document.getElementById('stroke-counter');
    if (counter) {
      counter.textContent = `Stroke ${this.currentStrokeIndex + 1} of ${this.currentStrokes || this.strokePaths.length}`;
    }

    const slider = document.getElementById('stroke-slider');
    if (slider) {
      slider.value = String(this.currentStrokeIndex + 1);
    }
  }

  toggleStrokePlay() {
    if (this.isPlaying) {
      this.pauseStrokes();
    } else {
      this.startStrokePlay();
    }
  }

  startStrokePlay() {
    if (this.strokePaths.length === 0) return;
    this.cancelStrokeAnimations();
    this.isPlaying = true;
    this.updateHeroPlayButton();

    if (this.currentStrokeIndex >= this.strokePaths.length - 1) {
      this.currentStrokeIndex = 0;
      this.renderStrokeStep(0, true);
    } else {
      this.renderStrokeStep(this.currentStrokeIndex, true);
    }

    this.animateCurrentStroke(this.strokePlayToken);
  }

  pauseStrokes() {
    this.isPlaying = false;
    this.cancelStrokeAnimations();
    this.updateHeroPlayButton();
    this.renderStrokeStep(this.currentStrokeIndex, false);
  }

  replayStrokes() {
    this.cancelStrokeAnimations();
    this.isPlaying = false;
    this.currentStrokeIndex = 0;
    this.renderStrokeStep(0, false);
    this.startStrokePlay();
  }

  cancelStrokeAnimations() {
    this.strokePlayToken += 1;
    if (this._strokeRafId) {
      cancelAnimationFrame(this._strokeRafId);
      this._strokeRafId = null;
    }
    this.strokeAnimations.forEach((animation) => {
      try {
        animation.cancel();
      } catch (e) {}
    });
    this.strokeAnimations.clear();
  }

  animateCurrentStroke(playToken) {
    if (!this.isPlaying || playToken !== this.strokePlayToken) return;

    const path = this.strokePaths[this.currentStrokeIndex];
    if (!path) {
      this.pauseStrokes();
      return;
    }

    const rawLen = (typeof path.getTotalLength === 'function') ? path.getTotalLength() : 100;
    const length = Number.isFinite(rawLen) && rawLen > 0 ? rawLen : 100;
    path.style.strokeDasharray = `${length} ${length}`;
    path.style.strokeDashoffset = `${length}`;
    path.style.stroke = 'var(--gold-eye)';
    path.style.strokeWidth = '4.5';
    path.style.opacity = '1';
    path.style.fill = 'none';

    const duration = Math.max(360, Math.min(Math.round(length * 2.8), 900));
    const startTime = performance.now();

    const step = (now) => {
      if (!this.isPlaying || playToken !== this.strokePlayToken) {
        this._strokeRafId = null;
        return;
      }
      const elapsed = now - startTime;
      const t = Math.min(1, Math.max(0, elapsed / duration));
      const eased = 1 - Math.pow(1 - t, 3);
      path.style.strokeDashoffset = `${(length * (1 - eased)).toFixed(2)}`;

      if (t < 1) {
        this._strokeRafId = requestAnimationFrame(step);
      } else {
        this._strokeRafId = null;
        path.style.strokeDashoffset = '0';
        path.style.fill = 'none';
        this.advanceStroke(playToken);
      }
    };

    this._strokeRafId = requestAnimationFrame(step);
  }

  advanceStroke(playToken) {
    if (!this.isPlaying || playToken !== this.strokePlayToken) return;
    if (this.currentStrokeIndex < this.strokePaths.length - 1) {
      this.renderStrokeStep(this.currentStrokeIndex + 1, true);
      this.animateCurrentStroke(playToken);
    } else {
      this.isPlaying = false;
      this.updateHeroPlayButton();
      this.renderStrokeStep(this.strokePaths.length - 1, false);
      const lastPath = this.strokePaths[this.strokePaths.length - 1];
      if (lastPath) {
        lastPath.style.stroke = 'var(--warm-paper)';
        lastPath.style.strokeWidth = '3';
        lastPath.style.strokeDashoffset = '0px';
        lastPath.style.fill = 'none';
      }
    }
  }

  renderCompounds(compounds) {
    const list = document.getElementById('compounds-list');
    if (!list) return;

    if (!compounds || compounds.length === 0) {
      list.innerHTML = `<div class="text-sm text-muted py-4 text-center">No common compounds found for ${escapeHtml(this.currentChar)}.</div>`;
      return;
    }

    list.innerHTML = compounds.map((c) => {
      const alreadySaved = Boolean(this.knownWordsSet && this.knownWordsSet.has(c.term));
      return `
      <div class="compound-row">
        <div class="compound-head">
          <ruby class="compound-glyph">${escapeHtml(c.term)}<rt>${escapeHtml(c.reading || '')}</rt></ruby>
          <span class="compound-gloss">${escapeHtml(c.meaning || '')}</span>
        </div>
        <button
          type="button"
          class="tactile-btn tactile-btn-sm tactile-btn-primary btn-mine-compound ${alreadySaved ? 'is-mined' : ''}"
          data-expr="${escapeHtml(c.term)}"
          data-read="${escapeHtml(c.reading || '')}"
          data-gloss="${escapeHtml(c.meaning || '')}"
          ${alreadySaved ? 'disabled' : ''}
        >${alreadySaved ? 'Already Saved' : 'Mine'}</button>
      </div>
    `;
    }).join('');

    // Attach 1-Click Mine listeners
    list.querySelectorAll('.btn-mine-compound').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const expr = btn.dataset.expr;
        const read = btn.dataset.read;
        const gloss = btn.dataset.gloss;

        btn.disabled = true;
        btn.textContent = 'Mining...';

        try {
          const targetDeck = await this.getTargetDeck();
          if (!targetDeck) {
            throw new Error('No Anki deck selected. Please choose a deck in Settings.');
          }
          const payload = {
            expression: expr,
            reading: read || expr,
            meaning: gloss,
            deck_name: targetDeck,
            tags: 'kanji-compound'
          };
          const saveRes = typeof apiClient.saveAndSyncCard === 'function'
            ? await apiClient.saveAndSyncCard(payload)
            : await apiClient.saveCard(payload);
          this.knownWordsSet.add(expr);
          apiClient.markKnownWord(expr).catch(() => {});
          btn.textContent = (saveRes?.is_duplicate || saveRes?.status === 'already_saved') ? 'Already Saved' : 'Mined';
          btn.classList.add('is-mined');
        } catch (err) {
          console.error('[Kanji] Save compound failed:', err);
          btn.disabled = false;
          btn.textContent = 'Mine';
          this.showError(`Failed to mine "${expr}": ` + (err.message || 'Save error'));
        }
      });
    });
  }

  updateBrowseLabels() {
    const title = document.getElementById('kanji-accordion-title');
    const optAll = document.getElementById('kanji-limit-opt-all');
    if (title) {
      title.textContent = this.isBrowseOpen
        ? `Hide ${this.activeLevel} Kanji Mastery`
        : `Show ${this.activeLevel} Kanji Mastery`;
    }
    if (optAll) {
      optAll.textContent = `All ${this.activeLevel} Kanji`;
    }
  }

  async loadLevelBrowse(level) {
    const container = document.getElementById('kanji-browse-chips');
    if (!container) return;

    const token = ++this._browseLoadToken;
    const limitVal = this.browseLimit === 'all' ? 2500 : (parseInt(this.browseLimit, 10) || 36);
    const browseCacheKey = `kiroku:kanji-browse:${level}:${limitVal}`;
    const renderBrowseGrid = (kanjiList, totalKanji, seenMap, knownWords) => {
      const badge = document.getElementById('kanji-total-count-badge');
      if (badge) badge.textContent = `${totalKanji} kanji`;
      const optAll = document.getElementById('kanji-limit-opt-all');
      if (optAll) optAll.textContent = `All (${totalKanji})`;
      if (kanjiList.length === 0) {
        container.innerHTML = `<span class="text-xs text-muted">No kanji listed for ${level}.</span>`;
        return;
      }
      container.innerHTML = `
        <div class="kanji-mastery-grid">
          ${kanjiList.map((k) => {
            const seenCount = seenMap[k.character] || 0;
            const isKnown = knownWords.has(k.character);
            const isMastered = isKnown || seenCount >= 3;
            const progressPct = isMastered ? 100 : (seenCount > 0 ? Math.min(80, Math.max(30, seenCount * 25)) : 0);
            const reading = k.reading || k.onyomi || (Array.isArray(k.meanings) ? k.meanings[0] : (k.meanings || ''));
            const masteredClass = isMastered ? 'is-mastered' : '';
            const activeClass = k.character === this.currentChar ? 'is-active' : '';
            const titleText = isMastered
              ? `${k.character} (Mastered · ${reading})`
              : (seenCount > 0 ? `${k.character} (${seenCount} seen · ${reading})` : `${k.character} (${reading})`);

            return `
              <button
                type="button"
                class="kanji-squircle-card ${masteredClass} ${activeClass}"
                data-char="${escapeHtml(k.character)}"
                title="${escapeHtml(titleText)}"
              >
                <span class="kanji-char ${isMastered ? 'text-gold' : ''}">${escapeHtml(k.character)}</span>
                <span class="kanji-sub-reading">${escapeHtml(reading)}</span>
                <div class="kanji-progress-bar">
                  <div class="kanji-progress-fill ${isMastered ? 'is-mastered' : ''}" style="width: ${progressPct}%;"></div>
                </div>
              </button>
            `;
          }).join('')}
        </div>
      `;
      container.querySelectorAll('.kanji-squircle-card').forEach((card) => {
        card.addEventListener('click', () => {
          container.querySelectorAll('.kanji-squircle-card').forEach((c) => c.classList.remove('is-active'));
          card.classList.add('is-active');
          this.loadKanji(card.dataset.char);
        });
      });
    };

    let hasCachedBrowse = false;
    if (typeof localStorage !== 'undefined') {
      try {
        const cachedRaw = localStorage.getItem(browseCacheKey);
        if (cachedRaw) {
          const cached = JSON.parse(cachedRaw);
          if (Array.isArray(cached?.kanji) && cached.kanji.length > 0) {
            hasCachedBrowse = true;
            renderBrowseGrid(cached.kanji, cached.total ?? cached.kanji.length, cached.seenMap || {}, this.knownWordsSet || new Set());
          }
        }
      } catch (err) { console.debug('[Kanji] Storage cache notice:', err); }
    }

    if (!hasCachedBrowse) {
      container.innerHTML = `<span class="text-xs text-muted">Loading ${level} kanji...</span>`;
    }

    try {
      const [browseRes, seenRes, knownRes] = await Promise.allSettled([
        apiClient.browseKanji({ level, limit: limitVal }),
        apiClient.getSeenKanji(),
        apiClient.getKnownWords()
      ]);

      if (token !== this._browseLoadToken || !this._isMounted) return;

      const kanjiList = (browseRes.status === 'fulfilled' && browseRes.value?.kanji) ? browseRes.value.kanji : [];
      const totalKanji = (browseRes.status === 'fulfilled' && typeof browseRes.value?.total === 'number') ? browseRes.value.total : kanjiList.length;

      this.browseLoadedLevel = level;
      this.browseLoadedLimit = this.browseLimit;

      const seenMap = (seenRes.status === 'fulfilled' && seenRes.value?.seen_kanji) ? seenRes.value.seen_kanji : {};

      let knownWords = new Set();
      if (knownRes.status === 'fulfilled' && knownRes.value) {
        const val = knownRes.value;
        const words = [
          ...(val.marked_known || []),
          ...(val.mined_words || []),
          ...(Array.isArray(val.words) ? val.words : (Array.isArray(val) ? val : []))
        ];
        knownWords = new Set(words);
        this.knownWordsSet = knownWords;
      }

      if (typeof localStorage !== 'undefined' && kanjiList.length > 0) {
        try {
          localStorage.setItem(browseCacheKey, JSON.stringify({ kanji: kanjiList, total: totalKanji, seenMap }));
        } catch (err) { console.debug('[Kanji] Storage cache notice:', err); }
      }

      renderBrowseGrid(kanjiList, totalKanji, seenMap, knownWords);
    } catch (err) {
      console.warn('[Kanji] Browse kanji error:', err);
      container.innerHTML = `<span class="text-xs text-error">Browse error: ${escapeHtml(err.message || 'Offline')}</span>`;
    }
  }

  setViewMode(mode) {
    if (this.viewMode === mode) return;
    this.viewMode = mode;

    const gridEl = document.getElementById('kanji-grid-view');
    const listEl = document.getElementById('kanji-list-view-container');
    const btnGrid = document.getElementById('btn-view-grid');
    const btnList = document.getElementById('btn-view-list');

    if (btnGrid) {
      btnGrid.classList.toggle('is-active', mode === 'grid');
      btnGrid.setAttribute('aria-selected', String(mode === 'grid'));
    }
    if (btnList) {
      btnList.classList.toggle('is-active', mode === 'list');
      btnList.setAttribute('aria-selected', String(mode === 'list'));
    }

    if (gridEl) gridEl.style.display = mode === 'grid' ? '' : 'none';
    if (listEl) listEl.style.display = mode === 'list' ? '' : 'none';

    if (mode === 'list' && this.listItems.length === 0) {
      this.loadStudyList(this.listLevel, 0);
    } else if (mode === 'grid') {
      this.openBrowseAccordion();
    }
  }

  setListLevel(level) {
    if (this.listLevel === level && this.listItems.length > 0) return;
    this.listLevel = level;

    const pills = this.container.querySelectorAll('.kanji-list-level-pill');
    pills.forEach((p) => p.classList.toggle('is-active', p.dataset.listLevel === level));

    this.listOffset = 0;
    this.listItems = [];
    this.listSearchQuery = '';
    const searchInput = document.getElementById('kanji-list-search-input');
    if (searchInput) searchInput.value = '';

    this.loadStudyList(level, 0);
  }

  toggleCoverMode() {
    this.isCoverMode = !this.isCoverMode;
    const btn = document.getElementById('btn-toggle-cover-mode');
    const list = document.getElementById('kanji-textbook-list');

    if (btn) {
      btn.classList.toggle('is-active', this.isCoverMode);
      btn.setAttribute('aria-pressed', String(this.isCoverMode));
      const span = btn.querySelector('span');
      if (span) span.textContent = this.isCoverMode ? 'Readings Blurred' : 'Blur Readings';
    }

    if (list) {
      list.classList.toggle('kanji-cover-active', this.isCoverMode);
      const readingBoxes = list.querySelectorAll('.kanji-list-readings');
      readingBoxes.forEach((rb) => {
        rb.classList.toggle('kanji-reading-blur', this.isCoverMode);
        rb.classList.remove('is-unblurred');
      });
    }
  }

  async loadStudyList(level = this.listLevel, offset = 0, append = false) {
    if (append && this.isLoadingList) return;
    if (!append && this._listRenderRafId) {
      cancelAnimationFrame(this._listRenderRafId);
      this._listRenderRafId = null;
    }
    const token = ++this._listLoadToken;
    this.isLoadingList = true;

    const listEl = document.getElementById('kanji-textbook-list');
    const summaryEl = document.getElementById('kanji-list-summary');
    const loadingEl = document.getElementById('kanji-list-loading');

    const listCacheKey = `kiroku:kanji-list:${level}:${offset}:${this.listLimit}`;
    let hasCachedList = false;
    if (!append && listEl && typeof localStorage !== 'undefined') {
      try {
        const cachedRaw = localStorage.getItem(listCacheKey);
        if (cachedRaw) {
          const cached = JSON.parse(cachedRaw);
          if (Array.isArray(cached?.items) && cached.items.length > 0) {
            hasCachedList = true;
            this.listItems = cached.items;
            this.listTotalCount = typeof cached.total === 'number' ? cached.total : cached.items.length;
            this.listOffset = offset;
            listEl.innerHTML = cached.items.slice(0, 50).map((it) => this.renderListRow(it)).join('');
          }
        }
      } catch (err) { console.debug('[Kanji] Storage cache notice:', err); }
    }

    if (!append && !hasCachedList && listEl && this.listItems.length === 0) {
      listEl.innerHTML = '<div class="text-xs text-muted py-8 text-center font-mono">Loading textbook study list...</div>';
    }
    if (loadingEl && !hasCachedList) loadingEl.style.display = 'block';

    try {
      const [studyRes, knownRes] = await Promise.allSettled([
        apiClient.getKanjiStudyList({
          level: level,
          limit: this.listLimit,
          offset: offset
        }),
        apiClient.getKnownWords(),
      ]);

      if (token !== this._listLoadToken || !this._isMounted) return;

      if (knownRes.status === 'fulfilled' && knownRes.value) {
        const val = knownRes.value;
        const words = [
          ...(val.marked_known || []),
          ...(val.mined_words || []),
          ...(Array.isArray(val.words) ? val.words : (Array.isArray(val) ? val : []))
        ];
        this.knownWordsSet = new Set(words);
      }

      if (studyRes.status === 'rejected') {
        throw studyRes.reason || new Error('Network error loading study list');
      }

      const res = studyRes.value;
      const items = res?.items || [];
      this.listTotalCount = typeof res?.total === 'number' ? res.total : items.length;
      this.listOffset = offset;

      if (!append && typeof localStorage !== 'undefined' && items.length > 0) {
        try {
          localStorage.setItem(listCacheKey, JSON.stringify({ items: items.slice(0, 100), total: this.listTotalCount }));
        } catch (err) { console.debug('[Kanji] Storage cache notice:', err); }
      }

      if (!append) {
        this.listItems = items;
        if (listEl) {
          if (items.length === 0) {
            listEl.innerHTML = '<div class="text-xs text-muted py-8 text-center font-mono">No kanji found for this level.</div>';
          } else {
            // Render first 50 items immediately for sub-16ms initial paint
            const firstBatch = items.slice(0, 50);
            listEl.innerHTML = firstBatch.map((it) => this.renderListRow(it)).join('');

            // Progressively append remaining items via requestAnimationFrame
            if (items.length > 50) {
              const remaining = items.slice(50);
              const chunkSize = 100;
              let currentIdx = 0;

              const renderNextChunk = () => {
                if (token !== this._listLoadToken || !this._isMounted || currentIdx >= remaining.length || this.listLevel !== level || this.viewMode !== 'list') {
                  this._listRenderRafId = null;
                  return;
                }
                const chunk = remaining.slice(currentIdx, currentIdx + chunkSize);
                currentIdx += chunkSize;
                const fragment = document.createRange().createContextualFragment(
                  chunk.map((it) => this.renderListRow(it)).join('')
                );
                listEl.appendChild(fragment);
                if (this.listSearchQuery) {
                  this.filterList(this.listSearchQuery);
                }
                if (currentIdx < remaining.length) {
                  this._listRenderRafId = requestAnimationFrame(renderNextChunk);
                } else {
                  this._listRenderRafId = null;
                }
              };
              this._listRenderRafId = requestAnimationFrame(renderNextChunk);
            }
          }
        }
      } else {
        this.listItems.push(...items);
        if (listEl) {
          const fragment = document.createRange().createContextualFragment(
            items.map((it) => this.renderListRow(it)).join('')
          );
          listEl.appendChild(fragment);
        }
      }

      if (summaryEl) {
        summaryEl.textContent = `Showing ${this.listItems.length} of ${this.listTotalCount} kanji in ${level}`;
      }

      if (this.listSearchQuery) {
        this.filterList(this.listSearchQuery);
      }
    } catch (err) {
      if (token !== this._listLoadToken || !this._isMounted) return;
      console.error('[Kanji] Load study list error:', err);
      if (!append && listEl) {
        listEl.innerHTML = `<div class="text-xs text-error py-8 text-center font-mono">Failed to load study list. <button type="button" class="tactile-btn tactile-btn-sm ml-2" id="btn-retry-study-list">Retry</button></div>`;
        const retryBtn = document.getElementById('btn-retry-study-list');
        if (retryBtn) {
          retryBtn.addEventListener('click', () => this.loadStudyList(level, offset, append));
        }
      }
    } finally {
      if (token === this._listLoadToken) {
        this.isLoadingList = false;
        if (loadingEl) loadingEl.style.display = 'none';
      }
    }
  }

  renderListRow(item) {
    const isKnown = Boolean(this.knownWordsSet?.has(item.character));
    const onyomiStr = Array.isArray(item.onyomi) && item.onyomi.length > 0
      ? item.onyomi.join('、 ')
      : (typeof item.onyomi === 'string' && item.onyomi.trim() ? item.onyomi : '―');
    const kunyomiStr = Array.isArray(item.kunyomi) && item.kunyomi.length > 0
      ? item.kunyomi.join('、 ')
      : (typeof item.kunyomi === 'string' && item.kunyomi.trim() ? item.kunyomi : '―');
    const meaningsStr = Array.isArray(item.meanings) && item.meanings.length > 0
      ? item.meanings.slice(0, 3).join(', ')
      : (typeof item.meanings === 'string' && item.meanings.trim() ? item.meanings : '');

    const allCompounds = [
      ...(item.custom_compounds || []).map((c) => ({ ...c, isCustom: true })),
      ...(item.compounds || []).map((c) => ({ ...c, isCustom: false })),
    ];

    const compoundsHtml = allCompounds.map((comp) => {
      const term = escapeHtml(comp.term || comp.expression || '');
      const reading = escapeHtml(comp.reading || '');
      const meaning = escapeHtml(comp.meaning || '');
      const isCustom = comp.isCustom;

      let glyphHtml = term;
      if (reading && reading !== term) {
        glyphHtml = `<ruby>${term}<rt>${reading}</rt></ruby>`;
      }

      return `
        <div
          class="kanji-compound-chip ${isCustom ? 'kanji-compound-chip-custom' : ''}"
          data-term="${term}"
          data-reading="${reading}"
          data-meaning="${meaning}"
          data-char="${escapeHtml(item.character)}"
          role="button"
          tabindex="0"
          title="Inspect compound: ${term} (${reading}) - ${meaning}"
        >
          <span class="kanji-chip-head">${glyphHtml}</span>
          ${meaning ? `<span class="kanji-chip-gloss">${meaning}</span>` : ''}
        </div>
      `;
    }).join('');

    const searchHaystack = `${item.character} ${onyomiStr} ${kunyomiStr} ${meaningsStr} ${allCompounds.map((c) => c.term + ' ' + c.reading).join(' ')}`.toLowerCase();

    return `
      <div class="kanji-list-row tactile-card" data-char="${escapeHtml(item.character)}" data-search="${escapeHtml(searchHaystack)}">
        <span class="kanji-list-index" role="button" tabindex="0" title="Inspect ${escapeHtml(item.character)} in drawer" data-char="${escapeHtml(item.character)}">${item.index ?? ''}</span>
        <span
          class="kanji-list-char font-display ${isKnown ? 'is-known' : ''}"
          role="button"
          tabindex="0"
          title="${isKnown ? `${item.character} (Marked known · Click to unmark)` : `${item.character} (Click to mark known)`}"
          data-char="${escapeHtml(item.character)}"
        >
          ${escapeHtml(item.character)}
        </span>
        <div class="kanji-list-readings ${this.isCoverMode ? 'kanji-reading-blur' : ''}">
          <div class="kanji-onyomi-line font-japanese" title="On'yomi (Katakana)">${escapeHtml(onyomiStr)}</div>
          <div class="kanji-kunyomi-line font-japanese" title="Kun'yomi (Hiragana)">${escapeHtml(kunyomiStr)}</div>
          ${meaningsStr ? `<div class="kanji-meaning-line text-muted" title="${escapeHtml(meaningsStr)}">${escapeHtml(meaningsStr)}</div>` : ''}
        </div>
        <div class="kanji-list-compounds">
          ${compoundsHtml}
          <button
            type="button"
            class="kanji-compound-add-btn"
            data-char="${escapeHtml(item.character)}"
            title="Add custom compound for ${escapeHtml(item.character)}"
            aria-label="Add custom compound"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
              <path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/>
            </svg>
          </button>
        </div>
      </div>
    `;
  }

  filterList(query) {
    this.listSearchQuery = query;
    const cleanQuery = query.trim().toLowerCase();
    const rows = this.container.querySelectorAll('.kanji-list-row');
    let visibleCount = 0;

    rows.forEach((row) => {
      const searchData = row.dataset.search || '';
      const char = row.dataset.char || '';
      const matches = !cleanQuery || searchData.includes(cleanQuery) || char.includes(cleanQuery);
      row.style.display = matches ? '' : 'none';
      if (matches) visibleCount++;
    });

    const summaryEl = document.getElementById('kanji-list-summary');
    if (summaryEl) {
      if (cleanQuery) {
        summaryEl.textContent = `Filtered: ${visibleCount} of ${this.listItems.length} kanji matching "${query}"`;
      } else {
        summaryEl.textContent = `Showing ${this.listItems.length} of ${this.listTotalCount} kanji in ${this.listLevel}`;
      }
    }
  }

  openCardInspector(data) {
    this.activeInspectorCompound = data;
    const drawer = document.getElementById('kanji-card-inspector');
    const backdrop = document.getElementById('kanji-inspector-backdrop');
    if (!drawer || !backdrop) return;

    const heroReading = document.getElementById('kanji-insp-hero-reading');
    const heroExpr = document.getElementById('kanji-insp-hero-expression');
    const heroMeaning = document.getElementById('kanji-insp-hero-meaning');
    const termInput = document.getElementById('kanji-insp-term');
    const readingInput = document.getElementById('kanji-insp-reading');
    const meaningInput = document.getElementById('kanji-insp-meaning');
    const tagsInput = document.getElementById('kanji-insp-tags');
    const notesInput = document.getElementById('kanji-insp-notes');
    const feedback = document.getElementById('kanji-insp-feedback');

    const term = data.term || '';
    const reading = data.reading || '';
    const meaning = data.meaning || '';

    if (heroExpr) heroExpr.textContent = term || '—';
    if (heroReading) {
      heroReading.textContent = reading && reading !== term ? reading : '';
      heroReading.style.display = (reading && reading !== term) ? 'block' : 'none';
    }
    if (heroMeaning) {
      heroMeaning.textContent = meaning;
      heroMeaning.style.display = meaning ? 'block' : 'none';
    }

    if (termInput) termInput.value = term;
    if (readingInput) readingInput.value = reading;
    if (meaningInput) meaningInput.value = meaning;
    if (tagsInput) tagsInput.value = `kanji, ${this.listLevel || 'N?'}, ${data.char || ''}`;
    if (notesInput) notesInput.value = '';
    if (feedback) feedback.style.display = 'none';

    const deckSelect = document.getElementById('kanji-insp-deck');
    if (deckSelect) {
      this.loadAvailableDecks().then(({ decks, preferredDeck }) => {
        if (!this.activeInspectorCompound || !this._isMounted) return;
        deckSelect.innerHTML = decks.map((d) => `
          <option value="${escapeHtml(d)}" ${d === preferredDeck ? 'selected' : ''}>${escapeHtml(d)}</option>
        `).join('');
        deckSelect.value = preferredDeck;
      }).catch((err) => {
        console.debug('[Kanji] Error refreshing deck select in inspector:', err);
      });
    }

    backdrop.style.display = 'block';
    drawer.classList.add('is-open');
    drawer.setAttribute('aria-hidden', 'false');
  }

  closeCardInspector() {
    this.activeInspectorCompound = null;
    const drawer = document.getElementById('kanji-card-inspector');
    const backdrop = document.getElementById('kanji-inspector-backdrop');
    if (drawer) {
      drawer.classList.remove('is-open');
      drawer.setAttribute('aria-hidden', 'true');
    }
    if (backdrop) backdrop.style.display = 'none';
  }

  async mineCurrentCard() {
    const termInput = document.getElementById('kanji-insp-term');
    const readingInput = document.getElementById('kanji-insp-reading');
    const meaningInput = document.getElementById('kanji-insp-meaning');
    const tagsInput = document.getElementById('kanji-insp-tags');
    const notesInput = document.getElementById('kanji-insp-notes');
    const deckSelect = document.getElementById('kanji-insp-deck');
    const feedback = document.getElementById('kanji-insp-feedback');
    const btnMine = document.getElementById('btn-kanji-insp-mine');

    const term = termInput?.value.trim();
    const reading = readingInput?.value.trim() || term;
    const meaning = meaningInput?.value.trim() || '';
    const tags = tagsInput?.value.trim() || '';
    const notes = notesInput?.value.trim() || '';
    const deck = deckSelect?.value || 'Default';

    if (!term) return;

    if (deck) {
      this.persistSelectedDeck(deck);
    }

    if (btnMine) btnMine.disabled = true;
    if (feedback) {
      feedback.style.display = 'block';
      feedback.style.color = 'var(--text-muted)';
      feedback.textContent = 'Saving card...';
    }

    try {
      const cardData = {
        expression: term,
        reading: reading || term,
        meaning: meaning,
        tags: tags,
        notes: notes,
        deck_name: deck,
        card_kind: 'vocab',
        jlpt_level: this.listLevel,
      };
      const saveRes = typeof apiClient.saveAndSyncCard === 'function'
        ? await apiClient.saveAndSyncCard(cardData)
        : await apiClient.saveCard(cardData);
      this.knownWordsSet.add(term);
      apiClient.markKnownWord(term).catch(() => {});

      if (feedback) {
        feedback.style.color = 'var(--gold-eye)';
        const isDup = Boolean(saveRes?.is_duplicate || saveRes?.status === 'already_saved');
        feedback.textContent = isDup
          ? 'Already saved in Kiroku!'
          : (saveRes?.sync_status === 'synced' ? 'Card successfully mined to Kiroku & Anki!' : 'Card saved locally (Anki offline).');
      }
      if (this._mineCloseTimer) clearTimeout(this._mineCloseTimer);
      this._mineCloseTimer = setTimeout(() => {
        this._mineCloseTimer = null;
        this.closeCardInspector();
        if (btnMine) btnMine.disabled = false;
      }, 700);
    } catch (err) {
      console.error('[Kanji] Mine card error:', err);
      if (feedback) {
        feedback.style.color = 'var(--vermilion)';
        feedback.textContent = `Mining failed: ${err.message || 'Error saving card'}`;
      }
      if (btnMine) btnMine.disabled = false;
    }
  }

  openAddPopover(char, targetBtn) {
    this.activePopoverKanji = char;
    const popover = document.getElementById('kanji-add-popover');
    const title = document.getElementById('kanji-add-popover-title');
    const termInput = document.getElementById('kanji-add-term');
    const readingInput = document.getElementById('kanji-add-reading');
    const meaningInput = document.getElementById('kanji-add-meaning');

    if (!popover || !targetBtn) return;

    if (title) title.textContent = `Add Compound for ${char}`;
    this._addCompoundManualReading = false;
    this._addCompoundManualMeaning = false;
    if (termInput) {
      termInput.value = '';
      termInput.placeholder = `e.g. ${char}...`;
    }
    if (readingInput) readingInput.value = '';
    if (meaningInput) meaningInput.value = '';

    if (window.innerWidth <= 768) {
      popover.style.left = '50%';
      popover.style.top = '50%';
      popover.style.transform = 'translate(-50%, -50%)';
    } else {
      const rect = targetBtn.getBoundingClientRect();
      const popoverWidth = 280;
      let left = rect.left - popoverWidth + 30;
      if (left < 10) left = 10;
      let top = rect.bottom + 8;
      if (top + 240 > window.innerHeight - 90) {
        top = Math.max(16, rect.top - 240);
      }
      popover.style.left = `${left}px`;
      popover.style.top = `${top}px`;
      popover.style.transform = '';
    }
    popover.style.display = 'flex';

    if (this._popoverFocusTimer) clearTimeout(this._popoverFocusTimer);
    this._popoverFocusTimer = setTimeout(() => {
      this._popoverFocusTimer = null;
      termInput?.focus();
    }, 50);
  }

  async _autofillCustomCompound(term) {
    this._compoundLookupSeq = (this._compoundLookupSeq || 0) + 1;
    const seq = this._compoundLookupSeq;
    try {
      const res = await apiClient.lookupWord(term);
      if (seq !== this._compoundLookupSeq) return;
      const entry = res?.entries?.[0] || (res?.expression ? res : null);
      if (!entry) return;
      const readingInput = document.getElementById('kanji-add-reading');
      const meaningInput = document.getElementById('kanji-add-meaning');
      if (readingInput && !this._addCompoundManualReading && entry.reading) {
        readingInput.value = entry.reading;
      }
      const meanings = Array.isArray(entry.meanings) ? entry.meanings : (entry.meaning ? [entry.meaning] : []);
      if (meaningInput && !this._addCompoundManualMeaning && meanings.length > 0) {
        meaningInput.value = meanings.slice(0, 3).join('; ');
      }
    } catch (_) {}
  }

  closeAddPopover() {
    this.activePopoverKanji = null;
    if (this._compoundLookupTimer) {
      clearTimeout(this._compoundLookupTimer);
      this._compoundLookupTimer = null;
    }
    if (this._popoverFocusTimer) {
      clearTimeout(this._popoverFocusTimer);
      this._popoverFocusTimer = null;
    }
    const popover = document.getElementById('kanji-add-popover');
    if (popover) popover.style.display = 'none';
  }

  async saveCustomCompound() {
    const termInput = document.getElementById('kanji-add-term');
    const readingInput = document.getElementById('kanji-add-reading');
    const meaningInput = document.getElementById('kanji-add-meaning');
    const saveBtn = document.getElementById('btn-save-custom-compound');

    const char = this.activePopoverKanji;
    const term = termInput?.value.trim();
    const reading = readingInput?.value.trim() || term;
    const meaning = meaningInput?.value.trim() || '';

    if (!char || !term) return;
    if (saveBtn?.disabled) return;
    if (saveBtn) saveBtn.disabled = true;

    try {
      await apiClient.addCustomCompound({
        character: char,
        term,
        reading,
        meaning,
      });

      const listItem = this.listItems.find((it) => it.character === char);
      if (listItem) {
        listItem.custom_compounds = listItem.custom_compounds || [];
        listItem.custom_compounds.push({ term, reading, meaning });
      }

      const row = this.container.querySelector(`.kanji-list-row[data-char="${char}"]`);
      if (row) {
        const tray = row.querySelector('.kanji-list-compounds');
        const addBtn = tray?.querySelector('.kanji-compound-add-btn');
        if (tray && addBtn) {
          let glyphHtml = escapeHtml(term);
          if (reading && reading !== term) {
            glyphHtml = `<ruby>${escapeHtml(term)}<rt>${escapeHtml(reading)}</rt></ruby>`;
          }
          const chipHtml = `
            <div
              class="kanji-compound-chip kanji-compound-chip-custom"
              data-term="${escapeHtml(term)}"
              data-reading="${escapeHtml(reading)}"
              data-meaning="${escapeHtml(meaning)}"
              data-char="${escapeHtml(char)}"
              role="button"
              tabindex="0"
              title="Inspect compound: ${escapeHtml(term)} (${escapeHtml(reading)}) - ${escapeHtml(meaning)}"
            >
              <span class="kanji-chip-head">${glyphHtml}</span>
              ${meaning ? `<span class="kanji-chip-gloss">${escapeHtml(meaning)}</span>` : ''}
            </div>
          `;
          const chipEl = document.createRange().createContextualFragment(chipHtml);
          tray.insertBefore(chipEl, addBtn);
        }
      }

      this.closeAddPopover();
    } catch (err) {
      console.error('[Kanji] Save custom compound error:', err);
      this.showError(`Failed to save compound "${term}": ${err.message || 'Save error'}`);
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
  }

  async startKanjiReview(level = getCachedJlptLevel() || this.listLevel || this.activeLevel || '') {
    if (this._isStartingReview || this.kanjiReviewSession) return;
    this._isStartingReview = true;
    const token = ++this._reviewStartToken;
    const resolved = level || getCachedJlptLevel() || this.listLevel || this.activeLevel || '';
    const targetLevel = resolved.toUpperCase() === 'JOYO' ? 'JOYO' : resolved.toUpperCase();
    try {
      const [studyRes, knownRes, targetDeck] = await Promise.all([
        (this.viewMode === 'list' && this.listLevel === targetLevel && this.listItems.length > 0)
          ? Promise.resolve({ items: this.listItems })
          : apiClient.getKanjiStudyList({ level: targetLevel, limit: 2500, offset: 0, _t: Date.now() }),
        apiClient.getKnownWords().catch(() => null),
        this.getTargetDeck().catch(() => 'Default'),
      ]);

      if (token !== this._reviewStartToken || !this._isMounted || !this._isVisible) return;

      if (knownRes) {
        const words = [
          ...(knownRes.marked_known || []),
          ...(knownRes.mined_words || []),
          ...(Array.isArray(knownRes.words) ? knownRes.words : (Array.isArray(knownRes) ? knownRes : [])),
        ];
        this.knownWordsSet = new Set(words);
      }

      const allItems = studyRes?.items || [];
      if (allItems.length === 0) {
        this.showError(`No kanji available to review in ${targetLevel}.`);
        return;
      }

      const unknownItems = allItems.filter((it) => !this.knownWordsSet.has(it.character));
      const reviewItems = unknownItems.length > 0 ? unknownItems : allItems;

      this.kanjiReviewSession = {
        level: targetLevel,
        items: reviewItems,
        index: 0,
        revealed: false,
        knownCount: 0,
        minedCount: 0,
        minedCompounds: new Set(),
        deck: targetDeck || '',
        busy: false,
        error: null,
      };

      if (this._kanjiReviewKeyHandler) {
        document.removeEventListener('keydown', this._kanjiReviewKeyHandler);
      }
      this._kanjiReviewKeyHandler = (e) => {
        const sess = this.kanjiReviewSession;
        if (!sess) return;
        const tag = e.target?.tagName;
        if (tag === 'SELECT' || tag === 'INPUT' || tag === 'TEXTAREA') return;

        if (e.key === 'Escape') {
          e.preventDefault();
          this.closeKanjiReview();
          return;
        }
        if (sess.busy || sess.index >= sess.items.length) return;
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          if (!sess.revealed) {
            sess.revealed = true;
            this.renderKanjiReviewModal();
          }
          return;
        }
        if (!sess.revealed) return;
        if (e.key === '1' || e.key.toLowerCase() === 'k') {
          e.preventDefault();
          this.handleKanjiReviewAction('known');
        } else if (e.key === '2' || e.key.toLowerCase() === 'l') {
          e.preventDefault();
          this.handleKanjiReviewAction('mine');
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          this.handleKanjiReviewAction('skip');
        }
      };
      document.addEventListener('keydown', this._kanjiReviewKeyHandler);

      this.renderKanjiReviewModal();
    } catch (err) {
      if (token !== this._reviewStartToken || !this._isMounted) return;
      console.error('[Kanji] Start review error:', err);
      this.showError(`Failed to load ${targetLevel} review session.`);
    } finally {
      if (token === this._reviewStartToken) {
        this._isStartingReview = false;
      }
    }
  }

  closeKanjiReview() {
    this.kanjiReviewSession = null;
    if (typeof document !== 'undefined') {
      document.body?.classList.remove('review-mode-active');
    }
    if (this._kanjiReviewKeyHandler) {
      document.removeEventListener('keydown', this._kanjiReviewKeyHandler);
      this._kanjiReviewKeyHandler = null;
    }
    const overlay = document.getElementById('kanji-review-overlay');
    if (overlay) {
      overlay.style.display = 'none';
      overlay.innerHTML = '';
    }
  }

  _syncKanjiKnownInDom(char, isKnown) {
    if (!this.container || !char) return;
    this.container.querySelectorAll('.kanji-list-char').forEach((el) => {
      if (el.dataset.char === char) {
        el.classList.toggle('is-known', isKnown);
        el.title = isKnown
          ? `${char} (Marked known · Click to unmark)`
          : `${char} (Click to mark known)`;
      }
    });
    this.container.querySelectorAll('.kanji-squircle-card').forEach((card) => {
      if (card.dataset.char === char) {
        card.classList.toggle('is-mastered', isKnown);
        const charSpan = card.querySelector('.kanji-char');
        if (charSpan) charSpan.classList.toggle('text-gold', isKnown);
        const fill = card.querySelector('.kanji-progress-fill');
        if (fill) {
          fill.classList.toggle('is-mastered', isKnown);
          fill.style.width = isKnown ? '100%' : '0%';
        }
        if (isKnown) {
          card.title = `${char} (Mastered)`;
        }
      }
    });
  }

  _enqueueKanjiProgressOutbox(kp) {
    if (!kp || typeof localStorage === 'undefined') return;
    try {
      const key = 'kiroku:kanji_review_outbox';
      const list = JSON.parse(localStorage.getItem(key) || '[]');
      list.push(kp);
      localStorage.setItem(key, JSON.stringify(list.slice(-200)));
    } catch (_) {}
  }

  async _flushKanjiProgressOutbox() {
    if (typeof localStorage === 'undefined' || !apiClient.syncUserProgress) return 0;
    const key = 'kiroku:kanji_review_outbox';
    let list = [];
    try {
      list = JSON.parse(localStorage.getItem(key) || '[]');
    } catch (_) {
      list = [];
    }
    if (!Array.isArray(list) || list.length === 0) return 0;
    try {
      await apiClient.syncUserProgress({ kanji_practices: list });
      localStorage.removeItem(key);
      return list.length;
    } catch (_) {
      return 0;
    }
  }

  async handleKanjiReviewAction(action, compoundPayload = null) {
    const sess = this.kanjiReviewSession;
    if (!sess || sess.busy) return;
    const item = sess.items[sess.index];
    if (!item) {
      this.closeKanjiReview();
      return;
    }

    if (action === 'reveal') {
      sess.revealed = true;
      sess.error = null;
      this.renderKanjiReviewModal();
      return;
    }

    if (action === 'mine-compound' && compoundPayload) {
      const { term, reading, meaning } = compoundPayload;
      if (!term || sess.minedCompounds.has(term)) return;
      sess.busy = true;
      sess.error = null;
      this.renderKanjiReviewModal();
      try {
        const targetDeck = sess.deck || await getUniversalAnkiDeck();
        if (!targetDeck) {
          throw new Error('No Anki deck selected. Please choose a deck in Settings.');
        }
        const compoundCard = {
          expression: term,
          reading: reading || term,
          meaning: meaning || '',
          tags: `kanji, ${sess.level}, ${item.character}, kanji-compound`,
          deck_name: targetDeck,
          card_kind: 'vocab',
          jlpt_level: sess.level,
          source_type: 'kanji_review',
        };
        if (typeof apiClient.saveAndSyncCard === 'function') {
          await apiClient.saveAndSyncCard(compoundCard);
        } else {
          await apiClient.saveCard(compoundCard);
        }
        this.knownWordsSet.add(term);
        apiClient.markKnownWord(term).catch(() => {});
        sess.minedCompounds.add(term);
        sess.minedCount += 1;
      } catch (err) {
        console.error('[Kanji] Review compound mine error:', err);
        sess.error = `Failed to mine "${term}": ${err.message || 'Save error'}`;
      } finally {
        sess.busy = false;
        if (this.kanjiReviewSession === sess) {
          this.renderKanjiReviewModal();
        }
      }
      return;
    }

    if (action === 'known') {
      sess.busy = true;
      sess.error = null;
      this.renderKanjiReviewModal();
      try {
        this._flushKanjiProgressOutbox().catch(() => {});
        await apiClient.markKnownWord(item.character);
        const kp = { kanji_char: item.character, mastery_flags: 1, accuracy_percent: 100 };
        apiClient.syncUserProgress?.({
          kanji_practices: [kp]
        }).catch(() => {
          this._enqueueKanjiProgressOutbox(kp);
        });
        this.knownWordsSet.add(item.character);
        this._syncKanjiKnownInDom(item.character, true);
        sess.knownCount += 1;
      } catch (err) {
        console.error('[Kanji] Review mark known error:', err);
        sess.error = `Failed to mark "${item.character}" known: ${err.message || 'Error'}`;
        sess.busy = false;
        if (this.kanjiReviewSession === sess) {
          this.renderKanjiReviewModal();
        }
        return;
      } finally {
        sess.busy = false;
      }
    } else if (action === 'mine') {
      sess.busy = true;
      sess.error = null;
      this.renderKanjiReviewModal();
      try {
        const targetDeck = sess.deck || await getUniversalAnkiDeck();
        if (!targetDeck) {
          throw new Error('No Anki deck selected. Please choose a deck in Settings.');
        }
        const onyomi = Array.isArray(item.onyomi) ? item.onyomi.join('、 ') : (item.onyomi || '');
        const kunyomi = Array.isArray(item.kunyomi) ? item.kunyomi.join('、 ') : (item.kunyomi || '');
        const reading = [onyomi, kunyomi].filter(Boolean).join(' / ') || item.character;
        const meaning = Array.isArray(item.meanings) ? item.meanings.join(', ') : (item.meanings || '');
        const allCompounds = [...(item.custom_compounds || []), ...(item.compounds || [])];
        const firstComp = allCompounds[0];
        const notes = allCompounds.slice(0, 3)
          .map((c) => `${c.term || c.expression} (${c.reading || ''}): ${c.meaning || ''}`)
          .join('\n');

        const kanjiCard = {
          expression: item.character,
          reading,
          meaning,
          sentence: firstComp ? `${firstComp.term || firstComp.expression} (${firstComp.reading || ''})` : '',
          sentence_translation: firstComp?.meaning || '',
          notes,
          tags: `kanji, ${sess.level}, ${item.character}`,
          deck_name: targetDeck,
          card_kind: 'kanji',
          jlpt_level: sess.level,
          source_type: 'kanji_review',
        };
        if (typeof apiClient.saveAndSyncCard === 'function') {
          await apiClient.saveAndSyncCard(kanjiCard);
        } else {
          await apiClient.saveCard(kanjiCard);
        }
        await apiClient.markKnownWord(item.character).catch(() => {});
        const kp = { kanji_char: item.character, mastery_flags: 3, accuracy_percent: 100 };
        apiClient.syncUserProgress?.({
          kanji_practices: [kp]
        }).catch(() => {
          this._enqueueKanjiProgressOutbox(kp);
        });
        this.knownWordsSet.add(item.character);
        this._syncKanjiKnownInDom(item.character, true);
        sess.minedCount += 1;
      } catch (err) {
        console.error('[Kanji] Review mine kanji error:', err);
        sess.error = `Failed to mine "${item.character}": ${err.message || 'Save error'}`;
        sess.busy = false;
        if (this.kanjiReviewSession === sess) {
          this.renderKanjiReviewModal();
        }
        return;
      } finally {
        sess.busy = false;
      }
    }

    if (this.kanjiReviewSession !== sess) return;
    sess.index += 1;
    sess.revealed = false;
    sess.error = null;
    this.renderKanjiReviewModal();
  }

  renderKanjiReviewModal() {
    const overlay = document.getElementById('kanji-review-overlay');
    const sess = this.kanjiReviewSession;
    if (!overlay || !sess) return;

    overlay.style.display = 'flex';
    if (typeof document !== 'undefined') {
      document.body?.classList.add('review-mode-active');
    }
    const total = sess.items.length;

    if (sess.index >= total) {
      overlay.innerHTML = `
        <div class="brutalist-card brutalist-card--finished">
          <div class="brutalist-card__header">
            <div class="brutalist-card__alert">SESSION FINISHED</div>
            <button type="button" class="brutalist-card__close-btn" id="btn-kanji-review-close" aria-label="Close">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
          <div class="brutalist-card__body">
            <div class="brutalist-card__word">お疲れ様！</div>
            <div class="brutalist-card__message">
              Review complete! ${total} kanji reviewed in ${escapeHtml(sess.level)}.
            </div>
            <div class="brutalist-card__stats">
              <div class="brutalist-stat-box">
                <span class="brutalist-stat-num">${sess.minedCount}</span>
                <span class="brutalist-stat-label">Mined to Deck</span>
              </div>
              <div class="brutalist-stat-box">
                <span class="brutalist-stat-num">${sess.knownCount}</span>
                <span class="brutalist-stat-label">Marked Known</span>
              </div>
            </div>
          </div>
          <div class="brutalist-card__actions">
            <button type="button" class="brutalist-card__button brutalist-card__button--mine" id="btn-kanji-review-finish">
              Return to Kanji
            </button>
          </div>
        </div>
      `;
      document.getElementById('btn-kanji-review-close')?.addEventListener('click', () => this.closeKanjiReview());
      document.getElementById('btn-kanji-review-finish')?.addEventListener('click', () => this.closeKanjiReview());
      overlay.onclick = (e) => {
        if (e.target === overlay) this.closeKanjiReview();
      };
      return;
    }

    const item = sess.items[sess.index];
    const onyomiStr = Array.isArray(item.onyomi) && item.onyomi.length > 0
      ? item.onyomi.join('、 ')
      : (typeof item.onyomi === 'string' && item.onyomi.trim() ? item.onyomi : '');
    const kunyomiStr = Array.isArray(item.kunyomi) && item.kunyomi.length > 0
      ? item.kunyomi.join('、 ')
      : (typeof item.kunyomi === 'string' && item.kunyomi.trim() ? item.kunyomi : '');
    const meaningsStr = Array.isArray(item.meanings) && item.meanings.length > 0
      ? item.meanings.slice(0, 4).join(', ')
      : (typeof item.meanings === 'string' ? item.meanings : '');
    const allCompounds = [
      ...(item.custom_compounds || []),
      ...(item.compounds || []),
    ].slice(0, 4);

    const compoundsHtml = allCompounds.length > 0 ? `
      <div class="brutalist-card__context kanji-review-compounds">
        <div class="context-caption">Example Compounds (click to mine):</div>
        <div class="kanji-review-compound-list">
          ${allCompounds.map((c) => {
            const term = c.term || c.expression || '';
            const reading = c.reading || '';
            const meaning = c.meaning || '';
            const isMined = sess.minedCompounds.has(term);
            return `
              <button
                type="button"
                class="kanji-review-compound-pill ${isMined ? 'is-mined' : ''}"
                data-term="${escapeHtml(term)}"
                data-reading="${escapeHtml(reading)}"
                data-meaning="${escapeHtml(meaning)}"
                ${sess.busy || isMined ? 'disabled' : ''}
                title="${isMined ? 'Mined to deck' : `Mine ${term} to ${sess.deck}`}"
              >
                <span class="kanji-review-comp-term font-japanese">${escapeHtml(term)}${reading && reading !== term ? ` <small>(${escapeHtml(reading)})</small>` : ''}</span>
                ${meaning ? `<span class="kanji-review-comp-meaning">${escapeHtml(meaning)}</span>` : ''}
                <span class="kanji-review-comp-badge">${isMined ? 'Mined' : '+ Mine'}</span>
              </button>
            `;
          }).join('')}
        </div>
      </div>
    ` : '';

    const deckOptions = Array.from(new Set([sess.deck, ...this.availableDecks].filter(Boolean)));

    overlay.innerHTML = `
      <div class="brutalist-card brutalist-card--wide">
        <div class="brutalist-card__header">
          <div class="brutalist-card__alert">KANJI REVIEW • ${escapeHtml(sess.level)}</div>
          <div class="brutalist-card__counter">${sess.index + 1} / ${total}</div>
          <button type="button" class="brutalist-card__close-btn" id="btn-kanji-review-close" aria-label="Close review" title="Close (Esc)">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>

        <div class="brutalist-card__body">
          <div class="brutalist-card__word kanji-review-glyph font-display">${escapeHtml(item.character)}</div>
          ${sess.revealed ? `
            <div class="kanji-review-readings">
              ${onyomiStr ? `<span class="kanji-review-reading-on font-japanese">${escapeHtml(onyomiStr)}</span>` : ''}
              ${kunyomiStr ? `<span class="kanji-review-reading-kun font-japanese">${escapeHtml(kunyomiStr)}</span>` : ''}
            </div>
            <div class="brutalist-card__message">
              ${escapeHtml(meaningsStr || 'No definition available')}
            </div>
            ${compoundsHtml}
          ` : ''}
        </div>

        ${sess.revealed ? `
          <div class="kanji-review-deck-row">
            <label for="kanji-review-deck-select" class="kanji-review-deck-label">Target Deck</label>
            <select id="kanji-review-deck-select" class="tactile-select text-xs kanji-review-deck-select" ${sess.busy ? 'disabled' : ''}>
              ${deckOptions.map((d) => `<option value="${escapeHtml(d)}" ${d === sess.deck ? 'selected' : ''}>${escapeHtml(d)}</option>`).join('')}
            </select>
          </div>
          ${sess.error ? `<div class="kanji-review-error" role="alert">${escapeHtml(sess.error)}</div>` : ''}
          <div class="brutalist-card__actions">
            <button type="button" class="brutalist-card__button brutalist-card__button--known" id="btn-kanji-review-known" ${sess.busy ? 'disabled' : ''}>
              Known
            </button>
            <button type="button" class="brutalist-card__button brutalist-card__button--mine" id="btn-kanji-review-mine" ${sess.busy ? 'disabled' : ''}>
              Mine to Deck
            </button>
            <button type="button" class="brutalist-card__button" id="btn-kanji-review-skip" ${sess.busy ? 'disabled' : ''}>
              Skip
            </button>
          </div>
          <div class="brutalist-card__shortcuts">
            <span>[1 / K] Known</span> • <span>[2 / L] Mine</span> • <span>[→] Skip</span> • <span>[Esc] Close</span>
          </div>
        ` : `
          <div class="brutalist-card__actions">
            <button type="button" class="brutalist-card__button brutalist-card__button--mine" id="btn-kanji-review-reveal">
              Show Meaning
            </button>
          </div>
        `}
      </div>
    `;

    document.getElementById('btn-kanji-review-close')?.addEventListener('click', () => this.closeKanjiReview());
    document.getElementById('btn-kanji-review-reveal')?.addEventListener('click', () => this.handleKanjiReviewAction('reveal'));
    document.getElementById('btn-kanji-review-known')?.addEventListener('click', () => this.handleKanjiReviewAction('known'));
    document.getElementById('btn-kanji-review-mine')?.addEventListener('click', () => this.handleKanjiReviewAction('mine'));
    document.getElementById('btn-kanji-review-skip')?.addEventListener('click', () => this.handleKanjiReviewAction('skip'));
    document.getElementById('kanji-review-deck-select')?.addEventListener('change', (e) => {
      sess.deck = e.target.value;
      this.persistSelectedDeck(sess.deck);
    });
    overlay.querySelectorAll('.kanji-review-compound-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.handleKanjiReviewAction('mine-compound', {
          term: btn.dataset.term,
          reading: btn.dataset.reading,
          meaning: btn.dataset.meaning,
        });
      });
    });
    overlay.onclick = (e) => {
      if (e.target === overlay) this.closeKanjiReview();
    };
  }

  _bindGlobalListeners() {
    if (this._globalListenersBound) return;
    this._globalListenersBound = true;
    if (this._scrollListener) {
      const viewContainer = document.getElementById('view-container');
      if (viewContainer) {
        viewContainer.addEventListener('scroll', this._scrollListener, { passive: true });
      }
      if (typeof window !== 'undefined') {
        window.addEventListener('scroll', this._scrollListener, { passive: true });
      }
    }
    if (typeof window !== 'undefined') {
      if (this._keydownListener) {
        window.addEventListener('keydown', this._keydownListener);
      }
      if (this._levelListener) {
        window.addEventListener('kiroku:learner-level-changed', this._levelListener);
      }
      if (this._authListener) {
        window.addEventListener('kiroku:auth-changed', this._authListener);
      }
      if (this._dataChangeListener) {
        window.addEventListener('kiroku:data-changed', this._dataChangeListener);
        window.addEventListener('kiroku:cards-synced', this._dataChangeListener);
      }
    }
  }

  _unbindGlobalListeners() {
    if (!this._globalListenersBound) return;
    this._globalListenersBound = false;
    if (this._scrollListener) {
      const viewContainer = document.getElementById('view-container');
      if (viewContainer) {
        viewContainer.removeEventListener('scroll', this._scrollListener);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('scroll', this._scrollListener);
      }
    }
    if (typeof window !== 'undefined') {
      if (this._keydownListener) {
        window.removeEventListener('keydown', this._keydownListener);
      }
      if (this._levelListener) {
        window.removeEventListener('kiroku:learner-level-changed', this._levelListener);
      }
      if (this._authListener) {
        window.removeEventListener('kiroku:auth-changed', this._authListener);
      }
      if (this._dataChangeListener) {
        window.removeEventListener('kiroku:data-changed', this._dataChangeListener);
        window.removeEventListener('kiroku:cards-synced', this._dataChangeListener);
      }
    }
  }

  unmount() {
    this._isMounted = false;
    this._isVisible = false;
    this._kanjiLoadToken += 1;
    this._browseLoadToken += 1;
    this._listLoadToken += 1;
    this._reviewStartToken += 1;
    this._isStartingReview = false;
    this.onHide();
    this._scrollListener = null;
    this._keydownListener = null;
    this._levelListener = null;
    this._authListener = null;
    this._dataChangeListener = null;
    if (this.container) {
      this.container.innerHTML = '';
    }
  }

  onHide() {
    this._isVisible = false;
    this._reviewStartToken += 1;
    this._isStartingReview = false;
    if (this._listRenderRafId) {
      cancelAnimationFrame(this._listRenderRafId);
      this._listRenderRafId = null;
    }
    if (this._mineCloseTimer) {
      clearTimeout(this._mineCloseTimer);
      this._mineCloseTimer = null;
    }
    if (this._popoverFocusTimer) {
      clearTimeout(this._popoverFocusTimer);
      this._popoverFocusTimer = null;
    }
    this.pauseStrokes();
    this.closeKanjiReview();
    this.closeCardInspector();
    this.closeAddPopover();
    this._unbindGlobalListeners();
  }

  onShow() {
    this._isVisible = true;
    this._bindGlobalListeners();
    getUniversalJlptLevel().then((univLevel) => {
      if (!this._isMounted || !this._isVisible) return;
      if (univLevel && (univLevel !== this.activeLevel || univLevel !== this.listLevel)) {
        this.activeLevel = univLevel;
        this.listLevel = univLevel;
        this.updateLevelPillsInDom(univLevel);
        this.updateBrowseLabels();
        if (this.isBrowseOpen) {
          this.loadLevelBrowse(this.activeLevel);
        }
        if (this.viewMode === 'list') {
          this.loadStudyList(this.listLevel, 0);
        }
      }
    }).catch(() => {});
  }
}

function escapeHtml(str) {
  if (typeof str !== 'string') return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
