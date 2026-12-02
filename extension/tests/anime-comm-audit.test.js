const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('extension/sidepanel/modules/text-mining.js falls back to active tab when lastCaptureSource.tabId is missing', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '../sidepanel/modules/text-mining.js'),
    'utf8'
  );
  // Look at the KIROKU_WORD_MINED dispatch block
  const idx = src.indexOf('KIROKU_WORD_MINED');
  assert.ok(idx !== -1, 'text-mining.js must dispatch KIROKU_WORD_MINED');
  const block = src.slice(Math.max(0, idx - 300), idx + 700);
  assert.ok(
    block.includes('chrome.tabs.query') || block.includes('tabs.query'),
    'text-mining.js must fall back to chrome.tabs.query when lastCaptureSource.tabId is missing'
  );
});

test('extension/content/video-mining.js restores episode progress and flushes _pendingSubtitleSync in initSessionLogger', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '../content/video-mining.js'),
    'utf8'
  );
  const start = src.indexOf('async initSessionLogger()');
  assert.ok(start !== -1, 'initSessionLogger must exist');
  const end = src.indexOf('handleVideoPlay()', start);
  const fnBody = src.slice(start, end);

  assert.ok(
    fnBody.includes('restoreEpisodeProgress'),
    'initSessionLogger must await restoreEpisodeProgress for newly created sessionLogger'
  );
  assert.ok(
    fnBody.includes('_pendingSubtitleSync') && fnBody.includes('EPISODE_SYNC_SUBTITLES'),
    'initSessionLogger must flush _pendingSubtitleSync if wordsMined >= 1 after restore'
  );
});

test('extension/background.js preserves cloud_acked when coalescing position updates in outbox', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '../background.js'),
    'utf8'
  );
  const start = src.indexOf('// Coalesce position updates');
  assert.ok(start !== -1);
  const block = src.slice(start, start + 1500);
  assert.ok(
    !block.includes('outbox[existingPosIdx].cloud_acked = false;'),
    'Coalescing must not unconditionally reset cloud_acked to false'
  );
  assert.ok(
    block.includes('Boolean(normalizedItem.cloud_acked)'),
    'Coalescing must preserve normalizedItem.cloud_acked'
  );
});
