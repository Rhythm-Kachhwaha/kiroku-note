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

function makeEnv(secret) {
  return {
    ENVIRONMENT: 'production',
    JWT_SECRET: secret,
    TURSO_DATABASE_URL: 'libsql://test-db.turso.io',
    TURSO_AUTH_TOKEN: 'turso_token',
    RENDER_BACKEND_URL: 'https://invalid-render-host.example.invalid',
  };
}

function tursoRow(vals) {
  return vals.map((v) => {
    if (v === null || v === undefined) return { type: 'null' };
    if (typeof v === 'number' && Number.isInteger(v)) return { type: 'integer', value: String(v) };
    if (typeof v === 'number') return { type: 'float', value: v };
    return { type: 'text', value: String(v) };
  });
}

test('Worker cloud anime audit: series season split, slugToKey, source_url, decks, card_delete', async () => {
  const secret = 'test_jwt_secret_audit_999';
  const token = signHs256Jwt(
    { sub: 'user_audit_1', email: 'rhythm@example.com', exp: Math.floor(Date.now() / 1000) + 3600 },
    secret
  );
  const env = makeEnv(secret);
  const originalFetch = globalThis.fetch;
  const executedSql = [];

  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (!u.includes('test-db.turso.io')) {
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    }
    const body = JSON.parse(init.body || '{}');
    const requests = Array.isArray(body.requests) ? body.requests : [];
    const results = requests.map((req) => {
      if (req.type !== 'execute') return { type: 'ok', response: { type: 'close' } };
      const sql = req.stmt?.sql || '';
      executedSql.push(sql);

      if (sql.includes('FROM user_anime_progress')) {
        return {
          type: 'ok',
          response: {
            type: 'execute',
            result: {
              rows: [
                tursoRow([
                  'K-ON!', 1, 12000, 1400000, 0, 2, 1700000001000,
                  'https://img.example/kon_shared.jpg', 'K-ON!', 'けいおん!', 'K-ON!',
                  'S1 synopsis', 'anime', 'hash_s1_e1', 'https://anime.site/kon-s1-ep1'
                ]),
                tursoRow([
                  'K-ON! Season 2', 1, 5000, 1400000, 0, 1, 1700000002000,
                  'https://img.example/kon_shared.jpg', 'K-ON! Season 2', 'けいおん!!', 'K-ON! Season 2',
                  'S2 synopsis', 'anime', 'hash_s2_e1', 'https://anime.site/kon-s2-ep1'
                ]),
              ],
            },
          },
        };
      }

      if (sql.includes('FROM user_episode_cues') && sql.includes('cue_hash = ?')) {
        return {
          type: 'ok',
          response: {
            type: 'execute',
            result: {
              rows: [
                tursoRow([
                  'hash_s2_e1', 'Episode 1', 'K-ON! Season 2', 1, 'ep1', 'hianime', 'anime',
                  '[{"i":0,"s":1,"e":2,"text":"テスト"}]', 1400000, '["テスト"]', 50.0, 1, 1700000002000,
                  'https://anime.site/kon-s2-ep1'
                ]),
              ],
            },
          },
        };
      }

      if (sql.includes('FROM user_episode_cues') && sql.includes('ORDER BY updated_at DESC')) {
        return {
          type: 'ok',
          response: {
            type: 'execute',
            result: {
              rows: [
                tursoRow([
                  'hash_orphan_1', 'Episode 3', 'Bocchi the Rock!', 3, 'hianime', 'anime',
                  1400000, 75.0, 1700000003000, '["ギター"]', 'https://anime.site/bocchi-ep3'
                ]),
              ],
            },
          },
        };
      }

      if (sql.includes('FROM user_preferences')) {
        return {
          type: 'ok',
          response: {
            type: 'execute',
            result: {
              rows: [tursoRow(['Japanese::Anime', JSON.stringify({ anki_deck: 'Japanese::Anime' })])],
            },
          },
        };
      }

      if (sql.includes("json_extract(payload, '$.deck_name')")) {
        return {
          type: 'ok',
          response: {
            type: 'execute',
            result: {
              rows: [tursoRow(['Japanese::Manga'])],
            },
          },
        };
      }

      if (sql.includes('FROM user_secrets')) {
        return {
          type: 'ok',
          response: {
            type: 'execute',
            result: {
              rows: [tursoRow(['jimaku_secret_key_from_desktop'])],
            },
          },
        };
      }

      return { type: 'ok', response: { type: 'execute', result: { rows: [] } } };
    });
    return new Response(JSON.stringify({ results }), { status: 200 });
  };

  try {
    // 1. GET /api/link/series keeps S1 and S2 separate even with identical poster_url,
    //    and does not crash on slugToKey for orphan user_episode_cues rows + preserves source_url.
    const seriesRes = await workerApp.fetch(
      new Request('https://kiroku-note.rhythmkach.workers.dev/api/link/series?include_unmined=1', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env
    );
    assert.equal(seriesRes.status, 200);
    const seriesData = await seriesRes.json();
    assert.ok(Array.isArray(seriesData), 'GET /api/link/series returns an array');
    const names = seriesData.map((s) => s.series);
    assert.ok(names.includes('K-ON!'), 'S1 present');
    assert.ok(names.includes('K-ON! Season 2'), 'S2 kept separate');
    assert.ok(names.includes('Bocchi the Rock!'), 'Orphan cue series included without slugToKey ReferenceError');
    const bocchi = seriesData.find((s) => s.series === 'Bocchi the Rock!');
    assert.equal(bocchi.episodes[0].source_url, 'https://anime.site/bocchi-ep3');

    // 2. GET /api/link/episodes/:cue_hash/cues returns source_url
    const cuesRes = await workerApp.fetch(
      new Request('https://kiroku-note.rhythmkach.workers.dev/api/link/episodes/hash_s2_e1/cues', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env
    );
    assert.equal(cuesRes.status, 200);
    const cuesData = await cuesRes.json();
    assert.equal(cuesData.source_url, 'https://anime.site/kon-s2-ep1');

    // 3. GET /api/anki/decks queries user_op_log (never non-existent cards table) and returns decks
    const decksRes = await workerApp.fetch(
      new Request('https://kiroku-note.rhythmkach.workers.dev/api/anki/decks', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env
    );
    assert.equal(decksRes.status, 200);
    const decksData = await decksRes.json();
    assert.ok(decksData.decks.includes('Japanese::Anime'));
    assert.ok(decksData.decks.includes('Japanese::Manga'));
    assert.ok(!executedSql.some((s) => s.includes('FROM cards ')), 'Must not query non-existent cards table');

    // 4. POST /sync/push card_delete issues expression/reading/deck_name delete for extension-mined cards
    const delRes = await workerApp.fetch(
      new Request('https://kiroku-note.rhythmkach.workers.dev/sync/push', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ops: [{
            id: 'del_abc123',
            op_type: 'card_delete',
            expression: '入部',
            reading: 'にゅうぶ',
            deck_name: 'Japanese::Anime',
            updated_at: new Date().toISOString(),
          }],
        }),
      }),
      env
    );
    assert.equal(delRes.status, 200);
    assert.ok(
      executedSql.some((s) => s.includes("DELETE FROM user_op_log") && s.includes("$.expression")),
      'card_delete must also delete extension-mined cards by expression/reading/deck'
    );

    // 5. GET & POST /api/link/jimaku-key share Jimaku API key from Turso user_secrets
    const jimakuGetRes = await workerApp.fetch(
      new Request('https://kiroku-note.rhythmkach.workers.dev/api/link/jimaku-key', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env
    );
    assert.equal(jimakuGetRes.status, 200);
    const jimakuGetData = await jimakuGetRes.json();
    assert.equal(jimakuGetData.api_key, 'jimaku_secret_key_from_desktop');
    assert.equal(jimakuGetData.configured, true);

    const jimakuPostRes = await workerApp.fetch(
      new Request('https://kiroku-note.rhythmkach.workers.dev/api/link/jimaku-key', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ api_key: 'new_jimaku_key_123' }),
      }),
      env
    );
    assert.equal(jimakuPostRes.status, 200);
    assert.ok(
      executedSql.some((s) => s.includes('INSERT OR REPLACE INTO user_secrets')),
      'POST /api/link/jimaku-key persists to Turso user_secrets'
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
