const test = require('node:test');
const assert = require('node:assert/strict');

function createStorageMock(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    get length() { return store.size; },
    key(i) { return Array.from(store.keys())[i] || null; },
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
    clear() { store.clear(); }
  };
}

test('AnimeView: _safeStorageGet reads cached values for _hydrateMissingTotalEpisodes', async () => {
  const { AnimeView } = await import('../src/ui/views/anime.js');
  const origLocalStorage = globalThis.localStorage;
  globalThis.localStorage = createStorageMock({
    'kiroku_anilist_ep_count_v1': JSON.stringify({ 'frieren': 28 })
  });

  try {
    const view = new AnimeView({}, {
      apiClient: { request: async () => [], getBackendInfo: async () => ({ port: 21828 }) }
    });
    assert.equal(typeof view._safeStorageGet, 'function', '_safeStorageGet must be defined');
    assert.equal(view._safeStorageGet('kiroku_anilist_ep_count_v1'), JSON.stringify({ 'frieren': 28 }));

    view.seriesList = [{ series: 'Frieren', media_type: 'anime', episodes: [{ hash: 'h1', mined: 1 }] }];
    await view._hydrateMissingTotalEpisodes();
    assert.equal(view.seriesList[0].total_episodes, 28);
  } finally {
    globalThis.localStorage = origLocalStorage;
  }
});

test('AnimeView: escapes poster placeholder initials and avoids inline JS quote injection in onerror', async () => {
  const { AnimeView } = await import('../src/ui/views/anime.js');
  const view = new AnimeView({}, {
    apiClient: { request: async () => [], getBackendInfo: async () => ({ port: 21828 }) }
  });
  view.seriesList = [
    {
      series: "<img src=x>",
      media_type: 'anime',
      poster_url: "https://s4.anilist.co/file/a'b.jpg",
      episodes: [{ hash: 'h1', mined: 1 }]
    }
  ];
  view.loadState = 'success';

  const html = view._renderGridContent();
  assert.ok(!html.includes('<span><I</span>'), 'Placeholder initials must be HTML-escaped');
  assert.ok(html.includes('<span>&lt;I</span>'), 'Placeholder initials should be escaped');
  assert.ok(html.includes('data-proxy-url='), 'Proxy URL should be stored in data-proxy-url attribute');
  assert.ok(!html.includes("triedProxy && 'http"), 'onerror must not interpolate raw proxyUrl into single-quoted JS');
});

test('AnimeView: _findEpisodeRow safely locates rows when hash has CSS special chars', async () => {
  const { AnimeView } = await import('../src/ui/views/anime.js');
  const view = new AnimeView({}, {
    apiClient: { request: async () => [], getBackendInfo: async () => ({ port: 21828 }) }
  });

  const weirdHash = 'ep:with/special[chars]"1';
  const fakeRow = {
    getAttribute(attr) { return attr === 'data-hash' ? weirdHash : null; }
  };
  view.container = {
    querySelectorAll(sel) {
      assert.equal(sel, '.anime-episode-row');
      return [fakeRow];
    },
    querySelector() {
      throw new Error('querySelector must not be called with unescaped hash');
    }
  };

  assert.equal(typeof view._findEpisodeRow, 'function', '_findEpisodeRow helper must exist');
  assert.equal(view._findEpisodeRow(weirdHash), fakeRow);
});

test('AnimeView: _findMergedSeries returns deduplicated series with all merged episodes', async () => {
  const { AnimeView } = await import('../src/ui/views/anime.js');
  const view = new AnimeView({}, {
    apiClient: { request: async () => [], getBackendInfo: async () => ({ port: 21828 }) }
  });

  view.seriesList = [
    {
      series: '葬送のフリーレン',
      title_native: '葬送のフリーレン',
      media_type: 'anime',
      episodes: [{ hash: 'h1', episode_number: 1, mined: 2 }]
    },
    {
      series: 'Frieren',
      title_english: 'Frieren',
      title_native: '葬送のフリーレン',
      media_type: 'anime',
      episodes: [{ hash: 'h2', episode_number: 2, mined: 1 }]
    }
  ];

  assert.equal(typeof view._findMergedSeries, 'function', '_findMergedSeries helper must exist');
  const found = view._findMergedSeries('Frieren');
  assert.ok(found, 'Should find merged series');
  assert.equal(found.episodes.length, 2, 'Merged series must contain episodes from both EN and JP entries');
});
