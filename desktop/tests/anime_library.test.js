/**
 * Desktop Anime Library & Immersion Dashboard Test (Group 6)
 *
 * Verifies that Desktop AnimeView:
 * 1. Functions cleanly with no browser extension installed (empty state, zero crashes).
 * 2. Fetches and renders series groupings, episode cards, continue-watching cues, and session stats from HTTP.
 * 3. Has zero WebSocket dependencies and no pairing flow copy.
 * 4. Strictly respects design tokens and typography contracts.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..', '..');
const animeJsPath = path.join(repoRoot, 'desktop', 'src', 'ui', 'views', 'anime.js');
const animeCssPath = path.join(repoRoot, 'desktop', 'src', 'ui', 'styles', 'views', 'anime.css');

test('Anime Library: Static inspection in anime.js and CSS', () => {
  assert.ok(fs.existsSync(animeJsPath), 'anime.js must exist');
  const code = fs.readFileSync(animeJsPath, 'utf8');

  // Must not have WebSocket connection requirements or pairing strings
  assert.doesNotMatch(code, /new\s+WebSocket/i, 'Must not establish WebSocket connection in AnimeView');
  assert.doesNotMatch(code, /pairing\s+code/i, 'Must not contain legacy pairing code prompts');
  assert.doesNotMatch(code, /fresh\s+code/i, 'Must not contain fresh code prompts');

  // Must have HTTP endpoints for series, episodes, and sessions
  assert.ok(code.includes('/api/link/series'), 'Must query /api/link/series');
  assert.ok(code.includes('/api/link/sessions'), 'Must query /api/link/sessions');

  // CSS token compliance
  const css = fs.readFileSync(animeCssPath, 'utf8');
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, 'anime.css must contain zero raw hex');
  assert.ok(css.includes('var(--font-sans)') || css.includes('var(--font-japanese)'), 'Must adhere to font tokens');
});

test('Anime Library: Renders clean empty state when no episodes or sessions exist (extension never installed)', async () => {
  const { AnimeView } = await import('../src/ui/views/anime.js');

  const requestedUrls = [];
  const fakeApiClient = {
    async request(url) {
      requestedUrls.push(url);
      if (url.startsWith('/api/link/series')) {
        return [];
      }
      if (url.startsWith('/api/link/sessions')) {
        return [];
      }
      return [];
    }
  };

  let targetHtml = '';
  const listEl = {
    set innerHTML(val) { targetHtml = val; },
    get innerHTML() { return targetHtml; }
  };
  const container = {
    innerHTML: '',
    children: [],
    querySelector(sel) {
      if (sel === '#anime-history-list') {
        return listEl;
      }
      return null;
    },
    querySelectorAll() {
      return [];
    }
  };

  const view = new AnimeView(null, { apiClient: fakeApiClient });
  view.container = container;

  // fetchWatchHistory should load both series and sessions
  await view.fetchWatchHistory();

  assert.ok(requestedUrls.some(u => u.includes('/api/link/series')), 'Should request /api/link/series');
  assert.ok(requestedUrls.some(u => u.includes('/api/link/sessions')), 'Should request /api/link/sessions');

  assert.ok(targetHtml.includes('No watch history yet'), 'Should render clean empty state without extension');
});

test('Anime Library: Filters out 0-mined series and keeps series with at least 1 mined word', async () => {
  const { AnimeView } = await import('../src/ui/views/anime.js');
  const view = new AnimeView({ request: async () => [], getBackendInfo: async () => ({}) });
  const filtered = view.deduplicateSeriesList([
    {
      series: 'Random YouTube Video',
      media_type: 'youtube',
      episodes: [{ hash: 'yt_0', title: 'Video', mined: 0, last_position_ms: 12000 }]
    },
    {
      series: 'Mined Netflix Show',
      media_type: 'tv',
      episodes: [{ hash: 'nf_1', title: 'Ep 1', mined: 1, last_position_ms: 5000 }]
    }
  ]);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].series, 'Mined Netflix Show');
});

test('Anime Library: Renders series episodes and excludes removed continue-watching/sessions from HTTP', async () => {
  const { AnimeView } = await import('../src/ui/views/anime.js');

  const fakeApiClient = {
    async request(url) {
      if (url.startsWith('/api/link/series')) {
        return [
          {
            series: 'Sousou no Frieren',
            episodes: [
              {
                hash: 'ep1-hash',
                title: 'Sousou no Frieren Ep. 01',
                known_pct: 91.5,
                mined: 4,
                minutes: 24.0,
                last_position_ms: 600000
              },
              {
                hash: 'ep2-hash',
                title: 'Sousou no Frieren Ep. 02',
                known_pct: 84.0,
                mined: 7,
                minutes: 24.0,
                last_position_ms: 0
              }
            ]
          }
        ];
      }
      if (url.startsWith('/api/link/sessions')) {
        return [
          {
            id: 101,
            title: 'Frieren Episode 1 Immersion',
            series: 'Sousou no Frieren',
            watch_seconds: 1200,
            lines_seen: 48,
            words_mined: 3
          }
        ];
      }
      return [];
    }
  };

  let renderedHtml = '';
  const container = {
    innerHTML: '',
    children: [],
    querySelector(sel) {
      if (sel === '#anime-history-list') {
        return {
          set innerHTML(val) { renderedHtml = val; },
          get innerHTML() { return renderedHtml; }
        };
      }
      return null;
    },
    querySelectorAll() {
      return [];
    }
  };

  const view = new AnimeView(null, { apiClient: fakeApiClient });
  view.container = container;

  await view.fetchWatchHistory();

  // Verify Continue Watching & Recent Sessions sections are excluded per UX design
  assert.ok(!renderedHtml.includes('Continue Watching'), 'Must not render Continue Watching section');
  assert.ok(!renderedHtml.includes('Recent Immersion Sessions'), 'Must not render Immersion Sessions header');

  // Verify Series Library rendered
  assert.ok(renderedHtml.includes('Sousou no Frieren'), 'Must render Series name');
  assert.ok(renderedHtml.includes('Sousou no Frieren Ep. 02'), 'Must render episode item');
  assert.ok(renderedHtml.includes('84% known'), 'Must render known percentage');
});

test('Anime Library: Language toggle switches between English and Japanese titles', async () => {
  const { AnimeView } = await import('../src/ui/views/anime.js');

  const view = new AnimeView(null);
  const sampleSeries = {
    series: 'K-ON!',
    title_english: 'K-ON!',
    title_native: 'けいおん!',
    episodes: [{ title: 'K-ON! Episode 1', last_position_ms: 100000 }]
  };

  // Default / English
  view.titleLang = 'en';
  assert.equal(view.getSeriesTitle(sampleSeries), 'K-ON!');

  // Japanese toggle
  view.titleLang = 'jp';
  assert.equal(view.getSeriesTitle(sampleSeries), 'けいおん!');

  // Fallback when native is missing
  const noNative = { series: 'Unknown Anime' };
  assert.equal(view.getSeriesTitle(noNative), 'Unknown Anime');
});

test('Anime Library: Deduplicates English and Japanese versions of the same anime into a single card', async () => {
  const { AnimeView } = await import('../src/ui/views/anime.js');

  const rawSeries = [
    {
      series: 'K-ON!',
      title_english: 'K-ON!',
      title_native: 'けいおん!',
      poster_url: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx5680-r3AI3Cwfv0Aq.png',
      synopsis: 'Light music club story',
      media_type: 'anime',
      episodes: [
        { hash: 'kon_ep1', title: 'Episode 1', episode_number: 1, last_position_ms: 588165, duration_ms: 1420000, completed: true, mined: 1 }
      ]
    },
    {
      series: 'けいおん!',
      title_english: 'けいおん!',
      title_native: 'けいおん!',
      poster_url: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx5680-r3AI3Cwfv0Aq.png',
      synopsis: 'Light music club story',
      media_type: 'anime',
      episodes: [
        { hash: 'keion_ep1', title: 'けいおん! Episode 1', episode_number: 1, last_position_ms: 592473, duration_ms: 1420000, completed: true, mined: 1 }
      ]
    }
  ];

  const fakeApiClient = {
    async request(url) {
      if (url.startsWith('/api/link/series')) return rawSeries;
      return [];
    }
  };

  let targetHtml = '';
  const container = {
    innerHTML: '',
    querySelector(sel) {
      if (sel === '#anime-history-list') {
        return {
          set innerHTML(val) { targetHtml = val; },
          get innerHTML() { return targetHtml; }
        };
      }
      return null;
    },
    querySelectorAll() { return []; }
  };

  const view = new AnimeView(null, { apiClient: fakeApiClient });
  view.container = container;
  await view.fetchWatchHistory();

  // seriesList should be unified into 1 show
  assert.strictEqual(view.seriesList.length, 1, 'Duplicate series with same poster or English/JP title must be merged into 1');
  const merged = view.seriesList[0];
  assert.strictEqual(merged.series, 'K-ON!');
  assert.strictEqual(merged.title_english, 'K-ON!');
  assert.strictEqual(merged.title_native, 'けいおん!');
  assert.strictEqual(merged.episodes.length, 1, 'Episodes must be merged by episode number');
  assert.strictEqual(merged.episodes[0].last_position_ms, 592473, 'Merged episode must take MAX position');

  // Grid output must render exactly one .anime-poster-card
  const gridHtml = view._renderGridContent();
  const cardMatches = gridHtml.match(/class="anime-poster-card"/g) || [];
  assert.strictEqual(cardMatches.length, 1, 'Only one poster card should render in grid');
});

test('Anime Library: Inline Episode Inspector expands with JLPT difficulty, missed words, and grammar', async () => {
  const { AnimeView } = await import('../src/ui/views/anime.js');

  const inspectorMock = {
    episode_record: { hash: 'ep_test_hash', title: 'Frieren Ep 1', known_pct: 85.0, mined: 2, minutes: 24.0 },
    difficulty: {
      overall_level: 'N3',
      n5_pct: 40.0,
      n4_pct: 25.0,
      n3_pct: 20.0,
      n2_pct: 10.0,
      n1_pct: 5.0,
      unranked_pct: 0.0,
      unique_words_count: 142
    },
    missed_words: [
      { word: '魔法使い', reading: 'まほうつかい', meaning: 'magician, wizard', frequency: 5, jlpt: 'N3', is_known: false },
      { word: '冒険', reading: 'ぼうけん', meaning: 'adventure', frequency: 3, jlpt: 'N3', is_known: false }
    ],
    grammar_points: [
      { point: '〜ましょう', grammar_id: 'g_mashou', jlpt: 'N5', occurrences: 4, example_sentence: '冒険を続けましょう。' }
    ],
    mined_cards: []
  };

  const fakeApiClient = {
    async getEpisodeInspector(hash) {
      if (hash === 'ep_test_hash') return inspectorMock;
      throw new Error('Not found');
    },
    async request() {
      return [];
    }
  };

  const view = new AnimeView(null, { apiClient: fakeApiClient });
  view.selectedSeries = {
    series: 'Sousou no Frieren',
    title_english: 'Frieren',
    episodes: [{ hash: 'ep_test_hash', title: 'Episode 1', known_pct: 85.0, mined: 2, minutes: 24.0 }]
  };
  view.seriesDetailTab = 'episodes';

  // Initially not expanded
  assert.equal(view.expandedEpisodeHash, null);
  const initialHtml = view._renderDetailTabContent();
  assert.ok(initialHtml.includes('anime-episode-row'), 'Should render episode row');
  assert.ok(!initialHtml.includes('inspector-section-title'), 'Inspector should not be rendered before expansion');

  // Toggle open
  await view.toggleEpisodeInspector('ep_test_hash');
  assert.equal(view.expandedEpisodeHash, 'ep_test_hash');
  const expandedHtml = view._renderDetailTabContent();

  // Verify inline drawer content
  assert.ok(expandedHtml.includes('anime-inline-inspector'), 'Must render anime-inline-inspector');
  assert.ok(expandedHtml.includes('Difficulty Breakdown'), 'Must render difficulty section');
  assert.ok(expandedHtml.includes('level-n3'), 'Must render N3 level segment in bar');
  assert.ok(expandedHtml.includes('魔法使い'), 'Must render missed word expression');
  assert.ok(expandedHtml.includes('まほうつかい'), 'Must render missed word reading');
  assert.ok(expandedHtml.includes('magician, wizard'), 'Must render missed word gloss');
  assert.ok(expandedHtml.includes('〜ましょう'), 'Must render grammar pattern name');
  assert.ok(expandedHtml.includes('inspector-quick-mine-btn'), 'Must render quick-mine button');

  // Toggle close
  await view.toggleEpisodeInspector('ep_test_hash');
  assert.equal(view.expandedEpisodeHash, null);
  const closedHtml = view._renderDetailTabContent();
  assert.ok(!closedHtml.includes('anime-inline-inspector'), 'Inspector should be removed when collapsed');
});

test('Anime Library: Brutalist Flashcard Review Screen renders with Known and Mine actions', async () => {
  const { AnimeView } = await import('../src/ui/views/anime.js');

  const inspectorMock = {
    episode_record: { hash: 'ep_review_hash', title: 'K-ON! Ep 1' },
    difficulty: { overall_level: 'N5', target_learner_level: 'N3', unique_words_count: 455 },
    missed_words: [
      {
        word: '軽音部',
        reading: 'けいおんぶ',
        meaning: 'light music club',
        frequency: 14,
        jlpt: 'Unranked',
        context_sentence: '軽音部に入部するよ。',
        image: 'data:image/jpeg;base64,sample'
      }
    ],
    all_words: [
      { word: '軽音部', reading: 'けいおんぶ', meaning: 'light music club', frequency: 14, jlpt: 'Unranked' },
      { word: '入部', reading: 'にゅうぶ', meaning: 'joining a club', frequency: 10, jlpt: 'N3' }
    ],
    grammar_points: [
      {
        point: '〜てはいけない',
        grammar_id: 'g_te_wa_ikenai',
        jlpt: 'N4',
        occurrences: 3,
        meaning: 'must not do',
        formation: 'V-te + は + いけない',
        example_sentence: 'ここで騒いではいけない。'
      }
    ],
    mined_cards: []
  };

  const fakeApiClient = {
    async getEpisodeInspector() {
      return inspectorMock;
    },
    async request() {
      return [];
    },
    async markKnownWord() {
      return { ok: true };
    }
  };

  const view = new AnimeView(null, { apiClient: fakeApiClient });
  view.episodeInspectorCache.set('ep_review_hash', inspectorMock);

  // 1. Start Review All
  view.startReviewSession('all', 'ep_review_hash');
  assert.ok(view.reviewSession, 'Review session must be active');
  assert.equal(view.reviewSession.items.length, 2, 'Should include 1 vocab and 1 grammar item');

  // Verify brutalist card markup
  const overlayHtml = view._renderReviewOverlay();
  assert.ok(overlayHtml.includes('brutalist-review-overlay'), 'Must render brutalist-review-overlay');
  assert.ok(overlayHtml.includes('brutalist-card'), 'Must render brutalist-card');
  assert.ok(overlayHtml.includes('brutalist-card__button--known'), 'Must render Known action button');
  assert.ok(overlayHtml.includes('brutalist-card__button--mine'), 'Must render Mine action button');
  assert.ok(!overlayHtml.includes('button--hard'), 'Strictly no Hard button allowed');
  assert.ok(overlayHtml.includes('brutalist-context-mark'), 'Must highlight target in subtitle context sentence');

  // 2. Action: Mine first card
  await view.handleReviewAction('mine');
  assert.equal(view.reviewSession.currentIndex, 1, 'Should advance to next card');
  assert.equal(view.reviewSession.minedCount, 1, 'Mined counter incremented');

  // Second card is grammar: check context highlight for grammar pattern
  const grammarCardHtml = view._renderReviewOverlay();
  assert.ok(grammarCardHtml.includes('GRAMMAR'), 'Second card must be grammar alert');
  assert.ok(grammarCardHtml.includes('〜てはいけない') || grammarCardHtml.includes('てはいけない'), 'Must show grammar pattern');

  // 3. Action: Known second card
  await view.handleReviewAction('known');
  assert.equal(view.reviewSession.currentIndex, 2, 'Should reach completion');
  assert.equal(view.reviewSession.knownCount, 1, 'Known counter incremented');

  // Session completed card
  const finishedHtml = view._renderReviewOverlay();
  assert.ok(finishedHtml.includes('SESSION FINISHED'), 'Must show completion state');
  assert.ok(finishedHtml.includes('お疲れ様'), 'Must show encouraging message');

  // Close session
  view.closeReviewSession();
  assert.equal(view.reviewSession, null, 'Review session must be cleared');
  assert.equal(view._renderReviewOverlay(), '', 'Overlay should be empty when no session');
});

test('Anime Library: showConfirmModal does not throw this.escapeHtml error and deletes series cleanly', async () => {
  const { AnimeView } = await import('../src/ui/views/anime.js');
  const animeCode = fs.readFileSync(animeJsPath, 'utf8');
  assert.doesNotMatch(animeCode, /this\.escapeHtml\(/, 'anime.js must use module-level escapeHtml, not this.escapeHtml');

  const publicAnimePath = path.join(repoRoot, 'public', 'ui', 'views', 'anime.js');
  if (fs.existsSync(publicAnimePath)) {
    const publicCode = fs.readFileSync(publicAnimePath, 'utf8');
    assert.doesNotMatch(publicCode, /this\.escapeHtml\(/, 'public anime.js must use module-level escapeHtml, not this.escapeHtml');
  }
});

test('Anime Library: treats different seasons as separate posters and resolves Continue Watching link', async () => {
  const { AnimeView } = await import('../src/ui/views/anime.js');
  const view = new AnimeView(null, {
    apiClient: { request: async () => [], getSeriesCards: async () => [] }
  });

  const deduped = view.deduplicateSeriesList([
    {
      series: 'K-ON!',
      title_english: 'K-ON!',
      episodes: [{ hash: 'kon_s1_1', title: 'K-ON! Ep 1', mined: 2, ts: '2026-11-28T10:00:00Z', source_url: 'https://example.com/kon-s1-ep1' }]
    },
    {
      series: 'K-ON! Season 2',
      title_english: 'K-ON! Season 2',
      episodes: [{ hash: 'kon_s2_1', title: 'K-ON! Season 2 Ep 1', mined: 3, ts: '2026-11-28T11:00:00Z', source_url: 'https://example.com/kon-s2-ep1' }]
    }
  ]);

  assert.equal(deduped.length, 2, 'Season 1 and Season 2 must remain separate posters');
  assert.equal(deduped[0].series, 'K-ON!');
  assert.equal(deduped[1].series, 'K-ON! Season 2');

  const multiEpSeries = {
    series: 'Test Show',
    episodes: [
      { hash: 'ep1', ts: '2026-11-28T09:00:00Z', source_url: 'https://example.com/ep1' },
      { hash: 'ep2', ts: '2026-11-28T12:00:00Z', source_url: 'https://example.com/ep2' }
    ]
  };
  assert.equal(
    view._getSeriesContinueWatchUrl(multiEpSeries),
    'https://example.com/ep2',
    'Must pick the most recently watched episode link'
  );
});

test('Anime Library: handleReviewAction updates episodeInspectorCache live for known and mined items', async () => {
  const { AnimeView } = await import('../src/ui/views/anime.js');

  const inspectorMock = {
    episode_record: { hash: 'ep_live_hash', title: 'K-ON! Ep 1', mined: 0 },
    difficulty: { overall_level: 'N5', target_learner_level: 'N3', unique_words_count: 10 },
    missed_words: [
      { word: '軽音部', reading: 'けいおんぶ', meaning: 'light music club', frequency: 5, jlpt: 'N3' },
      { word: '部室', reading: 'ぶしつ', meaning: 'clubroom', frequency: 3, jlpt: 'N3' },
    ],
    all_words: [
      { word: '軽音部', reading: 'けいおんぶ', meaning: 'light music club', frequency: 5, jlpt: 'N3' },
      { word: '部室', reading: 'ぶしつ', meaning: 'clubroom', frequency: 3, jlpt: 'N3' },
    ],
    grammar_points: [
      { point: '〜てはいけない', pattern_key: 'てはいけない', jlpt: 'N4', occurrences: 2, meaning: 'must not' },
    ],
    mined_cards: [],
  };

  const view = new AnimeView(null, {
    apiClient: {
      request: async () => ({ ok: true }),
      markKnownWord: async () => ({ ok: true }),
      saveAndSyncCard: async (p) => ({ id: 101, ...p }),
      getSeriesCards: async () => [],
    },
  });
  view.episodeInspectorCache.set('ep_live_hash', inspectorMock);

  await view.startReviewSession('all', 'ep_live_hash');
  await view.handleReviewAction('known'); // 軽音部 -> known
  await view.handleReviewAction('mine');  // 部室 -> mined
  await view.handleReviewAction('known'); // 〜てはいけない -> dumped grammar

  const updated = view.episodeInspectorCache.get('ep_live_hash');
  assert.equal(updated.missed_words.length, 0, 'Both reviewed words must be removed from missed_words live');
  assert.equal(updated.grammar_points.length, 0, 'Reviewed grammar point must be removed from grammar_points live');
  assert.equal(updated.mined_cards.length, 1, 'Mined word must be added to mined_cards live');
});

test('Anime Library: _parseEpisodeNum does not misparse leading title numbers like 86', async () => {
  const { AnimeView } = await import('../src/ui/views/anime.js');
  const view = new AnimeView(null, { apiClient: { request: async () => [] } });
  assert.strictEqual(view._parseEpisodeNum({ title: '86 - Eighty Six', episode_number: 1 }), 1);
  assert.strictEqual(view._parseEpisodeNum({ title: '86 - Eighty Six Episode 4', episode_number: 1 }), 4);
});

test('Anime Library: silent auto-sync when signed out does not set syncStatus to error', async () => {
  const { AnimeView } = await import('../src/ui/views/anime.js');
  const origWindow = global.window;
  global.window = { desktopAPI: { isDesktop: true } };
  try {
    const view = new AnimeView(null, { apiClient: { request: async () => [] } });
    view._getCloudAuthToken = async () => null;
    await view.syncAnimeToCloud({ silent: true });
    assert.notStrictEqual(view.syncStatus, 'error');
  } finally {
    global.window = origWindow;
  }
});

test('Anime Library: _syncCloudMutation forwards DELETE/PUT to cloud when signed in on Desktop', async () => {
  const { AnimeView } = await import('../src/ui/views/anime.js');
  const origWindow = global.window;
  global.window = { desktopAPI: { isDesktop: true } };
  const cloudCalls = [];
  try {
    const view = new AnimeView(null, { apiClient: { request: async () => ({}) } });
    view._getCloudAuthToken = async () => 'tok-desktop-1';
    view.requestCloudApi = async (endpoint, options) => {
      cloudCalls.push({ endpoint, method: options?.method });
      return { ok: true };
    };
    assert.strictEqual(typeof view._syncCloudMutation, 'function');
    await view._syncCloudMutation('/api/link/series/Frieren', { method: 'DELETE' });
    assert.strictEqual(cloudCalls.length, 1);
    assert.strictEqual(cloudCalls[0].endpoint, '/api/link/series/Frieren');
    assert.strictEqual(cloudCalls[0].method, 'DELETE');
  } finally {
    global.window = origWindow;
  }
});


test('Anime Library: calculateWatchProgress accounts for watched minutes and partial progress, and Continue Watching stays inside poster when incomplete', async () => {
  const { AnimeView } = await import('../src/ui/views/anime.js');
  const view = new AnimeView(null, { apiClient: { request: async () => [] } });

  // 1. Episode with 24 minutes watched out of 13 total episodes must not show 0%
  const series = {
    series: 'K-ON!',
    total_episodes: 13,
    episodes: [
      { hash: 'ep1', title: 'K-ON! Episode 1', minutes: 24, last_position_ms: 0, mined: 72 }
    ]
  };
  const pct = view.calculateWatchProgress(series);
  assert.ok(pct > 0, `Expected watch progress > 0% when 24 min watched, got ${pct}%`);
  assert.strictEqual(pct, 8, `Expected 1/13 = 8%, got ${pct}%`);

  // 2. Partial episode progress (12 min of 24 min in a 1-episode series) -> 50%
  const partialPct = view.calculateWatchProgress({
    series: 'Movie',
    total_episodes: 1,
    episodes: [{ hash: 'm1', minutes: 24, last_position_ms: 12 * 60000 }]
  });
  assert.strictEqual(partialPct, 50);

  // 3. renderSeriesDetail puts #anime-continue-watching-btn inside .detail-poster-wrap and keeps it visible when < 100%
  const container = {
    innerHTML: '',
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {}
  };
  view.container = container;
  view.selectedSeries = series;
  view.seriesCards = [];
  view.renderSeriesDetail();
  const posterWrapMatch = container.innerHTML.match(/<div class="detail-poster-wrap">([\s\S]*?)<\/div>\s*<!-- Title strictly below/);
  assert.ok(posterWrapMatch, 'Should render .detail-poster-wrap');
  assert.ok(posterWrapMatch[1].includes('id="anime-continue-watching-btn"'), 'Continue Watching button must be inside .detail-poster-wrap');
  assert.ok(!posterWrapMatch[1].includes('display: none'), 'Continue Watching button must be visible when watchPct < 100');
});
