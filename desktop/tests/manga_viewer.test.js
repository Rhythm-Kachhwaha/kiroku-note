const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const mangaJsPath = path.join(__dirname, '..', 'src', 'ui', 'views', 'manga.js');
const mangaCssPath = path.join(__dirname, '..', 'src', 'ui', 'styles', 'views', 'manga.css');

test('manga_viewer: manga.js supports library, reader, bubble detection and rich mining', () => {
  const content = fs.readFileSync(mangaJsPath, 'utf8');
  assert.ok(content.includes('class MangaView'), 'must define MangaView');
  assert.ok(content.includes('renderLibraryView'), 'must support library bookshelf');
  assert.ok(content.includes('renderReaderView'), 'must support full-screen immersion reader');
  assert.ok(content.includes('initPdfFromBuffer'), 'must support PDF document loading');
  assert.ok(content.includes('initCbzFromBuffer'), 'must support CBZ document loading');
  assert.ok(content.includes('detectBubblesOnCurrentPage'), 'must support bubble detection');
  assert.ok(content.includes('manga-bubble-overlay-layer'), 'must render bubble overlay layer');
  assert.ok(content.includes('openPopover'), 'must support floating popover');
  assert.ok(content.includes('image_url: this.activeCropDataUrl'), 'must send cropped image screenshot with mined card');
  assert.ok(content.includes('pacman3351'), 'must include animated pacman loading SVG');
  assert.ok(content.includes('showLoading'), 'must support in-view loading overlay');
  assert.ok(content.includes('refreshLibraryCoversIfNeeded'), 'must automatically upgrade blurry covers in background');
});

test('manga_viewer: manga.js supports zip bundle auto-folder detection and extraction', () => {
  const content = fs.readFileSync(mangaJsPath, 'utf8');
  assert.ok(content.includes('analyzeZipContents'), 'must analyze zip contents for nested volumes');
  assert.ok(content.includes('importZipBundle'), 'must import zip bundle into a dedicated folder');
  assert.ok(content.includes('STORAGE_KEY_AUTO_FOLDER_ZIP'), 'must support auto_folder_zip storage key');
  assert.ok(content.includes('btn-toggle-auto-folder-zip'), 'must provide UI toggle for auto-folder on zip');
  assert.ok(content.includes('openFiles'), 'must support multi-file uploads');
});

test('manga_viewer: manga.js supports bookmarks, furigana toggle, and background pre-OCR', () => {
  const content = fs.readFileSync(mangaJsPath, 'utf8');
  assert.ok(content.includes('manga-card-bookmark-btn'), 'must support bookshelf card bookmark button');
  assert.ok(content.includes('manga-bookmark-svg'), 'must support animated SVG bookmark ribbon');
  assert.ok(content.includes('manga-bookmark-drawer'), 'must provide in-reader bookmarks drawer');
  assert.ok(content.includes('toggleBookmarkCurrentPage'), 'must toggle current page bookmark');
  assert.ok(content.includes('renderBookmarksList'), 'must render bookmark jump list');
  assert.ok(content.includes('btn-toggle-furigana'), 'must support Furigana reading toggle');
  assert.ok(content.includes('manga-ruby'), 'must support ruby/furigana markup');
  assert.ok(content.includes('scheduleNextPagePrefetch'), 'must support next-page background OCR prefetch');
  assert.ok(content.includes('prefetchOcrCache'), 'must maintain in-memory prefetch cache');
});

test('manga_viewer: manga.js supports drag-pan move tool and smooth wheel navigation', () => {
  const content = fs.readFileSync(mangaJsPath, 'utf8');
  assert.ok(content.includes('btn-tool-move'), 'must provide Move / Pan tool button');
  assert.ok(content.includes('btn-tool-select'), 'must provide Select Text tool button');
  assert.ok(content.includes('setActiveTool'), 'must support switching active tool');
  assert.ok(content.includes('isPanning'), 'must track panning state');
  assert.ok(content.includes('isSpacePressed'), 'must support Spacebar panning shortcut');
  assert.ok(content.includes('updateCursorState'), 'must update cursor between grab and crosshair');
  assert.ok(content.includes('manga-stage-scroll-spacer'), 'must include bottom clearance scroll spacer');
  assert.ok(content.includes('manga-reader-active'), 'must manage active reader class on viewport');
});

test('manga_viewer: manga.css uses design tokens with zero raw hex or emoji', () => {
  const css = fs.readFileSync(mangaCssPath, 'utf8');
  assert.ok(css.includes('.manga-viewer-container'), 'must style container');
  assert.ok(css.includes('.manga-immersion-reader'), 'must style immersion reader');
  assert.ok(css.includes('.manga-reader-topbar'), 'must style topbar');
  assert.ok(css.includes('.manga-topbar-left'), 'must style topbar left');
  assert.ok(css.includes('.manga-topbar-center'), 'must style topbar center');
  assert.ok(css.includes('.manga-topbar-right'), 'must style topbar right');
  assert.ok(css.includes('.manga-reader-hint'), 'must style keyboard hotkey hint badge');
  assert.ok(css.includes('.manga-stage-scroll-spacer'), 'must style bottom stage clearance spacer');
  assert.ok(css.includes('.manga-bubble-hitbox'), 'must style bubble hitboxes');
  assert.ok(css.includes('.manga-floating-popover'), 'must style floating popover');
  assert.ok(css.includes('.manga-loading-overlay'), 'must style loading overlay');
  assert.ok(css.includes('.manga-loading-pacman-wrap'), 'must style pacman wrapper');
  assert.ok(css.includes('.manga-card-bookmark-btn'), 'must style bookmark button');
  assert.ok(css.includes('.manga-bookmark-drawer'), 'must style bookmark drawer');
  assert.ok(css.includes('.manga-ruby'), 'must style furigana ruby');
  assert.ok(css.includes('mangaBookmarkBounce'), 'must include bookmark animation');
  assert.ok(css.includes('.manga-tool-toggle-group'), 'must style tool toggle group');
  assert.ok(css.includes('.manga-tool-toggle-btn'), 'must style tool toggle buttons');
  assert.equal(/#[0-9a-fA-F]{3,6}/.test(css), false, 'no raw hex');
  assert.equal(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}]/u.test(css), false, 'no emoji');
});

test('manga_viewer: manga.js supports direct mobile uploads and PWA share target / launch queue', () => {
  const content = fs.readFileSync(mangaJsPath, 'utf8');
  assert.ok(content.includes('btn-add-manga'), 'must have explicit button trigger for mobile file picker');
  assert.ok(content.includes('checkSharedMangaPayload'), 'must check for Web Share Target manga payload');
  assert.ok(content.includes('kiroku:pwa-manga-import'), 'must handle launchQueue file handling events');
  assert.ok(content.includes('manga-file-input-hidden'), 'must use off-screen input instead of display:none');
  assert.ok(content.includes('application/x-zip-compressed'), 'must support expanded mobile MIME types');

  const css = fs.readFileSync(mangaCssPath, 'utf8');
  assert.ok(css.includes('.manga-file-input-hidden'), 'must style off-screen input');
  assert.ok(css.includes('@media (max-width: 768px)'), 'must include mobile responsive rules');

  const manifestPath = path.join(__dirname, '..', '..', 'public', 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.ok(manifest.share_target, 'manifest must define share_target');
  assert.ok(Array.isArray(manifest.file_handlers), 'manifest must define file_handlers');

  const swPath = path.join(__dirname, '..', '..', 'public', 'service-worker.js');
  const swContent = fs.readFileSync(swPath, 'utf8');
  assert.ok(swContent.includes('kiroku-shared-manga'), 'service worker must handle shared manga cache');
});

test('manga_viewer: inspector eliminates duplicate readings, splits definition rows, and preserves manga stage', () => {
  const content = fs.readFileSync(mangaJsPath, 'utf8');
  const css = fs.readFileSync(mangaCssPath, 'utf8');

  // 1. Reading deduplication helper & usage
  assert.ok(content.includes('function shouldShowReading(word, reading)'), 'must define shouldShowReading helper');
  assert.ok(content.includes('shouldShowReading(word, reading)'), 'lookupDictionary must check shouldShowReading');
  assert.ok(content.includes('shouldShowReading(targetWord, reading)'), 'lookupSidebarWord must check shouldShowReading');

  // 2. Definition rows splitting
  assert.ok(content.includes('function formatDefinitionsHtml(captureData)'), 'must define formatDefinitionsHtml helper');
  assert.ok(content.includes('manga-popover-def-row'), 'must generate individual def rows');
  assert.ok(content.includes('manga-dict-word-group'), 'must group word and reading together cleanly');

  // 3. Workspace DOM integrity (preventing manga stage collapse)
  const workspaceIdx = content.indexOf('id="manga-reader-workspace"');
  const stageCardIdx = content.indexOf('id="manga-stage-card"');
  const sidebarIdx = content.indexOf('id="manga-study-sidebar"');
  assert.ok(workspaceIdx !== -1 && stageCardIdx !== -1 && sidebarIdx !== -1, 'workspace, stage, and sidebar must exist');
  assert.ok(workspaceIdx < stageCardIdx && stageCardIdx < sidebarIdx, 'stage card and sidebar must both be inside workspace');

  // Check that stageCard closes itself without prematurely closing workspace
  const betweenStageAndSidebar = content.slice(stageCardIdx, sidebarIdx);
  const openDivs = (betweenStageAndSidebar.match(/<div/g) || []).length;
  const closeDivs = (betweenStageAndSidebar.match(/<\/div>/g) || []).length;
  assert.equal(closeDivs - openDivs, 1, 'stage card must close its own div without prematurely closing workspace');

  // 4. CSS flex layout rules
  assert.ok(css.includes('min-width: 0;'), 'manga-stage-card must have min-width: 0 to prevent flex collapse');
  assert.ok(css.includes('.manga-popover-def-row'), 'manga.css must style def rows');
  assert.ok(css.includes('.manga-dict-word-group'), 'manga.css must style dict word group');
});

test('manga_viewer: manga.js supports 2-page spread prebaked OCR coordinate synthesis and offset', () => {
  const content = fs.readFileSync(mangaJsPath, 'utf8');
  assert.ok(content.includes('resolveBubblesForCurrentPage'), 'must define resolveBubblesForCurrentPage helper');
  assert.ok(content.includes('_currentSpreadLeftPageWidth'), 'must track spread left page width for offset calculations');
  assert.ok(content.includes('rightBubbles'), 'must resolve right page bubbles');
  assert.ok(content.includes('leftBubbles'), 'must resolve left page bubbles');
});

test('manga_viewer: inspector readability, Furigana label, ruby alignment, and tokenizer merging', () => {
  const content = fs.readFileSync(mangaJsPath, 'utf8');
  const css = fs.readFileSync(mangaCssPath, 'utf8');

  // UI cleanup: Furigana text instead of kanji, no Edit button, no Tap word to lookup hint
  assert.ok(content.includes('<span>Furigana</span>'), 'must label furigana toggle as Furigana');
  assert.equal(content.includes('振仮名'), false, 'must not use kanji for furigana toggle');
  assert.equal(content.includes('Tap word to lookup'), false, 'must remove Tap word to lookup hint');
  assert.equal(content.includes('id="btn-edit-sentence"'), false, 'must remove Edit sentence button');

  // CSS readability & ruby alignment
  assert.ok(css.includes('display: ruby-text;'), 'ruby rt must use ruby-text so kanji stays on baseline');
  assert.ok(css.includes('.manga-mine-btn.is-mined:disabled'), 'mined save button must keep full opacity and high contrast');
  assert.ok(css.includes('.manga-sidebar-cream-card .text-muted') && css.includes('!important'), 'cream card text-muted must override global !important');

  // Tokenizer merging behavior
  const mergeStart = content.indexOf('_mergeMangaTokens(tokens) {');
  const mergeEnd = content.indexOf('async processRecognizedSentence', mergeStart);
  assert.ok(mergeStart !== -1 && mergeEnd !== -1, 'must find _mergeMangaTokens method');
  const mergeBody = content.slice(mergeStart, mergeEnd);
  const fn = new Function('tokens', `class MockManga { ${mergeBody} } return new MockManga()._mergeMangaTokens(tokens);`);

  const mergedSleep = fn([
    { surface: 'まだ', lemma: 'まだ', reading: 'マダ', pos: '副詞' },
    { surface: '寝', lemma: '寝る', reading: 'ネ', pos: '動詞' },
    { surface: 'てる', lemma: 'てる', reading: 'テル', pos: '助動詞' }
  ]);
  assert.deepEqual(mergedSleep.map(t => t.surface), ['まだ', '寝てる']);
  assert.equal(mergedSleep[1].lemma, '寝る');

  const mergedDrink = fn([
    { surface: 'まだ', lemma: 'まだ', reading: 'マダ', pos: '副詞' },
    { surface: '飲む', lemma: '飲む', reading: 'ノム', pos: '動詞' },
    { surface: 'ん', lemma: 'ん', reading: 'ン', pos: '助詞' },
    { surface: 'か', lemma: 'か', reading: 'カ', pos: '助詞' },
    { surface: 'い', lemma: 'い', reading: 'イ', pos: '助詞' }
  ]);
  assert.deepEqual(mergedDrink.map(t => t.surface), ['まだ', '飲む', 'んかい']);

  const mergedDisappear = fn([
    { surface: 'どこ', lemma: 'どこ', reading: 'ドコ', pos: '代名詞' },
    { surface: 'か', lemma: 'か', reading: 'カ', pos: '助詞' },
    { surface: 'に', lemma: 'に', reading: 'ニ', pos: '助詞' },
    { surface: '消え', lemma: '消える', reading: 'キエ', pos: '動詞' },
    { surface: 'ちゃっ', lemma: 'ちゃう', reading: 'チャッ', pos: '助動詞' },
    { surface: 'た', lemma: 'た', reading: 'タ', pos: '助動詞' },
    { surface: 'ん', lemma: 'ん', reading: 'ン', pos: '助詞' },
    { surface: 'だ', lemma: 'だ', reading: 'ダ', pos: '助動詞' },
    { surface: 'けど', lemma: 'けど', reading: 'ケド', pos: '助詞' }
  ]);
  assert.deepEqual(mergedDisappear.map(t => t.surface), ['どこか', 'に', '消えちゃった', 'んだけど']);
  assert.equal(mergedDisappear[2].lemma, '消える');

  // Must NOT merge 感動詞 + そう (substring POS bug regression)
  const mergedInterj = fn([
    { surface: 'あ', lemma: 'あ', reading: 'ア', pos: '感動詞, 一般' },
    { surface: 'そう', lemma: 'そう', reading: 'ソウ', pos: '副詞, 一般' },
    { surface: 'いう', lemma: 'いう', reading: 'イウ', pos: '動詞, 一般' },
    { surface: 'こと', lemma: 'こと', reading: 'コト', pos: '名詞, 普通名詞' }
  ]);
  assert.deepEqual(mergedInterj.map(t => t.surface), ['あ', 'そう', 'いう', 'こと']);

  // OCR spacing normalization around ASCII digits/letters
  const normStart = content.indexOf('_normalizeJapaneseOcrSpacing(text) {');
  const normEnd = content.indexOf('_mergeMangaTokens(tokens) {', normStart);
  const normFn = new Function('text', `const obj = { ${content.slice(normStart, normEnd)} }; return obj._normalizeJapaneseOcrSpacing(text);`);
  assert.equal(normFn('100 円 で 買 う'), '100円で買う');
  assert.equal(normFn('Hello World'), 'Hello World');
});
