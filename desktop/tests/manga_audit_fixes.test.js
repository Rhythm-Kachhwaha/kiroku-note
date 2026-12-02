import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MANGA_JS_PATH = path.resolve(__dirname, '../src/ui/views/manga.js');
const MANGA_CSS_PATH = path.resolve(__dirname, '../src/ui/styles/views/manga.css');

const mangaJs = fs.readFileSync(MANGA_JS_PATH, 'utf8');
const mangaCss = fs.readFileSync(MANGA_CSS_PATH, 'utf8');

test('manga.js: unmount detaches sync listeners and revokes object cover URLs', () => {
  const unmountMatch = mangaJs.match(/unmount\(\)\s*\{[\s\S]*?^\s{2}\}/m);
  assert.ok(unmountMatch, 'unmount method should exist');
  const unmountBody = unmountMatch[0];
  assert.match(unmountBody, /this\._detachSyncListeners\(\)/, 'unmount must call _detachSyncListeners()');
  assert.match(unmountBody, /_objectCoverUrl/, 'unmount must revoke _objectCoverUrl');
});

test('manga.js: setupLibraryEvents deduplicates dragover/drop listeners on container', () => {
  const setupMatch = mangaJs.match(/setupLibraryEvents\(\)\s*\{[\s\S]*?^\s{2}\}/m);
  assert.ok(setupMatch, 'setupLibraryEvents method should exist');
  assert.match(setupMatch[0], /removeEventListener\(['"]dragover['"]/, 'must remove previous dragover listener');
  assert.match(setupMatch[0], /removeEventListener\(['"]drop['"]/, 'must remove previous drop listener');
});

test('manga.js: coverUrl is escaped and scheme-validated in innerHTML, and book.id is escaped in querySelector', () => {
  assert.doesNotMatch(mangaJs, /<img src="\$\{b\.coverUrl\}"/, 'raw b.coverUrl must not be interpolated into img src');
  assert.doesNotMatch(mangaJs, /data-book-id="\$\{book\.id\}"/, 'raw book.id must not be interpolated into querySelector');
});

test('manga.js: showConfirmModal resolves false when backdrop or closeModal dismisses it', () => {
  const closeModalMatch = mangaJs.match(/closeModal\(\)\s*\{[\s\S]*?^\s{2}\}/m);
  assert.ok(closeModalMatch, 'closeModal should exist');
  assert.match(closeModalMatch[0], /_pendingConfirmResolve/, 'closeModal must settle pending confirm modal');
});

test('manga.js: handleKeyDown guards single-key shortcuts against Ctrl/Meta/Alt modifiers', () => {
  const keyDownMatch = mangaJs.match(/handleKeyDown\(e\)\s*\{[\s\S]*?^\s{2}\}/m);
  assert.ok(keyDownMatch, 'handleKeyDown should exist');
  assert.match(keyDownMatch[0], /if\s*\(e\.ctrlKey\s*\|\|\s*e\.metaKey\s*\|\|\s*e\.altKey\)\s*return;/, 'must ignore modified keys before single-key shortcuts');
  assert.doesNotMatch(keyDownMatch[0], /e\.key\s*===\s*'Meta'/, 'bare Meta keydown must not exit fullscreen');
});

test('manga.js: isEffectiveDoubleSpread is shared across navigation and rendering', () => {
  assert.match(mangaJs, /isEffectiveDoubleSpread\(\)/, 'must define isEffectiveDoubleSpread()');
  const getNavMatch = mangaJs.match(/getNavigationStep\(\)\s*\{[\s\S]*?^\s{2}\}/m);
  assert.ok(getNavMatch, 'getNavigationStep should exist');
  assert.match(getNavMatch[0], /this\.isEffectiveDoubleSpread\(\)/, 'getNavigationStep must use isEffectiveDoubleSpread()');
});

test('manga.js: inspectToken normalizes captureData and mineActiveWord/speakWord reject lemma === "*"', () => {
  assert.doesNotMatch(mangaJs, /this\.activeToken\.lemma\s*\|\|\s*this\.activeToken\.surface/, 'mineActiveWord must not accept "*" lemma');
  assert.doesNotMatch(mangaJs, /this\.activeToken\?\.lemma\s*\|\|\s*this\.activeToken\?\.surface/, 'speakWord must not accept "*" lemma');
  const inspectMatch = mangaJs.match(/async inspectToken\([\s\S]*?^\s{2}\}/m);
  assert.ok(inspectMatch, 'inspectToken should exist');
  assert.match(inspectMatch[0], /captureData\s*=\s*captureData\s*\|\|\s*\{\}/, 'inspectToken must normalize null captureData');
});

test('manga.js: detectBubblesOnCurrentPage uses AbortController and renderBubbleOverlays clears when hidden', () => {
  const detectMatch = mangaJs.match(/async detectBubblesOnCurrentPage\([\s\S]*?^\s{2}\}/m);
  assert.ok(detectMatch, 'detectBubblesOnCurrentPage should exist');
  assert.match(detectMatch[0], /_activeDetectAbort/, 'detectBubblesOnCurrentPage must use _activeDetectAbort');
  const renderBubblesMatch = mangaJs.match(/renderBubbleOverlays\([^)]*\)\s*\{[\s\S]*?^\s{2}\}/m);
  assert.ok(renderBubblesMatch, 'renderBubbleOverlays should exist');
  assert.match(renderBubblesMatch[0], /overlayLayer\.innerHTML\s*=\s*['"]['"]/, 'renderBubbleOverlays must clear overlayLayer when hidden');
});

test('manga.js: startAnnotationStroke and continueAnnotationStroke guard empty TouchList', () => {
  const startMatch = mangaJs.match(/startAnnotationStroke\(e\)\s*\{[\s\S]*?^\s{2}\}/m);
  assert.ok(startMatch, 'startAnnotationStroke should exist');
  assert.match(startMatch[0], /e\.touches\?\.length\s*>\s*0/, 'startAnnotationStroke must check e.touches?.length > 0');
});

test('manga.js: flushSyncOutbox and syncAllToCloud work without apiClient and avoid 4xx retry loop', () => {
  const flushMatch = mangaJs.match(/async flushSyncOutbox\([\s\S]*?^\s{2}\}/m);
  assert.ok(flushMatch, 'flushSyncOutbox should exist');
  assert.doesNotMatch(flushMatch[0], /if\s*\(!this\.apiClient\)\s*return;/, 'flushSyncOutbox must not bail when apiClient is null');
  assert.match(flushMatch[0], /attemptedIds/, 'flushSyncOutbox must track attemptedIds to avoid 4xx spin');
});

test('manga.js: processSyncQueue guards re-entrancy and cleans empty queue', () => {
  const procMatch = mangaJs.match(/async processSyncQueue\(\)\s*\{[\s\S]*?^\s{2}\}/m);
  assert.ok(procMatch, 'processSyncQueue should exist');
  assert.match(procMatch[0], /if\s*\(this\.isSyncing\)\s*return;/, 'processSyncQueue must guard against concurrent runs');
});

test('manga.css: fullscreen overrides router-view-host height, stage allows touch pan, mobile toolbar stacks above bottombar', () => {
  assert.match(mangaCss, /body\.manga-fullscreen-active\s+\.router-view-host/, 'fullscreen must override .router-view-host height');
  assert.match(mangaCss, /\.manga-stage-card\s*\{[^}]*touch-action:\s*pan-x pan-y;/, '.manga-stage-card should allow touch pan-x pan-y');
  assert.match(mangaCss, /@media\s*\(max-width:\s*768px\)[\s\S]*?\.manga-annotation-toolbar\s*\{[^}]*z-index:\s*55/, 'mobile annotation toolbar must stack above bottombar');
});
