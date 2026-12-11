import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');

test('vocab_inventory.js has durable review outbox and rollback on failure', () => {
  const src = fs.readFileSync(path.join(rootDir, 'desktop/src/ui/views/vocab/vocab_inventory.js'), 'utf8');
  assert.ok(src.includes('_enqueueReviewOutbox'), 'Must define _enqueueReviewOutbox');
  assert.ok(src.includes('flushReviewOutbox'), 'Must define flushReviewOutbox');
  assert.ok(src.includes('kiroku:vocab_review_outbox'), 'Must persist review outbox in localStorage');
  assert.ok(src.includes('item.state = prevState'), 'Must roll back optimistic state on 4xx failure');
});

test('kanji.js has durable kanji progress outbox for review actions', () => {
  const src = fs.readFileSync(path.join(rootDir, 'desktop/src/ui/views/kanji.js'), 'utf8');
  assert.ok(src.includes('_enqueueKanjiProgressOutbox'), 'Must define _enqueueKanjiProgressOutbox');
  assert.ok(src.includes('_flushKanjiProgressOutbox'), 'Must define _flushKanjiProgressOutbox');
  assert.ok(src.includes('kiroku:kanji_review_outbox'), 'Must persist kanji review outbox in localStorage');
});

test('api_client.js verifyGrammarDrill syncs to cloud via _syncKnownWordsToCloud', () => {
  const src = fs.readFileSync(path.join(rootDir, 'desktop/src/ui/services/api_client.js'), 'utf8');
  const idx = src.indexOf('async verifyGrammarDrill(body)');
  assert.ok(idx !== -1);
  const block = src.slice(idx, idx + 400);
  assert.ok(block.includes("_syncKnownWordsToCloud('/api/grammar/drills/verify', 'POST', body)"));
});

test('worker/index.js syncs grammar drills to both tables and recomputes vocab inventory counts', () => {
  const src = fs.readFileSync(path.join(rootDir, 'worker/index.js'), 'utf8');
  const drillIdx = src.indexOf("app.post('/api/grammar/drills/verify'");
  assert.ok(drillIdx !== -1);
  const drillBlock = src.slice(drillIdx, drillIdx + 2000);
  assert.ok(drillBlock.includes("drillSql('grammar_reviews')"), 'Must update grammar_reviews');
  assert.ok(drillBlock.includes("drillSql('user_grammar_progress')"), 'Must update user_grammar_progress');

  const invIdx = src.indexOf("app.get('/api/vocab/inventory'");
  assert.ok(invIdx !== -1);
  const invBlock = src.slice(invIdx, invIdx + 2000);
  assert.ok(invBlock.includes('data.counts_by_state = counts'), 'Must recompute counts_by_state for user overlay');
});
