import test from 'node:test';
import assert from 'node:assert/strict';
import { SyncCoordinator } from '../src/ui/services/sync_coordinator.js';
import { ApiClient } from '../src/ui/services/api_client.js';
import { TopChrome } from '../src/ui/shell/top_chrome.js';

function createMockWindow() {
  const listeners = new Map();
  const dispatched = [];
  return {
    listeners,
    dispatched,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(evt) {
      dispatched.push(evt);
      const set = listeners.get(evt.type);
      if (set) {
        for (const fn of [...set]) fn(evt);
      }
      return true;
    },
    location: { protocol: 'http:', hostname: '127.0.0.1', origin: 'http://127.0.0.1:21828' },
  };
}

class MockCustomEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.detail = init.detail ?? {};
  }
}

test('SyncCoordinator emits true sync statuses and never leaves isSyncing stuck on error/unauthenticated', async () => {
  const prevWin = globalThis.window;
  const prevEvt = globalThis.CustomEvent;
  const prevNav = globalThis.navigator;
  const mockWin = createMockWindow();
  globalThis.window = mockWin;
  globalThis.CustomEvent = MockCustomEvent;
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });

  try {
    const coord = new SyncCoordinator({
      apiClient: { request: async () => ({}) },
      overlay: { show() {}, updateProgress() {}, hide() {} },
      retryDelaysMs: [1, 1],
    });
    coord.getAuthToken = async () => null;
    const unauthRes = await coord.runSync({ showOverlay: false });
    assert.equal(unauthRes.reason, 'unauthenticated');
    assert.equal(coord.isSyncing, false);
    assert.equal(coord.status, 'unauthenticated');

    coord.getAuthToken = async () => 'tok-123';
    coord.api = {
      request: async (path) => {
        if (path === '/api/cloud/sync/status') return { pending_push: 1, total_local: 5 };
        if (path === '/api/cloud/sync/push-batch') return { pushed: 1, remaining: 0 };
        if (path === '/api/cloud/sync/pull-batch') return { pulled: 0, imported_new: 0, has_more: false };
        if (path === '/api/cloud/sync/progress') return { known_words_pulled: 2, known_words_pushed: 1 };
        return {};
      },
    };
    const okRes = await coord.runSync({ showOverlay: false });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.pushed, 1);
    assert.equal(coord.isSyncing, false);
    assert.equal(coord.status, 'synced');

    const statuses = mockWin.dispatched
      .filter((e) => e.type === 'kiroku:sync-status')
      .map((e) => e.detail.status);
    assert.ok(statuses.includes('syncing'));
    assert.ok(statuses.includes('synced'));
    assert.ok(mockWin.dispatched.some((e) => e.type === 'kiroku:cards-synced'));
    coord.destroy();
  } finally {
    globalThis.window = prevWin;
    globalThis.CustomEvent = prevEvt;
    if (prevNav !== undefined) Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true });
  }
});

test('SyncCoordinator retries transient 503 errors and coalesces concurrent activity', async () => {
  const prevWin = globalThis.window;
  const prevEvt = globalThis.CustomEvent;
  const prevNav = globalThis.navigator;
  const mockWin = createMockWindow();
  globalThis.window = mockWin;
  globalThis.CustomEvent = MockCustomEvent;
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });

  try {
    let pushCalls = 0;
    let releaseFirstSync;
    const firstSyncGate = new Promise((r) => { releaseFirstSync = r; });

    const coord = new SyncCoordinator({
      apiClient: {
        request: async (path) => {
          if (path === '/api/cloud/sync/status') return { pending_push: 1 };
          if (path === '/api/cloud/sync/push-batch') {
            pushCalls++;
            if (pushCalls === 1) {
              const err = new Error('Service Unavailable');
              err.status = 503;
              throw err;
            }
            if (pushCalls === 2) {
              await firstSyncGate;
            }
            return { pushed: 1, remaining: 0 };
          }
          if (path === '/api/cloud/sync/pull-batch') return { pulled: 0, has_more: false };
          if (path === '/api/cloud/sync/progress') return {};
          return {};
        },
      },
      overlay: { show() {}, updateProgress() {}, hide() {} },
      retryDelaysMs: [1, 1],
    });
    coord.getAuthToken = async () => 'tok-123';

    const p1 = coord.runSync({ showOverlay: false });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(coord.isSyncing, true);

    const p2 = coord.runSync({ showOverlay: false, coalesce: true });
    const r2 = await p2;
    assert.equal(r2.reason, 'already_syncing');
    assert.equal(r2.queued, true);
    assert.equal(coord.hasPendingSync, true);

    releaseFirstSync();
    const r1 = await p1;
    assert.equal(r1.ok, true);
    assert.equal(pushCalls, 2); // 1 transient 503 + 1 retry succeeded
    assert.equal(coord.isSyncing, false);
    coord.destroy();
  } finally {
    globalThis.window = prevWin;
    globalThis.CustomEvent = prevEvt;
    if (prevNav !== undefined) Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true });
  }
});

test('SyncCoordinator detects offline state and flushes pending sync on online event', async () => {
  const prevWin = globalThis.window;
  const prevEvt = globalThis.CustomEvent;
  const prevNav = globalThis.navigator;
  const mockWin = createMockWindow();
  globalThis.window = mockWin;
  globalThis.CustomEvent = MockCustomEvent;
  let isOnline = false;
  Object.defineProperty(globalThis, 'navigator', {
    get: () => ({ onLine: isOnline }),
    configurable: true,
  });

  try {
    let syncCount = 0;
    const coord = new SyncCoordinator({
      apiClient: {
        request: async (path) => {
          if (path === '/api/cloud/sync/status') {
            syncCount++;
            return { pending_push: 0 };
          }
          if (path === '/api/cloud/sync/pull-batch') return { pulled: 0, has_more: false };
          return {};
        },
      },
      overlay: { show() {}, updateProgress() {}, hide() {} },
      retryDelaysMs: [1, 1],
    });
    coord.getAuthToken = async () => 'tok-123';

    const offRes = await coord.runSync({ showOverlay: false });
    assert.equal(offRes.reason, 'offline');
    assert.equal(coord.status, 'offline');
    assert.equal(coord.hasPendingSync, true);

    isOnline = true;
    mockWin.dispatchEvent(new MockCustomEvent('online'));
    await new Promise((r) => setTimeout(r, 450));
    assert.equal(syncCount, 1);
    assert.equal(coord.status, 'synced');
    assert.equal(coord.hasPendingSync, false);
    coord.destroy();
  } finally {
    globalThis.window = prevWin;
    globalThis.CustomEvent = prevEvt;
    if (prevNav !== undefined) Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true });
  }
});

test('ApiClient._notifyMutation emits kiroku:data-changed for user mutations and skips OCR/sync loops', () => {
  const prevWin = globalThis.window;
  const prevEvt = globalThis.CustomEvent;
  const mockWin = createMockWindow();
  globalThis.window = mockWin;
  globalThis.CustomEvent = MockCustomEvent;

  try {
    const api = new ApiClient();
    api._notifyMutation('POST', '/api/cards/save');
    api._notifyMutation('POST', '/api/known-words/mark');
    api._notifyMutation('PATCH', '/api/grammar/points/te-iru');
    api._notifyMutation('POST', '/api/ocr/detect');
    api._notifyMutation('POST', '/api/manga/ticket');
    api._notifyMutation('POST', '/api/cloud/sync/push-batch');
    api._notifyMutation('POST', '/api/user/progress/sync');
    api._notifyMutation('POST', '/api/cards/save', { skipMutationNotify: true });

    const endpoints = mockWin.dispatched.map((e) => e.detail.endpoint);
    assert.deepEqual(endpoints, [
      '/api/cards/save',
      '/api/known-words/mark',
      '/api/grammar/points/te-iru',
    ]);
  } finally {
    globalThis.window = prevWin;
    globalThis.CustomEvent = prevEvt;
  }
});

test('TopChrome.applySyncStatus reflects syncing, synced, offline, and error states accurately', () => {
  const prevDoc = globalThis.document;
  const classes = new Set();
  const attrs = new Map();
  const mockBtn = {
    title: '',
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (c, force) => (force ? classes.add(c) : classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    setAttribute: (k, v) => attrs.set(k, v),
  };
  globalThis.document = {
    getElementById: (id) => (id === 'btn-chrome-sync' ? mockBtn : null),
  };

  try {
    const chrome = new TopChrome({ container: {} });
    chrome.applySyncStatus({ status: 'syncing', hasPending: true });
    assert.ok(classes.has('is-syncing'));
    assert.ok(classes.has('has-pending'));
    assert.ok(!classes.has('is-synced'));

    chrome.applySyncStatus({ status: 'offline', hasPending: true });
    assert.ok(classes.has('is-offline'));
    assert.ok(!classes.has('is-syncing'));
    assert.match(mockBtn.title, /Offline/);

    chrome.applySyncStatus({ status: 'error', lastError: '502 Bad Gateway', hasPending: true });
    assert.ok(classes.has('is-error'));
    assert.ok(!classes.has('is-offline'));
    assert.match(mockBtn.title, /502 Bad Gateway/);

    chrome.applySyncStatus({ status: 'synced', hasPending: false });
    assert.ok(classes.has('is-synced'));
    assert.ok(!classes.has('is-error'));
    assert.ok(!classes.has('has-pending'));
    chrome.destroy();
  } finally {
    globalThis.document = prevDoc;
  }
});
