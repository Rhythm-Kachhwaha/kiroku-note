import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import workerApp from '../index.js';

describe('Cloud Quick Add & Duplicate Detection', () => {
  const realFetch = globalThis.fetch;
  let capturedSqls = [];
  let mockOpLogRows = [];
  let mockKnownWordRows = [];

  before(() => {
    globalThis.fetch = async (url, options) => {
      const urlStr = String(url);
      if (urlStr.includes('/v2/pipeline')) {
        let body = {};
        try { body = JSON.parse(options.body || '{}'); } catch (_) {}
        const requests = body?.requests || [];
        const results = requests.map((req) => {
          if (req.type !== 'execute') return { type: 'ok' };
          const sql = req.stmt?.sql || '';
          capturedSqls.push({ sql, args: req.stmt?.args || [] });

          if (sql.includes('FROM user_known_words')) {
            return {
              response: {
                type: 'execute',
                result: {
                  cols: [{ name: 'word' }],
                  rows: mockKnownWordRows,
                },
              },
            };
          }

          if (sql.includes('FROM user_op_log')) {
            if (sql.includes('SELECT id, payload')) {
              return {
                response: {
                  type: 'execute',
                  result: {
                    cols: [{ name: 'id' }, { name: 'payload' }],
                    rows: mockOpLogRows.map((r) => [{ value: r.id }, { value: r.payload }]),
                  },
                },
              };
            }
            return {
              response: {
                type: 'execute',
                result: {
                  cols: [{ name: 'expr' }, { name: 'norm_expr' }],
                  rows: mockOpLogRows.map((r) => {
                    const p = JSON.parse(r.payload);
                    return [{ value: p.expression || '' }, { value: p.normalized_expression || '' }];
                  }),
                },
              },
            };
          }

          return {
            response: {
              type: 'execute',
              result: { cols: [], rows: [] },
            },
          };
        });
        return new Response(JSON.stringify({ results }), { status: 200 });
      }
      return realFetch(url, options);
    };
  });

  after(() => {
    globalThis.fetch = realFetch;
  });

  const mockEnv = {
    ENVIRONMENT: 'development',
    TURSO_DATABASE_URL: 'libsql://mock.turso.io',
    TURSO_AUTH_TOKEN: 'mock-turso-token',
  };

  test('GET /api/known-words queries all card op_types without 1500 truncation and returns normalized_expression', async () => {
    capturedSqls = [];
    mockKnownWordRows = [[{ value: '水' }]];
    mockOpLogRows = [
      { id: 'c1', payload: JSON.stringify({ expression: '食べる', normalized_expression: '食べる', reading: 'たべる' }) },
      { id: 'c2', payload: JSON.stringify({ expression: '御飯', normalized_expression: 'ご飯', reading: 'ごはん' }) },
    ];

    const res = await workerApp.fetch(new Request('http://localhost/api/known-words'), mockEnv);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('cache-control'), 'no-store');
    const body = await res.json();
    assert.ok(body.mined_words.includes('食べる'));
    assert.ok(body.mined_words.includes('ご飯'), 'normalized_expression must be included in mined_words');

    const opLogQuery = capturedSqls.find((q) => q.sql.includes('FROM user_op_log'));
    assert.ok(opLogQuery, 'Must query user_op_log');
    assert.ok(!/LIMIT\s+1500\b/i.test(opLogQuery.sql), 'Must not truncate mined_words with LIMIT 1500');
    assert.ok(opLogQuery.sql.includes("'card'"), "Must include 'card' op_type alongside 'card_save' and 'save_card'");
    assert.ok(opLogQuery.sql.includes('json_valid(payload)'), 'GET /api/known-words must guard json_extract with json_valid(payload)');
  });

  test('POST /api/cards/save detects duplicate when existing card has katakana reading vs hiragana request reading', async () => {
    capturedSqls = [];
    mockOpLogRows = [
      {
        id: 'card_existing_1',
        payload: JSON.stringify({
          id: 'card_existing_1',
          expression: '食べる',
          normalized_expression: '食べる',
          reading: 'タベル',
          deck_name: 'Japanese',
        }),
      },
    ];

    const res = await workerApp.fetch(new Request('http://localhost/api/cards/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expression: '食べる',
        reading: 'たべる',
        meaning: 'to eat',
        deck_name: 'Japanese',
        source_type: 'quick_add',
      }),
    }), mockEnv);

    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.is_duplicate, true, 'Katakana vs hiragana reading must still be detected as duplicate');
    assert.strictEqual(body.status, 'already_saved');
    assert.strictEqual(body.id, 'card_existing_1');

    const insertCall = capturedSqls.find((q) => q.sql.includes('INSERT INTO user_op_log'));
    assert.strictEqual(insertCall, undefined, 'Must NOT insert a duplicate card into user_op_log');
  });
});
