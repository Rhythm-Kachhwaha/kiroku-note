import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import workerApp from '../index.js';

function signHs256Jwt(payload, secret) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

test('S22 & S23: Worker overlays Turso user_known_words on /api/vocab/inventory and grammar_reviews on /api/grammar/*', async () => {
  const secret = 'test_jwt_secret_123456';
  const token = signHs256Jwt(
    { sub: 'user_sync_1', email: 'rhythm@example.com', exp: Math.floor(Date.now() / 1000) + 3600 },
    secret
  );
  const env = {
    ENVIRONMENT: 'production',
    JWT_SECRET: secret,
    TURSO_DATABASE_URL: 'libsql://test-db.turso.io',
    TURSO_AUTH_TOKEN: 'turso_token',
    RENDER_BACKEND_URL: 'https://render.example.invalid',
  };

  const tursoWrites = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('turso.io/v2/pipeline')) {
      const body = JSON.parse(init.body || '{}');
      const sql = body.requests?.[0]?.stmt?.sql || '';
      if (sql.includes('FROM user_known_words')) {
        return new Response(JSON.stringify({
          results: [{
            type: 'ok',
            response: {
              type: 'execute',
              result: {
                cols: [{ name: 'word' }, { name: 'status' }],
                rows: [
                  [{ type: 'text', value: 'もう' }, { type: 'text', value: 'known' }],
                  [{ type: 'text', value: 'まっすぐ' }, { type: 'text', value: 'learning' }],
                ],
              },
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (sql.includes('FROM grammar_reviews')) {
        return new Response(JSON.stringify({
          results: [{
            type: 'ok',
            response: {
              type: 'execute',
              result: {
                cols: [{ name: 'point_id' }, { name: 'mastery_level' }, { name: 'consecutive_correct' }],
                rows: [
                  [{ type: 'text', value: 'てみる' }, { type: 'integer', value: '100' }, { type: 'integer', value: '3' }],
                ],
              },
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (sql.includes('INSERT INTO grammar_reviews')) {
        tursoWrites.push(sql);
      }
      return new Response(JSON.stringify({
        results: [{ type: 'ok', response: { type: 'execute', result: { cols: [], rows: [], affected_row_count: 1 } } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    if (u.includes('render.example.invalid/api/vocab/inventory')) {
      return new Response(JSON.stringify({
        items: [
          { expression: 'もう', state: 'unseen' },
          { expression: 'まっすぐ', state: 'unseen' },
          { expression: 'あまり', state: 'unseen' },
        ],
        total: 3,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    if (u.includes('render.example.invalid/api/grammar/points')) {
      return new Response(JSON.stringify({
        points: [
          { pattern_key: 'てみる', status: 'new', mastery_score: 0, drill_count: 0 },
          { pattern_key: 'ながら', status: 'new', mastery_score: 0, drill_count: 0 },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    if (u.includes('render.example.invalid/api/vocab-practice/transitive-pairs')) {
      return new Response(JSON.stringify({
        pairs: [
          {
            id: 'tp_1',
            level: 'N4',
            pattern: 'e_aru',
            english_concept: 'open',
            transitive: { expression: 'もう', reading: 'もう', meaning: 'open', state: 'unseen', is_mined: false },
            intransitive: { expression: '開く', reading: 'あく', meaning: 'open', state: 'unseen', is_mined: false },
            pair_mastery: 'unseen',
          },
        ],
        total: 1,
        summary: { total_pairs: 1, both_known: 0, half_known: 0, learning: 0, unseen: 1, level_counts: { N4: 1 } },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    if (u.includes('render.example.invalid/api/vocab-practice/keigo')) {
      return new Response(JSON.stringify({
        items: [
          {
            id: 'kg_1',
            level: 'N4',
            sonkeigo: { expression: 'もう', reading: 'もう', meaning: 'say', state: 'unseen', is_mined: false },
            kenjougo: { expression: 'まっすぐ', reading: 'まっすぐ', meaning: 'say', state: 'unseen', is_mined: false },
            mastery_status: 'unseen',
          },
        ],
        total: 1,
        summary: { total: 1, mastered: 0, learning: 0, unseen: 1 },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    if (u.includes('render.example.invalid/api/vocab-practice/gap-breakdown')) {
      return new Response(JSON.stringify({
        level: 'N4',
        total_gaps: 3,
        counts: { adverb: 2, noun: 1, katakana_loanword: 0, verb: 0, adjective: 0 },
        breakdown: {
          adverb: [
            { expression: 'もう', reading: 'もう', meaning: 'already', jlpt_level: 'N4', category: 'adverb' },
            { expression: 'あまり', reading: 'あまり', meaning: 'not very', jlpt_level: 'N4', category: 'adverb' },
          ],
          noun: [
            { expression: 'まっすぐ', reading: 'まっすぐ', meaning: 'straight', jlpt_level: 'N4', category: 'noun' },
          ],
          katakana_loanword: [],
          verb: [],
          adjective: [],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    // S22: /api/vocab/inventory overlays user_known_words
    const invRes = await workerApp.fetch(new Request('https://kiroku.example/api/vocab/inventory?limit=50', {
      headers: { Authorization: `Bearer ${token}` },
    }), env);
    assert.equal(invRes.status, 200);
    const invData = await invRes.json();
    const byExpr = Object.fromEntries(invData.items.map(i => [i.expression, i.state]));
    assert.equal(byExpr['もう'], 'known');
    assert.equal(byExpr['まっすぐ'], 'learning');
    assert.equal(byExpr['あまり'], 'unseen');

    // S23: /api/grammar/points overlays grammar_reviews & PATCH writes to Turso
    const gRes = await workerApp.fetch(new Request('https://kiroku.example/api/grammar/points', {
      headers: { Authorization: `Bearer ${token}` },
    }), env);
    assert.equal(gRes.status, 200);
    const gData = await gRes.json();
    const gp = gData.points.find(p => p.pattern_key === 'てみる');
    assert.equal(gp.status, 'known');
    assert.equal(gp.pipeline_status, 'mastered');
    assert.equal(gp.drill_count, 3);

    const patchRes = await workerApp.fetch(new Request('https://kiroku.example/api/grammar/points/%E3%81%AA%E3%81%8C%E3%82%89', {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'known', mastery_score: 1.0, drill_count: 2 }),
    }), env);
    assert.equal(patchRes.status, 200);
    assert.ok(tursoWrites.length >= 1, 'PATCH /api/grammar/points/:key should upsert grammar_reviews in Turso');

    // Curated shelves: /api/vocab-practice/transitive-pairs overlays user_known_words
    const tpRes = await workerApp.fetch(new Request('https://kiroku.example/api/vocab-practice/transitive-pairs', {
      headers: { Authorization: `Bearer ${token}` },
    }), env);
    assert.equal(tpRes.status, 200);
    const tpData = await tpRes.json();
    assert.equal(tpData.pairs[0].transitive.state, 'known');
    assert.equal(tpData.pairs[0].pair_mastery, 'half_known');
    assert.equal(tpData.summary.half_known, 1);

    // Curated shelves: /api/vocab-practice/keigo overlays user_known_words
    const kgRes = await workerApp.fetch(new Request('https://kiroku.example/api/vocab-practice/keigo', {
      headers: { Authorization: `Bearer ${token}` },
    }), env);
    assert.equal(kgRes.status, 200);
    const kgData = await kgRes.json();
    assert.equal(kgData.items[0].sonkeigo.state, 'known');
    assert.equal(kgData.items[0].kenjougo.state, 'learning');
    assert.equal(kgData.items[0].mastery_status, 'learning');

    // Curated shelves: /api/vocab-practice/gap-breakdown excludes known words from Turso
    const gbRes = await workerApp.fetch(new Request('https://kiroku.example/api/vocab-practice/gap-breakdown?level=N4', {
      headers: { Authorization: `Bearer ${token}` },
    }), env);
    assert.equal(gbRes.status, 200);
    const gbData = await gbRes.json();
    assert.equal(gbData.counts.adverb, 1, 'known word もう must be excluded from gap-breakdown');
    assert.equal(gbData.total_gaps, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
