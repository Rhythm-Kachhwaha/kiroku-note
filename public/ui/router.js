/**
 * Kiroku Note Desktop — Client-Side Tab View Router
 * Orchestrates tab navigation, directional view transitions, and view controller lifecycles.
 */

import { HomeView } from './views/home.js';

export class AppRouter {
  constructor(options = {}) {
    this.viewContainer = options.viewContainer || document.getElementById('view-container');
    this.bottomDock = options.bottomDock || null;
    this.currentTab = null;
    this.currentViewInstance = null;
    this.currentViewHost = null;
    this.viewInstances = new Map();
    this.viewHosts = new Map();
    this.activeListenerCount = 0;
    this.debugCounters = { activeListeners: 0 };
    this.navigationQueue = Promise.resolve();
    this.navigationToken = 0;
    this.expectedHash = null;
    this.errorState = null;
    this.pendingTab = null;
    this.isInitialNavigation = true;

    this.tabOrder = ['home', 'vocab', 'grammar', 'kanji', 'notes', 'anime', 'study', 'manga'];

    this.routes = {
      'home': () => HomeView,
      'vocab': () => import('./views/vocab_main.js').then(m => m.VocabMainView),
      'vocab-history': () => import('./views/vocab_history.js').then(m => m.VocabHistoryView),
      'grammar': () => import('./views/grammar.js').then(m => m.GrammarView),
      'kanji': () => import('./views/kanji.js').then(m => m.KanjiView),
      'notes': () => import('./views/notes.js').then(m => m.NotesView),
      'anime': () => import('./views/anime.js').then(m => m.AnimeView),
      'manga': () => import('./views/manga.js').then(m => m.MangaView),
      'manga-shared': () => import('./views/manga.js').then(m => m.MangaView),
      'study': () => import('./views/study.js').then(m => m.StudyView),
      'settings': () => import('./views/settings.js').then(m => m.SettingsView),
      'stats': () => import('./views/stats.js').then(m => m.StatsView),
      'review': () => import('./views/review_player.js').then(m => m.ReviewPlayer)
    };
    this._resolvedClasses = new Map([['home', HomeView]]);
    this._inFlightMounts = new Map();
    this._userNavigated = false;

    this.handlePopState = this.handlePopState.bind(this);
    this.handleHashChange = this.handleHashChange.bind(this);
  }

  init() {
    window.addEventListener('popstate', this.handlePopState);
    window.addEventListener('hashchange', this.handleHashChange);

    // Initial navigation based on URL hash or default to 'home'
    const initialHash = window.location.hash.replace('#', '') || 'home';
    this.navigationQueue = this.navigateToTab(initialHash, false).then(() => {
      this.prewarmViews();
    });
  }

  prewarmViews() {
    if (typeof window === 'undefined') return;
    const waitForIdle = () => new Promise((resolve) => {
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(() => resolve(), { timeout: 2000 });
      } else {
        setTimeout(resolve, 120);
      }
    });

    waitForIdle().then(async () => {
      // Let Home settle first so initial boot stays fast, then stagger-warm main tabs for instant switching
      await new Promise((r) => setTimeout(r, 1500));
      const warmTargets = ['vocab', 'grammar', 'kanji', 'anime', 'notes', 'study', 'manga'];
      for (const tabId of warmTargets) {
        if (this._userNavigated) break;
        if (this.viewInstances.has(tabId) || this._inFlightMounts.has(tabId) || !this.routes[tabId] || this.currentTab === tabId) {
          continue;
        }
        try {
          await waitForIdle();
          if (this._userNavigated) break;
          await this._mountKeepAliveView(tabId);
        } catch (err) {
          console.debug(`[Router] Prewarm view "${tabId}" skipped:`, err);
        }
      }
    });
  }

  async _mountKeepAliveView(tabId) {
    if (this.viewInstances.has(tabId)) {
      return { view: this.viewInstances.get(tabId), host: this.viewHosts.get(tabId), created: false };
    }
    if (this._inFlightMounts.has(tabId)) {
      return this._inFlightMounts.get(tabId);
    }

    const mountPromise = (async () => {
      const ViewClass = await this._resolveViewClass(tabId);
      const view = new ViewClass(this);
      if (!view.keepAlive) {
        return { view, host: null, created: false, keepAlive: false };
      }
      const host = document.createElement('div');
      host.className = 'router-view-host';
      host.hidden = true;
      this.viewContainer.appendChild(host);
      try {
        await view.mount(host);
        this.viewInstances.set(tabId, view);
        this.viewHosts.set(tabId, host);
        return { view, host, created: true, keepAlive: true };
      } catch (err) {
        this.cleanupFailedMount(view, host, true);
        throw err;
      }
    })();

    this._inFlightMounts.set(tabId, mountPromise);
    try {
      return await mountPromise;
    } finally {
      if (this._inFlightMounts.get(tabId) === mountPromise) {
        this._inFlightMounts.delete(tabId);
      }
    }
  }

  async _resolveViewClass(tabId) {
    if (this._resolvedClasses.has(tabId)) {
      return this._resolvedClasses.get(tabId);
    }
    const loader = this.routes[tabId];
    const ViewClass = typeof loader === 'function' && !loader.prototype
      ? await loader()
      : loader;
    this._resolvedClasses.set(tabId, ViewClass);
    return ViewClass;
  }

  handlePopState() {
    const hash = window.location.hash.replace('#', '') || 'home';
    if (hash.includes('-section-') || (!this.routes[hash] && hash.startsWith('settings-'))) {
      return;
    }
    if (this.currentTab === hash || this.pendingTab === hash || this.expectedHash === hash) {
      return;
    }
    this.navigateToTab(hash, false);
  }

  handleHashChange() {
    const hash = window.location.hash.replace('#', '') || 'home';
    if (hash.includes('-section-') || (!this.routes[hash] && hash.startsWith('settings-'))) {
      return;
    }
    if (this.expectedHash === hash || this.currentTab === hash || this.pendingTab === hash) {
      this.expectedHash = null;
      return;
    }
    this.navigateToTab(hash, false);
  }

  navigateToTab(tabId, updateHistory = true) {
    if (!this.isInitialNavigation) {
      this._userNavigated = true;
    }
    if (this.currentTab === tabId && this.currentViewInstance) {
      return Promise.resolve();
    }
    if (this.pendingTab === tabId) {
      return this.navigationQueue;
    }
    this.pendingTab = tabId;
    const requestToken = ++this.navigationToken;
    this.navigationQueue = this.navigationQueue
      .catch((error) => {
        console.error('[Router] Navigation failed:', error);
      })
      .then(async () => {
        try {
          await this.performNavigation(tabId, updateHistory, requestToken);
        } finally {
          if (this.pendingTab === tabId) {
            this.pendingTab = null;
          }
        }
      });
    return this.navigationQueue;
  }

  async performNavigation(tabId, updateHistory, requestToken) {
    if (!this.routes[tabId]) {
      console.warn(`[Router] Route not found: ${tabId}, falling back to home`);
      tabId = 'home';
    }

    if (requestToken !== this.navigationToken) return;
    if (this.currentTab === tabId && this.currentViewInstance) {
      return;
    }

    this.clearErrorState();
    // Update Bottom Dock active state if navigating to a dock tab (maps 'vocab-history' to 'vocab' tab)
    if (this.bottomDock) {
      const parentTab = tabId === 'vocab-history' ? 'vocab' : tabId;
      const isDockTab = Array.isArray(this.bottomDock.tabs)
        ? this.bottomDock.tabs.some((t) => t.id === parentTab)
        : this.tabOrder.includes(parentTab);
      if (isDockTab && this.bottomDock.activeTab !== parentTab) {
        this.bottomDock.setActiveTab(parentTab, false);
      }
    }

    // Pre-mount view outside transition callback so startViewTransition isn't blocked by async mounting
    const previousView = this.currentViewInstance;
    if (this._inFlightMounts.has(tabId)) {
      try {
        await this._inFlightMounts.get(tabId);
      } catch (error) {
        this.showErrorState(previousView, error, tabId);
        return;
      }
    }
    const ViewClass = await this._resolveViewClass(tabId);
    let view = this.viewInstances.get(tabId);
    let host = this.viewHosts.get(tabId);
    let createdView = false;
    let createdHost = false;

    if (!view || !view.keepAlive) {
      view = new ViewClass(this);
      host = document.createElement('div');
      host.className = 'router-view-host';
      host.hidden = true;
      this.viewContainer.appendChild(host);
      createdView = true;
      createdHost = true;
      try {
        await view.mount(host);
      } catch (error) {
        this.cleanupFailedMount(view, host, createdHost);
        this.showErrorState(previousView, error, tabId);
        return;
      }
    }

    if (requestToken !== this.navigationToken) {
      this.cleanupFailedMount(createdView ? view : null, createdHost ? host : null);
      return;
    }

    // Keep view switching out of Chromium's full-page snapshot pipeline.
    // Snapshot capture and animated view-content layers competed with the dock
    // indicator for the renderer's main/compositor work on every tab change.
    const updateDOM = () => {
      if (previousView && previousView !== view) {
        if (previousView.keepAlive) {
          previousView.onHide?.();
          const previousHost = this.viewHosts.get(this.currentTab);
          if (previousHost) previousHost.hidden = true;
        } else {
          previousView.unmount?.();
          this.currentViewHost?.remove();
        }
      } else {
        host.hidden = false;
      }

      this.currentTab = tabId;
      this.currentViewInstance = view;
      this.currentViewHost = host;
      for (const h of this.viewHosts.values()) {
        if (h && h !== host) h.hidden = true;
      }
      host.hidden = false;
      if (view.keepAlive) {
        this.viewInstances.set(tabId, view);
        this.viewHosts.set(tabId, host);
      }
      if (view.keepAlive) view.onShow?.();
      this.updateListenerDebugCounter();

      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('kiroku:section-changed', {
          detail: { section: tabId, tab: tabId }
        }));
      }

      if (this.viewContainer) {
        this.viewContainer.scrollTop = 0;
      }
      if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
        window.scrollTo(0, 0);
      }
    };

    let domUpdated = false;
    const safeUpdateDOM = () => {
      if (domUpdated) return;
      domUpdated = true;
      return updateDOM();
    };

    if (this.isInitialNavigation) {
      this.isInitialNavigation = false;
      await safeUpdateDOM();
      if (updateHistory) {
        const currentHash = window.location.hash.replace('#', '');
        if (currentHash !== tabId) {
          this.expectedHash = tabId;
          window.location.hash = tabId;
        }
      }
      return;
    }

    // Commit the already-mounted view in one synchronous DOM update. Avoiding
    // a document-wide View Transition lets the dock's pill animation stay
    // compositor-driven instead of waiting on snapshot capture and blending.
    await safeUpdateDOM();
    if (updateHistory) {
      const currentHash = window.location.hash.replace('#', '');
      if (currentHash !== tabId) {
        this.expectedHash = tabId;
        window.location.hash = tabId;
      }
    }
  }

  cleanupFailedMount(view, host, removeHost = Boolean(host)) {
    if (view) {
      try {
        view.unmount?.();
      } catch (cleanupError) {
        console.error('[Router] Failed to clean up view after mount error:', cleanupError);
      }
    }
    if (removeHost) host?.remove();
  }

  showErrorState(previousView, error, tabId) {
    console.error(`[Router] Failed to mount view "${tabId}":`, error);
    const host = previousView && this.currentViewHost
      ? this.currentViewHost
      : this.viewContainer;
    const errorElement = document.createElement('div');
    errorElement.className = 'grammar-error-banner router-error-state';
    errorElement.setAttribute?.('role', 'alert');
    const message = document.createElement('span');
    message.textContent = 'This view could not be loaded.';
    const retry = document.createElement('button');
    retry.className = 'tactile-btn tactile-btn-sm';
    retry.textContent = 'Retry';
    retry.addEventListener('click', () => this.navigateToTab(tabId));
    errorElement.appendChild(message);
    errorElement.appendChild(retry);
    host.appendChild(errorElement);
    this.errorState = { element: errorElement };
  }

  clearErrorState() {
    this.errorState?.element?.remove();
    this.errorState = null;
  }

  updateListenerDebugCounter() {
    let count = 0;
    for (const [tabId, view] of this.viewInstances) {
      if (!this.viewHosts.get(tabId)?.hidden) {
        count += Number(view.activeListenerCount || 0);
      }
    }
    this.activeListenerCount = count;
    this.debugCounters.activeListeners = count;
  }

  destroy() {
    window.removeEventListener('popstate', this.handlePopState);
    window.removeEventListener('hashchange', this.handleHashChange);
    this.navigationToken += 1;
    this.clearErrorState();
    for (const [tabId, view] of this.viewInstances) {
      view.unmount?.();
      this.viewHosts.get(tabId)?.remove();
    }
    if (this.currentViewInstance && !this.currentViewInstance.keepAlive) {
      this.currentViewInstance.unmount?.();
    }
    this.viewInstances.clear();
    this.viewHosts.clear();
    this.currentViewHost = null;
    this.activeListenerCount = 0;
    this.debugCounters.activeListeners = 0;
  }
}
