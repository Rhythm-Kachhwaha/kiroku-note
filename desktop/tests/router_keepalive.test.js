import assert from 'node:assert/strict';
import test from 'node:test';

class FakeHost {
  constructor() {
    this.hidden = false;
    this.children = [];
    this.style = {};
    this.classList = {
      add() {},
      remove() {},
      contains() { return false; },
      toggle() {}
    };
  }

  appendChild(child) {
    this.children.push(child);
  }

  remove() {
    this.removed = true;
  }

  setAttribute() {}
  getAttribute() { return null; }
  addEventListener() {}
  removeEventListener() {}
  querySelector() { return new FakeHost(); }
  querySelectorAll() { return []; }
}

class KeepAliveView {
  static mounts = 0;
  static shows = 0;
  static hides = 0;

  constructor() {
    this.keepAlive = true;
  }

  mount() {
    KeepAliveView.mounts += 1;
  }

  onShow() {
    KeepAliveView.shows += 1;
  }

  onHide() {
    KeepAliveView.hides += 1;
  }

  unmount() {
    throw new Error('keep-alive view should not unmount during navigation');
  }
}

class RemountView {
  static mounts = 0;
  static unmounts = 0;

  mount() {
    RemountView.mounts += 1;
  }

  unmount() {
    RemountView.unmounts += 1;
  }
}

test('router keeps opted-in views alive and remounts other views', async () => {
  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  const previousRaf = globalThis.requestAnimationFrame;
  const viewContainer = new FakeHost();

  globalThis.requestAnimationFrame = () => 0;

  globalThis.document = {
    createElement: () => new FakeHost(),
    getElementById: (id) => (id === 'view-container' ? viewContainer : null),
    querySelector: () => new FakeHost(),
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
  };
  globalThis.window = {
    location: { hash: '' },
    scrollTo() {},
    addEventListener() {},
    removeEventListener() {}
  };

  try {
    const { AppRouter } = await import('../src/ui/router.js');
    const router = new AppRouter({ viewContainer });
    router.routes = {
      home: KeepAliveView,
      vocab: KeepAliveView,
      grammar: RemountView
    };
    router.activeTab = null;
    router.currentView = null;
    router.cachedViews.clear();

    await router.navigateToTab('home', false);
    await router.navigateToTab('vocab', false);
    await router.navigateToTab('home', false);
    await router.navigateToTab('grammar', false);
    await router.navigateToTab('home', false);

    assert.equal(KeepAliveView.mounts, 2);
    assert.equal(KeepAliveView.shows, 4);
    assert.equal(KeepAliveView.hides, 3);
    assert.equal(RemountView.mounts, 1);
    assert.equal(RemountView.unmounts, 1);
  } finally {
    globalThis.document = previousDocument;
    globalThis.window = previousWindow;
    globalThis.requestAnimationFrame = previousRaf;
  }
});

test('AnimeView sets keepAlive and implements onShow and onHide lifecycle', async () => {
  const { AnimeView } = await import('../src/ui/views/anime.js');
  const view = new AnimeView({});
  assert.equal(view.keepAlive, true);
  assert.equal(typeof view.onShow, 'function');
  assert.equal(typeof view.onHide, 'function');
});

test('SettingsView and VocabHistoryView set keepAlive and implement onShow/onHide', async () => {
  const { SettingsView } = await import('../src/ui/views/settings.js');
  const { VocabHistoryView } = await import('../src/ui/views/vocab_history.js');
  const settings = new SettingsView({});
  assert.equal(settings.keepAlive, true);
  assert.equal(typeof settings.onShow, 'function');
  assert.equal(typeof settings.onHide, 'function');

  const history = new VocabHistoryView({});
  assert.equal(history.keepAlive, true);
  assert.equal(typeof history.onShow, 'function');
  assert.equal(typeof history.onHide, 'function');
});
