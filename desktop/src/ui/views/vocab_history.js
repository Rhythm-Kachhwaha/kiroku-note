/**
 * Kiroku Note Desktop — Vocab Inventory View Controller
 * Capture | Inventory segments, "Gaps for your level" shelf with one-click mining,
 * card inventory data grid, telemetry metric pods, bulk selection, sync status
 * troubleshooting, server-side search & pagination, and slide-over card inspector drawer.
 */

import { apiClient } from '../services/api_client.js';
import { escapeHtml } from '../utils/sanitizer.js';
import { getUniversalJlptLevel, getCachedJlptLevel, getUniversalAnkiDeck } from '../utils/learner.js';
import { isCloudWebMode } from '../utils/platform.js';

export class VocabHistoryView {
  constructor(router) {
    this.router = router;
    this.keepAlive = true;
    this.activeListenerCount = 0;
    this.container = null;
    this.cards = [];
    this.selectedCard = null;
    this.selectedIds = new Set();
    this.filterStatus = 'all';
    this.filterLevel = 'all';
    this.filterSource = 'all';
    this.searchQuery = '';
    this.currentPage = 1;
    this.pageSize = 20;
    this.totalCards = 0;
    this.isLoading = false;
    this.lastError = null;
    this.learnerLevel = getCachedJlptLevel() || '';
    this.gaps = [];
    this.miningWords = new Set();
    this._levelListener = null;
    this._authListener = null;
    this._dataChangeListener = null;
    this._escapeListener = null;
    this._searchDebounceTimer = null;
    this._lastLoadAt = 0;
    this._loadSeq = 0;
    this._gapsSeq = 0;
    this._suppressDataChangeCount = 0;
  }

  onShow() {
    if (this._levelListener) {
      window.removeEventListener('kiroku:learner-level-changed', this._levelListener);
      window.addEventListener('kiroku:learner-level-changed', this._levelListener);
    }
    if (this._authListener) {
      window.removeEventListener('kiroku:auth-changed', this._authListener);
      window.addEventListener('kiroku:auth-changed', this._authListener);
    }
    if (this._dataChangeListener) {
      window.removeEventListener('kiroku:data-changed', this._dataChangeListener);
      window.addEventListener('kiroku:data-changed', this._dataChangeListener);
      window.removeEventListener('kiroku:cards-synced', this._dataChangeListener);
      window.addEventListener('kiroku:cards-synced', this._dataChangeListener);
    }
    if (this._escapeListener) {
      window.removeEventListener('keydown', this._escapeListener);
      window.addEventListener('keydown', this._escapeListener);
    }
    this.activeListenerCount = (this._levelListener ? 1 : 0) + (this._authListener ? 1 : 0) + (this._dataChangeListener ? 1 : 0);
    if (Date.now() - this._lastLoadAt > 30000) {
      this._lastLoadAt = Date.now();
      Promise.all([this.loadData(), this.loadGapsShelf()]).catch(() => {});
    }
  }

  onHide() {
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
    if (this._escapeListener) {
      window.removeEventListener('keydown', this._escapeListener);
    }
    if (this._searchDebounceTimer) {
      clearTimeout(this._searchDebounceTimer);
      this._searchDebounceTimer = null;
    }
    const modalBulkDelete = document.getElementById('bulk-delete-modal');
    if (modalBulkDelete && modalBulkDelete.style.display !== 'none') {
      modalBulkDelete.style.display = 'none';
    }
    if (this.selectedCard) {
      this.closeInspector();
    }
    this.activeListenerCount = 0;
  }

  async mount(container) {
    this.container = container;
    this.learnerLevel = await getUniversalJlptLevel();
    this.render();
    this.setupEvents();

    this._levelListener = (e) => {
      if (e.detail?.level) {
        this.learnerLevel = e.detail.level;
        this.loadGapsShelf();
      }
    };
    this._authListener = async () => {
      this.learnerLevel = await getUniversalJlptLevel();
      this.selectedIds.clear();
      this.currentPage = 1;
      if (this.selectedCard) {
        this.closeInspector();
      }
      this.updateBulkBar();
      Promise.all([this.loadData(), this.loadGapsShelf()]).catch(() => {});
    };
    this._dataChangeListener = (e) => {
      if (this._suppressDataChangeCount > 0) {
        this._suppressDataChangeCount--;
        return;
      }
      const ep = String(e?.detail?.endpoint || '');
      if (ep && !ep.includes('/api/cards') && !ep.includes('/api/known-words') && !ep.includes('/api/capture')) {
        return;
      }
      this.loadData().catch(() => {});
    };
    window.addEventListener('kiroku:learner-level-changed', this._levelListener);
    window.addEventListener('kiroku:auth-changed', this._authListener);
    window.addEventListener('kiroku:data-changed', this._dataChangeListener);
    window.addEventListener('kiroku:cards-synced', this._dataChangeListener);
    this.activeListenerCount = 3;
    this._lastLoadAt = Date.now();

    Promise.all([
      this.loadData(),
      this.loadGapsShelf()
    ]).catch((err) => {
      console.debug('[VocabHistory] Initial load warning:', err);
    });
  }

  render() {
    const isCloud = isCloudWebMode();
    this.container.innerHTML = `
      <div class="history-view-wrapper">
        <div class="history-view-container">
          <!-- Page Header & Metrics Row -->
          <div class="history-header-section">
            <div class="history-title-row">
              <div class="history-title-group">
                <h1 class="history-page-title">${isCloud ? 'Mined cards' : 'Mined cards and Anki sync'}</h1>
                <p class="history-page-sub">${isCloud ? 'Saved vocabulary cards synced with Kiroku Cloud.' : 'Mined cards with background AnkiConnect synchronization.'}</p>
              </div>
              <div class="history-header-actions">
                ${isCloud ? '' : `
                <button class="tactile-btn tactile-btn-primary" id="btn-sync-all-pending">
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                    <path d="M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46A7.93 7.93 0 0 0 20 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74A7.93 7.93 0 0 0 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z"/>
                  </svg>
                  <span>Sync pending to Anki</span>
                </button>`}
                <button class="tactile-btn" id="btn-export-csv" title="Export cards collection">
                  <span>Export</span>
                </button>
              </div>
            </div>

            <!-- Gaps shelf at the top of Inventory -->
            <div class="vocab-gaps-shelf history-gaps-shelf tactile-card" id="vocab-gaps-shelf">
              <div class="gaps-shelf-header">
                <div class="gaps-title-row">
                  <span class="gaps-title font-sans font-bold">Gaps for your level</span>
                  <span class="text-xs text-muted font-sans">Words at or below your target level not yet marked known or mined. Mine adds one card.</span>
                </div>
                <div style="display: flex; gap: 0.5rem; align-items: center;">
                  <button type="button" class="tactile-btn tactile-btn-sm tactile-btn-primary font-sans" id="btn-drill-gaps" title="Practice these gap words in Study">
                    Drill these
                  </button>
                  <button type="button" class="tactile-btn tactile-btn-sm font-sans" id="btn-refresh-gaps" title="Reload unseen vocabulary gaps">
                    Refresh
                  </button>
                </div>
              </div>
              <div class="vocab-gaps-list" id="vocab-gaps-list">
                <span class="text-xs text-muted py-2 font-sans">Loading vocabulary gaps...</span>
              </div>
            </div>

            <!-- Telemetry Metric Pods -->
            <div class="metrics-grid">
              <div class="metric-pod tactile-card">
                <span class="metric-label">Total mined</span>
                <span class="metric-value" id="metric-total">0</span>
              </div>
              ${isCloud ? '' : `
              <div class="metric-pod tactile-card">
                <span class="metric-label text-green">Synced to Anki</span>
                <span class="metric-value text-green" id="metric-synced">0</span>
              </div>
              <div class="metric-pod tactile-card">
                <span class="metric-label text-amber">Pending sync</span>
                <span class="metric-value text-amber" id="metric-pending">0</span>
              </div>
              <div class="metric-pod tactile-card">
                <span class="metric-label text-red">Failed sync</span>
                <span class="metric-value text-red" id="metric-failed">0</span>
              </div>`}
              <div class="metric-pod tactile-card">
                <span class="metric-label text-gold">Today's mined</span>
                <span class="metric-value text-gold" id="metric-today">0</span>
              </div>
            </div>
          </div>

          <!-- Error Alert Banner (visible on failure) -->
          <div class="history-error-banner" id="history-error-banner" style="display: none;" role="alert">
            <span class="error-msg" id="history-error-text">Failed to communicate with backend.</span>
            <button class="tactile-btn tactile-btn-sm" id="btn-history-retry">Retry</button>
          </div>

          <!-- Toolbar: Search Filter & Filters Row (level, source, status) -->
          <div class="history-toolbar tactile-card">
            <div class="toolbar-search-wrap">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                <path d="M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/>
              </svg>
              <input type="text" id="history-search-input" class="tactile-input" placeholder="Search expression, reading, or meaning..." />
            </div>

            <div class="toolbar-filters-row" style="display: flex; flex-wrap: wrap; gap: 0.75rem; align-items: center; margin-top: 0.75rem;">
              <div class="toolbar-filter-group" data-filter-type="level" role="radiogroup" aria-label="Level Filter" style="display: flex; gap: 0.25rem; align-items: center;">
                <span class="text-xs text-muted font-mono">Level:</span>
                <button type="button" class="filter-pill filter-level-pill is-active" data-level="all">All</button>
                <button type="button" class="filter-pill filter-level-pill" data-level="N5">N5</button>
                <button type="button" class="filter-pill filter-level-pill" data-level="N4">N4</button>
                <button type="button" class="filter-pill filter-level-pill" data-level="N3">N3</button>
                <button type="button" class="filter-pill filter-level-pill" data-level="N2">N2</button>
                <button type="button" class="filter-pill filter-level-pill" data-level="N1">N1</button>
              </div>

              <div class="toolbar-filter-group" data-filter-type="source" role="radiogroup" aria-label="Source Filter" style="display: flex; gap: 0.25rem; align-items: center;">
                <span class="text-xs text-muted font-mono">Source:</span>
                <button type="button" class="filter-pill filter-source-pill is-active" data-source="all">All</button>
                <button type="button" class="filter-pill filter-source-pill" data-source="quick_add">Quick Add</button>
                <button type="button" class="filter-pill filter-source-pill" data-source="subtitle">Subtitle</button>
                <button type="button" class="filter-pill filter-source-pill" data-source="vocab_gap">Gaps</button>
              </div>

              ${isCloud ? '' : `
              <div class="toolbar-filter-group toolbar-status-filter" data-filter-type="status" role="radiogroup" aria-label="Status Filter" style="display: flex; gap: 0.25rem; align-items: center;">
                <span class="text-xs text-muted font-mono">Status:</span>
                <button type="button" class="filter-pill filter-status-pill is-active" data-filter="all">All</button>
                <button type="button" class="filter-pill filter-status-pill" data-filter="synced">Synced</button>
                <button type="button" class="filter-pill filter-status-pill" data-filter="pending">Pending</button>
                <button type="button" class="filter-pill filter-status-pill" data-filter="failed">Failed</button>
              </div>`}
            </div>
          </div>

                    <!-- Bulk Actions Bar -->
          <div class="history-bulk-bar tactile-card" id="history-bulk-bar" style="display: none; align-items: center; justify-content: space-between; gap: 0.75rem; padding: 0.5rem 1rem; margin-bottom: 0.75rem; border: 1px solid var(--gold);">
            <div class="bulk-info" style="display: flex; align-items: center; gap: 0.5rem;">
              <span class="bulk-count font-mono font-bold text-gold" id="bulk-selected-count">0</span>
              <span class="text-sm text-secondary">cards selected</span>
            </div>
            <div class="bulk-actions-group" style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
              <input type="text" id="bulk-deck-input" class="tactile-input text-sm" list="history-deck-options" placeholder="Move to deck..." style="width: 145px; padding: 0.3rem 0.55rem;" />
              <button class="tactile-btn tactile-btn-sm" id="btn-bulk-deck">Move Deck</button>
              <datalist id="history-deck-options">
                <option value="N3 vocabs"></option>
                <option value="Default"></option>
              </datalist>
              ${isCloud ? '' : `
              <button class="tactile-btn tactile-btn-sm tactile-btn-primary" id="btn-bulk-sync">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
                  <path d="M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46C19.54 15.03 20 13.57 20 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74C4.46 8.97 4 10.43 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z"/>
                </svg>
                <span>Sync Selected</span>
              </button>`}
              <button class="tactile-btn tactile-btn-sm text-red" id="btn-bulk-delete">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
                  <path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/>
                </svg>
                <span>Delete Selected</span>
              </button>
              <button class="tactile-btn tactile-btn-sm" id="btn-bulk-clear">Clear</button>
            </div>
          </div>

          <!-- Bulk Delete Confirmation Modal -->
          <div class="tactile-modal-backdrop" id="bulk-delete-modal" style="display: none;">
            <div class="tactile-modal-card tactile-card" role="dialog" aria-modal="true" aria-labelledby="bulk-modal-title">
              <h3 class="text-base font-bold text-warm-paper" id="bulk-modal-title">Delete Selected Cards?</h3>
              <p class="text-sm text-secondary mt-2" id="bulk-modal-desc">Are you sure you want to delete the selected cards? This action cannot be undone.</p>
              <div class="modal-actions-row mt-4">
                <button type="button" class="tactile-btn tactile-btn-sm" id="btn-cancel-bulk-delete">Cancel</button>
                <button type="button" class="tactile-btn tactile-btn-sm text-red" id="btn-confirm-bulk-delete">Yes, Delete</button>
              </div>
            </div>
          </div>

          <!-- Cards Inventory Data Grid Table -->
          <div class="history-table-container tactile-card">
            <table class="history-table" id="cards-table">
              <thead>
                <tr>
                  <th class="col-check"><input type="checkbox" id="check-select-all" /></th>
                  <th class="col-expression">Expression</th>
                  <th class="col-reading">Reading</th>
                  <th class="col-meaning">Meaning</th>
                  <th class="col-deck">Deck</th>
                  ${isCloud ? '' : '<th class="col-status">Sync Status</th>'}
                  <th class="col-actions"></th>
                </tr>
              </thead>
              <tbody id="cards-tbody">
                <tr>
                  <td colspan="${isCloud ? 6 : 7}" class="text-center py-6 text-muted">Loading cards collection...</td>
                </tr>
              </tbody>
            </table>

            <!-- Pagination Bar -->
            <div class="history-pagination-row">
              <span class="pagination-info" id="pagination-info">Showing 0 of 0 cards</span>
              <div class="pagination-buttons">
                <button class="tactile-btn tactile-btn-sm" id="btn-page-prev" disabled>Previous</button>
                <button class="tactile-btn tactile-btn-sm" id="btn-page-next" disabled>Next</button>
              </div>
            </div>
          </div>
        </div>

        <!-- Slide-Over Card Inspector Drawer & Backdrop -->
        <div class="drawer-backdrop" id="drawer-backdrop" style="display: none;"></div>
        <aside class="card-inspector-drawer" id="card-inspector" role="dialog" aria-modal="true" aria-hidden="true">
          <div class="drawer-header">
            <h3 class="drawer-title">Card Inspector</h3>
            <button class="drawer-close-btn" id="btn-close-drawer" aria-label="Close inspector"><svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg></button>
          </div>
          <div class="drawer-body" id="drawer-body"></div>
        </aside>
      </div>
    `;
  }

  setupEvents() {
    const btnDrillGaps = document.getElementById('btn-drill-gaps');
    if (btnDrillGaps) {
      btnDrillGaps.addEventListener('click', () => {
        const words = (this.gaps || [])
          .map((g) => (typeof g === 'string' ? g : g.expression || g.word))
          .filter(Boolean);
        const query = words.length ? `words=${encodeURIComponent(words.join(','))}` : '';
        this.router.navigateToTab('study', { query });
      });
    }

    const btnRefreshGaps = document.getElementById('btn-refresh-gaps');
    if (btnRefreshGaps) {
      btnRefreshGaps.addEventListener('click', () => this.loadGapsShelf());
    }

    const searchInput = document.getElementById('history-search-input');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        if (this._searchDebounceTimer) clearTimeout(this._searchDebounceTimer);
        this._searchDebounceTimer = setTimeout(() => {
          this._searchDebounceTimer = null;
          this.searchQuery = e.target.value.trim();
          this.currentPage = 1;
          this.loadData();
        }, 250);
      });
    }

    const statusPills = this.container.querySelectorAll('.toolbar-status-filter .filter-pill');
    statusPills.forEach((pill) => {
      pill.addEventListener('click', () => {
        statusPills.forEach((p) => p.classList.remove('is-active'));
        pill.classList.add('is-active');
        this.filterStatus = pill.dataset.filter;
        this.currentPage = 1;
        this.loadData();
      });
    });

    const levelPills = this.container.querySelectorAll('.filter-level-pill');
    levelPills.forEach((pill) => {
      pill.addEventListener('click', () => {
        levelPills.forEach((p) => p.classList.remove('is-active'));
        pill.classList.add('is-active');
        this.filterLevel = pill.dataset.level;
        this.currentPage = 1;
        this.loadData();
      });
    });

    const sourcePills = this.container.querySelectorAll('.filter-source-pill');
    sourcePills.forEach((pill) => {
      pill.addEventListener('click', () => {
        sourcePills.forEach((p) => p.classList.remove('is-active'));
        pill.classList.add('is-active');
        this.filterSource = pill.dataset.source;
        this.currentPage = 1;
        this.loadData();
      });
    });

    const btnSyncAll = document.getElementById('btn-sync-all-pending');
    if (btnSyncAll) {
      btnSyncAll.addEventListener('click', async () => {
        if (btnSyncAll.disabled) return;
        btnSyncAll.disabled = true;
        const originalHtml = btnSyncAll.innerHTML;
        this._suppressDataChangeCount += 2;
        const setBtnProgress = (text) => {
          btnSyncAll.innerHTML = `
            <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" style="animation: spin 1s linear infinite;">
              <path d="M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46C19.54 15.03 20 13.57 20 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74C4.46 8.97 4 10.43 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z"/>
            </svg>
            <span>${escapeHtml(text)}</span>
          `;
        };
        setBtnProgress('Checking pending...');
        try {
          const pendingRes = await apiClient.getCards({ sync_status: 'pending', limit: 200, offset: 0 });
          const pendingCards = Array.isArray(pendingRes) ? pendingRes : (pendingRes?.cards || pendingRes?.items || []);
          const pendingIds = pendingCards.map((c) => c.id).filter(Boolean);

          if (pendingIds.length === 0) {
            setBtnProgress('All synced');
            await this.loadData();
            setTimeout(() => {
              if (btnSyncAll && document.body.contains(btnSyncAll)) btnSyncAll.innerHTML = originalHtml;
            }, 1500);
            return;
          }

          let done = 0;
          let syncedCount = 0;
          let failedCount = 0;
          const chunkSize = 10;
          for (let i = 0; i < pendingIds.length; i += chunkSize) {
            const chunk = pendingIds.slice(i, i + chunkSize);
            setBtnProgress(`Syncing ${done}/${pendingIds.length}...`);
            const res = await apiClient.bulkSyncCards(chunk);
            done += chunk.length;
            syncedCount += Number(res?.synced ?? res?.synced_count ?? chunk.length);
            failedCount += Number(res?.failed ?? res?.failed_count ?? 0);
          }

          setBtnProgress(failedCount > 0 ? `Done (${failedCount} failed)` : `Synced ${syncedCount}`);
          await this.loadData();
          window.dispatchEvent(new CustomEvent('kiroku:data-changed'));
          setTimeout(() => {
            if (btnSyncAll && document.body.contains(btnSyncAll)) btnSyncAll.innerHTML = originalHtml;
          }, 2200);
        } catch (err) {
          this.showError(`Sync all failed: ${err.message}`);
          btnSyncAll.innerHTML = originalHtml;
        } finally {
          this._suppressDataChangeCount = Math.max(0, this._suppressDataChangeCount - 2);
          btnSyncAll.disabled = false;
        }
      });
    }

    const btnExport = document.getElementById('btn-export-csv');
    if (btnExport) {
      btnExport.addEventListener('click', async () => {
        try {
          const exportData = await apiClient.exportCards('csv');
          if (exportData) {
            const blob = new Blob([typeof exportData === 'string' ? exportData : JSON.stringify(exportData)], { type: 'text/csv' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `kiroku_cards_${Date.now()}.csv`;
            a.click();
            URL.revokeObjectURL(url);
          }
        } catch (err) {
          this.showError(`Export failed: ${err.message}`);
        }
      });
    }

    const btnRetry = document.getElementById('btn-history-retry');
    if (btnRetry) {
      btnRetry.addEventListener('click', () => this.loadData());
    }

    const btnPrev = document.getElementById('btn-page-prev');
    if (btnPrev) {
      btnPrev.addEventListener('click', () => {
        if (this.currentPage > 1) {
          this.currentPage--;
          this.loadData();
        }
      });
    }

    const btnNext = document.getElementById('btn-page-next');
    if (btnNext) {
      btnNext.addEventListener('click', () => {
        const totalPages = Math.ceil(this.totalCards / this.pageSize) || 1;
        if (this.currentPage < totalPages) {
          this.currentPage++;
          this.loadData();
        }
      });
    }

    const checkAll = document.getElementById('check-select-all');
    if (checkAll) {
      checkAll.addEventListener('change', (e) => {
        const checked = e.target.checked;
        const boxes = this.container.querySelectorAll('.card-select-box');
        boxes.forEach((b) => {
          b.checked = checked;
          const id = b.dataset.id;
          if (checked && id) this.selectedIds.add(id);
          else if (!checked && id) this.selectedIds.delete(id);
        });
        this.updateBulkBar();
      });
    }

    const btnClearBulk = document.getElementById('btn-bulk-clear');
    if (btnClearBulk) {
      btnClearBulk.addEventListener('click', () => {
        this.selectedIds.clear();
        if (checkAll) checkAll.checked = false;
        this.container.querySelectorAll('.card-select-box').forEach((b) => { b.checked = false; });
        this.updateBulkBar();
      });
    }

    const btnBulkSync = document.getElementById('btn-bulk-sync');
    if (btnBulkSync) {
      btnBulkSync.addEventListener('click', async () => {
        if (this.selectedIds.size === 0 || btnBulkSync.disabled) return;
        btnBulkSync.disabled = true;
        this._suppressDataChangeCount += 2;
        try {
          await apiClient.bulkSyncCards(Array.from(this.selectedIds));
          this.selectedIds.clear();
          if (checkAll) checkAll.checked = false;
          this.updateBulkBar();
          await this.loadData();
          window.dispatchEvent(new CustomEvent('kiroku:data-changed'));
        } catch (err) {
          this.showError(`Bulk sync failed: ${err.message}`);
        } finally {
          btnBulkSync.disabled = false;
        }
      });
    }

    const btnBulkDeck = document.getElementById('btn-bulk-deck');
    if (btnBulkDeck) {
      btnBulkDeck.addEventListener('click', async () => {
        const deckInput = document.getElementById('bulk-deck-input');
        const targetDeck = deckInput?.value?.trim();
        if (!targetDeck || this.selectedIds.size === 0 || btnBulkDeck.disabled) return;
        btnBulkDeck.disabled = true;
        btnBulkDeck.textContent = 'Moving...';
        this._suppressDataChangeCount++;
        try {
          await apiClient.bulkUpdateDeck(Array.from(this.selectedIds), targetDeck);
          this.selectedIds.clear();
          this.updateBulkBar();
          await this.loadData();
        } catch (err) {
          this.showError(`Bulk deck update failed: ${err.message}`);
        } finally {
          this._suppressDataChangeCount = Math.max(0, this._suppressDataChangeCount - 1);
          if (btnBulkDeck && document.body.contains(btnBulkDeck)) {
            btnBulkDeck.disabled = false;
            btnBulkDeck.textContent = 'Move Deck';
          }
        }
      });
    }

    const btnBulkDelete = document.getElementById('btn-bulk-delete');
    const modalBulkDelete = document.getElementById('bulk-delete-modal');
    const btnCancelBulk = document.getElementById('btn-cancel-bulk-delete');
    const btnConfirmBulk = document.getElementById('btn-confirm-bulk-delete');

    if (btnBulkDelete) {
      btnBulkDelete.addEventListener('click', () => {
        if (this.selectedIds.size === 0) return;
        const desc = document.getElementById('bulk-modal-desc');
        if (desc) {
          desc.textContent = `Are you sure you want to delete ${this.selectedIds.size} selected card(s)? This action cannot be undone.`;
        }
        if (modalBulkDelete) modalBulkDelete.style.display = 'flex';
      });
    }

    if (btnCancelBulk && modalBulkDelete) {
      btnCancelBulk.addEventListener('click', () => {
        modalBulkDelete.style.display = 'none';
      });
    }

    if (btnConfirmBulk && modalBulkDelete) {
      btnConfirmBulk.addEventListener('click', async () => {
        if (this.selectedIds.size === 0 || btnConfirmBulk.disabled) {
          modalBulkDelete.style.display = 'none';
          return;
        }
        btnConfirmBulk.disabled = true;
        btnConfirmBulk.textContent = 'Deleting...';
        this._suppressDataChangeCount++;
        try {
          const idsToDelete = Array.from(this.selectedIds);
          await apiClient.bulkDeleteCards(idsToDelete);
          if (this.selectedCard && idsToDelete.some((id) => String(id) === String(this.selectedCard.id))) {
            this.closeInspector();
          }
          this.selectedIds.clear();
          if (checkAll) checkAll.checked = false;
          modalBulkDelete.style.display = 'none';
          this.updateBulkBar();
          await this.loadData();
        } catch (err) {
          this.showError(`Bulk delete failed: ${err.message}`);
        } finally {
          btnConfirmBulk.disabled = false;
          btnConfirmBulk.textContent = 'Yes, Delete';
        }
      });
    }

    const btnCloseDrawer = document.getElementById('btn-close-drawer');
    if (btnCloseDrawer) {
      btnCloseDrawer.addEventListener('click', () => this.closeInspector());
    }

    const backdrop = document.getElementById('drawer-backdrop');
    if (backdrop) {
      backdrop.addEventListener('click', () => this.closeInspector());
    }

    if (this._escapeListener) {
      window.removeEventListener('keydown', this._escapeListener);
    }
    this._escapeListener = (e) => {
      if (e.key === 'Escape') {
        if (modalBulkDelete && modalBulkDelete.style.display !== 'none') {
          modalBulkDelete.style.display = 'none';
        } else if (this.selectedCard) {
          this.closeInspector();
        }
      }
    };
    window.addEventListener('keydown', this._escapeListener);
  }

  showError(message) {
    this.lastError = message;
    const banner = document.getElementById('history-error-banner');
    const text = document.getElementById('history-error-text');
    if (banner && text) {
      text.textContent = message;
      banner.style.display = 'flex';
    }
  }

  hideError() {
    this.lastError = null;
    const banner = document.getElementById('history-error-banner');
    if (banner) {
      banner.style.display = 'none';
    }
  }

  updateBulkBar() {
    const bar = document.getElementById('history-bulk-bar');
    const countEl = document.getElementById('bulk-selected-count');
    if (!bar || !countEl) return;

    const count = this.selectedIds.size;
    countEl.textContent = String(count);
    bar.style.display = count > 0 ? 'flex' : 'none';
  }

  async loadGapsShelf() {
    const listEl = document.getElementById('vocab-gaps-list');
    if (!listEl) return;

    const reqSeq = ++this._gapsSeq;
    try {
      const res = await apiClient.getVocabGaps(this.learnerLevel, 16);
      if (reqSeq !== this._gapsSeq) return;
      this.renderGapsShelf(res?.gaps || []);
    } catch (err) {
      if (reqSeq !== this._gapsSeq) return;
      console.debug('[VocabHistory] Failed to load vocab gaps shelf:', err);
      listEl.innerHTML = `<span class="text-xs text-muted">Unable to load vocabulary gaps for JLPT ${escapeHtml(this.learnerLevel)}.</span>`;
    }
  }

  renderGapsShelf(gaps) {
    const listEl = document.getElementById('vocab-gaps-list');
    if (!listEl) return;

    this.gaps = Array.isArray(gaps) ? gaps : [];

    if (this.gaps.length === 0) {
      listEl.innerHTML = `
        <div class="gaps-empty-notice text-xs text-muted py-2">
          No unseen vocabulary gaps found for JLPT ${escapeHtml(this.learnerLevel)}.
        </div>
      `;
      return;
    }

    listEl.innerHTML = this.gaps.map((item, index) => {
      const word = escapeHtml(item.expression || '');
      const reading = escapeHtml(item.reading || '');
      const level = escapeHtml(item.jlpt_level || this.learnerLevel);
      const isMining = this.miningWords.has(String(item.expression || '').trim());
      return `
        <div class="gap-chip gap-chip-static" data-gap-index="${index}">
          <span class="gap-word font-japanese font-bold">${word}</span>
          ${reading ? `<span class="gap-reading font-japanese text-muted text-xs">${reading}</span>` : ''}
          <span class="tactile-pill tactile-pill-gold font-sans text-xs">${level}</span>
          <button type="button" class="gap-mine-btn tactile-btn tactile-btn-sm font-sans" data-gap-index="${index}" ${isMining ? 'disabled' : ''}>${isMining ? 'Mining...' : 'Mine'}</button>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('.gap-mine-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const index = Number(btn.dataset.gapIndex);
        if (Number.isInteger(index)) this.mineGap(index);
      });
    });
  }

  async mineGap(index) {
    const gap = this.gaps[index];
    if (!gap) return;

    const word = String(gap.expression || '').trim();
    if (!word || this.miningWords.has(word)) return;

    this.miningWords.add(word);
    this.renderGapsShelf(this.gaps);

    try {
      const targetDeck = await getUniversalAnkiDeck();
      if (!targetDeck) {
        throw new Error('No Anki deck selected. Please choose a deck in Settings.');
      }
      const gapPayload = {
        expression: word,
        reading: String(gap.reading || '').trim() || word,
        meaning: String(gap.meaning || '').trim(),
        example_sentence: '',
        example_translation: '',
        notes: '',
        deck_name: targetDeck,
        tags: 'kiroku',
        jlpt_level: gap.jlpt_level || this.learnerLevel,
        source_type: 'vocab_gap'
      };
      this._suppressDataChangeCount++;
      if (typeof apiClient.saveAndSyncCard === 'function') {
        await apiClient.saveAndSyncCard(gapPayload);
      } else {
        await apiClient.saveCard(gapPayload);
      }
      // Drop the mined word before refreshing so a second click cannot add another card.
      this.gaps = this.gaps.filter((entry) => String(entry.expression || '').trim() !== word);
      await this.loadData();
    } catch (err) {
      this.showError(`Mine gap failed: ${err.message}`);
    } finally {
      this.miningWords.delete(word);
      this.renderGapsShelf(this.gaps);
    }
  }

  async loadData() {
    const reqSeq = ++this._loadSeq;
    this.isLoading = true;
    this.hideError();

    const tbody = document.getElementById('cards-tbody');
    if (tbody && this.cards.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="text-center py-6 text-muted">Loading cards collection...</td></tr>`;
    }

    try {
      const offset = (this.currentPage - 1) * this.pageSize;
      const params = {
        limit: this.pageSize,
        offset: offset
      };

      if (this.searchQuery) {
        params.search = this.searchQuery;
      }

      if (this.filterStatus !== 'all') {
        params.sync_status = this.filterStatus;
      }
      if (this.filterLevel !== 'all') {
        params.jlpt_level = this.filterLevel;
      }
      if (this.filterSource !== 'all') {
        params.source_type = this.filterSource;
      }

      const [statsRes, cardsRes] = await Promise.allSettled([
        apiClient.getCardsMetrics(),
        apiClient.getCards(params)
      ]);

      if (reqSeq !== this._loadSeq) return;

      if (statsRes.status === 'fulfilled' && statsRes.value) {
        this.updateMetrics(statsRes.value);
      }

      if (cardsRes.status === 'fulfilled' && cardsRes.value) {
        const val = cardsRes.value;
        this.cards = Array.isArray(val) ? val : (val.cards || val.items || []);
        this.totalCards = val.total !== undefined ? val.total : this.cards.length;
        this._lastLoadAt = Date.now();
        this.renderTableRows();
        this.updatePagination();
      } else if (cardsRes.status === 'rejected') {
        throw cardsRes.reason;
      }
    } catch (err) {
      if (reqSeq !== this._loadSeq) return;
      this.showError(`Error loading cards: ${err.message || 'Unknown network error'}`);
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="7" class="text-center py-6 text-red">Failed to load cards collection. Check backend connection.</td></tr>`;
      }
    } finally {
      if (reqSeq === this._loadSeq) {
        this.isLoading = false;
      }
    }
  }

  updateMetrics(stats) {
    const elTotal = document.getElementById('metric-total');
    const elSynced = document.getElementById('metric-synced');
    const elPending = document.getElementById('metric-pending');
    const elFailed = document.getElementById('metric-failed');
    const elToday = document.getElementById('metric-today');

    if (elTotal) elTotal.textContent = stats.total ?? (stats.total_cards || this.totalCards || 0);
    if (elSynced) elSynced.textContent = stats.sync_ratio?.synced ?? (stats.synced_cards || 0);
    if (elPending) elPending.textContent = stats.sync_ratio?.pending ?? (stats.pending_cards || 0);
    if (elFailed) elFailed.textContent = stats.sync_ratio?.failed ?? (stats.failed_cards || 0);
    if (elToday) elToday.textContent = stats.timeframe?.today ?? (stats.today_cards || 0);
  }

  updatePagination() {
    const info = document.getElementById('pagination-info');
    const btnPrev = document.getElementById('btn-page-prev');
    const btnNext = document.getElementById('btn-page-next');

    const totalPages = Math.ceil(this.totalCards / this.pageSize) || 1;
    const start = this.totalCards === 0 ? 0 : (this.currentPage - 1) * this.pageSize + 1;
    const end = Math.min(this.currentPage * this.pageSize, this.totalCards);

    if (info) {
      info.textContent = `Showing ${start}–${end} of ${this.totalCards} cards (Page ${this.currentPage} of ${totalPages})`;
    }

    if (btnPrev) btnPrev.disabled = this.currentPage <= 1;
    if (btnNext) btnNext.disabled = this.currentPage >= totalPages;
  }

  renderTableRows() {
    const tbody = document.getElementById('cards-tbody');
    if (!tbody) return;

    const isCloud = isCloudWebMode();
    const checkAll = document.getElementById('check-select-all');
    if (this.cards.length === 0) {
      if (checkAll) checkAll.checked = false;
      tbody.innerHTML = `<tr><td colspan="${isCloud ? 6 : 7}" class="text-center py-6 text-muted">No cards found matching your criteria.</td></tr>`;
      this.updateBulkBar();
      return;
    }

    tbody.innerHTML = this.cards.map((card) => {
      const isSynced = card.sync_status === 'synced' || card.status === 'synced' || Boolean(card.anki_note_id);
      const isFailed = card.sync_status === 'failed' || card.status === 'failed';
      const statusClass = isSynced ? 'status-pill-synced' : isFailed ? 'status-pill-failed' : 'status-pill-pending';
      const statusLabel = isSynced ? 'Synced' : isFailed ? 'Failed' : 'Pending';

      return `
        <tr class="history-table-row" data-id="${escapeHtml(card.id || '')}">
          <td class="col-check"><input type="checkbox" class="card-select-box" data-id="${escapeHtml(card.id || '')}" ${this.selectedIds.has(String(card.id)) ? 'checked' : ''} /></td>
          <td class="col-expression font-bold text-warm-paper">${escapeHtml(card.expression || '')}</td>
          <td class="col-reading text-secondary">${escapeHtml(card.reading || '')}</td>
          <td class="col-meaning text-truncate">${escapeHtml(card.meaning || '')}</td>
          <td class="col-deck font-mono text-sm">${escapeHtml(card.deck_name || card.deck || 'Default')}</td>
          ${isCloud ? '' : `<td class="col-status"><span class="table-status-pill ${escapeHtml(statusClass)}">${escapeHtml(statusLabel)}</span></td>`}
          <td class="col-actions">
            <button class="tactile-btn tactile-btn-sm btn-inspect-card" data-id="${escapeHtml(card.id || '')}">Inspect</button>
          </td>
        </tr>
      `;
    }).join('');

    tbody.querySelectorAll('.btn-inspect-card').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const id = e.target.dataset.id;
        const card = this.cards.find((c) => String(c.id) === String(id));
        if (card) this.openInspector(card);
      });
    });

    tbody.querySelectorAll('.card-select-box').forEach((box) => {
      box.addEventListener('change', (e) => {
        const id = e.target.dataset.id;
        if (e.target.checked && id) this.selectedIds.add(id);
        else if (id) this.selectedIds.delete(id);
        if (checkAll) {
          const allChecked = this.cards.length > 0 && this.cards.every((c) => this.selectedIds.has(String(c.id)));
          checkAll.checked = allChecked;
        }
        this.updateBulkBar();
      });
    });
    if (checkAll) {
      checkAll.checked = this.cards.length > 0 && this.cards.every((c) => this.selectedIds.has(String(c.id)));
    }
    this.updateBulkBar();
  }

  openInspector(card) {
    this.selectedCard = card;
    const drawer = document.getElementById('card-inspector');
    const body = document.getElementById('drawer-body');
    if (!drawer || !body) return;

    body.innerHTML = `
      <div class="inspector-section">
        <ruby class="inspector-hero-expr">${escapeHtml(card.expression || '')}<rt>${escapeHtml(card.reading || '')}</rt></ruby>
        <span class="pitch-accent-badge">${escapeHtml(card.pitch || '[0] 平板')}</span>
      </div>

      <div class="inspector-field">
        <label>Meaning and gloss</label>
        <p class="inspector-text">${escapeHtml(card.meaning || 'No definition')}</p>
      </div>

      <div class="inspector-field">
        <label>Example sentence</label>
        <p class="inspector-sentence-ja">${escapeHtml(card.example_sentence || card.sentence || 'No context sentence')}</p>
        <p class="inspector-sentence-en text-muted">${escapeHtml(card.example_translation || card.sentence_translation || '')}</p>
      </div>

      <div class="inspector-field">
        <label for="drawer-deck-input">Deck</label>
        <input type="text" id="drawer-deck-input" class="tactile-input font-mono text-sm" list="history-deck-options" value="${escapeHtml(card.deck_name || 'Default')}" placeholder="Deck name..." />
      </div>

      <div class="inspector-field">
        <label for="drawer-tags-input">Tags</label>
        <input type="text" id="drawer-tags-input" class="tactile-input font-mono text-sm" value="${escapeHtml(card.tags || '')}" placeholder="comma-separated tags..." />
      </div>

      <div class="inspector-field">
        <label for="drawer-notes-input">Study notes</label>
        <textarea id="drawer-notes-input" class="tactile-input text-sm" rows="3" placeholder="Add custom notes...">${escapeHtml(card.notes || card.mnemonic || '')}</textarea>
      </div>

      ${(() => {
        const rawAudio = card.audio_url || (card.audio ? (card.audio.startsWith('data:') || card.audio.startsWith('http') || card.audio.startsWith('/api/media/') ? card.audio : `/api/media/${encodeURIComponent(card.audio)}`) : (card.audio_filename ? `/api/media/${encodeURIComponent(card.audio_filename)}` : ''));
        return rawAudio ? `
        <div class="inspector-field">
          <label>Audio</label>
          <div class="inspector-media-row">
            <audio controls src="${escapeHtml(rawAudio)}" class="inspector-audio-player"></audio>
          </div>
        </div>
      ` : '';
      })()}

      ${(() => {
        const rawImg = card.image_url || (card.image ? (card.image.startsWith('data:') || card.image.startsWith('http') || card.image.startsWith('/api/media/') ? card.image : `/api/media/${encodeURIComponent(card.image)}`) : (card.image_filename ? `/api/media/${encodeURIComponent(card.image_filename)}` : ''));
        return rawImg ? `
        <div class="inspector-field" id="drawer-image-field">
          <label>Image Context</label>
          <div class="inspector-media-row" style="position: relative; display: inline-flex; align-items: flex-start; gap: 8px;">
            <img src="${escapeHtml(rawImg)}" alt="Card visual context" class="inspector-image-preview" />
            ${isCloudWebMode() ? '' : '<button type="button" class="tactile-btn" id="btn-drawer-clear-image" title="Remove image" aria-label="Remove image" style="padding: 2px 8px; line-height: 1.2;">&times;</button>'}
          </div>
        </div>
      ` : '';
      })()}

      ${isCloudWebMode() ? '' : `
      <div class="inspector-field">
        <label>Anki note ID</label>
        <p class="font-mono text-gold">${escapeHtml(String(card.anki_note_id || 'Not synced yet'))}</p>
      </div>`}

      <div class="inspector-actions">
        <button class="tactile-btn tactile-btn-primary" id="btn-drawer-save-card">Save Changes</button>
        ${isCloudWebMode() ? '' : '<button class="tactile-btn" id="btn-drawer-sync">Sync to Anki</button>'}
        <button class="tactile-btn text-red" id="btn-drawer-delete">Delete card</button>
      </div>
    `;

    this._previousActiveElement = document.activeElement;

    drawer.classList.add('is-open');
    drawer.setAttribute('aria-hidden', 'false');
    const backdrop = document.getElementById('drawer-backdrop');
    if (backdrop) backdrop.style.display = 'block';

    // Focus trap and Escape key listener for accessible drawer
    if (this._drawerKeyDownHandler) {
      document.removeEventListener('keydown', this._drawerKeyDownHandler);
    }
    this._drawerKeyDownHandler = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.closeInspector();
        return;
      }
      if (e.key === 'Tab') {
        const focusable = drawer.querySelectorAll(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', this._drawerKeyDownHandler);

    // Initial focus on primary action
    setTimeout(() => {
      const firstAction = drawer.querySelector('#btn-drawer-save-card') || drawer.querySelector('#btn-drawer-sync') || drawer.querySelector('#btn-close-drawer');
      if (firstAction) firstAction.focus();
    }, 50);

    const btnClearImg = document.getElementById('btn-drawer-clear-image');
    if (btnClearImg) {
      btnClearImg.addEventListener('click', async () => {
        if (btnClearImg.disabled) return;
        btnClearImg.disabled = true;
        this._suppressDataChangeCount++;
        try {
          await apiClient.clearCardImage(card.id);
          card.image = '';
          card.image_url = '';
          card.image_filename = '';
          const field = document.getElementById('drawer-image-field');
          if (field) field.remove();
          await this.loadData();
        } catch (err) {
          this._suppressDataChangeCount = Math.max(0, this._suppressDataChangeCount - 1);
          this.showError(`Remove image failed: ${err.message}`);
          btnClearImg.disabled = false;
        }
      });
    }

    const btnSave = document.getElementById('btn-drawer-save-card');
    if (btnSave) {
      btnSave.addEventListener('click', async () => {
        if (btnSave.disabled) return;
        btnSave.disabled = true;
        btnSave.textContent = 'Saving...';
        this._suppressDataChangeCount++;
        try {
          const newDeck = document.getElementById('drawer-deck-input')?.value?.trim() || card.deck_name || 'Default';
          const newTags = document.getElementById('drawer-tags-input')?.value?.trim() || '';
          const newNotes = document.getElementById('drawer-notes-input')?.value?.trim() || '';
          if (newDeck !== (card.deck_name || 'Default')) {
            await apiClient.bulkUpdateDeck([card.id], newDeck);
            card.deck_name = newDeck;
          }
          await apiClient.saveCard({
            ...card,
            deck_name: newDeck,
            tags: newTags,
            notes: newNotes
          });
          card.tags = newTags;
          card.notes = newNotes;
          btnSave.textContent = 'Saved';
          setTimeout(() => {
            if (btnSave && document.body.contains(btnSave)) {
              btnSave.disabled = false;
              btnSave.textContent = 'Save Changes';
            }
          }, 1500);
          await this.loadData();
        } catch (err) {
          this.showError(`Save card edits failed: ${err.message}`);
          btnSave.disabled = false;
          btnSave.textContent = 'Save Changes';
        }
      });
    }

    const btnSync = document.getElementById('btn-drawer-sync');
    if (btnSync) {
      btnSync.addEventListener('click', async () => {
        if (btnSync.disabled) return;
        btnSync.disabled = true;
        this._suppressDataChangeCount += 2;
        try {
          await apiClient.syncCard(card.id);
          this.closeInspector();
          await this.loadData();
          window.dispatchEvent(new CustomEvent('kiroku:data-changed'));
        } catch (err) {
          this.showError(`Sync failed: ${err.message}`);
        } finally {
          btnSync.disabled = false;
        }
      });
    }

    const btnDelete = document.getElementById('btn-drawer-delete');
    if (btnDelete) {
      btnDelete.addEventListener('click', async () => {
        if (btnDelete.disabled) return;
        if (btnDelete.dataset.confirming !== 'true') {
          btnDelete.dataset.confirming = 'true';
          btnDelete.textContent = 'Confirm Delete?';
          btnDelete.classList.add('tactile-btn-primary');
          setTimeout(() => {
            if (btnDelete && btnDelete.dataset.confirming === 'true') {
              btnDelete.dataset.confirming = 'false';
              btnDelete.textContent = 'Delete Card';
              btnDelete.classList.remove('tactile-btn-primary');
            }
          }, 4000);
          return;
        }

        btnDelete.disabled = true;
        btnDelete.textContent = 'Deleting...';
        this._suppressDataChangeCount++;
        try {
          await apiClient.deleteCard(card.id);
          this.selectedIds.delete(String(card.id));
          this.closeInspector();
          this.updateBulkBar();
          await this.loadData();
        } catch (err) {
          this.showError(`Delete failed: ${err.message}`);
          btnDelete.disabled = false;
          btnDelete.textContent = 'Delete Card';
          btnDelete.dataset.confirming = 'false';
        }
      });
    }
  }

  closeInspector() {
    this.selectedCard = null;
    if (this._drawerKeyDownHandler) {
      document.removeEventListener('keydown', this._drawerKeyDownHandler);
      this._drawerKeyDownHandler = null;
    }
    const drawer = document.getElementById('card-inspector');
    if (drawer) {
      drawer.classList.remove('is-open');
      drawer.setAttribute('aria-hidden', 'true');
    }
    const backdrop = document.getElementById('drawer-backdrop');
    if (backdrop) backdrop.style.display = 'none';

    // Restore focus to element that triggered the drawer
    if (this._previousActiveElement && typeof this._previousActiveElement.focus === 'function') {
      try {
        this._previousActiveElement.focus();
      } catch (err) {
        console.debug('[VocabHistory] Failed to restore previous focus:', err);
      }
      this._previousActiveElement = null;
    }
  }

  unmount() {
    this.onHide();
    this.closeInspector();
    if (this._escapeListener) {
      window.removeEventListener('keydown', this._escapeListener);
      this._escapeListener = null;
    }
    this._levelListener = null;
    this._authListener = null;
    this._dataChangeListener = null;
    if (this.container) {
      this.container.innerHTML = '';
    }
  }
}
