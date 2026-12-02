/**
 * Kiroku Note Desktop — Cloud Sync Coordinator
 * Orchestrates bidirectional synchronization between local SQLite and Kiroku Cloud (Turso).
 * Drives the tactile Pacman progress overlay and ensures crash-resilient atomic commits.
 */

import { SyncLoaderOverlay } from '../components/sync_loader.js';
import { AuthModal } from '../components/auth_modal.js';
import { ApiClient } from './api_client.js';

export class SyncCoordinator {
  constructor(options = {}) {
    this.api = options.apiClient || new ApiClient();
    this.overlay = options.overlay || new SyncLoaderOverlay();
    this.isSyncing = false;
    this.status = 'idle'; // 'idle' | 'syncing' | 'synced' | 'offline' | 'error' | 'unauthenticated'
    this.lastSyncedAt = null;
    this.lastError = null;
    this.hasPendingSync = false;
    this._pendingFollowUp = false;
    this._consecutiveFailures = 0;
    this._lastFailedAt = 0;
    this._debounceTimer = null;
    this._retryTimer = null;
    this._maxAutoRetries = options.maxAutoRetries ?? 4;
    this._retryDelaysMs = options.retryDelaysMs || [500, 1200];

    this._onOnline = () => {
      if (this.hasPendingSync || this.status === 'offline' || this.status === 'error') {
        this._consecutiveFailures = 0;
        this._lastFailedAt = 0;
        this.scheduleSync({ delayMs: 400, silent: true });
      } else if (!this.isSyncing) {
        this._setStatus('idle');
      }
    };
    this._onOffline = () => {
      if (!this.isSyncing) {
        this._setStatus('offline', { reason: 'network_offline' });
      }
    };

    if (options.listenNetwork !== false && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', this._onOnline);
      window.addEventListener('offline', this._onOffline);
    }
  }

  destroy() {
    clearTimeout(this._debounceTimer);
    clearTimeout(this._retryTimer);
    this._debounceTimer = null;
    this._retryTimer = null;
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('online', this._onOnline);
      window.removeEventListener('offline', this._onOffline);
    }
  }

  isOnline() {
    return !(typeof navigator !== 'undefined' && navigator.onLine === false);
  }

  _setStatus(status, detail = {}) {
    this.status = status;
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('kiroku:sync-status', {
        detail: {
          status,
          isSyncing: this.isSyncing,
          hasPending: this.hasPendingSync,
          lastSyncedAt: this.lastSyncedAt,
          lastError: this.lastError,
          ...detail,
        },
      }));
    }
  }

  _isTransientError(err) {
    if (!err) return false;
    if (err.status === 401 || err.status === 403 || err.status === 400 || err.status === 404 || err.status === 422) {
      return false;
    }
    if (err.status === 429 || (err.status >= 500 && err.status < 600)) {
      return true;
    }
    const msg = String(err.message || err || '').toLowerCase();
    if (msg.includes('401') || msg.includes('session expired') || msg.includes('unauthorized')) {
      return false;
    }
    return (
      err.name === 'TypeError' ||
      err.name === 'AbortError' ||
      msg.includes('failed to fetch') ||
      msg.includes('network') ||
      msg.includes('timeout') ||
      msg.includes('timed out') ||
      msg.includes('econnreset') ||
      msg.includes('etimedout') ||
      msg.includes('econnrefused') ||
      msg.includes('502') ||
      msg.includes('503') ||
      msg.includes('504')
    );
  }

  async _requestWithRetry(path, options = {}) {
    const maxRetries = options.maxRetries ?? this._retryDelaysMs.length;
    let lastErr;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await this.api.request(path, options);
      } catch (err) {
        lastErr = err;
        if (attempt >= maxRetries || !this._isTransientError(err) || !this.isOnline()) {
          throw err;
        }
        const delayMs = this._retryDelaysMs[Math.min(attempt, this._retryDelaysMs.length - 1)] ?? 500;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
    throw lastErr;
  }

  scheduleSync({ delayMs = 1500, silent = true } = {}) {
    this.hasPendingSync = true;
    if (this.isSyncing) {
      this._pendingFollowUp = true;
      this._setStatus('syncing', { hasPending: true });
      return;
    }
    if (!this.isOnline()) {
      this._setStatus('offline', { reason: 'network_offline' });
      return;
    }
    this._setStatus(this.status === 'error' ? 'error' : 'idle', { hasPending: true });
    clearTimeout(this._debounceTimer);
    this._debounceTimer = setTimeout(() => {
      this._debounceTimer = null;
      this.runSync({ showOverlay: !silent, coalesce: true }).catch(() => {});
    }, Math.max(0, delayMs));
  }

  async getAuthToken() {
    // 1. Try Desktop Electron Store
    if (typeof window !== 'undefined' && window.desktopAPI?.auth?.getSession) {
      try {
        const session = await window.desktopAPI.auth.getSession();
        if (session?.token) return session.token;
      } catch (_) {}
    }

    // 2. Try localStorage cached user
    const stored = AuthModal.getStoredUser();
    if (stored?.token) return stored.token;

    // 3. Try chrome.storage.local
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      try {
        const data = await chrome.storage.local.get(['kiroku_auth_token', 'kiroku.cloud.auth_token']);
        const t = data?.kiroku_auth_token || data?.['kiroku.cloud.auth_token'];
        if (t) return t;
      } catch (_) {}
    }

    return null;
  }

  isCloudWebMode() {
    if (typeof window === 'undefined') return false;
    if (window.desktopAPI?.isDesktop) return false;
    const host = window.location?.hostname || '';
    return Boolean(host && host !== '127.0.0.1' && host !== 'localhost');
  }

  async runCloudRefreshSync({ showOverlay = true, onProgress = null, _fromRunSync = false } = {}) {
    if (!_fromRunSync) {
      if (this.isSyncing) {
        this._pendingFollowUp = true;
        return { ok: false, reason: 'already_syncing', queued: true };
      }
      if (!this.isOnline()) {
        this.hasPendingSync = true;
        this._setStatus('offline', { reason: 'network_offline' });
        return { ok: false, reason: 'offline' };
      }
      this.isSyncing = true;
      this._setStatus('syncing', { showOverlay });
    }
    if (showOverlay) {
      this.overlay.show('Syncing with Kiroku Cloud...', 'Refreshing settings, kanji & vocab states...', 1, 2);
    }
    try {
      const results = await Promise.allSettled([
        this.api.request('/api/learner/settings'),
        this.api.request('/api/kanji/seen'),
        this.api.request('/api/known-words'),
      ]);
      const failed = results.filter((r) => r.status === 'rejected');
      if (failed.length === results.length) {
        const firstErr = failed[0]?.reason;
        throw firstErr || new Error('Network error');
      }
      const tabPromises = [];
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        window.dispatchEvent(new CustomEvent('kiroku:cards-synced', { detail: { cloud_refresh: true, from_header_sync: true } }));
        window.dispatchEvent(new CustomEvent('kiroku:settings-updated', { detail: { cloud_refresh: true } }));
        window.dispatchEvent(new CustomEvent('kiroku:cloud-sync-requested', { detail: { cloud_refresh: true, showOverlay, promises: tabPromises } }));
      }
      if (tabPromises.length > 0) {
        const tabResults = await Promise.allSettled(tabPromises);
        const tabFailures = tabResults.filter((r) => r.status === 'rejected');
        if (tabFailures.length > 0) {
          const reason = tabFailures[0].reason;
          throw (reason instanceof Error ? reason : new Error(String(reason || 'Tab cloud sync failed')));
        }
      }
      this._consecutiveFailures = 0;
      this._lastFailedAt = 0;
      this.lastSyncedAt = Date.now();
      this.lastError = null;
      this.hasPendingSync = false;
      this._setStatus('synced', { mode: 'cloud_web' });

      if (showOverlay) {
        this.overlay.updateProgress(2, 2, 'Cloud state up to date!');
        if (typeof onProgress === 'function') onProgress(2, 2, 'Cloud state up to date!');
        setTimeout(() => this.overlay.hide(), 900);
      }
      return { ok: true, mode: 'cloud_web' };
    } catch (err) {
      const errMsg = err?.message || String(err);
      this._consecutiveFailures += 1;
      this._lastFailedAt = Date.now();
      this.lastError = errMsg;
      if (!this.isOnline() || this._isTransientError(err)) {
        this._setStatus('offline', { error: errMsg });
      } else {
        this._setStatus('error', { error: errMsg });
      }
      if (showOverlay) {
        this.overlay.updateProgress(0, 0, `Refresh paused: ${errMsg || 'Network error'}`);
        setTimeout(() => this.overlay.hide(), 1400);
      }
      return { ok: false, error: errMsg };
    } finally {
      if (!_fromRunSync) {
        this.isSyncing = false;
      }
    }
  }

  async runSync({ showOverlay = true, onProgress = null, coalesce = false } = {}) {
    if (this.isSyncing) {
      if (coalesce || !showOverlay) {
        this._pendingFollowUp = true;
        this.hasPendingSync = true;
        this._setStatus('syncing', { hasPending: true });
        return { ok: false, reason: 'already_syncing', queued: true };
      }
      console.debug('[SyncCoordinator] Sync already in progress, skipping duplicate call.');
      return { ok: false, reason: 'already_syncing' };
    }

    const token = await this.getAuthToken();
    const isCloudAuthenticated = this.isCloudWebMode() && Boolean(AuthModal.getStoredUser());
    if (!token && !isCloudAuthenticated) {
      this.hasPendingSync = false;
      this._pendingFollowUp = false;
      this._setStatus('unauthenticated', { reason: 'unauthenticated' });
      return { ok: false, reason: 'unauthenticated' };
    }

    if (!this.isOnline()) {
      this.hasPendingSync = true;
      this._setStatus('offline', { reason: 'network_offline' });
      return { ok: false, reason: 'offline' };
    }

    const now = Date.now();
    if (!showOverlay && this._lastFailedAt && this._consecutiveFailures > 0) {
      const backoffMs = Math.min(60000, 3000 * Math.pow(2, Math.max(0, this._consecutiveFailures - 1)));
      const remainingMs = backoffMs - (now - this._lastFailedAt);
      if (remainingMs > 0) {
        this.hasPendingSync = true;
        if (this._consecutiveFailures <= this._maxAutoRetries && !this._retryTimer) {
          this._retryTimer = setTimeout(() => {
            this._retryTimer = null;
            this.runSync({ showOverlay: false, coalesce: true }).catch(() => {});
          }, remainingMs);
        }
        return { ok: false, reason: 'cooldown', retryAfterMs: remainingMs };
      }
    }

    clearTimeout(this._debounceTimer);
    this._debounceTimer = null;
    clearTimeout(this._retryTimer);
    this._retryTimer = null;

    this.isSyncing = true;
    this.lastError = null;
    this._setStatus('syncing', { showOverlay });

    try {
      if (this.isCloudWebMode()) {
        return await this.runCloudRefreshSync({ showOverlay, onProgress, _fromRunSync: true });
      }

      // 1. Check initial status
      let status = null;
      try {
        status = await this._requestWithRetry('/api/cloud/sync/status', { maxRetries: 1 });
      } catch (e) {
        console.warn('[SyncCoordinator] Could not get sync status from backend:', e);
        this._consecutiveFailures += 1;
        this._lastFailedAt = Date.now();
        this.hasPendingSync = true;
        this.lastError = e?.message || 'Backend offline';
        this._setStatus('offline', { reason: 'backend_offline', error: this.lastError });
        return { ok: false, reason: 'backend_offline' };
      }

      const pendingPush = Number(status?.pending_push || 0);
      const totalLocal = Number(status?.total_local || 0);

      let maxPct = 0;
      const reportPct = (rawPct, detail) => {
        maxPct = Math.max(maxPct, Math.min(99, Math.round(rawPct)));
        if (showOverlay) {
          this.overlay.updateProgress(maxPct, 100, detail);
          if (typeof onProgress === 'function') onProgress(maxPct, 100, detail);
        }
      };

      // Show full overlay whenever explicitly requested
      if (showOverlay) {
        const desc = pendingPush > 0 ? `Preparing to sync ${pendingPush} cards...` : 'Checking for cloud updates...';
        this.overlay.show('Syncing with Kiroku Cloud...', desc, 5, 100);
        maxPct = 5;
      }

      let totalPushed = 0;
      let totalPulled = 0;
      let totalImported = 0;

      // 2. Push unsynced cards in optimal batches of 35 (5% -> 45% of total progress)
      let remaining = pendingPush;
      let pushBatches = 0;
      const PUSH_BATCH_SIZE = 35;
      const maxPushBatches = Math.ceil(pendingPush / PUSH_BATCH_SIZE) + 5;
      while (remaining > 0 && pushBatches < maxPushBatches) {
        pushBatches++;
        const pushRes = await this._requestWithRetry('/api/cloud/sync/push-batch', {
          method: 'POST',
          body: { batch_size: PUSH_BATCH_SIZE, token },
          timeoutMs: 30000
        });

        if (pushRes?.error) {
          if (String(pushRes.error).includes('401')) {
            throw new Error('Session expired — please sign in again.');
          }
          throw new Error(pushRes.error);
        }

        const pushed = pushRes?.pushed || 0;
        totalPushed += pushed;
        remaining = pushRes?.remaining !== undefined ? pushRes.remaining : Math.max(0, remaining - pushed);

        if (pendingPush > 0) {
          const pushPct = 5 + (Math.min(totalPushed, pendingPush) / pendingPush) * 40;
          reportPct(pushPct, `Syncing ${totalPushed} of ${pendingPush} cards...`);
        }

        if (pushed === 0 || remaining === 0) break;
      }

      // 3. Pull pending cloud cards in optimal batches of 50 (pullBase -> 85%)
      let hasMore = true;
      let pullBatches = 0;
      const pullBase = pendingPush > 0 ? 45 : 15;
      const PULL_LIMIT = 50;
      while (hasMore) {
        pullBatches++;
        const pullRes = await this._requestWithRetry('/api/cloud/sync/pull-batch', {
          method: 'POST',
          body: { limit: PULL_LIMIT, token },
          timeoutMs: 30000
        });

        if (pullRes?.error) {
          console.warn('[SyncCoordinator] Pull warning:', pullRes.error);
          if (String(pullRes.error).includes('401')) {
            throw new Error('Session expired — please sign in again.');
          }
          throw new Error(`Cloud pull error: ${pullRes.error}`);
        }

        const pulled = pullRes?.pulled || 0;
        const newlyImported = pullRes?.imported_new || 0;
        totalPulled += pulled;
        totalImported += newlyImported;
        hasMore = Boolean(pullRes?.has_more);

        if (pulled > 0) {
          const detail = totalImported > 0
            ? `Imported ${totalImported} new cards from cloud...`
            : `Syncing cloud updates...`;
          const pullPct = hasMore
            ? pullBase + (85 - pullBase) * (1 - Math.exp(-pullBatches * 0.45))
            : 85;
          reportPct(pullPct, detail);
        }

        if (pulled === 0) break;
      }

      // 4. Synchronize study progress, settings (JLPT/deck), kanji mastery & vocab states
      let progressRes = null;
      let progressWarning = null;
      reportPct(90, 'Syncing settings & progress...');
      try {
        progressRes = await this._requestWithRetry('/api/cloud/sync/progress', {
          method: 'POST',
          body: { token },
          timeoutMs: 30000
        });
      } catch (progErr) {
        if (progErr?.status === 401 || String(progErr?.message || '').includes('401')) {
          throw new Error('Session expired — please sign in again.');
        }
        progressWarning = progErr?.message || String(progErr);
        console.warn('[SyncCoordinator] Progress/settings sync warning:', progressWarning);
      }

      const knownPulled = Number(progressRes?.known_words_pulled || 0);
      const knownPushed = Number(progressRes?.known_words_pushed || 0);

      // Notify other views that cards/reviews/settings synced & await tab-specific cloud syncs before finalizing status
      const tabPromises = [];
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        window.dispatchEvent(new CustomEvent('kiroku:cards-synced', {
          detail: {
            from_header_sync: true,
            pushed: totalPushed,
            pulled: totalPulled,
            imported: totalImported,
            known_words_pulled: knownPulled,
            known_words_pushed: knownPushed,
            learner_level: progressRes?.learner_level || null,
          }
        }));
        if (progressRes?.learner_level) {
          window.dispatchEvent(new CustomEvent('kiroku:settings-updated', {
            detail: { learner_level: progressRes.learner_level }
          }));
        }
        window.dispatchEvent(new CustomEvent('kiroku:cloud-sync-requested', {
          detail: { silent: !showOverlay, promises: tabPromises }
        }));
      }
      let tabWarning = null;
      if (tabPromises.length > 0) {
        const tabResults = await Promise.allSettled(tabPromises);
        const tabFailures = tabResults.filter((r) => r.status === 'rejected');
        if (tabFailures.length > 0) {
          const reason = tabFailures[0].reason;
          tabWarning = reason?.message || String(reason || 'Tab sync warning');
        }
      }

      const finalWarning = progressWarning || tabWarning || null;

      if (showOverlay) {
        const parts = [];
        if (totalPushed > 0) parts.push(`${totalPushed} pushed`);
        if (totalImported > 0) parts.push(`${totalImported} imported`);
        if (knownPulled > 0 || knownPushed > 0) parts.push(`${knownPulled + knownPushed} vocab synced`);
        const summary = finalWarning
          ? `Sync finished with warning: ${finalWarning}`
          : (parts.length > 0 ? `Sync complete! (${parts.join(', ')})` : 'All tabs up to date!');
        this.overlay.updateProgress(100, 100, summary);
        setTimeout(() => this.overlay.hide(), 1000);
      }

      this._consecutiveFailures = 0;
      this._lastFailedAt = 0;
      this.lastSyncedAt = Date.now();
      this.lastError = finalWarning;
      this.hasPendingSync = Boolean(this._pendingFollowUp || tabWarning);
      this._setStatus(tabWarning ? 'error' : 'synced', {
        pushed: totalPushed,
        pulled: totalPulled,
        imported: totalImported,
        known_words_pulled: knownPulled,
        known_words_pushed: knownPushed,
        ...(finalWarning ? { progress_warning: finalWarning, error: finalWarning } : {}),
      });

      return {
        ok: !tabWarning,
        pushed: totalPushed,
        pulled: totalPulled,
        imported_new: totalImported,
        ...(finalWarning ? { progress_warning: finalWarning } : {})
      };
    } catch (err) {
      this._consecutiveFailures += 1;
      this._lastFailedAt = Date.now();
      const errMsg = err?.message || String(err);
      this.lastError = errMsg;
      this.hasPendingSync = true;
      console.debug('[SyncCoordinator] Cloud sync failed:', errMsg);

      if (!this.isOnline() || this._isTransientError(err)) {
        this._setStatus('offline', { error: errMsg });
        if (!showOverlay && this._consecutiveFailures <= this._maxAutoRetries && this.isOnline() && !this._retryTimer) {
          const backoffMs = Math.min(60000, 3000 * Math.pow(2, Math.max(0, this._consecutiveFailures - 1)));
          this._retryTimer = setTimeout(() => {
            this._retryTimer = null;
            this.runSync({ showOverlay: false, coalesce: true }).catch(() => {});
          }, backoffMs);
        }
      } else {
        this._setStatus('error', { error: errMsg });
      }

      if (showOverlay) {
        this.overlay.updateProgress(0, 0, `Sync paused: ${errMsg || 'Check network connection.'}`);
        setTimeout(() => this.overlay.hide(), 1600);
      }
      return { ok: false, error: errMsg };
    } finally {
      this.isSyncing = false;
      if (this._pendingFollowUp) {
        this._pendingFollowUp = false;
        this.scheduleSync({ delayMs: 400, silent: true });
      }
    }
  }
}

