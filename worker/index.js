import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { authApp, isAllowedOrigin, authenticateRequest, parseCookies } from './auth.js';
import { queryTurso, executeTursoTransaction, initTursoSchema } from './turso.js';

const app = new Hono();

app.onError((err, c) => {
  console.error('[Worker Error]', err);
  return c.json({
    error: 'Internal Server Error',
    message: err?.message || 'An unexpected error occurred'
  }, 500);
});

// CORS Middleware for web and extension clients
app.use('*', async (c, next) => {
  const origin = c.req.header('origin') || '';
  const allowed = isAllowedOrigin(origin, c.env);
  const corsHandler = cors({
    origin: (orig) => (allowed ? orig : null),
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
    exposeHeaders: ['Content-Length', 'X-Kiroku-Version'],
    maxAge: 86400,
    credentials: allowed,
  });
  return corsHandler(c, next);
});
app.options('*', (c) => c.text('', 204));

// Strict Security Headers & CSP Middleware
app.use('*', async (c, next) => {
  await next();
  c.res.headers.set(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self' https://* http://127.0.0.1:* ws://127.0.0.1:*; worker-src 'self' blob:; object-src 'none'; base-uri 'self';"
  );
  c.res.headers.set('X-Content-Type-Options', 'nosniff');
  c.res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.res.headers.set('X-Frame-Options', 'DENY');
});

// Rate limiter for auth endpoints
const rateLimitMap = new Map();
const RATE_LIMIT_CAPACITY = 30;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const REFILL_RATE = RATE_LIMIT_CAPACITY / RATE_LIMIT_WINDOW_MS;

function checkRateLimit(key, capacity = RATE_LIMIT_CAPACITY, windowMs = RATE_LIMIT_WINDOW_MS) {
  const now = Date.now();
  const refillRate = capacity / windowMs;
  let bucket = rateLimitMap.get(key);
  if (!bucket) {
    bucket = { tokens: capacity, lastRefill: now };
    rateLimitMap.set(key, bucket);
  } else {
    const elapsed = now - bucket.lastRefill;
    bucket.tokens = Math.min(capacity, bucket.tokens + elapsed * refillRate);
    bucket.lastRefill = now;
  }
  if (rateLimitMap.size > 10000) {
    for (const [k, v] of rateLimitMap.entries()) {
      if (now - v.lastRefill > 5 * 60 * 1000) rateLimitMap.delete(k);
    }
  }
  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    return { allowed: true };
  }
  const waitSeconds = Math.ceil((1 - bucket.tokens) / (refillRate * 1000)) || 1;
  return { allowed: false, retryAfter: Math.max(1, waitSeconds) };
}

app.use('/auth/*', async (c, next) => {
  const ip = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || '127.0.0.1';
  const { allowed, retryAfter } = checkRateLimit(ip);
  if (!allowed) {
    c.header('Retry-After', String(retryAfter));
    return c.json({ error: 'Rate limit exceeded', retry_after: retryAfter }, 429);
  }
  return await next();
});

// Mount OAuth & auth routes (/auth/*)
app.route('/', authApp);

// ---------------------------------------------------------------------------
// Multi-Tenant Sync Endpoints (Turso libSQL user_op_log)
// ---------------------------------------------------------------------------
async function handleSyncPush(c) {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated) {
    if (c.env?.ENVIRONMENT !== 'production') {
      auth.user = { sub: 'dev_user', role: 'developer' };
    } else {
      return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
    }
  }
  if (auth.user?.is_service) {
    return c.json({ error: 'Forbidden', message: 'Service credentials cannot sync personal user cards' }, 403);
  }
  const userId = auth.user?.sub || 'dev_user';

  const isProd = c.env?.ENVIRONMENT === 'production';
  const hasTursoConfig = Boolean(c.env?.TURSO_DATABASE_URL && c.env?.TURSO_AUTH_TOKEN);

  if (isProd && !hasTursoConfig) {
    return c.json({ error: 'Service Unavailable', message: 'Turso database is not configured' }, 503);
  }

  const contentLength = parseInt(c.req.header('content-length') || '0', 10);
  if (contentLength > 512 * 1024) {
    return c.json({ error: 'Payload Too Large', message: 'Maximum sync payload size is 512KB' }, 413);
  }

  let body;
  try {
    const rawText = await c.req.text();
    if (rawText.length > 512 * 1024) {
      return c.json({ error: 'Payload Too Large', message: 'Maximum sync payload size is 512KB' }, 413);
    }
    body = JSON.parse(rawText);
  } catch {
    return c.json({ error: 'Bad Request', message: 'Invalid JSON body' }, 400);
  }
  const rawItems = Array.isArray(body)
    ? body
    : Array.isArray(body.ops)
      ? body.ops
      : Array.isArray(body.items)
        ? body.items
        : Array.isArray(body.cards)
          ? body.cards
          : [body];
  const items = rawItems.filter(Boolean);
  if (items.length > 100) {
    return c.json({ error: 'Payload Too Large', message: 'Maximum 100 items per sync push batch' }, 413);
  }
  const nowIso = new Date().toISOString();
  const pushDeviceId = c.req.query('device_id') || c.req.header('x-device-id') || null;
  const createdIds = [];
  const failedIds = [];

  await initTursoSchema(c);

  const statements = [];
  for (const it of items) {
    const itemId = it.id || `sync_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const opType = it.op_type || it.op || 'card_save';
    const itWithDevice = (pushDeviceId && typeof it === 'object' && !it.device_id)
      ? { ...it, device_id: pushDeviceId }
      : it;
    const payloadStr = typeof itWithDevice === 'string' ? itWithDevice : JSON.stringify(itWithDevice);
    statements.push({
      sql: `
        INSERT INTO user_op_log (id, user_id, op_type, payload, ack, attempts, created_at)
        VALUES (?, ?, ?, ?, 0, 0, ?)
        ON CONFLICT (user_id, id) DO UPDATE SET
          op_type = excluded.op_type,
          payload = excluded.payload,
          ack = 0,
          created_at = excluded.created_at
        WHERE json_extract(user_op_log.payload, '$.updated_at') IS NULL
           OR json_extract(excluded.payload, '$.updated_at') IS NULL
           OR json_extract(excluded.payload, '$.updated_at') >= json_extract(user_op_log.payload, '$.updated_at')
      `,
      args: [itemId, userId, opType, payloadStr, nowIso]
    });
    if (opType === 'card_delete' && itemId.startsWith('del_')) {
      statements.push({
        sql: `DELETE FROM user_op_log WHERE user_id = ? AND id = ?`,
        args: [userId, `card_${itemId.slice(4)}`]
      });
      const delExpr = String(it?.expression || '').trim();
      if (delExpr) {
        const delRead = String(it?.reading || '').trim();
        const delDeck = String(it?.deck_name || '').trim();
        if (delDeck) {
          statements.push({
            sql: `DELETE FROM user_op_log WHERE user_id = ? AND op_type IN ('card_save', 'save_card', 'card') AND json_valid(payload) = 1 AND json_extract(payload, '$.expression') = ? AND COALESCE(json_extract(payload, '$.reading'), '') = ? AND COALESCE(json_extract(payload, '$.deck_name'), 'Default') = ?`,
            args: [userId, delExpr, delRead, delDeck]
          });
        } else {
          statements.push({
            sql: `DELETE FROM user_op_log WHERE user_id = ? AND op_type IN ('card_save', 'save_card', 'card') AND json_valid(payload) = 1 AND json_extract(payload, '$.expression') = ? AND COALESCE(json_extract(payload, '$.reading'), '') = ?`,
            args: [userId, delExpr, delRead]
          });
        }
      }
    }
    createdIds.push(itemId);
  }

  if (hasTursoConfig && statements.length > 0) {
    try {
      const txRes = await executeTursoTransaction(c, statements);
      if (txRes === null && (isProd || hasTursoConfig)) {
        return c.json({ error: 'Database write failed', failed: createdIds }, 500);
      }
    } catch (err) {
      console.warn('[SyncPush] Batched transaction failed:', err.message);
      return c.json({ error: 'Database write failed', failed: createdIds }, 500);
    }
  }

  if (items.length > 0 && createdIds.length === 0) {
    return c.json({ error: 'Database write failed', failed: failedIds }, 500);
  }

  return c.json({
    status: failedIds.length === 0 ? 'ok' : 'partial',
    pushed: createdIds.length,
    ids: createdIds,
    failed: failedIds,
    cursor: nowIso
  });
}

async function handleSyncPull(c) {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated) {
    if (c.env?.ENVIRONMENT !== 'production') {
      auth.user = { sub: 'dev_user', role: 'developer' };
    } else {
      return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
    }
  }
  if (auth.user?.is_service) {
    return c.json({ error: 'Forbidden', message: 'Service credentials cannot pull personal user cards' }, 403);
  }
  const userId = auth.user?.sub || 'dev_user';

  const sinceCursor = c.req.query('since_cursor') || c.req.query('cursor') || null;
  const callerDeviceId = c.req.query('device_id') || c.req.header('x-device-id') || null;
  const limit = Math.min(Math.max(1, parseInt(c.req.query('limit') || '50', 10)), 500);

  try {
    await initTursoSchema(c);

    let sql = `
      SELECT id, op_type, payload, ack, created_at
      FROM user_op_log
      WHERE user_id = ?
    `;
    const params = [userId];

    let effectiveCursor = sinceCursor;
    if (effectiveCursor) {
      if (effectiveCursor.includes('|')) {
        const [cursorTime, cursorId] = effectiveCursor.split('|');
        sql += ` AND (created_at > ? OR (created_at = ? AND id > ?))`;
        params.push(cursorTime, cursorTime, cursorId);
      } else {
        sql += ` AND created_at > ?`;
        params.push(effectiveCursor);
      }
    }
    params.push(limit);
    sql += ` ORDER BY created_at ASC, id ASC LIMIT ?`;

    const res = await queryTurso(c, sql, params);
    const rows = res?.rows || [];

    const items = rows.map(r => {
      const id = r[0]?.value ?? r[0];
      const op_type = r[1]?.value ?? r[1];
      const payload_raw = r[2]?.value ?? r[2];
      const ack = r[3]?.value ?? r[3];
      const created_at = r[4]?.value ?? r[4];

      let payload = null;
      try { payload = typeof payload_raw === 'string' ? JSON.parse(payload_raw) : payload_raw; } catch (_) { }
      return {
        id,
        op_type,
        status: 'pending',
        expression: payload?.expression || payload?.term || '',
        reading: payload?.reading || '',
        meaning: payload?.meaning || '',
        sentence: payload?.sentence || '',
        sentence_meaning: payload?.sentence_meaning || '',
        deck_name: payload?.deck_name || '',
        created_at,
        payload
      };
    });

    const activeItems = callerDeviceId
      ? items.filter(it => !it.payload?.device_id || it.payload.device_id !== callerDeviceId)
      : items;

    const newCursor = items.length > 0
      ? `${items[items.length - 1].created_at}|${items[items.length - 1].id}`
      : sinceCursor;

    return c.json({
      items: activeItems,
      count: activeItems.length,
      cursor: newCursor,
      has_more: items.length >= limit
    });
  } catch (err) {
    console.warn('[SyncPull] Error querying user_op_log:', err.message);
    return c.json({ items: [], count: 0, cursor: sinceCursor, has_more: false, error: err.message }, 500);
  }
}

async function handleSyncAck(c) {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated) {
    if (c.env?.ENVIRONMENT !== 'production') {
      auth.user = { sub: 'dev_user', role: 'developer' };
    } else {
      return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
    }
  }
  if (auth.user?.is_service) {
    return c.json({ error: 'Forbidden', message: 'Service credentials cannot acknowledge personal user sync items' }, 403);
  }
  const userId = auth.user?.sub || 'dev_user';

  let body;
  try { body = await c.req.json(); } catch {
    return c.json({ error: 'Bad Request', message: 'Invalid JSON body' }, 400);
  }
  const ids = Array.isArray(body) ? body : (Array.isArray(body.ids) ? body.ids : [body.id]);
  const validIds = ids.filter(Boolean);
  if (validIds.length > 100) {
    return c.json({ error: 'Payload Too Large', message: 'Maximum 100 ids per ack request' }, 413);
  }
  const nowIso = new Date().toISOString();

  let actuallyAcked = 0;
  if (validIds.length > 0) {
    const isProd = c.env?.ENVIRONMENT === 'production';
    const hasTurso = Boolean(c.env?.TURSO_DATABASE_URL && c.env?.TURSO_AUTH_TOKEN);
    if (isProd && !hasTurso) {
      return c.json({ error: 'Service Unavailable', message: 'Turso database is not configured' }, 503);
    }

    await initTursoSchema(c);
    if (hasTurso) {
      const statements = validIds.map(id => ({
        sql: `UPDATE user_op_log SET ack = 1, acked_at = ? WHERE user_id = ? AND id = ?`,
        args: [nowIso, userId, id]
      }));
      const txRes = await executeTursoTransaction(c, statements);
      if (Array.isArray(txRes)) {
        for (const r of txRes) {
          const resObj = r?.response?.result || r;
          const count = resObj?.affected_row_count ?? resObj?.rows_affected;
          if (typeof count === 'number') {
            actuallyAcked += count;
          }
        }
      }
    } else {
      actuallyAcked = validIds.length;
    }
  }

  return c.json({ status: 'ok', acked: actuallyAcked });
}

app.post('/api/sync/push', handleSyncPush);
app.post('/sync/push', handleSyncPush);
app.get('/api/sync/pull', handleSyncPull);
app.get('/sync/pull', handleSyncPull);
app.post('/api/sync/ack', handleSyncAck);
app.post('/sync/ack', handleSyncAck);

app.post('/api/oplog/lease', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const requeueId = c.req.query('requeue');
  if (requeueId) {
    await initTursoSchema(c);
    await queryTurso(
      c,
      `UPDATE user_op_log SET ack = 0, attempts = 0 WHERE user_id = ? AND id = ?`,
      [auth.user.sub, requeueId]
    );
  }
  return c.json({ status: 'ok', requeued: requeueId || null });
});

// ---------------------------------------------------------------------------
// Manga Chunks & Edge Endpoints (Direct Turso libSQL for sub-10ms response)
// ---------------------------------------------------------------------------
app.get('/api/user/manga/list', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  await initTursoSchema(c);
  const res = await queryTurso(c, `
    SELECT b.book_id, b.title, b.filename, b.file_type, b.size, b.total_pages, b.uploaded_at, b.cover_url,
      CASE WHEN (b.file_data IS NOT NULL AND b.file_data != '') OR EXISTS (SELECT 1 FROM user_manga_chunks c WHERE c.user_id = b.user_id AND c.book_id = b.book_id) THEN 1 ELSE 0 END AS has_file,
      COALESCE(p.page_number, 1) AS current_page,
      COALESCE(p.completed, 0) AS completed,
      p.last_read_at,
      (SELECT COUNT(*) FROM user_manga_ocr_pages o WHERE o.user_id = b.user_id AND o.book_id = b.book_id) AS ocr_page_count,
      COALESCE(p.bubble_display, 'show') AS bubble_display
    FROM user_manga_books b
    LEFT JOIN user_manga_progress p ON b.user_id = p.user_id AND b.book_id = p.manga_id AND (p.chapter_number = 1 OR p.chapter_number IS NULL)
    WHERE b.user_id = ?
    ORDER BY b.uploaded_at DESC
  `, [userId]);
  const rows = res?.rows || [];
  const books = rows.map(r => {
    const bookId = String(r[0]?.value ?? r[0]);
    const title = String((r[1]?.value ?? r[1]) || 'Untitled Manga');
    const filename = String((r[2]?.value ?? r[2]) || '');
    const fileType = String((r[3]?.value ?? r[3]) || 'pdf');
    const size = Number((r[4]?.value ?? r[4]) || 0);
    const totalPages = Number((r[5]?.value ?? r[5]) || 1);
    const uploadedAt = Number((r[6]?.value ?? r[6]) || 0);
    const coverUrl = String((r[7]?.value ?? r[7]) || '');
    const hasFile = Boolean(Number((r[8]?.value ?? r[8]) || 0));
    const currentPage = Number((r[9]?.value ?? r[9]) || 1);
    const completed = Boolean(Number((r[10]?.value ?? r[10]) || 0));
    const lastReadAt = Number((r[11]?.value ?? r[11]) || uploadedAt);
    const ocrPageCount = Number((r[12]?.value ?? r[12]) || 0);
    const bubbleDisplay = String((r[13]?.value ?? r[13]) || 'show');

    return {
      id: bookId,
      book_id: bookId,
      title,
      filename,
      file_name: filename,
      file_type: fileType,
      type: fileType,
      size,
      file_size: size,
      page_count: totalPages,
      total_pages: totalPages,
      uploaded_at: uploadedAt,
      cover_url: coverUrl,
      has_file: hasFile,
      current_page: currentPage,
      completed,
      last_read_at: lastReadAt,
      ocr_page_count: ocrPageCount,
      ocr_cached: ocrPageCount > 0,
      bubble_display: bubbleDisplay,
      cloud: true
    };
  });
  return c.json({ books });
});

app.get('/api/user/manga/:book_id/chunks', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param('book_id');
  await initTursoSchema(c);

  // Check if manifest exists for this book
  const manifestRes = await queryTurso(c, `
    SELECT generation_id, total_bytes, chunk_size, total_chunks, file_hash, chunk_hashes, status
    FROM user_manga_upload_manifests
    WHERE user_id = ? AND book_id = ?
    ORDER BY created_at DESC LIMIT 1
  `, [userId, bookId]);
  const manifestRow = manifestRes?.rows?.[0];
  const manifest = manifestRow ? {
    generation_id: String(manifestRow[0]?.value ?? manifestRow[0]),
    total_bytes: Number(manifestRow[1]?.value ?? manifestRow[1]),
    chunk_size: Number(manifestRow[2]?.value ?? manifestRow[2]),
    total_chunks: Number(manifestRow[3]?.value ?? manifestRow[3]),
    file_hash: String(manifestRow[4]?.value ?? manifestRow[4]),
    chunk_hashes: JSON.parse(String((manifestRow[5]?.value ?? manifestRow[5]) || '[]')),
    status: String(manifestRow[6]?.value ?? manifestRow[6])
  } : null;

  let querySql = `
    SELECT chunk_index, total_chunks, generation_id, chunk_hash FROM user_manga_chunks
    WHERE user_id = ? AND book_id = ?
  `;
  const queryArgs = [userId, bookId];
  if (manifest?.generation_id) {
    querySql += ` AND (generation_id = ? OR generation_id = '' OR generation_id IS NULL)`;
    queryArgs.push(manifest.generation_id);
  }
  querySql += ` ORDER BY chunk_index ASC`;

  const res = await queryTurso(c, querySql, queryArgs);
  const rows = res?.rows || [];
  if (rows.length === 0) {
    const legacy = await queryTurso(c, `SELECT (file_data IS NOT NULL AND file_data != '') AS has_legacy FROM user_manga_books WHERE user_id = ? AND book_id = ?`, [userId, bookId]);
    const hasLegacy = Boolean(Number(legacy?.rows?.[0]?.[0]?.value ?? legacy?.rows?.[0]?.[0]));
    if (hasLegacy) {
      return c.json({ ok: true, book_id: bookId, total_chunks: 1, uploaded_chunks: 1, complete: true, chunk_indices: [0], is_legacy: true });
    }
    return c.json({
      ok: true,
      book_id: bookId,
      total_chunks: manifest?.total_chunks || 0,
      uploaded_chunks: 0,
      complete: false,
      chunk_indices: [],
      generation_id: manifest?.generation_id || null,
      file_hash: manifest?.file_hash || null,
      is_verified: false
    });
  }

  const totalChunks = manifest?.total_chunks || Number(rows[0][1]?.value ?? rows[0][1]);
  const chunkIndices = rows.map(r => Number(r[0]?.value ?? r[0]));
  const isContiguous = (chunkIndices.length === totalChunks && totalChunks > 0 && chunkIndices.every((idx, i) => idx === i));
  const isVerified = Boolean(manifest ? (manifest.status === 'verified' && isContiguous) : isContiguous);

  return c.json({
    ok: true,
    book_id: bookId,
    total_chunks: totalChunks,
    uploaded_chunks: chunkIndices.length,
    uploaded_count: chunkIndices.length,
    complete: isVerified,
    is_contiguous: isContiguous,
    is_verified: isVerified,
    generation_id: manifest?.generation_id || null,
    file_hash: manifest?.file_hash || null,
    chunk_hashes: manifest?.chunk_hashes || [],
    chunk_indices: chunkIndices,
    chunks: chunkIndices
  });
});

app.post('/api/user/manga/:book_id/upload/init', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param('book_id');
  const body = await c.req.json();
  const generationId = String(body.generation_id || body.generationId || `gen_${Date.now()}`);
  const totalBytes = Number(body.total_bytes || body.totalBytes || 0);
  const chunkSize = Number(body.chunk_size || body.chunkSize || 2 * 1024 * 1024);
  const totalChunks = Number(body.total_chunks || body.totalChunks || 0);
  const fileHash = String(body.file_hash || body.hash || '');
  const rawChunkHashes = body.chunk_hashes || body.chunkHashes || [];
  const chunkHashes = Array.isArray(rawChunkHashes) ? JSON.stringify(rawChunkHashes) : '[]';

  if (!totalChunks || totalChunks <= 0 || !fileHash) {
    return c.json({ error: 'Invalid manifest: missing total_chunks or file_hash' }, 400);
  }

  await initTursoSchema(c);

  // If a previous unverified generation existed for this book, clear its orphan chunks
  try {
    const prevGenRes = await queryTurso(c, `
      SELECT generation_id FROM user_manga_upload_manifests
      WHERE user_id = ? AND book_id = ? AND status = 'uploading' AND generation_id != ?
    `, [userId, bookId, generationId]);
    for (const r of (prevGenRes?.rows || [])) {
      const oldGen = String(r[0]?.value ?? r[0]);
      if (oldGen) {
        await queryTurso(c, `DELETE FROM user_manga_chunks WHERE user_id = ? AND book_id = ? AND generation_id = ?`, [userId, bookId, oldGen]);
      }
    }
  } catch (_) { }

  await queryTurso(c, `
    INSERT INTO user_manga_upload_manifests (user_id, book_id, generation_id, total_bytes, chunk_size, total_chunks, file_hash, chunk_hashes, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'uploading', ?)
    ON CONFLICT (user_id, book_id, generation_id) DO UPDATE SET
      total_bytes = excluded.total_bytes,
      chunk_size = excluded.chunk_size,
      total_chunks = excluded.total_chunks,
      file_hash = excluded.file_hash,
      chunk_hashes = excluded.chunk_hashes,
      status = 'uploading',
      created_at = excluded.created_at
  `, [userId, bookId, generationId, totalBytes, chunkSize, totalChunks, fileHash, chunkHashes, Math.floor(Date.now() / 1000)]);

  return c.json({
    ok: true,
    book_id: bookId,
    generation_id: generationId,
    total_chunks: totalChunks,
    file_hash: fileHash
  });
});

app.post('/api/user/manga/:book_id/upload/verify', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param('book_id');
  const body = await c.req.json();
  const generationId = String(body.generation_id || body.generationId || '');
  const fileHash = String(body.file_hash || body.hash || '');

  await initTursoSchema(c);
  const manifestRes = await queryTurso(c, `
    SELECT total_chunks, file_hash, total_bytes, status, chunk_hashes, chunk_size FROM user_manga_upload_manifests
    WHERE user_id = ? AND book_id = ? AND generation_id = ?
  `, [userId, bookId, generationId]);

  const manifestRow = manifestRes?.rows?.[0];
  if (!manifestRow) {
    return c.json({ error: 'Upload manifest not found for generation', generation_id: generationId }, 404);
  }

  const totalChunks = Number(manifestRow[0]?.value ?? manifestRow[0]);
  const expectedHash = String(manifestRow[1]?.value ?? manifestRow[1]);
  const expectedTotalBytes = Number(manifestRow[2]?.value ?? manifestRow[2] ?? 0);
  let expectedChunkHashes = [];
  try {
    const rawChunkHashes = manifestRow[4]?.value ?? manifestRow[4];
    if (rawChunkHashes) {
      expectedChunkHashes = typeof rawChunkHashes === 'string' ? JSON.parse(rawChunkHashes) : rawChunkHashes;
    }
  } catch (_) { }

  if (fileHash && expectedHash && fileHash !== expectedHash) {
    return c.json({ error: 'Final file checksum mismatch', expected: expectedHash, provided: fileHash }, 400);
  }

  // Verify all chunks for this generation exist and are contiguous without pulling multi-MB chunk_data blobs into Worker memory
  const chunksRes = await queryTurso(c, `
    SELECT chunk_index, generation_id, chunk_hash,
      LENGTH(chunk_data) AS b64_len,
      CASE
        WHEN chunk_data LIKE '%==' THEN 2
        WHEN chunk_data LIKE '%=' THEN 1
        ELSE 0
      END AS b64_pad
    FROM user_manga_chunks
    WHERE user_id = ? AND book_id = ?
    ORDER BY chunk_index ASC
  `, [userId, bookId]);

  const rows = chunksRes?.rows || [];
  const matchingChunks = rows.filter(r => {
    const gen = String(r[1]?.value ?? r[1] ?? '');
    return !gen || gen === generationId;
  });

  const indices = matchingChunks.map(r => Number(r[0]?.value ?? r[0]));
  const isContiguous = indices.length === totalChunks && indices.every((idx, i) => idx === i);

  if (!isContiguous) {
    return c.json({
      error: 'Upload verification failed: missing or non-contiguous chunks',
      total_chunks: totalChunks,
      uploaded_chunks: indices.length,
      indices
    }, 400);
  }

  // Validate each stored chunk against manifest expected chunk hashes
  let totalReconstructedBytes = 0;
  for (let i = 0; i < matchingChunks.length; i++) {
    const r = matchingChunks[i];
    const chunkIdx = Number(r[0]?.value ?? r[0]);
    const storedChunkHash = String(r[2]?.value ?? r[2] ?? '');
    const b64Len = Number(r[3]?.value ?? r[3] ?? 0);
    const b64Pad = Number(r[4]?.value ?? r[4] ?? 0);

    // Reconstruct byte length from base64 length and padding
    if (b64Len > 0) {
      const byteLen = Math.floor((b64Len * 3) / 4) - b64Pad;
      totalReconstructedBytes += Math.max(0, byteLen);
    }

    if (Array.isArray(expectedChunkHashes) && expectedChunkHashes.length === totalChunks) {
      const expectedChunkHash = expectedChunkHashes[chunkIdx];
      if (expectedChunkHash) {
        if (!storedChunkHash || storedChunkHash !== expectedChunkHash) {
          return c.json({
            error: `Chunk cryptographic hash mismatch at index ${chunkIdx}`,
            chunk_index: chunkIdx,
            expected_hash: expectedChunkHash,
            stored_hash: storedChunkHash
          }, 400);
        }
      }
    }
  }

  // Validate total byte length if recorded in manifest
  if (expectedTotalBytes > 0 && totalReconstructedBytes > 0 && expectedTotalBytes !== totalReconstructedBytes) {
    return c.json({
      error: 'Total uploaded byte length mismatch',
      expected_bytes: expectedTotalBytes,
      actual_bytes: totalReconstructedBytes
    }, 400);
  }

  // Update manifest status to verified
  await queryTurso(c, `
    UPDATE user_manga_upload_manifests
    SET status = 'verified', verified_at = ?
    WHERE user_id = ? AND book_id = ? AND generation_id = ?
  `, [Math.floor(Date.now() / 1000), userId, bookId, generationId]);

  return c.json({
    ok: true,
    verified: true,
    book_id: bookId,
    generation_id: generationId,
    file_hash: expectedHash,
    total_chunks: totalChunks
  });
});

app.get('/api/user/manga/:book_id/chunk/:chunk_index', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param('book_id');
  const chunkIndex = parseInt(c.req.param('chunk_index'), 10);
  const generationId = c.req.query('generation_id') || c.req.query('generationId') || null;

  await initTursoSchema(c);

  let sql = `
    SELECT chunk_data, total_chunks, generation_id, chunk_hash FROM user_manga_chunks
    WHERE user_id = ? AND book_id = ? AND chunk_index = ?
  `;
  const args = [userId, bookId, chunkIndex];
  if (generationId) {
    sql += ` AND (generation_id = ? OR generation_id = '' OR generation_id IS NULL)`;
    args.push(generationId);
  }

  const res = await queryTurso(c, sql, args);
  const row = res?.rows?.[0];
  if (!row) {
    return c.json({ error: 'Chunk not found' }, 404);
  }
  return c.json({
    ok: true,
    book_id: bookId,
    chunk_index: chunkIndex,
    total_chunks: Number(row[1]?.value ?? row[1]),
    chunk_data: row[0]?.value ?? row[0],
    generation_id: row[2]?.value ?? row[2] ?? null,
    chunk_hash: row[3]?.value ?? row[3] ?? null
  });
});

app.post('/api/user/manga/:book_id/chunk', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param('book_id');
  const body = await c.req.json();
  const chunkIndex = parseInt(body.chunk_index, 10);
  const totalChunks = parseInt(body.total_chunks, 10);
  const chunkData = body.chunk_data || '';
  const generationId = String(body.generation_id || body.generationId || '');
  const expectedChunkHash = String(body.chunk_hash || body.chunkHash || '');

  if (isNaN(chunkIndex) || isNaN(totalChunks) || !chunkData || totalChunks <= 0 || chunkIndex < 0 || chunkIndex >= totalChunks) {
    return c.json({ error: 'Invalid chunk payload: out of bounds or empty' }, 400);
  }

  await initTursoSchema(c);

  // Validate generation match if active manifest exists
  if (generationId) {
    const manifestRes = await queryTurso(c, `
      SELECT generation_id, total_chunks, chunk_hashes FROM user_manga_upload_manifests
      WHERE user_id = ? AND book_id = ?
      ORDER BY created_at DESC LIMIT 1
    `, [userId, bookId]);
    const manifestRow = manifestRes?.rows?.[0];
    if (manifestRow) {
      const activeGen = String(manifestRow[0]?.value ?? manifestRow[0]);
      if (activeGen && activeGen !== generationId) {
        return c.json({ error: 'Upload generation mismatch: chunk belongs to outdated generation', active_generation: activeGen, received_generation: generationId }, 409);
      }
    }
  }

  // Cryptographic checksum verification of chunk binary
  let computedChunkHash = '';
  try {
    const binaryStr = atob(chunkData);
    const buf = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i++) buf[i] = binaryStr.charCodeAt(i);
    const digest = await crypto.subtle.digest('SHA-256', buf);
    computedChunkHash = Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  } catch (_) {
    return c.json({ error: 'Failed to decode base64 chunk data' }, 400);
  }

  if (expectedChunkHash && expectedChunkHash !== computedChunkHash) {
    return c.json({ error: 'Chunk cryptographic checksum mismatch', expected: expectedChunkHash, actual: computedChunkHash }, 400);
  }

  await queryTurso(c, `
    INSERT INTO user_manga_chunks (user_id, book_id, chunk_index, total_chunks, chunk_data, created_at, generation_id, chunk_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, book_id, chunk_index) DO UPDATE SET
      total_chunks = excluded.total_chunks,
      chunk_data = excluded.chunk_data,
      created_at = excluded.created_at,
      generation_id = excluded.generation_id,
      chunk_hash = excluded.chunk_hash
  `, [userId, bookId, chunkIndex, totalChunks, chunkData, Math.floor(Date.now() / 1000), generationId, computedChunkHash]);

  return c.json({
    ok: true,
    book_id: bookId,
    chunk_index: chunkIndex,
    total_chunks: totalChunks,
    generation_id: generationId,
    chunk_hash: computedChunkHash
  });
});

// Progress and Annotations Outbox Sync Endpoints
app.post('/api/user/manga/:book_id/progress', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param('book_id');
  const body = await c.req.json();
  const pageNumber = Number(body.page || body.page_number || body.currentPage || 1);
  const chapterNumber = Number(body.chapter || body.chapter_number || 1);
  const completed = body.completed ? 1 : 0;
  const lastReadAt = Number(body.last_read_at || body.lastReadAt || Math.floor(Date.now() / 1000));
  const bubbleDisplay = body.bubble_display || body.bubbleDisplay || null;

  await initTursoSchema(c);
  await queryTurso(c, `
    INSERT INTO user_manga_progress (user_id, manga_id, chapter_number, page_number, completed, last_read_at, bubble_display)
    VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, 'show'))
    ON CONFLICT (user_id, manga_id, chapter_number) DO UPDATE SET
      page_number = excluded.page_number,
      completed = excluded.completed,
      last_read_at = excluded.last_read_at,
      bubble_display = COALESCE(excluded.bubble_display, user_manga_progress.bubble_display, 'show')
    WHERE excluded.last_read_at >= user_manga_progress.last_read_at OR user_manga_progress.last_read_at IS NULL
  `, [userId, bookId, chapterNumber, pageNumber, completed, lastReadAt, bubbleDisplay]);

  return c.json({ ok: true, book_id: bookId, page_number: pageNumber, completed, last_read_at: lastReadAt, bubble_display: bubbleDisplay || 'show' });
});

app.post('/api/user/manga/:book_id/annotations', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param('book_id');
  const body = await c.req.json();
  const pageNumber = Number(body.page_number || body.pageNum || 1);
  const dataJson = Array.isArray(body.strokes) ? JSON.stringify(body.strokes) : String(body.data_json || body.strokes || '[]');
  const updatedAt = Number(body.updated_at || body.updatedAt || Math.floor(Date.now() / 1000));

  await initTursoSchema(c);
  await queryTurso(c, `
    INSERT INTO user_manga_annotations (user_id, book_id, page_number, data_json, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (user_id, book_id, page_number) DO UPDATE SET
      data_json = excluded.data_json,
      updated_at = excluded.updated_at
    WHERE excluded.updated_at >= user_manga_annotations.updated_at OR user_manga_annotations.updated_at IS NULL
  `, [userId, bookId, pageNumber, dataJson, updatedAt]);

  return c.json({ ok: true, book_id: bookId, page_number: pageNumber, updated_at: updatedAt });
});

app.get('/api/user/manga/:book_id/annotations', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param('book_id');
  await initTursoSchema(c);
  const res = await queryTurso(c, `
    SELECT page_number, data_json, updated_at FROM user_manga_annotations
    WHERE user_id = ? AND book_id = ?
    ORDER BY page_number ASC
  `, [userId, bookId]);
  const rows = res?.rows || [];
  const annotations = rows.map(r => {
    let strokes = [];
    try {
      const parsed = JSON.parse(String((r[1]?.value ?? r[1]) || '[]'));
      if (Array.isArray(parsed)) strokes = parsed;
    } catch (_) { }
    return {
      page_number: Number(r[0]?.value ?? r[0]),
      strokes,
      updated_at: Number((r[2]?.value ?? r[2]) || 0)
    };
  });
  return c.json({ ok: true, book_id: bookId, annotations });
});

app.delete('/api/user/manga/:book_id/annotations/:page_number', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param('book_id');
  const pageNumber = Number(c.req.param('page_number'));
  await initTursoSchema(c);
  await queryTurso(c, `
    DELETE FROM user_manga_annotations
    WHERE user_id = ? AND book_id = ? AND page_number = ?
  `, [userId, bookId, pageNumber]);
  return c.json({ ok: true, book_id: bookId, page_number: pageNumber });
});

app.get('/api/user/notes/notebooks', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  await initTursoSchema(c);
  const res = await queryTurso(c, `
    SELECT notebook_id, title, template, page_count, has_pdf, pdf_filename, pdf_size, updated_at, folder_id
    FROM user_notes_notebooks
    WHERE user_id = ?
    ORDER BY updated_at DESC
  `, [userId]);
  const rows = res?.rows || [];
  const notebooks = rows.map(r => ({
    id: String(r[0]?.value ?? r[0]),
    title: String(r[1]?.value ?? r[1] ?? 'Untitled Note'),
    template: String(r[2]?.value ?? r[2] ?? 'lined'),
    pageCount: Number(r[3]?.value ?? r[3] ?? 1),
    hasPdf: Boolean(Number(r[4]?.value ?? r[4] ?? 0)),
    pdfFilename: String(r[5]?.value ?? r[5] ?? ''),
    pdfSize: Number(r[6]?.value ?? r[6] ?? 0),
    updatedAt: (() => { const v = Number(r[7]?.value ?? r[7] ?? 0); return v > 0 && v < 1e12 ? v * 1000 : v; })(),
    folderId: (r[8]?.value ?? r[8]) ? String(r[8]?.value ?? r[8]) : null
  }));
  return c.json({ ok: true, notebooks });
});

app.post('/api/user/notes/notebooks', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  const notebookId = String(body?.id || body?.notebook_id || '').trim();
  if (!notebookId) return c.json({ error: 'notebook_id required' }, 400);
  const rawTsInput = Number(body?.updated_at ?? body?.updatedAt ?? Date.now());
  const rawTs = Number.isFinite(rawTsInput) ? rawTsInput : Date.now();
  const updatedAtMs = rawTs > 0 && rawTs < 1e12 ? rawTs * 1000 : Math.floor(rawTs);
  const rawPageCount = Number(body?.pageCount ?? body?.page_count ?? 1);
  const pageCount = Number.isFinite(rawPageCount) ? Math.max(1, Math.floor(rawPageCount)) : 1;
  const folderIdRaw = body?.folderId !== undefined ? body.folderId : body?.folder_id;
  const folderId = folderIdRaw ? String(folderIdRaw) : null;
  await initTursoSchema(c);
  await queryTurso(c, `
    INSERT INTO user_notes_notebooks (
      user_id, notebook_id, title, template, page_count, folder_id, has_pdf, pdf_filename, pdf_size, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, notebook_id) DO UPDATE SET
      title = excluded.title,
      template = excluded.template,
      page_count = excluded.page_count,
      folder_id = excluded.folder_id,
      has_pdf = excluded.has_pdf,
      pdf_filename = excluded.pdf_filename,
      pdf_size = excluded.pdf_size,
      updated_at = excluded.updated_at
    WHERE excluded.updated_at >= user_notes_notebooks.updated_at OR user_notes_notebooks.updated_at IS NULL
  `, [
    userId,
    notebookId,
    String(body?.title || 'Untitled Note'),
    String(body?.template || 'lined'),
    pageCount,
    folderId,
    body?.hasPdf || body?.has_pdf ? 1 : 0,
    String(body?.pdfFilename || body?.pdf_filename || ''),
    Number(body?.pdfSize || body?.pdf_size || 0) || 0,
    updatedAtMs
  ]);
  return c.json({ ok: true, id: notebookId, updated_at: updatedAtMs });
});

app.delete('/api/user/notes/notebooks/:notebook_id', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const notebookId = c.req.param('notebook_id');
  await initTursoSchema(c);
  await executeTursoTransaction(c, [
    { sql: `DELETE FROM user_notes_notebooks WHERE user_id = ? AND notebook_id = ?`, args: [userId, notebookId] },
    { sql: `DELETE FROM user_notes_pages WHERE user_id = ? AND notebook_id = ?`, args: [userId, notebookId] },
    { sql: `DELETE FROM user_manga_chunks WHERE user_id = ? AND book_id = ?`, args: [userId, `note_${notebookId}`] },
    { sql: `DELETE FROM user_manga_upload_manifests WHERE user_id = ? AND book_id = ?`, args: [userId, `note_${notebookId}`] }
  ]);
  return c.json({ ok: true, id: notebookId });
});

app.get('/api/user/notes/:notebook_id/pages', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const notebookId = c.req.param('notebook_id');
  await initTursoSchema(c);
  const res = await queryTurso(c, `
    SELECT page_number, template, data_json, updated_at
    FROM user_notes_pages
    WHERE user_id = ? AND notebook_id = ?
    ORDER BY page_number ASC
  `, [userId, notebookId]);
  const rows = res?.rows || [];
  const pages = rows.map(r => {
    let data = { strokes: [], textBoxes: [], stickyNotes: [], bookmarked: false };
    try {
      const parsed = JSON.parse(String((r[2]?.value ?? r[2]) || '{}'));
      if (parsed && typeof parsed === 'object') {
        data = {
          strokes: Array.isArray(parsed.strokes) ? parsed.strokes : [],
          textBoxes: Array.isArray(parsed.textBoxes) ? parsed.textBoxes : [],
          stickyNotes: Array.isArray(parsed.stickyNotes) ? parsed.stickyNotes : [],
          bookmarked: Boolean(parsed.bookmarked)
        };
      }
    } catch (_) { }
    return {
      pageNum: Number(r[0]?.value ?? r[0]),
      template: String(r[1]?.value ?? r[1] ?? 'lined'),
      strokes: data.strokes,
      textBoxes: data.textBoxes,
      stickyNotes: data.stickyNotes,
      bookmarked: data.bookmarked,
      updatedAt: (() => { const v = Number(r[3]?.value ?? r[3] ?? 0); return v > 0 && v < 1e12 ? v * 1000 : v; })()
    };
  });
  return c.json({ ok: true, notebook_id: notebookId, pages });
});

app.post('/api/user/notes/:notebook_id/pages', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const notebookId = c.req.param('notebook_id');
  const body = await c.req.json().catch(() => ({}));
  const rawPageNum = Number(body?.pageNum ?? body?.page_number ?? 1);
  const pageNumber = Number.isFinite(rawPageNum) ? Math.max(1, Math.floor(rawPageNum)) : 1;
  const template = String(body?.template || 'lined');
  let dataJson;
  if (typeof body?.data_json === 'string') {
    try {
      JSON.parse(body.data_json);
      dataJson = body.data_json;
    } catch {
      return c.json({ error: 'Invalid data_json' }, 400);
    }
  } else {
    dataJson = JSON.stringify({
      strokes: Array.isArray(body?.strokes) ? body.strokes : [],
      textBoxes: Array.isArray(body?.textBoxes) ? body.textBoxes : [],
      stickyNotes: Array.isArray(body?.stickyNotes) ? body.stickyNotes : [],
      bookmarked: Boolean(body?.bookmarked)
    });
  }
  const rawTsInput = Number(body?.updated_at ?? body?.updatedAt ?? Date.now());
  const rawTs = Number.isFinite(rawTsInput) ? rawTsInput : Date.now();
  const updatedAtMs = rawTs > 0 && rawTs < 1e12 ? rawTs * 1000 : Math.floor(rawTs);
  const rawPageCount = Number(body?.pageCount ?? body?.page_count ?? 1);
  const pageCount = Number.isFinite(rawPageCount) ? Math.max(1, Math.floor(rawPageCount)) : 1;
  await initTursoSchema(c);
  await queryTurso(c, `
    INSERT INTO user_notes_pages (user_id, notebook_id, page_number, template, data_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, notebook_id, page_number) DO UPDATE SET
      template = excluded.template,
      data_json = excluded.data_json,
      updated_at = excluded.updated_at
    WHERE excluded.updated_at >= user_notes_pages.updated_at OR user_notes_pages.updated_at IS NULL
  `, [userId, notebookId, pageNumber, template, dataJson, updatedAtMs]);
  return c.json({ ok: true, notebook_id: notebookId, page_number: pageNumber, updated_at: updatedAtMs });
});

app.delete('/api/user/notes/:notebook_id/pages/:page_number', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const notebookId = c.req.param('notebook_id');
  const rawPageNum = Number(c.req.param('page_number') ?? 1);
  const pageNumber = Number.isFinite(rawPageNum) ? Math.max(1, Math.floor(rawPageNum)) : 1;
  await initTursoSchema(c);
  await queryTurso(c, `
    DELETE FROM user_notes_pages
    WHERE user_id = ? AND notebook_id = ? AND page_number = ?
  `, [userId, notebookId, pageNumber]);
  return c.json({ ok: true, notebook_id: notebookId, page_number: pageNumber });
});

app.get('/api/user/notes/folders', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  await initTursoSchema(c);
  const res = await queryTurso(c, `
    SELECT folder_id, name, parent_id, color, updated_at
    FROM user_notes_folders
    WHERE user_id = ?
    ORDER BY name ASC
  `, [userId]);
  const rows = res?.rows || [];
  const folders = rows.map(r => ({
    id: String(r[0]?.value ?? r[0]),
    name: String(r[1]?.value ?? r[1] ?? 'Folder'),
    parentId: (r[2]?.value ?? r[2]) ? String(r[2]?.value ?? r[2]) : null,
    color: String(r[3]?.value ?? r[3] ?? 'ink'),
    updatedAt: (() => { const v = Number(r[4]?.value ?? r[4] ?? 0); return v > 0 && v < 1e12 ? v * 1000 : v; })()
  }));
  return c.json({ ok: true, folders });
});

app.post('/api/user/notes/folders', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  const folderId = String(body?.id || body?.folder_id || '').trim();
  if (!folderId) return c.json({ error: 'folder_id required' }, 400);
  const parentIdRaw = body?.parentId !== undefined ? body.parentId : body?.parent_id;
  const parentId = parentIdRaw ? String(parentIdRaw) : null;
  const rawTsInput = Number(body?.updated_at ?? body?.updatedAt ?? Date.now());
  const rawTs = Number.isFinite(rawTsInput) ? rawTsInput : Date.now();
  const updatedAtMs = rawTs > 0 && rawTs < 1e12 ? rawTs * 1000 : Math.floor(rawTs);
  const rawPageCount = Number(body?.pageCount ?? body?.page_count ?? 1);
  const pageCount = Number.isFinite(rawPageCount) ? Math.max(1, Math.floor(rawPageCount)) : 1;
  await initTursoSchema(c);
  await queryTurso(c, `
    INSERT INTO user_notes_folders (user_id, folder_id, name, parent_id, color, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, folder_id) DO UPDATE SET
      name = excluded.name,
      parent_id = excluded.parent_id,
      color = excluded.color,
      updated_at = excluded.updated_at
    WHERE excluded.updated_at >= user_notes_folders.updated_at OR user_notes_folders.updated_at IS NULL
  `, [
    userId,
    folderId,
    String(body?.name || 'Folder'),
    parentId,
    String(body?.color || 'ink'),
    updatedAtMs
  ]);
  return c.json({ ok: true, id: folderId, updated_at: updatedAtMs });
});

app.delete('/api/user/notes/folders/:folder_id', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const folderId = c.req.param('folder_id');
  await initTursoSchema(c);
  const curRes = await queryTurso(c, `
    SELECT parent_id FROM user_notes_folders WHERE user_id = ? AND folder_id = ?
  `, [userId, folderId]);
  const parentCell = curRes?.rows?.[0]?.[0];
  const rawParent = (parentCell?.value ?? parentCell) ? String(parentCell?.value ?? parentCell) : null;
  const fallbackParent = rawParent && rawParent !== folderId ? rawParent : null;
  await executeTursoTransaction(c, [
    { sql: `UPDATE user_notes_folders SET parent_id = ? WHERE user_id = ? AND parent_id = ?`, args: [fallbackParent, userId, folderId] },
    { sql: `UPDATE user_notes_notebooks SET folder_id = ? WHERE user_id = ? AND folder_id = ?`, args: [fallbackParent, userId, folderId] },
    { sql: `DELETE FROM user_notes_folders WHERE user_id = ? AND folder_id = ?`, args: [userId, folderId] }
  ]);
  return c.json({ ok: true, id: folderId, parentId: fallbackParent });
});

app.delete('/api/user/manga/:book_id/chunks', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param('book_id');
  await initTursoSchema(c);
  await queryTurso(c, `DELETE FROM user_manga_chunks WHERE user_id = ? AND book_id = ?`, [userId, bookId]);
  await queryTurso(c, `DELETE FROM user_manga_upload_manifests WHERE user_id = ? AND book_id = ?`, [userId, bookId]);
  return c.json({ ok: true, book_id: bookId });
});

app.post('/api/user/manga/upload', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  const bookId = String(body?.book_id || '').trim();
  if (!bookId) return c.json({ error: 'book_id required' }, 400);
  await initTursoSchema(c);
  const nowSec = Math.floor(Date.now() / 1000);
  await queryTurso(c, `
    INSERT INTO user_manga_books (
      user_id, book_id, title, filename, file_type, size, total_pages, uploaded_at, cover_url, file_data
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, book_id) DO UPDATE SET
      title = CASE WHEN excluded.title != '' THEN excluded.title ELSE user_manga_books.title END,
      filename = CASE WHEN excluded.filename != '' THEN excluded.filename ELSE user_manga_books.filename END,
      file_type = CASE WHEN excluded.file_type != '' THEN excluded.file_type ELSE user_manga_books.file_type END,
      size = CASE WHEN excluded.size > 0 THEN excluded.size ELSE user_manga_books.size END,
      total_pages = CASE WHEN excluded.total_pages > 0 THEN excluded.total_pages ELSE user_manga_books.total_pages END,
      uploaded_at = excluded.uploaded_at,
      cover_url = CASE WHEN excluded.cover_url != '' THEN excluded.cover_url ELSE user_manga_books.cover_url END,
      file_data = CASE WHEN excluded.file_data != '' THEN excluded.file_data ELSE user_manga_books.file_data END
  `, [
    userId,
    bookId,
    String(body?.title || 'Untitled Manga'),
    String(body?.filename || ''),
    String(body?.file_type || 'cbz'),
    Number(body?.size || 0) || 0,
    Number(body?.total_pages || 1) || 1,
    nowSec,
    String(body?.cover_url || ''),
    String(body?.file_data || '')
  ]);
  return c.json({ ok: true, book_id: bookId });
});

app.get('/api/user/manga/:book_id/file', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param('book_id');
  await initTursoSchema(c);
  const res = await queryTurso(
    c,
    `SELECT file_data, filename, file_type FROM user_manga_books WHERE user_id = ? AND book_id = ? LIMIT 1`,
    [userId, bookId]
  );
  const row = res.rows?.[0];
  const rawData = row ? String(_cellVal(row[0], '') || '') : '';
  if (!rawData) return c.json({ error: 'Manga file not found' }, 404);
  const b64 = rawData.includes(',') ? rawData.split(',', 2)[1] : rawData;
  const binStr = atob(b64);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
  const fType = String(_cellVal(row[2], 'cbz') || 'cbz').toLowerCase();
  const contentType = fType === 'pdf' ? 'application/pdf' : 'application/octet-stream';
  return new Response(bytes, { status: 200, headers: { 'Content-Type': contentType } });
});

app.get('/api/user/manga/library-state', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  await initTursoSchema(c);
  await queryTurso(c, `CREATE TABLE IF NOT EXISTS user_manga_library_state (user_id TEXT PRIMARY KEY, folders_json TEXT, bookmarks_json TEXT, updated_at INTEGER)`);
  const res = await queryTurso(c, `SELECT folders_json, bookmarks_json, updated_at FROM user_manga_library_state WHERE user_id = ?`, [userId]);
  const r = res?.rows?.[0];
  if (!r) return c.json({ ok: true, folders: [], bookmarks: {}, updated_at: 0 });
  return c.json({
    ok: true,
    folders: JSON.parse(String((r[0]?.value ?? r[0]) || '[]')),
    bookmarks: JSON.parse(String((r[1]?.value ?? r[1]) || '{}')),
    updated_at: Number((r[2]?.value ?? r[2]) || 0)
  });
});

app.post('/api/user/manga/library-state', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  const foldersJson = JSON.stringify(Array.isArray(body?.folders) ? body.folders : []);
  const bookmarksJson = JSON.stringify(body?.bookmarks && typeof body.bookmarks === 'object' ? body.bookmarks : {});
  const updatedAt = Math.floor(Date.now() / 1000);
  await initTursoSchema(c);
  await queryTurso(c, `CREATE TABLE IF NOT EXISTS user_manga_library_state (user_id TEXT PRIMARY KEY, folders_json TEXT, bookmarks_json TEXT, updated_at INTEGER)`);
  await queryTurso(c, `
    INSERT INTO user_manga_library_state (user_id, folders_json, bookmarks_json, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT (user_id) DO UPDATE SET
      folders_json = excluded.folders_json,
      bookmarks_json = excluded.bookmarks_json,
      updated_at = excluded.updated_at
  `, [userId, foldersJson, bookmarksJson, updatedAt]);
  return c.json({ ok: true, updated_at: updatedAt });
});

app.delete('/api/user/manga/:book_id', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param('book_id');
  await initTursoSchema(c);
  await executeTursoTransaction(c, [
    { sql: `DELETE FROM user_manga_books WHERE user_id = ? AND book_id = ?`, args: [userId, bookId] },
    { sql: `DELETE FROM user_manga_progress WHERE user_id = ? AND manga_id = ?`, args: [userId, bookId] },
    { sql: `DELETE FROM user_manga_annotations WHERE user_id = ? AND book_id = ?`, args: [userId, bookId] },
    { sql: `DELETE FROM user_manga_ocr_pages WHERE user_id = ? AND book_id = ?`, args: [userId, bookId] },
    { sql: `DELETE FROM user_manga_chunks WHERE user_id = ? AND book_id = ?`, args: [userId, bookId] },
    { sql: `DELETE FROM user_manga_upload_manifests WHERE user_id = ? AND book_id = ?`, args: [userId, bookId] }
  ]);
  return c.json({ ok: true, deleted: true, book_id: bookId });
});

// Pre-baked Manga OCR Endpoints
app.post('/api/user/manga/ocr/batch', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json();
  const bookId = body.book_id || body.bookId;
  const pages = body.pages;

  if (!bookId || !Array.isArray(pages)) {
    return c.json({ error: 'Invalid payload: book_id and pages array required' }, 400);
  }

  await initTursoSchema(c);
  const now = Math.floor(Date.now() / 1000);
  for (const p of pages) {
    const pageNum = Number(p.page_number ?? p.page ?? 1);
    const bubblesJson = typeof p.bubbles === 'object' ? JSON.stringify(p.bubbles) : (typeof p === 'object' ? JSON.stringify(p) : '[]');
    await queryTurso(c, `
      INSERT INTO user_manga_ocr_pages (user_id, book_id, page_number, bubbles_json, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (user_id, book_id, page_number) DO UPDATE SET
        bubbles_json = excluded.bubbles_json,
        updated_at = excluded.updated_at
    `, [userId, bookId, pageNum, bubblesJson, now]);
  }

  return c.json({ ok: true, book_id: bookId, count: pages.length });
});

app.get('/api/user/manga/ocr/:book_id', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param('book_id');

  await initTursoSchema(c);
  const res = await queryTurso(c, `
    SELECT page_number, bubbles_json, updated_at FROM user_manga_ocr_pages
    WHERE user_id = ? AND book_id = ?
    ORDER BY page_number ASC
  `, [userId, bookId]);

  const rows = res?.rows || [];
  const pages = rows.map(r => {
    let bubbles = [];
    try {
      const raw = String((r[1]?.value ?? r[1]) || '[]');
      const parsed = JSON.parse(raw);
      bubbles = Array.isArray(parsed) ? parsed : (parsed?.bubbles || []);
    } catch (_) { }
    return {
      page_number: Number(r[0]?.value ?? r[0]),
      bubbles,
      updated_at: Number((r[2]?.value ?? r[2]) || 0)
    };
  });

  return c.json({ ok: true, book_id: bookId, pages });
});

app.delete('/api/user/manga/ocr/:book_id', async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized' }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param('book_id');

  await initTursoSchema(c);
  await queryTurso(c, `DELETE FROM user_manga_ocr_pages WHERE user_id = ? AND book_id = ?`, [userId, bookId]);
  return c.json({ ok: true, book_id: bookId });
});

// ---------------------------------------------------------------------------
// Direct Edge Anime Tracker Endpoints (Turso libSQL — avoids Render JWT mismatch/cold-start)
// ---------------------------------------------------------------------------
function _isTestFixtureSeries(name) {
  const s = String(name || '').trim().toLowerCase();
  return !s || s === 'test-series' || s === 'test-anime' || s.startsWith('test_') || s.startsWith('test-') || s.startsWith('mock-');
}

function _cellVal(cell, fallback = null) {
  if (cell === null || cell === undefined) return fallback;
  if (typeof cell === 'object' && 'value' in cell) return cell.value ?? fallback;
  return cell;
}

app.get('/api/link/series', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const mediaFilter = (c.req.query('media_type') || '').trim().toLowerCase();
  const includeUnmined = c.req.query('include_unmined') === 'true';

  await initTursoSchema(c);
  const progRes = await queryTurso(c, `
    SELECT
      p.series_id, p.episode_number, p.last_position_ms, p.duration_ms,
      p.completed, p.mined_card_count, p.last_watched_at, p.poster_url,
      p.series_title, p.title_native, p.title_english, p.synopsis, p.media_type,
      COALESCE(NULLIF(p.cue_hash, ''), c.cue_hash, '') AS cue_hash,
      CASE WHEN c.cue_hash IS NOT NULL THEN 1 ELSE 0 END AS has_cues,
      COALESCE(c.known_pct, 0.0) AS known_pct,
      COALESCE(c.title, '') AS cue_title,
      COALESCE(p.source_url, '') AS source_url,
      COALESCE(p.total_episodes, 0) AS total_episodes
    FROM user_anime_progress p
    LEFT JOIN user_episode_cues c
      ON c.user_id = p.user_id
      AND (
        (p.cue_hash != '' AND c.cue_hash = p.cue_hash)
        OR (c.series = p.series_id AND c.episode_number = p.episode_number)
      )
    WHERE p.user_id = ?
    ORDER BY p.last_watched_at DESC
  `, [userId]);

  const seriesMap = new Map();
  const seenCues = new Set();

  for (const r of (progRes?.rows || [])) {
    const seriesId = String(_cellVal(r[0], ''));
    const epNum = Number(_cellVal(r[1], 1)) || 1;
    const lastPos = Number(_cellVal(r[2], 0)) || 0;
    const durMs = Number(_cellVal(r[3], 0)) || 0;
    const completed = Boolean(Number(_cellVal(r[4], 0)));
    const minedCount = Number(_cellVal(r[5], 0)) || 0;
    const lastWatched = Number(_cellVal(r[6], 0)) || 0;
    const posterUrl = String(_cellVal(r[7], '') || '');
    const seriesTitle = String(_cellVal(r[8], '') || '');
    const titleNative = String(_cellVal(r[9], '') || '');
    const titleEnglish = String(_cellVal(r[10], '') || '');
    const synopsis = String(_cellVal(r[11], '') || '');
    const mediaType = String(_cellVal(r[12], 'anime') || 'anime');
    const cueHash = String(_cellVal(r[13], '') || '');
    const hasCues = Boolean(Number(_cellVal(r[14], 0)));
    const knownPct = Number(_cellVal(r[15], 0)) || 0;
    const cueTitle = String(_cellVal(r[16], '') || '');
    const sourceUrl = String(_cellVal(r[17], '') || '');
    const totalEpisodes = Number(_cellVal(r[18], 0)) || 0;

    if (_isTestFixtureSeries(seriesId) && _isTestFixtureSeries(seriesTitle)) continue;
    const rawName = seriesTitle || seriesId || 'Anime';
    const _getSeasonToken = (name) => {
      const s = String(name || '');
      const m = s.match(/(?:season\s*(\d+)|\bs(\d+)\b|(\d+)(?:st|nd|rd|th)\s*season|\bpart\s*(\d+)|\bcour\s*(\d+)|第?\s*(\d+)\s*期|\b(ova|movie|special)\b)/i);
      if (m) {
        if (m[7]) return m[7].toLowerCase();
        const n = Number(m[1] || m[2] || m[3] || m[4] || m[5] || m[6] || 0);
        if (n === 1) return '';
        if (n > 1) return `s${n}`;
      }
      const bangMatch = s.match(/(!{2,})\s*$/);
      if (bangMatch) return `s${bangMatch[1].length}`;
      if (/\bII\b/.test(s)) return 's2';
      if (/\bIII\b/.test(s)) return 's3';
      if (/\bIV\b/.test(s)) return 's4';
      return '';
    };
    const rowSeason = _getSeasonToken(rawName) || _getSeasonToken(seriesId) || _getSeasonToken(titleEnglish);
    let targetGroup = null;
    if (posterUrl) {
      for (const g of seriesMap.values()) {
        const gSeason = _getSeasonToken(g.series) || _getSeasonToken(g.title_english);
        if (g.poster_url && g.poster_url === posterUrl && gSeason === rowSeason) {
          targetGroup = g;
          break;
        }
      }
    }
    if (!targetGroup) {
      const candidateSlugs = [rawName, seriesId, titleEnglish, titleNative].map(_normSeriesSlug).filter(Boolean);
      for (const g of seriesMap.values()) {
        const gSeason = _getSeasonToken(g.series) || _getSeasonToken(g.title_english);
        if (gSeason !== rowSeason) continue;
        const gSlugs = [g.series, g.title_english, g.title_native].map(_normSeriesSlug).filter(Boolean);
        if (candidateSlugs.some(cs => gSlugs.includes(cs))) {
          targetGroup = g;
          break;
        }
      }
    }
    if (!targetGroup) {
      const isJpOnly = /[\u3040-\u30ff\u4e00-\u9fff]/.test(rawName) && !/[a-zA-Z]/.test(rawName);
      targetGroup = {
        series: rawName,
        title_english: titleEnglish || (!isJpOnly ? rawName : ''),
        title_native: titleNative || (isJpOnly ? rawName : ''),
        media_type: mediaType,
        poster_url: posterUrl,
        synopsis,
        total_episodes: totalEpisodes > 0 ? totalEpisodes : null,
        episodes: [],
      };
      seriesMap.set(rawName, targetGroup);
    } else {
      const isJpOnly = /[\u3040-\u30ff\u4e00-\u9fff]/.test(rawName) && !/[a-zA-Z]/.test(rawName);
      if (!targetGroup.poster_url && posterUrl) targetGroup.poster_url = posterUrl;
      if (!targetGroup.synopsis && synopsis) targetGroup.synopsis = synopsis;
      if (!targetGroup.total_episodes && totalEpisodes > 0) targetGroup.total_episodes = totalEpisodes;
      if (isJpOnly && !targetGroup.title_native) targetGroup.title_native = rawName;
      if (!isJpOnly && !targetGroup.title_english) targetGroup.title_english = titleEnglish || rawName;
      if (titleNative && !targetGroup.title_native) targetGroup.title_native = titleNative;
      if (titleEnglish && !targetGroup.title_english) targetGroup.title_english = titleEnglish;
    }

    const actualHash = cueHash || `${seriesId}_ep${epNum}`;
    if (actualHash) seenCues.add(actualHash);
    const epObj = {
      hash: actualHash,
      title: cueTitle || `Episode ${epNum}`,
      site: 'generic',
      known_pct: knownPct,
      last_position_ms: lastPos,
      duration_ms: durMs,
      mined: minedCount,
      minutes: Math.round((lastPos / 60000) * 10) / 10,
      ts: lastWatched ? String(lastWatched) : '',
      completed,
      last_watched_at: lastWatched,
      has_cues: hasCues || Boolean(cueHash),
      episode_number: epNum,
      source_url: sourceUrl,
    };
    const existingEp = targetGroup.episodes.find(e => e.episode_number === epNum);
    if (existingEp) {
      existingEp.last_position_ms = Math.max(existingEp.last_position_ms || 0, epObj.last_position_ms);
      existingEp.duration_ms = Math.max(existingEp.duration_ms || 0, epObj.duration_ms);
      existingEp.mined = Math.max(existingEp.mined || 0, epObj.mined);
      existingEp.completed = Boolean(existingEp.completed || epObj.completed);
      existingEp.has_cues = Boolean(existingEp.has_cues || epObj.has_cues);
      if (!existingEp.source_url && epObj.source_url) existingEp.source_url = epObj.source_url;
      if (!existingEp.known_pct && epObj.known_pct) existingEp.known_pct = epObj.known_pct;
      if (epObj.last_watched_at > (existingEp.last_watched_at || 0)) {
        existingEp.last_watched_at = epObj.last_watched_at;
        existingEp.ts = epObj.ts;
      }
    } else {
      targetGroup.episodes.push(epObj);
    }
  }

  const _cueSeasonToken = (name) => {
    const s = String(name || '');
    const m = s.match(/(?:season\s*(\d+)|\bs(\d+)\b|(\d+)(?:st|nd|rd|th)\s*season|\bpart\s*(\d+)|\bcour\s*(\d+)|第?\s*(\d+)\s*期|\b(ova|movie|special)\b)/i);
    if (m) {
      if (m[7]) return m[7].toLowerCase();
      const n = Number(m[1] || m[2] || m[3] || m[4] || m[5] || m[6] || 0);
      if (n === 1) return '';
      if (n > 1) return `s${n}`;
    }
    const bangMatch = s.match(/(!{2,})\s*$/);
    if (bangMatch) return `s${bangMatch[1].length}`;
    if (/\bII\b/.test(s)) return 's2';
    if (/\bIII\b/.test(s)) return 's3';
    if (/\bIV\b/.test(s)) return 's4';
    return '';
  };
  const slugToKey = new Map();
  for (const [k, g] of seriesMap.entries()) {
    const s = _normSeriesSlug(g?.series || k);
    const tok = _cueSeasonToken(g?.series || k);
    if (s) slugToKey.set(`${s}::${tok}`, k);
  }
  try {
    const cuesRes = await queryTurso(c, `
      SELECT cue_hash, title, series, episode_number, site, media_type, duration_ms, known_pct, updated_at, mined_words_json, source_url
      FROM user_episode_cues
      WHERE user_id = ?
      ORDER BY updated_at DESC
    `, [userId]);
    for (const r of (cuesRes?.rows || [])) {
      const cHash = String(_cellVal(r[0], '') || '');
      if (!cHash || seenCues.has(cHash)) continue;
      const sName = String(_cellVal(r[2], '') || 'Anime');
      if (_isTestFixtureSeries(sName)) continue;
      const epNum = Number(_cellVal(r[3], 1)) || 1;
      const site = String(_cellVal(r[4], 'generic') || 'generic');
      const mediaType = String(_cellVal(r[5], 'anime') || 'anime');
      const durMs = Number(_cellVal(r[6], 0)) || 0;
      const knownPct = Number(_cellVal(r[7], 0)) || 0;
      const updatedAt = Number(_cellVal(r[8], 0)) || 0;
      const cTitle = String(_cellVal(r[1], '') || '');
      const cSourceUrl = String(_cellVal(r[10], '') || '');
      let cMined = 0;
      try {
        const parsedMined = JSON.parse(String(_cellVal(r[9], '[]') || '[]'));
        if (Array.isArray(parsedMined)) cMined = parsedMined.length;
      } catch (_) { }
      const cSlug = _normSeriesSlug(sName);
      const cTok = _cueSeasonToken(sName);
      const slugKey = cSlug ? `${cSlug}::${cTok}` : '';
      let targetKey = seriesMap.has(sName) ? sName : (slugKey ? slugToKey.get(slugKey) : null);
      if (!targetKey) {
        targetKey = sName;
        if (slugKey) slugToKey.set(slugKey, targetKey);
        seriesMap.set(targetKey, {
          series: sName,
          title_english: sName,
          title_native: '',
          media_type: mediaType,
          poster_url: '',
          synopsis: '',
          episodes: [],
        });
      }
      seriesMap.get(targetKey).episodes.push({
        hash: cHash,
        title: cTitle || `Episode ${epNum}`,
        site,
        known_pct: knownPct,
        last_position_ms: 0,
        duration_ms: durMs,
        mined: cMined,
        minutes: 0,
        ts: updatedAt ? String(updatedAt) : '',
        completed: false,
        last_watched_at: updatedAt,
        has_cues: true,
        episode_number: epNum,
        source_url: cSourceUrl,
      });
    }
  } catch (_) { }

  let groups = Array.from(seriesMap.values()).map(g => {
    const epByNum = new Map();
    for (const ep of (g.episodes || [])) {
      const epNum = Number(ep.episode_number || 1) || 1;
      const prev = epByNum.get(epNum);
      if (!prev) {
        epByNum.set(epNum, { ...ep, episode_number: epNum });
      } else {
        prev.last_position_ms = Math.max(Number(prev.last_position_ms || 0), Number(ep.last_position_ms || 0));
        prev.duration_ms = Math.max(Number(prev.duration_ms || 0), Number(ep.duration_ms || 0));
        prev.minutes = Math.round((prev.last_position_ms / 60000) * 10) / 10;
        prev.completed = Boolean(prev.completed || ep.completed);
        prev.mined = Math.max(Number(prev.mined || 0), Number(ep.mined || 0));
        prev.known_pct = Math.max(Number(prev.known_pct || 0), Number(ep.known_pct || 0));
        if (ep.has_cues && !prev.has_cues) {
          prev.has_cues = true;
          if (ep.hash) prev.hash = ep.hash;
        }
        if (!prev.source_url && ep.source_url) prev.source_url = ep.source_url;
        if (Number(ep.last_watched_at || 0) > Number(prev.last_watched_at || 0)) {
          prev.last_watched_at = ep.last_watched_at;
          if (ep.ts) prev.ts = ep.ts;
          if (ep.source_url) prev.source_url = ep.source_url;
        }
        if (!prev.title || /^Episode \d+$/i.test(prev.title)) {
          if (ep.title) prev.title = ep.title;
        }
      }
    }
    return {
      ...g,
      episodes: Array.from(epByNum.values()).sort((a, b) => a.episode_number - b.episode_number),
    };
  });
  if (!includeUnmined) {
    groups = groups.filter(g => (g.episodes || []).some(ep => Number(ep.mined || 0) >= 1));
  }
  if (mediaFilter && mediaFilter !== 'all') {
    groups = groups.filter(g => (g.media_type || 'anime').toLowerCase() === mediaFilter);
  }
  return c.json(groups);
});

app.get('/api/link/sessions', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const limit = Math.min(200, Math.max(1, parseInt(c.req.query('limit') || '20', 10) || 20));
  await initTursoSchema(c);
  const res = await queryTurso(c, `
    SELECT session_id, episode_key, cue_hash, series, title, site, media_type,
           watch_time_ms, lines_seen, words_mined, gap_words_encountered, source_url, updated_at
    FROM user_sessions
    WHERE user_id = ?
    ORDER BY updated_at DESC
    LIMIT ?
  `, [userId, limit]);
  const sessions = (res?.rows || []).map((r) => ({
    session_id: String(_cellVal(r[0], '')),
    episode_key: String(_cellVal(r[1], '')),
    cue_hash: String(_cellVal(r[2], '')),
    series: String(_cellVal(r[3], '')),
    title: String(_cellVal(r[4], '')),
    site: String(_cellVal(r[5], 'generic')),
    media_type: String(_cellVal(r[6], 'anime')),
    watch_time_ms: Number(_cellVal(r[7], 0)) || 0,
    lines_seen: Number(_cellVal(r[8], 0)) || 0,
    words_mined: Number(_cellVal(r[9], 0)) || 0,
    gap_words_encountered: Number(_cellVal(r[10], 0)) || 0,
    source_url: String(_cellVal(r[11], '')),
    updated_at: Number(_cellVal(r[12], 0)) || 0,
  }));
  return c.json(sessions);
});

app.get('/api/link/episodes', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const limit = Math.min(200, Math.max(1, parseInt(c.req.query('limit') || '200', 10) || 200));

  await initTursoSchema(c);
  const res = await queryTurso(c, `
    SELECT cue_hash, title, series, episode_number, episode_key, site, media_type, duration_ms, known_pct, total_lines, updated_at, source_url
    FROM user_episode_cues
    WHERE user_id = ?
    ORDER BY updated_at DESC
    LIMIT ?
  `, [userId, limit]);

  const episodes = (res?.rows || []).map(r => ({
    hash: String(_cellVal(r[0], '')),
    title: String(_cellVal(r[1], '')),
    series: String(_cellVal(r[2], '')),
    episode_number: Number(_cellVal(r[3], 1)) || 1,
    episode_key: String(_cellVal(r[4], '')),
    site: String(_cellVal(r[5], 'generic')),
    media_type: String(_cellVal(r[6], 'anime')),
    duration_ms: Number(_cellVal(r[7], 0)) || 0,
    known_pct: Number(_cellVal(r[8], 0)) || 0,
    total_lines: Number(_cellVal(r[9], 0)) || 0,
    updated_at: Number(_cellVal(r[10], 0)) || 0,
    source_url: String(_cellVal(r[11], '')),
  }));
  return c.json({ episodes });
});

async function _handleGetEpisodeCues(c, next) {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const cueHash = c.req.param('cue_hash');

  await initTursoSchema(c);
  const res = await queryTurso(c, `
    SELECT cue_hash, title, series, episode_number, episode_key, site, media_type, cues_json, duration_ms, mined_words_json, known_pct, total_lines, updated_at, source_url
    FROM user_episode_cues
    WHERE user_id = ? AND cue_hash = ?
    LIMIT 1
  `, [userId, cueHash]);
  const r = res?.rows?.[0];
  if (!r) return c.json({ error: 'Episode not found' }, 404);
  let cues = [];
  let minedWords = [];
  try { cues = JSON.parse(String(_cellVal(r[7], '[]') || '[]')); } catch (_) { }
  try { minedWords = JSON.parse(String(_cellVal(r[9], '[]') || '[]')); } catch (_) { }
  return c.json({
    hash: String(_cellVal(r[0], cueHash)),
    title: String(_cellVal(r[1], '')),
    series: String(_cellVal(r[2], '')),
    episode_number: Number(_cellVal(r[3], 1)) || 1,
    episode_key: String(_cellVal(r[4], '')),
    site: String(_cellVal(r[5], 'generic')),
    media_type: String(_cellVal(r[6], 'anime')),
    cues,
    duration_ms: Number(_cellVal(r[8], 0)) || 0,
    mined_words: minedWords,
    known_pct: Number(_cellVal(r[10], 0)) || 0,
    total_lines: Number(_cellVal(r[11], 0)) || cues.length,
    updated_at: Number(_cellVal(r[12], 0)) || 0,
    source_url: String(_cellVal(r[13], '')),
  });
}

app.get('/api/link/episodes/:cue_hash/cues', _handleGetEpisodeCues);
app.get('/api/link/cues/:cue_hash', _handleGetEpisodeCues);

app.delete('/api/link/series/:series_name', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const seriesName = decodeURIComponent(c.req.param('series_name') || '');
  await initTursoSchema(c);
  await queryTurso(c, `DELETE FROM user_anime_progress WHERE user_id = ? AND (series_id = ? OR series_title = ? OR title_english = ? OR title_native = ?)`, [userId, seriesName, seriesName, seriesName, seriesName]);
  await queryTurso(c, `DELETE FROM user_episode_cues WHERE user_id = ? AND series = ?`, [userId, seriesName]);
  await queryTurso(c, `DELETE FROM user_sessions WHERE user_id = ? AND series = ?`, [userId, seriesName]);
  return c.json({ deleted: true, series: seriesName });
});

app.put('/api/link/series/:series_name/category', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const seriesName = decodeURIComponent(c.req.param('series_name') || '');
  const body = await c.req.json().catch(() => ({}));
  const mediaType = ['anime', 'youtube', 'tv'].includes(body?.media_type) ? body.media_type : null;
  if (!mediaType) return c.json({ error: 'Invalid media_type' }, 400);
  await initTursoSchema(c);
  await queryTurso(c, `UPDATE user_anime_progress SET media_type = ? WHERE user_id = ? AND (series_id = ? OR series_title = ?)`, [mediaType, userId, seriesName, seriesName]);
  await queryTurso(c, `UPDATE user_episode_cues SET media_type = ? WHERE user_id = ? AND series = ?`, [mediaType, userId, seriesName]);
  return c.json({ series: seriesName, media_type: mediaType, updated: true });
});

app.delete('/api/link/episodes/:cue_hash', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const cueHash = decodeURIComponent(c.req.param('cue_hash') || '');
  await initTursoSchema(c);
  const synthMatch = cueHash.match(/^(.+)_ep(\d+)$/);
  if (synthMatch) {
    await queryTurso(
      c,
      `DELETE FROM user_anime_progress WHERE user_id = ? AND (cue_hash = ? OR (cue_hash = '' AND series_id = ? AND episode_number = ?))`,
      [userId, cueHash, synthMatch[1], Number(synthMatch[2])]
    );
  } else {
    const cueMeta = await queryTurso(
      c,
      `SELECT series, episode_number FROM user_episode_cues WHERE user_id = ? AND cue_hash = ? LIMIT 1`,
      [userId, cueHash]
    );
    const metaRow = cueMeta.rows?.[0];
    if (metaRow) {
      const mSeries = String(_cellVal(metaRow[0], '') || '');
      const mEp = Number(_cellVal(metaRow[1], 0)) || 0;
      await queryTurso(
        c,
        `DELETE FROM user_anime_progress WHERE user_id = ? AND (cue_hash = ? OR (cue_hash = '' AND series_id = ? AND episode_number = ?))`,
        [userId, cueHash, mSeries, mEp]
      );
    } else {
      await queryTurso(c, `DELETE FROM user_anime_progress WHERE user_id = ? AND cue_hash = ?`, [userId, cueHash]);
    }
  }
  await queryTurso(c, `DELETE FROM user_episode_cues WHERE user_id = ? AND cue_hash = ?`, [userId, cueHash]);
  return c.json({ deleted: true, hash: cueHash });
});

function _normSeriesSlug(str) {
  return String(str || '').trim().toLowerCase().replace(/[\s\-_!?:;.,'"()[\]{}]+/g, '');
}

const _CONTENT_POS = new Set(['名詞', '動詞', '形容詞', '形状詞', '副詞']);
const _EXCLUDED_POS = new Set(['助詞', '助動詞', '補助記号', '記号', '接頭辞', '接尾辞', '連体詞', '感動詞', '空白']);
const _FUNCTION_WORDS = new Set([
  'いる', 'ある', 'する', 'なる', 'できる', 'れる', 'られる', 'せる', 'させる',
  'ない', 'たい', 'よう', 'こと', 'もの', 'ところ', 'ため', 'はず', 'わけ',
  'これ', 'それ', 'あれ', 'どれ', 'この', 'その', 'あの', 'どの', 'ここ', 'そこ', 'あそこ', 'どこ'
]);
const _LEVEL_PRIORITY = { N5: 1, N4: 2, N3: 3, N2: 4, N1: 5 };
const _JP_CHAR_RE = /[\u3040-\u309f\u30a0-\u30ff\u4e00-\u9fff]/;
const _KANJI_CHAR_RE = /[\u4e00-\u9fff]/;

async function _getSeriesMinedCardsFromTurso(c, userId, seriesName) {
  const sNorm = String(seriesName || '').trim().toLowerCase();
  const sSlug = _normSeriesSlug(seriesName);
  const aliases = new Set([sNorm].filter(Boolean));
  const aliasSlugs = new Set([sSlug].filter(Boolean));
  const seriesCueHashes = new Set();

  try {
    const cueRows = await queryTurso(
      c,
      `SELECT cue_hash, series FROM user_episode_cues WHERE user_id = ?`,
      [userId]
    );
    for (const r of (cueRows?.rows || [])) {
      const ch = String(_cellVal(r[0], '') || '').trim();
      const cs = String(_cellVal(r[1], '') || '').trim();
      const csNorm = cs.toLowerCase();
      const csSlug = _normSeriesSlug(cs);
      if (csNorm === sNorm || (sSlug && csSlug === sSlug) || (sNorm && csNorm.includes(sNorm))) {
        if (ch) seriesCueHashes.add(ch.toLowerCase());
        if (csNorm) aliases.add(csNorm);
        if (csSlug) aliasSlugs.add(csSlug);
      }
    }
  } catch (_) { }

  try {
    const progRows = await queryTurso(
      c,
      `SELECT series_id, series_title, title_native, title_english, cue_hash FROM user_anime_progress WHERE user_id = ?`,
      [userId]
    );
    for (const r of (progRows?.rows || [])) {
      const vals = [0, 1, 2, 3].map(i => String(_cellVal(r[i], '') || '').trim()).filter(Boolean);
      const ch = String(_cellVal(r[4], '') || '').trim();
      const matches = vals.some(v => {
        const vn = v.toLowerCase();
        const vs = _normSeriesSlug(v);
        return vn === sNorm || (sSlug && vs === sSlug) || (sNorm && vn.includes(sNorm));
      });
      if (matches) {
        for (const v of vals) {
          aliases.add(v.toLowerCase());
          const vs = _normSeriesSlug(v);
          if (vs) aliasSlugs.add(vs);
        }
        if (ch) seriesCueHashes.add(ch.toLowerCase());
      }
    }
  } catch (_) { }

  const opRows = await queryTurso(
    c,
    `SELECT payload FROM user_op_log WHERE user_id = ? AND op_type IN ('card_save', 'save_card') ORDER BY rowid DESC LIMIT 10000`,
    [userId]
  );

  const matched = [];
  const seenKeys = new Set();
  for (const r of (opRows?.rows || [])) {
    const raw = _cellVal(r[0], '');
    if (!raw) continue;
    let card;
    try { card = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (_) { continue; }
    if (!card || typeof card !== 'object') continue;

    const haystacks = [
      card.series,
      card.series_title,
      card.source_url,
      card.source_text,
      card.tags,
      card.notes,
      card.deck_name,
      card.episode_hash,
      card.cue_hash,
    ].map(v => String(v || '').toLowerCase()).filter(Boolean);

    const epHash = String(card.episode_hash || card.cue_hash || '').trim().toLowerCase();
    let isMatch = Boolean(epHash && seriesCueHashes.has(epHash));
    if (!isMatch) {
      for (const h of haystacks) {
        const hSlug = _normSeriesSlug(h);
        for (const a of aliases) {
          if (a && h.includes(a)) { isMatch = true; break; }
        }
        if (isMatch) break;
        for (const as of aliasSlugs) {
          if (as && as.length >= 2 && hSlug.includes(as)) { isMatch = true; break; }
        }
        if (isMatch) break;
        for (const ch of seriesCueHashes) {
          if (ch && h.includes(ch)) { isMatch = true; break; }
        }
        if (isMatch) break;
      }
    }

    if (!isMatch) continue;
    const dedupKey = String(card.id || `${card.expression || ''}|${card.reading || ''}|${card.example_sentence || ''}`);
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    matched.push({
      id: card.id,
      expression: card.expression || '',
      reading: card.reading || '',
      meaning: card.meaning || '',
      image: card.image || '',
      audio: card.audio || '',
      example_sentence: card.example_sentence || '',
      source_text: card.source_text || '',
      deck_name: card.deck_name || 'Default',
      tags: card.tags || '',
      source_url: card.source_url || '',
      created_at: card.created_at || '',
      sync_status: card.sync_status || 'synced',
    });
  }
  return matched;
}

app.get('/api/link/series/:series_name/cards', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const seriesName = decodeURIComponent(c.req.param('series_name') || '').trim();
  await initTursoSchema(c);
  const cards = await _getSeriesMinedCardsFromTurso(c, userId, seriesName);
  return c.json(cards);
});

app.get('/api/link/episodes/:cue_hash/inspect', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const cueHash = decodeURIComponent(c.req.param('cue_hash') || '').trim();
  let learnerLevel = String(c.req.query('learner_level') || '').trim().toUpperCase();
  if (!/^N[1-5]$/.test(learnerLevel)) learnerLevel = '';

  await initTursoSchema(c);

  let cueRes = await queryTurso(
    c,
    `SELECT cue_hash, title, series, episode_number, episode_key, site, media_type, cues_json, duration_ms, mined_words_json, known_pct, total_lines, updated_at, COALESCE(grammar_points_json, '[]')
     FROM user_episode_cues WHERE user_id = ? AND cue_hash = ? LIMIT 1`,
    [userId, cueHash]
  );
  let row = cueRes?.rows?.[0];

  let epRecord = {
    hash: cueHash,
    title: row ? String(_cellVal(row[1], 'Episode')) : 'Episode',
    series: row ? String(_cellVal(row[2], '')) : '',
    episode_number: row ? (Number(_cellVal(row[3], 1)) || 1) : 1,
    episode_key: row ? String(_cellVal(row[4], '')) : '',
    site: row ? String(_cellVal(row[5], 'generic')) : 'generic',
    media_type: row ? String(_cellVal(row[6], 'anime')) : 'anime',
    duration_ms: row ? (Number(_cellVal(row[8], 0)) || 0) : 0,
    known_pct: row ? (Number(_cellVal(row[10], 0)) || 0) : 0,
    mined: 0,
    minutes: 0,
    last_position_ms: 0,
    ts: '',
  };

  if (!epRecord.series || !row) {
    try {
      const progRes = await queryTurso(
        c,
        `SELECT series_id, series_title, episode_number, duration_ms, last_position_ms, mined_card_count, poster_url, media_type
         FROM user_anime_progress WHERE user_id = ? AND cue_hash = ? LIMIT 1`,
        [userId, cueHash]
      );
      const pr = progRes?.rows?.[0];
      if (pr) {
        epRecord.series = epRecord.series || String(_cellVal(pr[1], '') || _cellVal(pr[0], '') || '');
        epRecord.episode_number = Number(_cellVal(pr[2], epRecord.episode_number)) || 1;
        epRecord.duration_ms = Number(_cellVal(pr[3], epRecord.duration_ms)) || 0;
        epRecord.last_position_ms = Number(_cellVal(pr[4], 0)) || 0;
        epRecord.mined = Number(_cellVal(pr[5], 0)) || 0;
        epRecord.poster_url = String(_cellVal(pr[6], '') || '');
        epRecord.media_type = String(_cellVal(pr[7], epRecord.media_type)) || 'anime';
      }
    } catch (_) { }
  }

  // Fallback: if cueHash has no direct cues row (e.g. 'k-on_ep1' vs 'file_...'), find matching series+episode cues
  if (!row && epRecord.series) {
    try {
      const allSeriesCues = await queryTurso(
        c,
        `SELECT cue_hash, title, series, episode_number, episode_key, site, media_type, cues_json, duration_ms, mined_words_json, known_pct, total_lines, updated_at, COALESCE(grammar_points_json, '[]')
         FROM user_episode_cues WHERE user_id = ? AND episode_number = ? ORDER BY total_lines DESC LIMIT 20`,
        [userId, epRecord.episode_number]
      );
      const targetSlug = _normSeriesSlug(epRecord.series);
      for (const candidate of (allSeriesCues?.rows || [])) {
        const cSeries = String(_cellVal(candidate[2], '') || '');
        const cSlug = _normSeriesSlug(cSeries);
        if (cSeries.toLowerCase() === epRecord.series.toLowerCase() || (targetSlug && cSlug && (cSlug === targetSlug || cSlug.includes(targetSlug) || targetSlug.includes(cSlug)))) {
          row = candidate;
          epRecord.title = String(_cellVal(row[1], epRecord.title));
          epRecord.known_pct = Number(_cellVal(row[10], epRecord.known_pct)) || 0;
          break;
        }
      }
    } catch (_) { }
  }

  let cues = [];
  let minedWords = [];
  let grammarPoints = [];
  if (row) {
    try { cues = JSON.parse(String(_cellVal(row[7], '[]') || '[]')); } catch (_) { cues = []; }
    try { minedWords = JSON.parse(String(_cellVal(row[9], '[]') || '[]')); } catch (_) { minedWords = []; }
    try { grammarPoints = JSON.parse(String(_cellVal(row[13], '[]') || '[]')); } catch (_) { grammarPoints = []; }
  }
  epRecord.minutes = Math.round((epRecord.duration_ms / 60000) * 10) / 10;

  const minedCards = epRecord.series
    ? await _getSeriesMinedCardsFromTurso(c, userId, epRecord.series)
    : [];

  const knownSet = new Set(minedWords.map(w => String(w || '').trim()).filter(Boolean));
  for (const mc of minedCards) {
    if (mc.expression) knownSet.add(mc.expression);
  }
  const grammarFilterMap = new Map();
  try {
    const txInsp = await executeTursoTransaction(c, [
      { sql: `SELECT word FROM user_known_words WHERE user_id = ? AND status = 'known'`, args: [userId] },
      { sql: `SELECT json_extract(payload, '$.expression'), json_extract(payload, '$.deinflected_text') FROM user_op_log WHERE user_id = ? AND op_type IN ('card_save', 'save_card') LIMIT 5000`, args: [userId] },
      { sql: `SELECT point_id, mastery_level FROM grammar_reviews WHERE user_id = ?`, args: [userId] },
      { sql: `SELECT learner_level FROM user_preferences WHERE user_id = ? LIMIT 1`, args: [userId] },
    ]);
    if (!learnerLevel) {
      const prefLvl = String(_cellVal(txInsp?.[3]?.rows?.[0]?.[0], '') || '').trim().toUpperCase();
      if (/^N[1-5]$/.test(prefLvl)) learnerLevel = prefLvl;
    }
    for (const r of (txInsp?.[0]?.rows || [])) {
      const w = String(_cellVal(r[0], '') || '').trim();
      if (w) knownSet.add(w);
    }
    for (const r of (txInsp?.[1]?.rows || [])) {
      const e1 = String(_cellVal(r[0], '') || '').trim();
      const e2 = String(_cellVal(r[1], '') || '').trim();
      if (e1) knownSet.add(e1);
      if (e2) knownSet.add(e2);
    }
    for (const r of (txInsp?.[2]?.rows || [])) {
      const pid = String(_cellVal(r[0], '') || '').trim();
      const ml = Number(_cellVal(r[1], 0) || 0);
      if (pid) grammarFilterMap.set(pid, ml);
    }
  } catch (_) { }
  const learnerPri = _LEVEL_PRIORITY[learnerLevel] || 0;

  const filterGrammarList = (list) => (Array.isArray(list) ? list : []).filter((gp) => {
    const key = String(gp?.pattern_key || gp?.point || gp?.display || '').trim();
    const pt = String(gp?.point || gp?.display || '').trim();
    const ml = grammarFilterMap.get(key) ?? grammarFilterMap.get(pt);
    return ml === undefined || (ml >= 0 && ml < 80);
  });

  const hasAnnotatedTokens = Array.isArray(cues) && cues.some(q => Array.isArray(q?.tokens) && q.tokens.length > 0);

  // If cues exist without tokens, try Render once for full Sudachi analysis; fall back to Turso response if Render fails
  if (Array.isArray(cues) && cues.length > 0 && !hasAnnotatedTokens && c.env?.RENDER_BACKEND_URL) {
    try {
      const renderBase = c.env.RENDER_BACKEND_URL.replace(/\/$/, '');
      const url = new URL(c.req.url);
      const targetUrl = `${renderBase}${url.pathname}${url.search}`;
      const cookies = parseCookies(c.req.header('Cookie') || '');
      const hdrs = new Headers({ Accept: 'application/json' });
      const authHdr = c.req.header('Authorization') || (cookies.session ? `Bearer ${cookies.session}` : '');
      if (authHdr) hdrs.set('Authorization', authHdr);
      const rRes = await fetch(targetUrl, { method: 'GET', headers: hdrs, signal: AbortSignal.timeout(7000) });
      if (rRes.ok) {
        const rData = await rRes.json();
        if (rData && rData.cues_available) {
          if (Array.isArray(rData.missed_words)) {
            rData.missed_words = rData.missed_words.filter(mw => !knownSet.has(String(mw?.word || '').trim()));
          }
          if (Array.isArray(rData.grammar_points)) {
            rData.grammar_points = filterGrammarList(rData.grammar_points);
          }
          return c.json(rData);
        }
      }
    } catch (_) { }
  }

  const levelCounts = { N5: 0, N4: 0, N3: 0, N2: 0, N1: 0, Unranked: 0 };
  const allWordsMap = new Map();
  const gapWordsMap = new Map();
  let totalContentOcc = 0;
  let knownContentOcc = 0;

  for (const cue of (Array.isArray(cues) ? cues : [])) {
    const cueText = String(cue?.text || '').trim();
    const cueImage = cue?.image || cue?.snapshot || '';
    for (const tok of (Array.isArray(cue?.tokens) ? cue.tokens : [])) {
      const surface = String(tok?.surface || '').trim();
      if (!surface) continue;
      const posVal = tok?.pos;
      const posHead = Array.isArray(posVal)
        ? String(posVal[0] || '')
        : String(posVal || '').split(/[-,]/)[0].trim();
      if (_EXCLUDED_POS.has(posHead) || (posHead && !_CONTENT_POS.has(posHead))) continue;
      if (!_JP_CHAR_RE.test(surface)) continue;
      if (surface.length <= 1 && !_KANJI_CHAR_RE.test(surface)) continue;

      const lemma = String(tok?.lemma || surface).trim() || surface;
      if (_FUNCTION_WORDS.has(surface) || _FUNCTION_WORDS.has(lemma)) continue;
      const tokLevel = String(tok?.jlpt_level || tok?.jlpt || 'Unranked');
      levelCounts[tokLevel] = (levelCounts[tokLevel] || 0) + 1;

      const reading = String(tok?.reading || tok?.canonical_reading || surface);
      const meaning = String(tok?.meaning || tok?.gloss || '');
      const status = String(tok?.status || '').toLowerCase();
      const tokPri = _LEVEL_PRIORITY[tokLevel] || 4;
      const isTokKnown = knownSet.has(lemma) || knownSet.has(surface) || status === 'known' || status === 'mined' || (tokLevel !== 'Unranked' && tokPri >= learnerPri && status !== 'unknown');
      totalContentOcc += 1;
      if (isTokKnown) knownContentOcc += 1;

      if (!allWordsMap.has(lemma)) {
        allWordsMap.set(lemma, {
          word: lemma,
          reading,
          meaning,
          jlpt: tokLevel,
          is_known: isTokKnown,
          frequency: 1,
          context_sentence: cueText,
          image: cueImage,
        });
      } else {
        const ex = allWordsMap.get(lemma);
        ex.frequency += 1;
        if (isTokKnown) ex.is_known = true;
        if (!ex.context_sentence && cueText) ex.context_sentence = cueText;
        if (!ex.image && cueImage) ex.image = cueImage;
      }

      const isGap = !knownSet.has(lemma) && !knownSet.has(surface) && status !== 'known' && status !== 'mined' && (
        status === 'gap' || status === 'should_know' || status === 'should-know' || status === 'unknown' ||
        ((status === 'unstyled' || !status) && (tokLevel === 'Unranked' || tokPri < learnerPri))
      );
      if (isGap) {
        if (!gapWordsMap.has(lemma)) {
          gapWordsMap.set(lemma, {
            word: lemma,
            reading,
            meaning,
            jlpt: tokLevel,
            is_known: false,
            frequency: 1,
            context_sentence: cueText,
            image: cueImage,
          });
        } else {
          const gx = gapWordsMap.get(lemma);
          gx.frequency += 1;
          if (!gx.context_sentence && cueText) gx.context_sentence = cueText;
          if (!gx.image && cueImage) gx.image = cueImage;
        }
      }
    }
  }

  const totalCounted = Object.values(levelCounts).reduce((a, b) => a + b, 0) || 1;
  const pct = (k) => Math.round(((levelCounts[k] || 0) / totalCounted) * 1000) / 10;
  const totalRanked = (levelCounts.N5 + levelCounts.N4 + levelCounts.N3 + levelCounts.N2 + levelCounts.N1);
  let overallLevel = (Array.isArray(cues) && cues.length > 0) ? 'N4' : 'Unknown';
  if (totalRanked > 0) {
    const r1 = levelCounts.N1 / totalRanked;
    const r2 = levelCounts.N2 / totalRanked;
    const r3 = levelCounts.N3 / totalRanked;
    const r4 = levelCounts.N4 / totalRanked;
    const n2Plus = r1 + r2;
    const n3Plus = n2Plus + r3;
    if (r1 >= 0.15 || n2Plus >= 0.28) overallLevel = 'N1';
    else if (n2Plus >= 0.16 || n3Plus >= 0.40) overallLevel = 'N2';
    else if (n3Plus >= 0.22 || (n3Plus + r4) >= 0.60) overallLevel = 'N3';
    else if ((n3Plus + r4) >= 0.30 || r4 >= 0.20) overallLevel = 'N4';
    else overallLevel = 'N5';
  }

  const allWords = Array.from(allWordsMap.values()).sort((a, b) => b.frequency - a.frequency).slice(0, 500);
  const missedWords = Array.from(gapWordsMap.values()).sort((a, b) => b.frequency - a.frequency).slice(0, 200);
  const cuesAvailable = Array.isArray(cues) && cues.length > 0;
  if (totalContentOcc > 0) {
    epRecord.known_pct = Math.round((knownContentOcc / totalContentOcc) * 1000) / 10;
  }

  return c.json({
    episode_record: epRecord,
    difficulty: {
      overall_level: overallLevel,
      target_learner_level: learnerLevel,
      n5_pct: pct('N5'),
      n4_pct: pct('N4'),
      n3_pct: pct('N3'),
      n2_pct: pct('N2'),
      n1_pct: pct('N1'),
      unranked_pct: pct('Unranked'),
      unique_words_count: allWordsMap.size,
    },
    missed_words: missedWords,
    all_words: allWords,
    grammar_points: filterGrammarList(grammarPoints),
    mined_cards: minedCards,
    target_learner_level: learnerLevel,
    cues_available: cuesAvailable,
    cue_count: Array.isArray(cues) ? cues.length : 0,
  });
});

app.get('/api/user/progress/anime', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const seriesIdFilter = (c.req.query('series_id') || '').trim();
  await initTursoSchema(c);

  const sql = seriesIdFilter
    ? `SELECT series_id, episode_number, last_position_ms, duration_ms, completed, mined_card_count, last_watched_at, poster_url, series_title, title_native, title_english, synopsis, media_type, cue_hash, source_url
       FROM user_anime_progress WHERE user_id = ? AND series_id = ? ORDER BY episode_number ASC`
    : `SELECT series_id, episode_number, last_position_ms, duration_ms, completed, mined_card_count, last_watched_at, poster_url, series_title, title_native, title_english, synopsis, media_type, cue_hash, source_url
       FROM user_anime_progress WHERE user_id = ? ORDER BY last_watched_at DESC`;
  const args = seriesIdFilter ? [userId, seriesIdFilter] : [userId];
  const res = await queryTurso(c, sql, args);

  const progress = [];
  for (const r of (res?.rows || [])) {
    const seriesId = String(_cellVal(r[0], ''));
    const seriesTitle = String(_cellVal(r[8], ''));
    if (_isTestFixtureSeries(seriesId) && _isTestFixtureSeries(seriesTitle)) continue;
    progress.push({
      series_id: seriesId,
      episode_number: Number(_cellVal(r[1], 1)) || 1,
      last_position_ms: Number(_cellVal(r[2], 0)) || 0,
      duration_ms: Number(_cellVal(r[3], 0)) || 0,
      completed: Number(_cellVal(r[4], 0)) || 0,
      mined_card_count: Number(_cellVal(r[5], 0)) || 0,
      last_watched_at: Number(_cellVal(r[6], 0)) || 0,
      poster_url: String(_cellVal(r[7], '') || ''),
      series_title: seriesTitle,
      title_native: String(_cellVal(r[9], '') || ''),
      title_english: String(_cellVal(r[10], '') || ''),
      synopsis: String(_cellVal(r[11], '') || ''),
      media_type: String(_cellVal(r[12], 'anime') || 'anime'),
      cue_hash: String(_cellVal(r[13], '') || ''),
      source_url: String(_cellVal(r[14], '') || ''),
    });
  }
  return c.json({ progress });
});

app.post('/api/user/progress/anime', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const r = await c.req.json().catch(() => ({}));
  if (_isTestFixtureSeries(r?.series_id)) return c.json({ ok: true, persisted: false, test_ignored: true });

  await initTursoSchema(c);
  const nowMs = Date.now();
  const lastWatched = Number(r.last_watched_at || nowMs);
  await queryTurso(c, `
    INSERT INTO user_anime_progress (
      user_id, series_id, episode_number, last_position_ms, duration_ms,
      completed, mined_card_count, last_watched_at, poster_url,
      series_title, title_native, title_english, synopsis, media_type, cue_hash, source_url
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, series_id, episode_number) DO UPDATE SET
      last_position_ms = MAX(user_anime_progress.last_position_ms, excluded.last_position_ms),
      duration_ms = MAX(user_anime_progress.duration_ms, excluded.duration_ms),
      completed = MAX(user_anime_progress.completed, excluded.completed),
      mined_card_count = MAX(user_anime_progress.mined_card_count, excluded.mined_card_count),
      last_watched_at = excluded.last_watched_at,
      poster_url = CASE WHEN excluded.poster_url != '' THEN excluded.poster_url ELSE user_anime_progress.poster_url END,
      series_title = CASE WHEN excluded.series_title != '' THEN excluded.series_title ELSE user_anime_progress.series_title END,
      title_native = CASE WHEN excluded.title_native != '' THEN excluded.title_native ELSE user_anime_progress.title_native END,
      title_english = CASE WHEN excluded.title_english != '' THEN excluded.title_english ELSE user_anime_progress.title_english END,
      synopsis = CASE WHEN LENGTH(excluded.synopsis) > LENGTH(user_anime_progress.synopsis) THEN excluded.synopsis ELSE user_anime_progress.synopsis END,
      media_type = excluded.media_type,
      cue_hash = CASE WHEN excluded.cue_hash != '' THEN excluded.cue_hash ELSE user_anime_progress.cue_hash END,
      source_url = CASE WHEN excluded.source_url != '' THEN excluded.source_url ELSE user_anime_progress.source_url END
  `, [
    userId, String(r.series_id || 'Anime'), Number(r.episode_number || 1),
    Number(r.last_position_ms || 0), Number(r.duration_ms || 0), r.completed ? 1 : 0,
    Number(r.mined_card_count || 0), lastWatched,
    String(r.poster_url || ''), String(r.series_title || ''), String(r.title_native || ''),
    String(r.title_english || ''), String(r.synopsis || ''), String(r.media_type || 'anime'),
    String(r.cue_hash || ''), String(r.source_url || '')
  ]);
  return c.json({ ok: true, persisted: true });
});

app.post('/api/user/progress/anime/batch', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  const list = Array.isArray(body?.progress)
    ? body.progress
    : (Array.isArray(body?.anime_progress) ? body.anime_progress : []);

  await initTursoSchema(c);
  const nowMs = Date.now();
  const stmts = [];
  for (const r of list) {
    if (!r || _isTestFixtureSeries(r.series_id)) continue;
    stmts.push({
      sql: `
        INSERT INTO user_anime_progress (
          user_id, series_id, episode_number, last_position_ms, duration_ms,
          completed, mined_card_count, last_watched_at, poster_url,
          series_title, title_native, title_english, synopsis, media_type, cue_hash, source_url
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (user_id, series_id, episode_number) DO UPDATE SET
          last_position_ms = MAX(user_anime_progress.last_position_ms, excluded.last_position_ms),
          duration_ms = MAX(user_anime_progress.duration_ms, excluded.duration_ms),
          completed = MAX(user_anime_progress.completed, excluded.completed),
          mined_card_count = MAX(user_anime_progress.mined_card_count, excluded.mined_card_count),
          last_watched_at = excluded.last_watched_at,
          poster_url = CASE WHEN excluded.poster_url != '' THEN excluded.poster_url ELSE user_anime_progress.poster_url END,
          series_title = CASE WHEN excluded.series_title != '' THEN excluded.series_title ELSE user_anime_progress.series_title END,
          title_native = CASE WHEN excluded.title_native != '' THEN excluded.title_native ELSE user_anime_progress.title_native END,
          title_english = CASE WHEN excluded.title_english != '' THEN excluded.title_english ELSE user_anime_progress.title_english END,
          synopsis = CASE WHEN LENGTH(excluded.synopsis) > LENGTH(user_anime_progress.synopsis) THEN excluded.synopsis ELSE user_anime_progress.synopsis END,
          media_type = excluded.media_type,
          cue_hash = CASE WHEN excluded.cue_hash != '' THEN excluded.cue_hash ELSE user_anime_progress.cue_hash END,
          source_url = CASE WHEN excluded.source_url != '' THEN excluded.source_url ELSE user_anime_progress.source_url END
      `,
      args: [
        userId, String(r.series_id || 'Anime'), Number(r.episode_number || 1),
        Number(r.last_position_ms || 0), Number(r.duration_ms || 0), r.completed ? 1 : 0,
        Number(r.mined_card_count || 0), Number(r.last_watched_at || nowMs),
        String(r.poster_url || ''), String(r.series_title || ''), String(r.title_native || ''),
        String(r.title_english || ''), String(r.synopsis || ''), String(r.media_type || 'anime'),
        String(r.cue_hash || ''), String(r.source_url || '')
      ],
    });
  }
  if (stmts.length > 0) {
    await executeTursoTransaction(c, stmts);
  }
  return c.json({ ok: true, count: stmts.length });
});

app.post('/api/link/episodes/sync', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;

  const body = await c.req.json().catch(() => ({}));
  const cueHash = String(body?.hash || body?.cue_hash || '').trim();
  if (!cueHash) return c.json({ error: 'Bad Request', detail: 'Missing cue hash' }, 400);

  const rawCues = Array.isArray(body?.cues) ? body.cues : [];
  if (rawCues.length > 5000) {
    return c.json({ error: 'Payload Too Large', detail: 'Subtitle payload exceeds maximum 5000 cues' }, 413);
  }

  const cleanedCues = rawCues.map((q, idx) => {
    const out = {
      i: q?.i ?? idx,
      s: Number(q?.s ?? q?.startTime ?? 0) || 0,
      e: Number(q?.e ?? q?.endTime ?? 0) || 0,
      text: String(q?.text || '').slice(0, 2000),
    };
    if (q?.image) out.image = q.image;
    if (Array.isArray(q?.tokens) && q.tokens.length > 0) {
      out.tokens = q.tokens.map(t => ({
        surface: t?.surface || t?.text || '',
        lemma: t?.lemma || t?.surface || '',
        reading: t?.reading || '',
        pos: Array.isArray(t?.pos) ? (t.pos[0] || '') : (t?.pos || ''),
        jlpt_level: t?.jlpt_level || t?.jlpt || '',
        status: t?.status || 'unstyled',
        meaning: t?.meaning || t?.gloss || '',
      }));
    }
    return out;
  });

  await initTursoSchema(c);

  let mergedMinedWords = Array.from(new Set((Array.isArray(body?.mined_words) ? body.mined_words : []).filter(Boolean).map(String)));
  try {
    const prevRes = await queryTurso(
      c,
      `SELECT mined_words_json, known_pct FROM user_episode_cues WHERE user_id = ? AND cue_hash = ? LIMIT 1`,
      [userId, cueHash]
    );
    const pr = prevRes?.rows?.[0];
    if (pr) {
      try {
        const prevWords = JSON.parse(String(_cellVal(pr[0], '[]') || '[]'));
        if (Array.isArray(prevWords)) {
          mergedMinedWords = Array.from(new Set([...prevWords, ...mergedMinedWords]));
        }
      } catch (_) { }
    }
  } catch (_) { }

  // If cues lack tokens (e.g. cloud-only extension sync), tokenize via Render /api/subtitle/annotate
  // so cloud known_pct and desktop analytics work immediately.
  if (cleanedCues.length > 0 && !cleanedCues.some(q => Array.isArray(q.tokens) && q.tokens.length > 0)) {
    try {
      const renderBase = (c.env?.RENDER_BACKEND_URL || 'https://kiroku-backend-h0lv.onrender.com').replace(/\/$/, '');
      let userLevel = null;
      try {
        const prefRes = await queryTurso(c, `SELECT learner_level FROM user_preferences WHERE user_id = ? LIMIT 1`, [userId]);
        const lvl = String(_cellVal(prefRes?.rows?.[0]?.[0], '') || '').trim().toUpperCase();
        if (/^N[1-5]$/.test(lvl)) userLevel = lvl;
      } catch (_) { }
      const batchLimit = Math.min(cleanedCues.length, 1500);
      for (let i = 0; i < batchLimit; i += 500) {
        const slice = cleanedCues.slice(i, i + 500);
        const annResp = await fetch(`${renderBase}/api/subtitle/annotate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            cues: slice.map((q, idx) => ({ id: String(q.i ?? (i + idx)), text: q.text })),
            ...(userLevel ? { learner_level: userLevel } : {}),
            record_encounters: false,
          }),
          signal: AbortSignal.timeout(8000),
        }).catch(() => null);
        if (annResp && annResp.ok) {
          const annData = await annResp.json().catch(() => null);
          if (Array.isArray(annData?.cues)) {
            annData.cues.forEach((ac, idx) => {
              if (cleanedCues[i + idx] && Array.isArray(ac?.tokens)) {
                cleanedCues[i + idx].tokens = ac.tokens;
              }
            });
          }
        }
      }
    } catch (_) { }
  }

  let knownPct = Number(body?.known_pct || 0) || 0;
  if (knownPct <= 0 && cleanedCues.length > 0) {
    const lemmas = new Set();
    const knownLemmas = new Set(mergedMinedWords);
    try {
      const kwRes = await queryTurso(c, `SELECT word FROM user_known_words WHERE user_id = ? AND status = 'known'`, [userId]);
      for (const r of (kwRes?.rows || [])) {
        const w = String(_cellVal(r[0], '') || '').trim();
        if (w) knownLemmas.add(w);
      }
    } catch (_) { }
    for (const q of cleanedCues) {
      for (const t of (q.tokens || [])) {
        const surface = String(t.surface || '').trim();
        const lem = String(t.lemma || surface).trim();
        if (!surface || !lem || _EXCLUDED_POS.has(t.pos) || (t.pos && !_CONTENT_POS.has(t.pos))) continue;
        if (!_JP_CHAR_RE.test(surface)) continue;
        if (surface.length <= 1 && !_KANJI_CHAR_RE.test(surface)) continue;
        if (_FUNCTION_WORDS.has(surface) || _FUNCTION_WORDS.has(lem)) continue;
        lemmas.add(lem);
        if (t.status === 'known' || t.status === 'mined' || knownLemmas.has(surface)) knownLemmas.add(lem);
      }
    }
    if (lemmas.size > 0) {
      let knownCount = 0;
      for (const l of lemmas) if (knownLemmas.has(l)) knownCount++;
      knownPct = Math.round((knownCount / lemmas.size) * 1000) / 10;
    }
  }

  const _parseEpNum = (explicitVal, titleStr, hashStr) => {
    const num = Number(explicitVal);
    if (Number.isFinite(num) && num > 1) return Math.floor(num);
    for (const src of [String(titleStr || ''), String(hashStr || '')]) {
      const m = src.match(/S\d+E(\d+)/i) ||
        src.match(/(?:episode|ep|e)\s*[-.:]?\s*(\d+)/i) ||
        src.match(/第\s*(\d+)\s*[話回]/) ||
        src.match(/_ep(\d+)/i);
      if (m) {
        const parsed = parseInt(m[1], 10);
        if (Number.isFinite(parsed) && parsed >= 1) return parsed;
      }
    }
    return (Number.isFinite(num) && num >= 1) ? Math.floor(num) : 1;
  };

  const nowTs = Date.now();
  const epNum = _parseEpNum(body?.episode_number, body?.title, cueHash);
  const seriesName = String(body?.series || body?.title || 'Anime');
  const durMs = Number(body?.duration_ms || 0) || 0;
  const cuesJson = JSON.stringify(cleanedCues);
  const minedJson = JSON.stringify(mergedMinedWords);
  const grammarJson = JSON.stringify(Array.isArray(body?.grammar_points) ? body.grammar_points : []);

  const sourceUrl = String(body?.source_url || '').trim();
  await queryTurso(c, `
    INSERT INTO user_episode_cues (
      user_id, cue_hash, title, series, episode_number, episode_key, site, media_type,
      cues_json, duration_ms, mined_words_json, known_pct, total_lines, updated_at, grammar_points_json, source_url
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, cue_hash) DO UPDATE SET
      cues_json = CASE WHEN length(excluded.cues_json) > 2 THEN excluded.cues_json ELSE user_episode_cues.cues_json END,
      title = CASE WHEN excluded.title != '' THEN excluded.title ELSE user_episode_cues.title END,
      series = CASE WHEN excluded.series != '' THEN excluded.series ELSE user_episode_cues.series END,
      episode_number = excluded.episode_number,
      episode_key = CASE WHEN excluded.episode_key != '' THEN excluded.episode_key ELSE user_episode_cues.episode_key END,
      duration_ms = MAX(user_episode_cues.duration_ms, excluded.duration_ms),
      mined_words_json = CASE WHEN excluded.mined_words_json != '[]' THEN excluded.mined_words_json ELSE user_episode_cues.mined_words_json END,
      known_pct = CASE WHEN excluded.known_pct > 0.0 THEN excluded.known_pct ELSE user_episode_cues.known_pct END,
      total_lines = MAX(user_episode_cues.total_lines, excluded.total_lines),
      updated_at = excluded.updated_at,
      grammar_points_json = CASE WHEN excluded.grammar_points_json != '[]' THEN excluded.grammar_points_json ELSE COALESCE(user_episode_cues.grammar_points_json, '[]') END,
      source_url = CASE WHEN excluded.source_url != '' THEN excluded.source_url ELSE COALESCE(user_episode_cues.source_url, '') END
  `, [
    userId, cueHash, String(body?.title || ''), String(body?.series || ''), epNum,
    String(body?.episode_key || ''), String(body?.site || 'generic'), String(body?.media_type || 'anime'),
    cuesJson, durMs, minedJson, knownPct, cleanedCues.length, nowTs, grammarJson, sourceUrl
  ]);

  await queryTurso(c, `
    INSERT INTO user_anime_progress (
      user_id, series_id, episode_number, last_position_ms, duration_ms,
      completed, mined_card_count, last_watched_at, poster_url,
      series_title, title_native, title_english, synopsis, media_type, cue_hash, source_url
    ) VALUES (?, ?, ?, 0, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, series_id, episode_number) DO UPDATE SET
      duration_ms = MAX(user_anime_progress.duration_ms, excluded.duration_ms),
      mined_card_count = MAX(user_anime_progress.mined_card_count, excluded.mined_card_count),
      last_watched_at = excluded.last_watched_at,
      poster_url = CASE WHEN excluded.poster_url != '' THEN excluded.poster_url ELSE user_anime_progress.poster_url END,
      series_title = CASE WHEN excluded.series_title != '' THEN excluded.series_title ELSE user_anime_progress.series_title END,
      media_type = excluded.media_type,
      cue_hash = CASE WHEN excluded.cue_hash != '' THEN excluded.cue_hash ELSE user_anime_progress.cue_hash END,
      source_url = CASE WHEN excluded.source_url != '' THEN excluded.source_url ELSE user_anime_progress.source_url END
  `, [
    userId, seriesName, epNum, durMs, mergedMinedWords.length, nowTs,
    String(body?.poster_url || ''), seriesName, String(body?.title_native || ''),
    String(body?.title_english || seriesName), String(body?.synopsis || ''),
    String(body?.media_type || 'anime'), cueHash, String(body?.source_url || '')
  ]);

  return c.json({
    hash: cueHash,
    title: String(body?.title || ''),
    series: String(body?.series || ''),
    site: String(body?.site || 'generic'),
    media_type: String(body?.media_type || 'anime'),
    known_pct: knownPct,
    mined: mergedMinedWords.length,
    minutes: Math.round((durMs / 60000) * 10) / 10,
    duration_ms: durMs,
    has_cues: cleanedCues.length > 0,
    episode_number: epNum,
    cloud_synced: true,
  });
});

app.post('/api/link/episodes/:cue_hash/position', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const cueHash = decodeURIComponent(c.req.param('cue_hash') || '').trim();
  const body = await c.req.json().catch(() => ({}));
  await initTursoSchema(c);

  const nowTs = Date.now();
  let seriesName = String(body?.series || '').trim();
  let epNum = Number(body?.episode_number || 0) || 0;

  if (!seriesName || epNum <= 1) {
    try {
      const cueLookup = await queryTurso(
        c,
        `SELECT series, episode_number FROM user_episode_cues WHERE user_id = ? AND cue_hash = ? LIMIT 1`,
        [userId, cueHash]
      );
      const cr = cueLookup?.rows?.[0];
      if (cr) {
        if (!seriesName) seriesName = String(_cellVal(cr[0], '') || '').trim();
        const dbEp = Number(_cellVal(cr[1], 0)) || 0;
        if (epNum <= 1 && dbEp > 1) epNum = dbEp;
      }
    } catch (_) { }
  }

  if (!seriesName) seriesName = String(body?.title || 'Anime');
  if (epNum <= 1) {
    for (const src of [String(body?.title || ''), cueHash]) {
      const m = src.match(/S\d+E(\d+)/i) ||
        src.match(/(?:episode|ep|e)\s*[-.:]?\s*(\d+)/i) ||
        src.match(/第\s*(\d+)\s*[話回]/) ||
        src.match(/_ep(\d+)/i);
      if (m) {
        const parsed = parseInt(m[1], 10);
        if (Number.isFinite(parsed) && parsed >= 1) {
          epNum = parsed;
          break;
        }
      }
    }
  }
  if (epNum < 1) epNum = 1;

  const posMs = Number(body?.last_position_ms || 0) || 0;
  const durMs = Number(body?.duration_ms || 0) || 0;
  const completed = body?.completed ? 1 : 0;

  await queryTurso(c, `
    INSERT INTO user_anime_progress (
      user_id, series_id, episode_number, last_position_ms, duration_ms,
      completed, mined_card_count, last_watched_at, poster_url,
      series_title, title_native, title_english, synopsis, media_type, cue_hash, source_url
    ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, '', ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, series_id, episode_number) DO UPDATE SET
      last_position_ms = MAX(user_anime_progress.last_position_ms, excluded.last_position_ms),
      duration_ms = MAX(user_anime_progress.duration_ms, excluded.duration_ms),
      completed = MAX(user_anime_progress.completed, excluded.completed),
      last_watched_at = excluded.last_watched_at,
      poster_url = CASE WHEN excluded.poster_url != '' THEN excluded.poster_url ELSE user_anime_progress.poster_url END,
      series_title = CASE WHEN excluded.series_title != '' THEN excluded.series_title ELSE user_anime_progress.series_title END,
      media_type = excluded.media_type,
      cue_hash = CASE WHEN excluded.cue_hash != '' THEN excluded.cue_hash ELSE user_anime_progress.cue_hash END,
      source_url = CASE WHEN excluded.source_url != '' THEN excluded.source_url ELSE user_anime_progress.source_url END
  `, [
    userId, seriesName, epNum, posMs, durMs, completed, nowTs,
    String(body?.poster_url || ''), seriesName, seriesName,
    String(body?.synopsis || ''), String(body?.media_type || 'anime'), cueHash,
    String(body?.source_url || '')
  ]);

  return c.json({
    hash: cueHash,
    title: String(body?.title || `Episode ${epNum}`),
    series: seriesName,
    site: String(body?.site || 'generic'),
    media_type: String(body?.media_type || 'anime'),
    last_position_ms: posMs,
    duration_ms: durMs,
    completed: Boolean(completed),
    minutes: Math.round((durMs / 60000) * 10) / 10,
    known_pct: 0,
    mined: 0,
    episode_number: epNum,
    cloud_synced: true,
  });
});

app.post('/api/link/sessions', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  await initTursoSchema(c);

  const sessionId = String(body?.session_id || body?.id || '').trim() || `${String(body?.cue_hash || body?.episode_key || 'session')}_${Date.now()}`;
  const nowTs = Date.now();
  await queryTurso(c, `
    INSERT INTO user_sessions (
      user_id, session_id, episode_key, cue_hash, series, title, site, media_type,
      watch_time_ms, lines_seen, words_mined, gap_words_encountered, source_url, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, session_id) DO UPDATE SET
      watch_time_ms = MAX(user_sessions.watch_time_ms, excluded.watch_time_ms),
      lines_seen = MAX(user_sessions.lines_seen, excluded.lines_seen),
      words_mined = MAX(user_sessions.words_mined, excluded.words_mined),
      gap_words_encountered = MAX(user_sessions.gap_words_encountered, excluded.gap_words_encountered),
      source_url = CASE WHEN excluded.source_url != '' THEN excluded.source_url ELSE user_sessions.source_url END,
      updated_at = excluded.updated_at
  `, [
    userId,
    sessionId,
    String(body?.episode_key || ''),
    String(body?.cue_hash || ''),
    String(body?.series || ''),
    String(body?.title || ''),
    String(body?.site || 'generic'),
    String(body?.media_type || 'anime'),
    Math.max(0, Number(body?.watch_time_ms ?? (Number(body?.watch_seconds || 0) * 1000)) || 0),
    Math.max(0, Number(body?.lines_seen || 0) || 0),
    Math.max(0, Number(body?.words_mined || 0) || 0),
    Math.max(0, Number(body?.gap_words_encountered ?? body?.gap_words_seen ?? 0) || 0),
    String(body?.source_url || ''),
    nowTs,
  ]);
  return c.json({ ok: true, session_id: sessionId, cloud_synced: true });
});

app.get('/api/link/episodes/:cue_hash', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const cueHash = decodeURIComponent(c.req.param('cue_hash') || '').trim();
  await initTursoSchema(c);

  const res = await queryTurso(
    c,
    `SELECT cue_hash, title, series, episode_number, episode_key, site, media_type, duration_ms, known_pct, updated_at
     FROM user_episode_cues WHERE user_id = ? AND cue_hash = ? LIMIT 1`,
    [userId, cueHash]
  );
  const r = res?.rows?.[0];
  if (!r) return c.json({ error: 'Episode not found' }, 404);
  const durMs = Number(_cellVal(r[7], 0)) || 0;
  return c.json({
    hash: String(_cellVal(r[0], cueHash)),
    title: String(_cellVal(r[1], '')),
    series: String(_cellVal(r[2], '')),
    episode_number: Number(_cellVal(r[3], 1)) || 1,
    episode_key: String(_cellVal(r[4], '')),
    site: String(_cellVal(r[5], 'generic')),
    media_type: String(_cellVal(r[6], 'anime')),
    duration_ms: durMs,
    known_pct: Number(_cellVal(r[8], 0)) || 0,
    has_cues: true,
    ts: String(_cellVal(r[9], '')),
    minutes: Math.round((durMs / 60000) * 10) / 10,
  });
});

// ---------------------------------------------------------------------------
// Edge User Known Words, Cards Save, Kanji Mastery, Settings & Study Sync
// ---------------------------------------------------------------------------
app.get('/api/known-words', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  await initTursoSchema(c);

  const markedKnown = [];
  const minedWords = [];
  const txRes = await executeTursoTransaction(c, [
    { sql: `SELECT word FROM user_known_words WHERE user_id = ? AND status = 'known'`, args: [userId] },
    { sql: `SELECT json_extract(payload, '$.expression'), json_extract(payload, '$.normalized_expression') FROM user_op_log WHERE user_id = ? AND op_type IN ('card_save', 'save_card', 'card') AND json_valid(payload) = 1 ORDER BY created_at DESC`, args: [userId] },
  ]);
  const kwRes = txRes?.[0];
  const opRes = txRes?.[1];
  for (const r of (kwRes?.rows || [])) {
    const w = String(_cellVal(r[0], '') || '').trim();
    if (w) markedKnown.push(w);
  }
  for (const r of (opRes?.rows || [])) {
    const w = String(_cellVal(r[0], '') || '').trim();
    const normW = String(_cellVal(r[1], '') || '').trim();
    if (w) minedWords.push(w);
    if (normW && normW !== w) minedWords.push(normW);
  }
  const allWords = Array.from(new Set([...markedKnown, ...minedWords]));
  c.header('Cache-Control', 'no-store');
  return c.json({ words: allWords, marked_known: markedKnown, mined_words: Array.from(new Set(minedWords)) });
});

app.post('/api/known-words/mark', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  const word = String(body?.word || '').trim();
  if (!word) return c.json({ error: 'Bad Request', detail: 'Missing word' }, 400);
  await initTursoSchema(c);
  await queryTurso(
    c,
    `INSERT INTO user_known_words (user_id, word, status, updated_at) VALUES (?, ?, 'known', ?)
     ON CONFLICT (user_id, word) DO UPDATE SET status = 'known', updated_at = excluded.updated_at`,
    [userId, word, Date.now()]
  );
  return c.json({ ok: true, word, status: 'known' });
});

app.delete('/api/known-words/mark/:word', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const word = decodeURIComponent(c.req.param('word') || '').trim();
  await initTursoSchema(c);
  await executeTursoTransaction(c, [
    { sql: `DELETE FROM user_known_words WHERE user_id = ? AND word = ?`, args: [userId, word] },
    { sql: `DELETE FROM user_kanji_progress WHERE user_id = ? AND kanji_char = ?`, args: [userId, word] },
  ]);
  return c.json({ ok: true, word, status: 'unknown' });
});

app.post('/api/vocab/inventory/bulk-state', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  const expressions = Array.isArray(body?.expressions) ? body.expressions.map(w => String(w || '').trim()).filter(Boolean) : [];
  const state = String(body?.state || 'known').trim().toLowerCase();
  if (!['known', 'learning', 'unseen', 'ignored'].includes(state)) {
    return c.json({ error: 'Bad Request', detail: `Invalid word state: ${state}` }, 400);
  }
  await initTursoSchema(c);
  const nowTs = Date.now();
  const stmts = expressions.slice(0, 200).map(w => (
    state === 'unseen'
      ? { sql: `DELETE FROM user_known_words WHERE user_id = ? AND word = ?`, args: [userId, w] }
      : {
          sql: `INSERT INTO user_known_words (user_id, word, status, updated_at) VALUES (?, ?, ?, ?)
                ON CONFLICT (user_id, word) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at`,
          args: [userId, w, state, nowTs],
        }
  ));
  if (stmts.length > 0) await executeTursoTransaction(c, stmts);
  return c.json({ ok: true, updated: stmts.length, state });
});

app.get('/api/cards', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const limit = Math.min(200, Math.max(1, parseInt(c.req.query('limit') || '50', 10) || 50));
  const offset = Math.max(0, parseInt(c.req.query('offset') || '0', 10) || 0);
  const deckFilter = String(c.req.query('deck') || c.req.query('deck_name') || '').trim();
  const searchFilter = String(c.req.query('search') || '').trim().toLowerCase();
  const syncStatusFilter = String(c.req.query('sync_status') || '').trim().toLowerCase();
  const jlptFilter = String(c.req.query('jlpt_level') || '').trim().toUpperCase();
  const sourceFilter = String(c.req.query('source_type') || '').trim().toLowerCase();

  await initTursoSchema(c);
  const res = await queryTurso(c, `
    SELECT id, payload, created_at
    FROM user_op_log
    WHERE user_id = ? AND op_type IN ('card_save', 'save_card', 'card')
    ORDER BY created_at DESC
    LIMIT 10000
  `, [userId]);

  const byExpr = new Map();
  for (const r of (res?.rows || [])) {
    const id = String(_cellVal(r[0], ''));
    let payload = {};
    try { payload = JSON.parse(String(_cellVal(r[1], '{}') || '{}')); } catch (_) { }
    const expr = String(payload?.expression || '').trim();
    if (!expr || /^word_\d+$/i.test(expr) || /^(test_|mock_)/i.test(expr)) continue;
    const cardDeck = String(payload?.deck_name || 'Default');
    const reading = String(payload?.reading || '');
    const dedupKey = `${expr}\0${reading}\0${cardDeck}`;
    if (byExpr.has(dedupKey)) continue;
    if (deckFilter && cardDeck !== deckFilter) continue;
    const cardSyncStatus = String(payload?.sync_status || 'synced').toLowerCase();
    if (syncStatusFilter && syncStatusFilter !== 'all' && cardSyncStatus !== syncStatusFilter) continue;
    const cardJlpt = String(payload?.jlpt_level || '').toUpperCase();
    if (jlptFilter && jlptFilter !== 'ALL' && cardJlpt !== jlptFilter) continue;
    const cardSource = String(payload?.source_type || '').toLowerCase();
    if (sourceFilter && sourceFilter !== 'all' && cardSource !== sourceFilter) continue;
    const meaning = String(payload?.meaning || '');
    if (searchFilter && !expr.toLowerCase().includes(searchFilter) && !reading.toLowerCase().includes(searchFilter) && !meaning.toLowerCase().includes(searchFilter)) {
      continue;
    }
    const rawImg = String(payload?.image || '');
    const imgVal = (rawImg.startsWith('data:') || rawImg.startsWith('http')) ? rawImg : '';
    const rawAudio = String(payload?.audio || '');
    const audioVal = (rawAudio.startsWith('data:') || rawAudio.startsWith('http')) ? rawAudio : '';
    byExpr.set(dedupKey, {
      id: payload?.id || id,
      expression: expr,
      reading,
      meaning,
      example_sentence: String(payload?.example_sentence || payload?.sentence || ''),
      example_translation: String(payload?.example_translation || payload?.sentence_translation || ''),
      image: imgVal,
      image_url: imgVal,
      audio: audioVal,
      audio_url: audioVal,
      tags: String(payload?.tags || ''),
      notes: String(payload?.notes || ''),
      hint: String(payload?.hint || ''),
      deck_name: cardDeck,
      jlpt_level: payload?.jlpt_level || null,
      source_type: payload?.source_type || null,
      source_url: payload?.source_url || null,
      sync_status: payload?.sync_status || 'synced',
      created_at: payload?.created_at || String(_cellVal(r[2], '')),
      updated_at: payload?.updated_at || String(_cellVal(r[2], '')),
    });
  }
  const allCards = Array.from(byExpr.values());
  const paged = allCards.slice(offset, offset + limit);
  return c.json({ cards: paged, total: allCards.length, limit, offset });
});

app.get('/api/cards/stats', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;

  await initTursoSchema(c);
  const res = await queryTurso(c, `
    SELECT payload, created_at
    FROM user_op_log
    WHERE user_id = ? AND op_type IN ('card_save', 'save_card', 'card')
    ORDER BY created_at DESC
    LIMIT 10000
  `, [userId]);

  const seen = new Set();
  const todayIso = new Date().toISOString().slice(0, 10);
  let synced = 0;
  let pending = 0;
  let today = 0;
  for (const r of (res?.rows || [])) {
    let payload = {};
    try { payload = JSON.parse(String(_cellVal(r[0], '{}') || '{}')); } catch (_) { }
    const expr = String(payload?.expression || '').trim();
    if (!expr || /^word_\d+$/i.test(expr) || /^(test_|mock_)/i.test(expr)) continue;
    const cardDeck = String(payload?.deck_name || 'Default');
    const reading = String(payload?.reading || '');
    const dedupKey = `${expr}\0${reading}\0${cardDeck}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    if (payload?.sync_status === 'pending') pending++;
    else synced++;
    const createdAt = String(payload?.created_at || _cellVal(r[1], '') || '');
    if (createdAt.startsWith(todayIso)) today++;
  }
  const total = seen.size;
  return c.json({
    total,
    total_cards: total,
    synced,
    synced_cards: synced,
    pending,
    pending_cards: pending,
    failed: 0,
    failed_cards: 0,
    today_cards: today,
    timeframe: { today },
    sync_ratio: { synced, pending, failed: 0 },
  });
});

function _normalizeCardExpr(val) {
  return String(val || '').normalize('NFKC').trim();
}

function _normalizeCardReading(val) {
  return String(val || '')
    .normalize('NFKC')
    .trim()
    .replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60))
    .replace(/[\s・]+/g, '');
}

app.post('/api/cards/save', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  const expression = String(body?.expression || '').trim();
  const normExpr = _normalizeCardExpr(expression);
  if (!expression) return c.json({ error: 'Bad Request', detail: 'Expression is required' }, 400);

  await initTursoSchema(c);
  let deckName = String(body?.deck_name || '').trim();
  if (!deckName || deckName === 'Default') {
    try {
      const prefRes = await queryTurso(c, `SELECT anki_deck FROM user_preferences WHERE user_id = ? LIMIT 1`, [userId]);
      const prefDeck = String(_cellVal(prefRes?.rows?.[0]?.[0], '') || '').trim();
      if (prefDeck) deckName = prefDeck;
    } catch (_) { }
  }
  if (!deckName) deckName = 'Default';

  // Duplicate check against existing saved cards in user_op_log
  const dupRes = await queryTurso(c, `
    SELECT id, payload FROM user_op_log
    WHERE user_id = ? AND op_type IN ('card_save', 'save_card', 'card')
      AND json_valid(payload) = 1
      AND (
        json_extract(payload, '$.expression') IN (?, ?)
        OR json_extract(payload, '$.normalized_expression') IN (?, ?)
      )
    ORDER BY created_at DESC LIMIT 25
  `, [userId, expression, normExpr, expression, normExpr]);
  const normReqReading = _normalizeCardReading(body?.reading);
  for (const row of (dupRes?.rows || [])) {
    const existingId = String(_cellVal(row[0], '') || '');
    let existingPayload = {};
    try { existingPayload = JSON.parse(String(_cellVal(row[1], '{}') || '{}')); } catch (_) { }
    const normExistingReading = _normalizeCardReading(existingPayload?.reading);
    const existingDeck = String(existingPayload?.deck_name || deckName).trim();
    const deckMatches = !deckName || deckName === 'Default' || existingDeck.toLowerCase() === deckName.toLowerCase();
    if (deckMatches && (!normReqReading || !normExistingReading || normReqReading === normExistingReading)) {
      return c.json({
        ok: true,
        id: existingId,
        card_id: existingId,
        deck_name: existingDeck || deckName,
        is_duplicate: true,
        status: 'already_saved',
        sync_destination: 'cloud',
      });
    }
  }

  const nowIso = new Date().toISOString();
  const cardId = String(body?.id || `cloud_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`);
  const payloadObj = {
    ...body,
    id: cardId,
    op_type: 'card_save',
    expression,
    reading: String(body?.reading || ''),
    meaning: String(body?.meaning || ''),
    example_sentence: String(body?.example_sentence || body?.sentence || ''),
    example_translation: String(body?.example_translation || body?.sentence_translation || ''),
    deck_name: deckName,
    created_at: body?.created_at || nowIso,
    updated_at: nowIso,
    sync_status: body?.sync_status === 'synced' ? 'synced' : 'pending',
  };

  await queryTurso(c, `
    INSERT INTO user_op_log (id, user_id, op_type, payload, ack, attempts, created_at)
    VALUES (?, ?, 'card_save', ?, 0, 0, ?)
    ON CONFLICT (user_id, id) DO UPDATE SET
      payload = excluded.payload,
      ack = 0,
      created_at = excluded.created_at
  `, [cardId, userId, JSON.stringify(payloadObj), nowIso]);

  return c.json({ ok: true, id: cardId, card_id: cardId, deck_name: deckName, sync_destination: 'cloud' });
});

app.post('/api/cards/bulk-deck', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  const cardIds = Array.isArray(body?.card_ids) ? body.card_ids.map((v) => String(v || '').trim()).filter(Boolean) : [];
  const deckName = String(body?.deck_name || '').trim();
  if (!deckName || cardIds.length === 0) {
    return c.json({ error: 'Bad Request', detail: 'card_ids and deck_name are required' }, 400);
  }

  await initTursoSchema(c);
  const res = await queryTurso(c, `
    SELECT id, payload
    FROM user_op_log
    WHERE user_id = ? AND op_type IN ('card_save', 'save_card', 'card')
    LIMIT 10000
  `, [userId]);

  const targetSet = new Set(cardIds);
  const nowIso = new Date().toISOString();
  const statements = [];
  const updatedIds = [];

  for (const r of (res?.rows || [])) {
    const rowId = String(_cellVal(r[0], ''));
    let payload = {};
    try { payload = JSON.parse(String(_cellVal(r[1], '{}') || '{}')); } catch (_) { }
    const payloadId = String(payload?.id || '');
    if (!targetSet.has(rowId) && (!payloadId || !targetSet.has(payloadId))) continue;
    payload.deck_name = deckName;
    payload.updated_at = nowIso;
    statements.push({
      sql: `UPDATE user_op_log SET payload = ?, ack = 0, created_at = ? WHERE user_id = ? AND id = ?`,
      args: [JSON.stringify(payload), nowIso, userId, rowId]
    });
    updatedIds.push(payloadId || rowId);
  }

  if (statements.length > 0) {
    await executeTursoTransaction(c, statements);
  }
  return c.json({ ok: true, updated_count: updatedIds.length, deck_name: deckName, card_ids: updatedIds });
});

app.get('/api/kanji/seen', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  await initTursoSchema(c);

  const txRes = await executeTursoTransaction(c, [
    { sql: `SELECT kanji_char, accuracy_percent, mastery_flags, review_count FROM user_kanji_progress WHERE user_id = ?`, args: [userId] },
    { sql: `SELECT word FROM user_known_words WHERE user_id = ? AND status = 'known'`, args: [userId] },
    { sql: `SELECT json_extract(payload, '$.expression') FROM user_op_log WHERE user_id = ? AND op_type IN ('card_save', 'save_card') ORDER BY created_at DESC LIMIT 1500`, args: [userId] },
  ]);

  const seen = {};
  const kpRes = txRes?.[0];
  const kwRes = txRes?.[1];
  const cardRes = txRes?.[2];

  const distinctWords = {};
  for (const r of (cardRes?.rows || [])) {
    const expr = String(_cellVal(r[0], '') || '').trim();
    if (!expr) continue;
    for (const ch of expr) {
      if (_KANJI_CHAR_RE.test(ch)) {
        if (!distinctWords[ch]) distinctWords[ch] = new Set();
        distinctWords[ch].add(expr);
      }
    }
  }
  for (const [ch, set] of Object.entries(distinctWords)) {
    seen[ch] = set.size;
  }

  for (const r of (kpRes?.rows || [])) {
    const ch = String(_cellVal(r[0], '') || '').trim();
    if (!ch) continue;
    const acc = Number(_cellVal(r[1], 0)) || 0;
    const flags = Number(_cellVal(r[2], 0)) || 0;
    const revs = Number(_cellVal(r[3], 0)) || 0;
    const score = (flags > 0 || acc >= 80 || revs >= 3) ? 3 : Math.max(1, revs);
    seen[ch] = Math.max(seen[ch] || 0, score);
  }

  for (const r of (kwRes?.rows || [])) {
    const w = String(_cellVal(r[0], '') || '').trim();
    for (const ch of w) {
      if (_KANJI_CHAR_RE.test(ch)) seen[ch] = Math.max(seen[ch] || 0, 3);
    }
  }
  return c.json({ seen_kanji: seen, total_seen: Object.keys(seen).length });
});

async function _handleGetLearnerSettings(c, next) {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  await initTursoSchema(c);
  const res = await queryTurso(c, `SELECT anki_deck, learner_level, prefs_json, updated_at FROM user_preferences WHERE user_id = ? LIMIT 1`, [userId]);
  const r = res?.rows?.[0];
  let prefs = {};
  if (r) {
    try { prefs = JSON.parse(String(_cellVal(r[2], '{}') || '{}')); } catch (_) { }
  }
  const ankiDeck = r ? String(_cellVal(r[0], '') || '') : (prefs.anki_deck || '');
  const rawLevel = r ? String(_cellVal(r[1], '') || '') : (prefs.learner_level || '');
  const learnerLevel = /^N[1-5]$/i.test(rawLevel.trim()) ? rawLevel.trim().toUpperCase() : '';
  const updatedAt = r ? Number(_cellVal(r[3], 0) || 0) : 0;
  return c.json({
    ok: true,
    updated_at: updatedAt,
    learner_level: learnerLevel,
    preferred_deck: ankiDeck,
    preferences: {
      ...prefs,
      anki_deck: ankiDeck,
      learner_level: learnerLevel,
    },
  });
}
app.get('/api/learner/settings', _handleGetLearnerSettings);
app.get('/api/learner', _handleGetLearnerSettings);

async function _handleGetDecks(c, next) {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) {
    return c.json({ ok: true, connected: false, decks: ['Default'] });
  }
  const userId = auth.user.sub;
  await initTursoSchema(c);
  const [prefRes, cardDecksRes] = await Promise.all([
    queryTurso(c, `SELECT anki_deck, prefs_json FROM user_preferences WHERE user_id = ? LIMIT 1`, [userId]).catch(() => null),
    queryTurso(c, `SELECT DISTINCT json_extract(payload, '$.deck_name') FROM user_op_log WHERE user_id = ? AND op_type IN ('card_save', 'save_card', 'card') AND json_valid(payload) = 1 LIMIT 100`, [userId]).catch(() => null),
  ]);
  const deckSet = new Set();
  const prefRow = prefRes?.rows?.[0];
  if (prefRow) {
    const primaryDeck = String(_cellVal(prefRow[0], '') || '').trim();
    if (primaryDeck) deckSet.add(primaryDeck);
    try {
      const prefs = JSON.parse(String(_cellVal(prefRow[1], '{}') || '{}'));
      if (Array.isArray(prefs?.anki_decks)) {
        prefs.anki_decks.forEach((d) => {
          const name = String(d || '').trim();
          if (name) deckSet.add(name);
        });
      }
      const prefDeck = String(prefs?.anki_deck || '').trim();
      if (prefDeck) deckSet.add(prefDeck);
    } catch (_) { }
  }
  (cardDecksRes?.rows || []).forEach((r) => {
    const name = String(_cellVal(r[0], '') || '').trim();
    if (name) deckSet.add(name);
  });
  if (deckSet.size === 0) deckSet.add('Default');
  return c.json({ ok: true, connected: false, decks: Array.from(deckSet) });
}
app.get('/api/anki/decks', _handleGetDecks);
app.get('/api/review/decks', _handleGetDecks);

async function _handleUpdateLearnerSettings(c, next) {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  const prefs = body?.preferences && typeof body.preferences === 'object' ? body.preferences : body;
  await initTursoSchema(c);

  const prevRes = await queryTurso(c, `SELECT anki_deck, learner_level, prefs_json FROM user_preferences WHERE user_id = ? LIMIT 1`, [userId]);
  const prevRow = prevRes?.rows?.[0];
  let mergedPrefs = {};
  if (prevRow) {
    try { mergedPrefs = JSON.parse(String(_cellVal(prevRow[2], '{}') || '{}')); } catch (_) { }
  }
  mergedPrefs = { ...mergedPrefs, ...prefs };
  const ankiDeck = String(prefs?.anki_deck ?? (prevRow ? _cellVal(prevRow[0], '') : '') ?? '').trim();
  const rawPrevLevel = prevRow ? String(_cellVal(prevRow[1], '') || '') : '';
  const rawNextLevel = prefs?.learner_level !== undefined ? String(prefs.learner_level || '') : rawPrevLevel;
  const learnerLevel = /^N[1-5]$/i.test(rawNextLevel.trim()) ? rawNextLevel.trim().toUpperCase() : '';

  await queryTurso(c, `
    INSERT INTO user_preferences (user_id, anki_deck, learner_level, prefs_json, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (user_id) DO UPDATE SET
      anki_deck = CASE WHEN excluded.anki_deck != '' THEN excluded.anki_deck ELSE user_preferences.anki_deck END,
      learner_level = CASE WHEN excluded.learner_level != '' THEN excluded.learner_level ELSE user_preferences.learner_level END,
      prefs_json = excluded.prefs_json,
      updated_at = excluded.updated_at
  `, [userId, ankiDeck, learnerLevel, JSON.stringify(mergedPrefs), Date.now()]);
  return c.json({ ok: true, preferences: { ...mergedPrefs, anki_deck: ankiDeck, learner_level: learnerLevel } });
}
app.put('/api/learner/settings', _handleUpdateLearnerSettings);
app.post('/api/learner/settings', _handleUpdateLearnerSettings);
app.put('/api/learner', _handleUpdateLearnerSettings);
app.post('/api/learner', _handleUpdateLearnerSettings);

app.post('/api/user/progress/sync', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  if (auth.user?.is_service || auth.user?.role === 'service') {
    return c.json({ error: 'Forbidden', message: 'Service key cannot mutate user progress' }, 403);
  }
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  await initTursoSchema(c);
  const eventId = String(body?.event_id || '').trim();
  if (eventId) {
    await queryTurso(c, `CREATE TABLE IF NOT EXISTS user_sync_events (user_id TEXT, event_id TEXT, created_at INTEGER, PRIMARY KEY (user_id, event_id))`);
    const dupRes = await queryTurso(c, `SELECT event_id FROM user_sync_events WHERE user_id = ? AND event_id = ? LIMIT 1`, [userId, eventId]);
    if ((dupRes?.rows || []).length > 0) {
      return c.json({ ok: true, deduplicated: true, event_id: eventId });
    }
  }
  const nowTs = Date.now();
  const stmts = [];
  for (const kp of (Array.isArray(body?.kanji_practices) ? body.kanji_practices : [])) {
    const ch = String(kp?.kanji_char || kp?.character || '').trim();
    if (!ch) continue;
    stmts.push({
      sql: `INSERT INTO user_kanji_progress (user_id, kanji_char, mastery_flags, accuracy_percent, review_count, last_practiced_at)
            VALUES (?, ?, ?, ?, 1, ?)
            ON CONFLICT (user_id, kanji_char) DO UPDATE SET
              mastery_flags = MAX(user_kanji_progress.mastery_flags, excluded.mastery_flags),
              accuracy_percent = MAX(user_kanji_progress.accuracy_percent, excluded.accuracy_percent),
              review_count = user_kanji_progress.review_count + 1,
              last_practiced_at = excluded.last_practiced_at`,
      args: [userId, ch, Number(kp?.mastery_flags || 0), Number(kp?.accuracy_percent || 0), nowTs],
    });
  }
  for (const vr of (Array.isArray(body?.vocab_reviews) ? body.vocab_reviews : [])) {
    const vid = String(vr?.vocab_id || vr?.word || '').trim();
    if (!vid) continue;
    stmts.push({
      sql: `INSERT INTO user_vocab_progress (user_id, vocab_id, state, stability, difficulty, reps, lapses, due_at, last_review_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (user_id, vocab_id) DO UPDATE SET
              state = excluded.state,
              reps = user_vocab_progress.reps + 1,
              last_review_at = excluded.last_review_at`,
      args: [userId, vid, String(vr?.state || 'learning'), Number(vr?.stability || 1), Number(vr?.difficulty || 5), Number(vr?.reps || 1), Number(vr?.lapses || 0), Number(vr?.due_at || nowTs), nowTs],
    });
  }
  for (const gr of (Array.isArray(body?.grammar_reviews) ? body.grammar_reviews : [])) {
    const pid = String(gr?.point_id || gr?.pattern_key || '').trim();
    if (!pid) continue;
    const ml = Number(gr?.mastery_level ?? 0);
    const cc = Number(gr?.consecutive_correct ?? 0);
    const ls = Number(gr?.last_studied_at || nowTs);
    stmts.push({
      sql: `INSERT INTO user_grammar_progress (user_id, point_id, mastery_level, consecutive_correct, last_studied_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT (user_id, point_id) DO UPDATE SET
              mastery_level = CASE WHEN excluded.last_studied_at >= COALESCE(user_grammar_progress.last_studied_at, 0) THEN excluded.mastery_level ELSE user_grammar_progress.mastery_level END,
              consecutive_correct = CASE WHEN excluded.last_studied_at >= COALESCE(user_grammar_progress.last_studied_at, 0) THEN excluded.consecutive_correct ELSE user_grammar_progress.consecutive_correct END,
              last_studied_at = MAX(COALESCE(user_grammar_progress.last_studied_at, 0), excluded.last_studied_at)`,
      args: [userId, pid, ml, cc, ls],
    });
  }
  if (eventId) {
    stmts.push({
      sql: `INSERT OR IGNORE INTO user_sync_events (user_id, event_id, created_at) VALUES (?, ?, ?)`,
      args: [userId, eventId, nowTs],
    });
  }
  if (stmts.length > 0) await executeTursoTransaction(c, stmts);
  return c.json({ ok: true, synced: { kanji: (body?.kanji_practices || []).length, vocab: (body?.vocab_reviews || []).length, grammar: (body?.grammar_reviews || []).length } });
});

app.get('/api/user/progress/summary', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  await initTursoSchema(c);
  const vRes = await queryTurso(c, `SELECT count(*) as total, SUM(CASE WHEN state = 1 THEN 1 ELSE 0 END) as learning, SUM(CASE WHEN state >= 2 THEN 1 ELSE 0 END) as review FROM user_vocab_progress WHERE user_id = ?`, [userId]);
  const kRes = await queryTurso(c, `SELECT count(*) as seen, SUM(CASE WHEN mastery_flags > 0 THEN 1 ELSE 0 END) as mastered FROM user_kanji_progress WHERE user_id = ?`, [userId]);
  const vr = vRes?.rows?.[0] || [];
  const kr = kRes?.rows?.[0] || [];
  return c.json({
    ok: true,
    summary: {
      vocab: {
        total: Number(_cellVal(vr[0], 0)) || 0,
        learning: Number(_cellVal(vr[1], 0)) || 0,
        review: Number(_cellVal(vr[2], 0)) || 0,
      },
      kanji: {
        seen: Number(_cellVal(kr[0], 0)) || 0,
        mastered: Number(_cellVal(kr[1], 0)) || 0,
      },
    },
  });
});

app.get('/api/user/progress/vocab/due', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  await initTursoSchema(c);
  const res = await queryTurso(c, `SELECT vocab_id, state, stability, due_at FROM user_vocab_progress WHERE user_id = ? LIMIT 50`, [userId]);
  const dueCards = [];
  for (const r of (res?.rows || [])) {
    const vid = String(_cellVal(r[0], ''));
    let expression = vid;
    let reading = '';
    if (c.env?.NEON_DATABASE_URL) {
      try {
        const neonRes = await fetch('https://neon.tech/sql', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: 'SELECT id, term, reading FROM vocab WHERE id = $1', params: [vid] })
        }).catch(() => null);
        if (neonRes?.ok) {
          const nd = await neonRes.json().catch(() => ({}));
          const row = nd?.rows?.[0];
          if (row) {
            expression = row.term || expression;
            reading = row.reading || '';
          }
        }
      } catch (_) { }
    }
    dueCards.push({
      vocab_id: vid,
      state: Number(_cellVal(r[1], 0)) || 0,
      stability: Number(_cellVal(r[2], 0)) || 0,
      due_at: _cellVal(r[3], null),
      expression,
      reading,
    });
  }
  return c.json({ ok: true, count: dueCards.length, due_cards: dueCards });
});

app.get('/api/user/progress/anime/:series_id', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const seriesId = decodeURIComponent(c.req.param('series_id') || '');
  await initTursoSchema(c);
  const res = await queryTurso(c, `SELECT series_id, episode_number, last_position_ms, completed FROM user_anime_progress WHERE user_id = ? AND series_id = ? ORDER BY episode_number ASC`, [userId, seriesId]);
  const episodes = (res?.rows || []).map(r => ({
    series_id: String(_cellVal(r[0], seriesId)),
    episode_number: Number(_cellVal(r[1], 1)) || 1,
    last_position_ms: Number(_cellVal(r[2], 0)) || 0,
    completed: Boolean(Number(_cellVal(r[3], 0))),
  }));
  return c.json({ ok: true, series_id: seriesId, episodes });
});

app.get('/api/user/progress/pull', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  await initTursoSchema(c);

  const txRes = await executeTursoTransaction(c, [
    { sql: `SELECT word, status, updated_at FROM user_known_words WHERE user_id = ?`, args: [userId] },
    { sql: `SELECT kanji_char, mastery_flags, accuracy_percent, review_count, last_practiced_at FROM user_kanji_progress WHERE user_id = ?`, args: [userId] },
    { sql: `SELECT anki_deck, learner_level, prefs_json, updated_at FROM user_preferences WHERE user_id = ? LIMIT 1`, args: [userId] },
    { sql: `SELECT point_id, mastery_level, consecutive_correct, last_studied_at FROM user_grammar_progress WHERE user_id = ?`, args: [userId] },
    { sql: `SELECT point_id, mastery_level, consecutive_correct, last_studied_at FROM grammar_reviews WHERE user_id = ?`, args: [userId] },
  ]);

  const knownWords = (txRes?.[0]?.rows || []).map(r => ({
    word: String(_cellVal(r[0], '') || '').trim(),
    status: String(_cellVal(r[1], 'known') || 'known').trim(),
    updated_at: Number(_cellVal(r[2], 0) || 0),
  })).filter(x => x.word);

  const kanjiPractices = (txRes?.[1]?.rows || []).map(r => ({
    kanji_char: String(_cellVal(r[0], '') || '').trim(),
    mastery_flags: Number(_cellVal(r[1], 0) || 0),
    accuracy_percent: Number(_cellVal(r[2], 0) || 0),
    review_count: Number(_cellVal(r[3], 0) || 0),
    last_practiced_at: Number(_cellVal(r[4], 0) || 0),
  })).filter(x => x.kanji_char);

  const prefRow = txRes?.[2]?.rows?.[0];
  let prefs = {};
  if (prefRow) {
    try { prefs = JSON.parse(String(_cellVal(prefRow[2], '{}') || '{}')); } catch (_) { }
  }
  const preferences = prefRow ? {
    ...prefs,
    anki_deck: String(_cellVal(prefRow[0], '') || prefs.anki_deck || ''),
    learner_level: String(_cellVal(prefRow[1], '') || prefs.learner_level || ''),
    updated_at: Number(_cellVal(prefRow[3], 0) || 0),
  } : null;

  const grammarMap = new Map();
  for (const r of (txRes?.[3]?.rows || [])) {
    const pid = String(_cellVal(r[0], '') || '').trim();
    if (!pid) continue;
    grammarMap.set(pid, {
      point_id: pid,
      mastery_level: Number(_cellVal(r[1], 0) || 0),
      consecutive_correct: Number(_cellVal(r[2], 0) || 0),
      last_studied_at: Number(_cellVal(r[3], 0) || 0),
    });
  }
  for (const r of (txRes?.[4]?.rows || [])) {
    const pid = String(_cellVal(r[0], '') || '').trim();
    if (!pid) continue;
    const ml = Number(_cellVal(r[1], 0) || 0);
    const cc = Number(_cellVal(r[2], 0) || 0);
    const ls = Number(_cellVal(r[3], 0) || 0);
    const prev = grammarMap.get(pid);
    if (!prev || ls >= prev.last_studied_at) {
      grammarMap.set(pid, {
        point_id: pid,
        mastery_level: ml,
        consecutive_correct: Math.max(prev?.consecutive_correct || 0, cc),
        last_studied_at: Math.max(prev?.last_studied_at || 0, ls),
      });
    }
  }
  const grammarProgress = Array.from(grammarMap.values());

  return c.json({
    ok: true,
    known_words: knownWords,
    kanji_practices: kanjiPractices,
    grammar_progress: grammarProgress,
    preferences,
  });
});

// ---------------------------------------------------------------------------
// Edge Turso Overlays for Vocab Inventory (Curated Shelves) & Grammar
// ---------------------------------------------------------------------------
async function _fetchRenderJson(c, method = 'GET', bodyText = undefined) {
  const renderBase = (c.env?.RENDER_BACKEND_URL || 'https://kiroku-backend-h0lv.onrender.com').replace(/\/$/, '');
  const url = new URL(c.req.url);
  const headers = new Headers(c.req.raw.headers);
  headers.set('Host', new URL(renderBase).host);
  return fetch(`${renderBase}${url.pathname}${url.search}`, {
    method,
    headers,
    body: bodyText,
  });
}

async function _fetchRenderJsonCached(c, ttlSeconds = 300) {
  const renderBase = (c.env?.RENDER_BACKEND_URL || 'https://kiroku-backend-h0lv.onrender.com').replace(/\/$/, '');
  const url = new URL(c.req.url);
  const cacheUrl = `${renderBase}${url.pathname}${url.search}`;
  const cacheKeyReq = new Request(cacheUrl, { method: 'GET' });
  let edgeCache = null;
  try {
    if (typeof caches !== 'undefined' && caches.default) {
      edgeCache = caches.default;
      const hit = await edgeCache.match(cacheKeyReq);
      if (hit) return hit;
    }
  } catch (_) { }

  const res = await _fetchRenderJson(c, 'GET');
  if (edgeCache && res && res.ok) {
    try {
      const h = new Headers(res.headers);
      h.set('Cache-Control', `public, max-age=${ttlSeconds}`);
      const toCache = new Response(res.clone().body, {
        status: res.status,
        statusText: res.statusText,
        headers: h,
      });
      c.executionCtx?.waitUntil(edgeCache.put(cacheKeyReq, toCache));
    } catch (_) { }
  }
  return res;
}

async function _getUserVocabOverlay(c, userId) {
  await initTursoSchema(c);
  const [kwRes, opRes] = await Promise.all([
    queryTurso(c, `SELECT word, status FROM user_known_words WHERE user_id = ?`, [userId]).catch(() => null),
    queryTurso(c, `SELECT json_extract(payload, '$.expression'), json_extract(payload, '$.deinflected_text') FROM user_op_log WHERE user_id = ? AND op_type IN ('card_save', 'save_card') LIMIT 5000`, [userId]).catch(() => null),
  ]);
  const knownMap = new Map();
  for (const r of (kwRes?.rows || [])) {
    const w = String(_cellVal(r[0], '') || '').trim();
    const st = String(_cellVal(r[1], 'known') || 'known').trim().toLowerCase();
    if (w) knownMap.set(w, st);
  }
  const minedSet = new Set();
  for (const r of (opRes?.rows || [])) {
    const e1 = String(_cellVal(r[0], '') || '').trim();
    const e2 = String(_cellVal(r[1], '') || '').trim();
    if (e1) minedSet.add(e1);
    if (e2) minedSet.add(e2);
  }
  return { knownMap, minedSet };
}

function _resolveOverlayWordState(expr, reading, knownMap, minedSet, fallbackState = 'unseen') {
  const e = String(expr || '').trim();
  const r = String(reading || '').trim();
  const matched = (e && knownMap.get(e)) || (r && knownMap.get(r));
  if (matched) return matched;
  if ((e && minedSet.has(e)) || (r && minedSet.has(r))) return 'learning';
  return fallbackState || 'unseen';
}

app.get('/api/vocab/coverage', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return next();
  const userId = auth.user.sub;

  const baseUrl = String(c.env?.RENDER_BACKEND_URL || 'https://kiroku-backend-h0lv.onrender.com').replace(/\/$/, '');
  const fetchCachedRenderPath = async (pathWithQuery) => {
    const cacheKey = new Request(`${baseUrl}${pathWithQuery}`, { method: 'GET' });
    const cache = typeof caches !== 'undefined' ? caches.default : null;
    if (cache) {
      const hit = await cache.match(cacheKey).catch(() => null);
      if (hit && hit.ok) return hit.json().catch(() => null);
    }
    const resp = await fetch(`${baseUrl}${pathWithQuery}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    if (!resp.ok) return null;
    const data = await resp.json().catch(() => null);
    if (cache && data) {
      await cache.put(
        cacheKey,
        new Response(JSON.stringify(data), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' },
        })
      ).catch(() => {});
    }
    return data;
  };

  const [covData, invData, overlay] = await Promise.all([
    fetchCachedRenderPath('/api/vocab/coverage').catch(() => null),
    fetchCachedRenderPath('/api/vocab/inventory?include_reference=true&jlpt_level=N3&cumulative=true&limit=5000&offset=0').catch(() => null),
    _getUserVocabOverlay(c, userId).catch(() => ({ knownMap: new Map(), minedSet: new Set() })),
  ]);

  if (!covData || typeof covData !== 'object') return next();
  const levels = covData.levels && typeof covData.levels === 'object' ? covData.levels : {};
  const { knownMap, minedSet } = overlay;

  // Map expression/reading -> highest JLPT level from reference inventory
  const wordLevelMap = new Map();
  if (Array.isArray(invData?.items)) {
    for (const item of invData.items) {
      const lvl = String(item?.jlpt_level || '').toUpperCase();
      if (!['N5', 'N4', 'N3', 'N2', 'N1'].includes(lvl)) continue;
      const expr = String(item?.expression || item?.word || '').trim();
      const reading = String(item?.reading || '').trim();
      if (expr && !wordLevelMap.has(expr)) wordLevelMap.set(expr, lvl);
      if (reading && !wordLevelMap.has(reading)) wordLevelMap.set(reading, lvl);
    }
  }

  for (const lvl of ['N5', 'N4', 'N3', 'N2', 'N1']) {
    if (!levels[lvl]) levels[lvl] = { level: lvl, total: 0, known: 0, mined: 0 };
    levels[lvl].known = 0;
    levels[lvl].mined = 0;
  }

  const countedWords = new Set();
  let totalKnown = 0;
  let totalMined = 0;

  for (const [w, st] of knownMap.entries()) {
    if (st !== 'known' || countedWords.has(w)) continue;
    countedWords.add(w);
    totalKnown++;
    const lvl = wordLevelMap.get(w);
    if (lvl && levels[lvl]) levels[lvl].known++;
  }

  for (const w of minedSet) {
    if (countedWords.has(w)) continue;
    countedWords.add(w);
    totalMined++;
    const lvl = wordLevelMap.get(w);
    if (lvl && levels[lvl]) levels[lvl].mined++;
  }

  covData.levels = levels;
  covData.total_known = Math.max(Number(covData.total_known || 0), totalKnown);
  covData.total_mined = Math.max(Number(covData.total_mined || 0), totalMined);
  return c.json(covData);
});

app.get('/api/vocab/inventory', async (c, next) => {
  if (!c.env?.NEON_SQL_URL && !c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return next();
  const userId = auth.user.sub;

  const [renderResp, overlay] = await Promise.all([
    _fetchRenderJsonCached(c, 300),
    _getUserVocabOverlay(c, userId).catch(() => ({ knownMap: new Map(), minedSet: new Set() })),
  ]);
  if (!renderResp.ok) return renderResp;
  const data = await renderResp.json().catch(() => null);
  if (!data || typeof data !== 'object') return next();

  const { knownMap, minedSet } = overlay;
  if ((knownMap.size > 0 || minedSet.size > 0) && Array.isArray(data.items)) {
    const counts = { total: data.items.length, known: 0, learning: 0, unseen: 0, ignored: 0 };
    for (const item of data.items) {
      const expr = String(item?.expression || item?.word || '').trim();
      const reading = String(item?.reading || '').trim();
      item.state = _resolveOverlayWordState(expr, reading, knownMap, minedSet, item.state);
      if ((expr && minedSet.has(expr)) || (reading && minedSet.has(reading))) {
        item.is_mined = true;
      }
      const st = String(item.state || 'unseen').toLowerCase();
      if (counts[st] !== undefined) counts[st] += 1;
      else counts.unseen += 1;
    }
    if (data.counts_by_state && typeof data.counts_by_state === 'object' && data.items.length >= Number(data.counts_by_state.total || 0)) {
      data.counts_by_state = counts;
    }
  }
  return c.json(data);
});

app.get('/api/vocab-practice/transitive-pairs', async (c, next) => {
  if (!c.env?.NEON_SQL_URL && !c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return next();
  const userId = auth.user.sub;

  const [renderResp, overlay] = await Promise.all([
    _fetchRenderJsonCached(c, 300),
    _getUserVocabOverlay(c, userId).catch(() => ({ knownMap: new Map(), minedSet: new Set() })),
  ]);
  if (!renderResp.ok) return renderResp;
  const data = await renderResp.json().catch(() => null);
  if (!data || typeof data !== 'object') return next();

  const { knownMap, minedSet } = overlay;
  const masteryFilter = String(c.req.query('mastery') || '').trim().toLowerCase();
  if (Array.isArray(data.pairs)) {
    const summaryCounts = { both_known: 0, half_known: 0, learning: 0, unseen: 0 };
    const filtered = [];
    for (const pair of data.pairs) {
      const vt = pair?.transitive;
      const vi = pair?.intransitive;
      if (vt) {
        vt.state = _resolveOverlayWordState(vt.expression, vt.reading, knownMap, minedSet, vt.state);
        if (minedSet.has(String(vt.expression || '').trim())) vt.is_mined = true;
      }
      if (vi) {
        vi.state = _resolveOverlayWordState(vi.expression, vi.reading, knownMap, minedSet, vi.state);
        if (minedSet.has(String(vi.expression || '').trim())) vi.is_mined = true;
      }
      const vtState = vt?.state || 'unseen';
      const viState = vi?.state || 'unseen';
      if (vtState === 'known' && viState === 'known') pair.pair_mastery = 'both_known';
      else if (vtState === 'known' || viState === 'known') pair.pair_mastery = 'half_known';
      else if (vtState === 'learning' || viState === 'learning' || vt?.is_mined || vi?.is_mined) pair.pair_mastery = 'learning';
      else pair.pair_mastery = 'unseen';

      summaryCounts[pair.pair_mastery] = (summaryCounts[pair.pair_mastery] || 0) + 1;
      if (!masteryFilter || masteryFilter === 'all' || pair.pair_mastery === masteryFilter) {
        filtered.push(pair);
      }
    }
    data.pairs = filtered;
    data.total = filtered.length;
    if (data.summary && typeof data.summary === 'object') {
      data.summary = {
        ...data.summary,
        ...summaryCounts,
      };
    }
  }
  return c.json(data);
});

app.get('/api/vocab-practice/keigo', async (c, next) => {
  if (!c.env?.NEON_SQL_URL && !c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return next();
  const userId = auth.user.sub;

  const [renderResp, overlay] = await Promise.all([
    _fetchRenderJsonCached(c, 300),
    _getUserVocabOverlay(c, userId).catch(() => ({ knownMap: new Map(), minedSet: new Set() })),
  ]);
  if (!renderResp.ok) return renderResp;
  const data = await renderResp.json().catch(() => null);
  if (!data || typeof data !== 'object') return next();

  const { knownMap, minedSet } = overlay;
  if (Array.isArray(data.items)) {
    let mastered = 0;
    let learning = 0;
    let unseen = 0;
    for (const trio of data.items) {
      for (const key of ['sonkeigo', 'kenjougo', 'teineigo']) {
        const f = trio?.[key];
        if (f) {
          f.state = _resolveOverlayWordState(f.expression, f.reading, knownMap, minedSet, f.state);
          if (minedSet.has(String(f.expression || '').trim())) f.is_mined = true;
        }
      }
      const sonState = trio?.sonkeigo?.state || 'unseen';
      const kenState = trio?.kenjougo?.state || 'unseen';
      if (sonState === 'known' && kenState === 'known') {
        trio.mastery_status = 'mastered';
        mastered += 1;
      } else if (
        sonState === 'known' || kenState === 'known' ||
        sonState === 'learning' || kenState === 'learning' ||
        trio?.sonkeigo?.is_mined || trio?.kenjougo?.is_mined
      ) {
        trio.mastery_status = 'learning';
        learning += 1;
      } else {
        trio.mastery_status = 'unseen';
        unseen += 1;
      }
    }
    if (data.summary && typeof data.summary === 'object') {
      data.summary = {
        ...data.summary,
        total_trios: data.items.length,
        mastered,
        learning,
        unseen,
      };
    }
  }
  return c.json(data);
});

app.get('/api/vocab-practice/gap-breakdown', async (c, next) => {
  if (!c.env?.NEON_SQL_URL && !c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return next();
  const userId = auth.user.sub;

  const [renderResp, overlay] = await Promise.all([
    _fetchRenderJsonCached(c, 300),
    _getUserVocabOverlay(c, userId).catch(() => ({ knownMap: new Map(), minedSet: new Set() })),
  ]);
  if (!renderResp.ok) return renderResp;
  const data = await renderResp.json().catch(() => null);
  if (!data || typeof data !== 'object') return next();

  const { knownMap, minedSet } = overlay;
  if (data.breakdown && typeof data.breakdown === 'object') {
    const newCounts = {};
    let totalGaps = 0;
    for (const [cat, arr] of Object.entries(data.breakdown)) {
      const list = Array.isArray(arr) ? arr : [];
      const filtered = [];
      for (const g of list) {
        const expr = String(g?.expression || '').trim();
        const st = _resolveOverlayWordState(expr, g?.reading, knownMap, minedSet, g?.state || 'unseen');
        if (st === 'known' || minedSet.has(expr)) continue;
        if (st !== 'unseen') g.state = st;
        filtered.push(g);
      }
      data.breakdown[cat] = filtered;
      newCounts[cat] = filtered.length;
      totalGaps += filtered.length;
    }
    data.counts = newCounts;
    data.total_gaps = totalGaps;
  }
  return c.json(data);
});

app.get('/api/vocab/gaps', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return next();
  const userId = auth.user.sub;

  const [renderResp, overlay] = await Promise.all([
    _fetchRenderJsonCached(c, 300),
    _getUserVocabOverlay(c, userId).catch(() => ({ knownMap: new Map(), minedSet: new Set() })),
  ]);
  if (!renderResp.ok) return renderResp;
  const data = await renderResp.json().catch(() => null);
  if (!data || typeof data !== 'object') return next();

  const { knownMap, minedSet } = overlay;
  if (Array.isArray(data.gaps)) {
    data.gaps = data.gaps.filter((g) => {
      const expr = String(g?.expression || '').trim();
      const st = _resolveOverlayWordState(expr, g?.reading, knownMap, minedSet, 'unseen');
      return st !== 'known' && !minedSet.has(expr);
    });
    data.total_gaps = data.gaps.length;
  }
  return c.json(data);
});

function _overlayGrammarList(list, grMap) {
  if (!Array.isArray(list) || grMap.size === 0) return;
  for (const p of list) {
    const key = String(p?.pattern_key || p?.point_id || '').trim();
    if (!key || !grMap.has(key)) continue;
    const g = grMap.get(key);
    if (g.mastery_level < 0) {
      p.status = 'ignored';
      p.pipeline_status = 'unseen';
      p.mastery_score = 0;
      p.drill_count = 0;
      continue;
    }
    p.mastery_score = g.mastery_level > 1 ? g.mastery_level / 100 : g.mastery_level;
    p.drill_count = g.consecutive_correct;
    if (g.mastery_level >= 80) {
      p.status = 'known';
      p.pipeline_status = 'mastered';
    } else if (g.mastery_level > 0 || g.consecutive_correct > 0) {
      p.status = 'learning';
      p.pipeline_status = 'encountered';
    } else {
      p.status = 'new';
      p.pipeline_status = 'unseen';
    }
  }
}

function _overlayGrammarRoadmap(data, grMap) {
  if (!data || typeof data !== 'object' || grMap.size === 0) return;
  const groups = Array.isArray(data.stages) ? data.stages : (Array.isArray(data.hubs) ? data.hubs : []);
  for (const grp of groups) {
    if (!Array.isArray(grp?.points)) continue;
    _overlayGrammarList(grp.points, grMap);
    let mastered = 0;
    let encountered = 0;
    let masterySum = 0;
    for (const pt of grp.points) {
      const st = pt?.pipeline_status;
      if (st === 'mastered') {
        mastered++;
        encountered++;
      } else if (st === 'encountered' || Number(pt?.seen_count || 0) > 0) {
        encountered++;
      }
      const ms = Number(pt?.mastery_score || 0);
      masterySum += ms <= 1 ? ms * 100 : ms;
    }
    const total = grp.points.length;
    if (!grp.stats || typeof grp.stats !== 'object') grp.stats = {};
    grp.stats.total_points = total;
    grp.stats.mastered_points = mastered;
    grp.stats.encountered_points = encountered;
    grp.stats.avg_mastery_pct = total > 0 ? Math.round(masterySum / total) : 0;
  }
}

async function _getGrammarReviewMap(c, userId) {
  await initTursoSchema(c);
  const [grRes, ugpRes] = await Promise.all([
    queryTurso(c, `SELECT point_id, mastery_level, consecutive_correct, last_studied_at FROM grammar_reviews WHERE user_id = ?`, [userId]).catch(() => null),
    queryTurso(c, `SELECT point_id, mastery_level, consecutive_correct, last_studied_at FROM user_grammar_progress WHERE user_id = ?`, [userId]).catch(() => null),
  ]);
  const map = new Map();
  for (const rows of [ugpRes?.rows || [], grRes?.rows || []]) {
    for (const r of rows) {
      const pid = String(_cellVal(r[0], '') || '').trim();
      if (!pid) continue;
      const ml = Number(_cellVal(r[1], 0) || 0);
      const cc = Number(_cellVal(r[2], 0) || 0);
      const ls = Number(_cellVal(r[3], 0) || 0);
      const prev = map.get(pid);
      if (!prev || ls > prev.last_studied_at || (ls === prev.last_studied_at && (ml < 0 || ml > prev.mastery_level || cc > prev.consecutive_correct))) {
        map.set(pid, {
          mastery_level: ml,
          consecutive_correct: cc,
          last_studied_at: ls,
        });
      }
    }
  }
  return map;
}

app.get('/api/grammar/points', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return next();
  const [renderResp, grMap] = await Promise.all([
    _fetchRenderJsonCached(c, 300),
    _getGrammarReviewMap(c, auth.user.sub).catch(() => new Map()),
  ]);
  if (!renderResp.ok) return renderResp;
  const data = await renderResp.json().catch(() => null);
  if (!data) return next();
  _overlayGrammarList(Array.isArray(data) ? data : (data.points || data.items), grMap);
  return c.json(data);
});

app.get('/api/grammar/syllabus', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return next();
  const [renderResp, grMap] = await Promise.all([
    _fetchRenderJsonCached(c, 300),
    _getGrammarReviewMap(c, auth.user.sub).catch(() => new Map()),
  ]);
  if (!renderResp.ok) return renderResp;
  const data = await renderResp.json().catch(() => null);
  if (!data) return next();
  _overlayGrammarList(data.points || data.items || data.syllabus, grMap);
  return c.json(data);
});

app.get('/api/grammar/stats', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return next();
  const baseUrl = String(c.env?.RENDER_BACKEND_URL || 'https://kiroku-backend-h0lv.onrender.com').replace(/\/$/, '');
  const fetchSyllabus = async () => {
    const syllabusUrl = `${baseUrl}/api/grammar/syllabus?limit=1000&offset=0`;
    const cache = typeof caches !== 'undefined' ? caches.default : null;
    const cacheReq = new Request(syllabusUrl, { method: 'GET' });
    if (cache) {
      const hit = await cache.match(cacheReq).catch(() => null);
      if (hit && hit.ok) return hit.json().catch(() => null);
    }
    const resp = await fetch(syllabusUrl, { method: 'GET', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    if (!resp.ok) return null;
    const json = await resp.json().catch(() => null);
    if (cache && json) {
      await cache.put(cacheReq, new Response(JSON.stringify(json), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' } })).catch(() => {});
    }
    return json;
  };
  const [renderResp, grMap, syllabusData] = await Promise.all([
    _fetchRenderJsonCached(c, 300),
    _getGrammarReviewMap(c, auth.user.sub).catch(() => new Map()),
    fetchSyllabus().catch(() => null),
  ]);
  if (!renderResp.ok) return renderResp;
  const data = await renderResp.json().catch(() => null);
  if (!data || typeof data !== 'object') return next();
  if (grMap.size > 0) {
    const levelByKey = new Map();
    const sylItems = Array.isArray(syllabusData?.points) ? syllabusData.points : (Array.isArray(syllabusData?.items) ? syllabusData.items : []);
    for (const pt of sylItems) {
      const key = String(pt?.pattern_key || pt?.id || '').trim();
      const lvl = String(pt?.level || pt?.jlpt_level || '').toUpperCase();
      if (key && ['N5', 'N4', 'N3', 'N2', 'N1'].includes(lvl)) {
        levelByKey.set(key, lvl);
      }
    }
    let mastered = 0;
    let learning = 0;
    const knownByLevel = { N5: 0, N4: 0, N3: 0, N2: 0, N1: 0 };
    const learningByLevel = { N5: 0, N4: 0, N3: 0, N2: 0, N1: 0 };
    for (const [pid, g] of grMap.entries()) {
      const lvl = levelByKey.get(String(pid || '').trim());
      if (g.mastery_level >= 80) {
        mastered++;
        if (lvl) knownByLevel[lvl]++;
      } else if (g.mastery_level > 0 || g.consecutive_correct > 0) {
        learning++;
        if (lvl) learningByLevel[lvl]++;
      }
    }
    data.mastered = Math.max(Number(data.mastered || 0), mastered);
    data.learning = Math.max(Number(data.learning || 0), learning);
    if (data.coverage && typeof data.coverage === 'object') {
      for (const lvl of ['N5', 'N4', 'N3', 'N2', 'N1']) {
        if (data.coverage[lvl]) {
          data.coverage[lvl].known = Math.max(Number(data.coverage[lvl].known || 0), knownByLevel[lvl]);
        }
        if (data.counts_by_level?.[lvl]) {
          data.counts_by_level[lvl].known = Math.max(Number(data.counts_by_level[lvl].known || 0), knownByLevel[lvl]);
          data.counts_by_level[lvl].learning = Math.max(Number(data.counts_by_level[lvl].learning || 0), learningByLevel[lvl]);
        }
      }
    }
  }
  return c.json(data);
});

async function _handleGrammarRoadmapOverlay(c, next) {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return next();
  const [renderResp, grMap] = await Promise.all([
    _fetchRenderJsonCached(c, 300),
    _getGrammarReviewMap(c, auth.user.sub).catch(() => new Map()),
  ]);
  if (!renderResp.ok) return renderResp;
  const data = await renderResp.json().catch(() => null);
  if (!data) return next();
  _overlayGrammarRoadmap(data, grMap);
  return c.json(data);
}
app.get('/api/grammar/roadmap/flow', _handleGrammarRoadmapOverlay);
app.get('/api/grammar/roadmap/hubs', _handleGrammarRoadmapOverlay);

app.patch('/api/grammar/points/:patternKey', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const patternKey = decodeURIComponent(c.req.param('patternKey') || '').trim();
  const body = await c.req.json().catch(() => ({}));
  const status = String(body?.status || 'learning').trim().toLowerCase();
  const isReset = status === 'new' || status === 'unseen';
  const rawScore = status === 'ignored'
    ? -1
    : isReset
      ? Number(body?.mastery_score ?? 0)
      : Number(body?.mastery_score ?? (status === 'mastered' || status === 'known' ? 1.0 : 0.5));
  const masteryLevel = rawScore < 0 ? -1 : (rawScore <= 1.0 ? Math.round(rawScore * 100) : Math.round(rawScore));
  const drillCount = isReset ? Number(body?.drill_count ?? 0) : Number(body?.drill_count ?? 1);
  const nowTs = Date.now();
  await initTursoSchema(c);
  const upsertSql = (table) => `
    INSERT INTO ${table} (user_id, point_id, mastery_level, consecutive_correct, last_studied_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (user_id, point_id) DO UPDATE SET
      mastery_level = excluded.mastery_level,
      consecutive_correct = ${isReset || masteryLevel < 0 ? 'excluded.consecutive_correct' : `MAX(${table}.consecutive_correct, excluded.consecutive_correct)`},
      last_studied_at = excluded.last_studied_at
  `;
  await Promise.all([
    queryTurso(c, upsertSql('grammar_reviews'), [auth.user.sub, patternKey, masteryLevel, drillCount, nowTs]),
    queryTurso(c, upsertSql('user_grammar_progress'), [auth.user.sub, patternKey, masteryLevel, drillCount, nowTs]).catch(() => null),
  ]);
  return c.json({ ok: true, pattern_key: patternKey, status, mastery_score: masteryLevel < 0 ? 0 : masteryLevel / 100 });
});

app.post('/api/grammar/drills/verify', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return next();
  const rawBody = await c.req.text();
  const renderResp = await _fetchRenderJson(c, 'POST', rawBody);
  const data = await renderResp.clone().json().catch(() => null);
  let reqBody = {};
  try { reqBody = JSON.parse(rawBody || '{}'); } catch (_) { }
  const patternKey = String(reqBody?.pattern_key || reqBody?.point_id || data?.pattern_key || '').trim();
  if (renderResp.ok && patternKey) {
    const isCorrect = Boolean(data?.correct ?? data?.is_correct ?? true);
    const nowTs = Date.now();
    const masteryDelta = isCorrect ? 50 : 10;
    const correctFlag = isCorrect ? 1 : 0;
    await initTursoSchema(c).catch(() => { });
    const drillSql = (table) => `
      INSERT INTO ${table} (user_id, point_id, mastery_level, consecutive_correct, last_studied_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (user_id, point_id) DO UPDATE SET
        mastery_level = MIN(100, MAX(${table}.mastery_level, excluded.mastery_level)),
        consecutive_correct = CASE WHEN ? = 1 THEN ${table}.consecutive_correct + 1 ELSE 0 END,
        last_studied_at = excluded.last_studied_at
    `;
    await Promise.all([
      queryTurso(c, drillSql('grammar_reviews'), [auth.user.sub, patternKey, masteryDelta, correctFlag, nowTs, correctFlag]).catch(() => null),
      queryTurso(c, drillSql('user_grammar_progress'), [auth.user.sub, patternKey, masteryDelta, correctFlag, nowTs, correctFlag]).catch(() => null),
    ]);
  }
  return renderResp;
});

// ---------------------------------------------------------------------------
// Direct Neon Edge Dictionary & Capture Routes (bypasses Render cold-starts)
// ---------------------------------------------------------------------------
const NEON_DEFAULT_SQL_URL = 'https://ep-withered-cake-ar7rbuli.c-4.us-west-2.aws.neon.tech/sql';

async function queryNeon(c, sql, params = []) {
  const neonSqlUrl = c.env?.NEON_SQL_URL || NEON_DEFAULT_SQL_URL;
  const neonConnStr = c.env?.NEON_DATABASE_URL || c.env?.DATABASE_URL || '';
  if (!neonConnStr) return null;
  const headers = {
    'Content-Type': 'application/json',
    'Neon-Connection-String': neonConnStr,
  };
  const res = await fetch(neonSqlUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query: sql, params }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) {
    const err = await res.text().catch(() => '');
    throw new Error(`Neon SQL error (${res.status}): ${err}`);
  }
  const data = await res.json();
  return data.rows || [];
}

function _decodeNeonBytea(val) {
  if (!val) return null;
  if (val instanceof Uint8Array) return val;
  if (typeof val === 'string') {
    if (val.startsWith('\\x') || val.startsWith('\\\\x')) {
      const hex = val.replace(/^\\+x/, '');
      const bytes = new Uint8Array(hex.length / 2);
      for (let i = 0; i < bytes.length; i++) {
        bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      }
      return bytes;
    }
    try {
      const bin = atob(val);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bytes;
    } catch (_) {
      return null;
    }
  }
  return null;
}

async function _decompressContentBlob(blobVal) {
  const bytes = _decodeNeonBytea(blobVal);
  if (!bytes || bytes.length === 0) return null;
  try {
    const ds = new DecompressionStream('deflate');
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const out = await new Response(ds.readable).text();
    return JSON.parse(out);
  } catch (_) {
    return null;
  }
}

function _extractGlossesFromContent(node, out = []) {
  if (node == null) return out;
  if (typeof node === 'string') {
    const t = node.trim();
    if (t && !t.startsWith('http') && t !== 'JMdict') out.push(t);
    return out;
  }
  if (Array.isArray(node)) {
    for (const item of node) _extractGlossesFromContent(item, out);
    return out;
  }
  if (typeof node === 'object') {
    if (node.tag === 'rt' || node.tag === 'rp' || node.lang === 'ja') return out;
    const dataContent = String(node.data?.content || '');
    if (
      dataContent === 'part-of-speech-info' ||
      dataContent === 'info-gloss' ||
      dataContent === 'examples' ||
      dataContent.startsWith('example') ||
      dataContent === 'attribution' ||
      dataContent === 'references' ||
      dataContent === 'xref' ||
      dataContent === 'forms' ||
      dataContent === 'notes'
    ) {
      return out;
    }
    if (node.content !== undefined) _extractGlossesFromContent(node.content, out);
    else if (typeof node.text === 'string') _extractGlossesFromContent(node.text, out);
  }
  return out;
}

function _parseJsonArray(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [String(raw)];
    } catch (_) {
      return [raw];
    }
  }
  return [];
}

function _edgeJsonWithCors(c, payload, status = 200, cacheControl = '', extraHeaders = {}) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders };
  if (cacheControl) headers['Cache-Control'] = cacheControl;
  const origin = c.req.header('origin');
  if (origin && isAllowedOrigin(origin, c.env)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Credentials'] = 'true';
  }
  return new Response(JSON.stringify(payload), { status, headers });
}

async function _matchEdgeCache(c, cacheKeyReq) {
  try {
    if (typeof caches !== 'undefined' && caches.default) {
      const cached = await caches.default.match(cacheKeyReq);
      if (cached) {
        const h = new Headers(cached.headers);
        h.set('X-Kiroku-Edge-Cache', 'HIT');
        const origin = c.req.header('origin');
        if (origin && isAllowedOrigin(origin, c.env)) {
          h.set('Access-Control-Allow-Origin', origin);
          h.set('Access-Control-Allow-Credentials', 'true');
        }
        return new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers: h });
      }
    }
  } catch (_) { }
  return null;
}

function _storeEdgeCache(c, cacheKeyReq, payload, ttlSeconds) {
  try {
    if (typeof caches !== 'undefined' && caches.default) {
      const toCache = new Response(JSON.stringify(payload), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': `public, max-age=${ttlSeconds}`,
        },
      });
      c.executionCtx?.waitUntil(caches.default.put(cacheKeyReq, toCache));
    }
  } catch (_) { }
}

async function _buildEdgeLookupPayload(c, queryTerm) {
  const q = String(queryTerm || '').trim();
  if (!q) return null;

  const kanjiChars = Array.from(new Set(q.match(/[\u4e00-\u9faf]/g) || [])).slice(0, 6);
  const [termRows, jlptRows, kanjiRows] = await Promise.all([
    queryNeon(
      c,
      `SELECT term, reading, dictionary, score, def_tags, term_tags, content_blob
       FROM terms
       WHERE term = $1 OR reading = $1 OR norm_term = $1 OR norm_reading = $1
       ORDER BY CASE WHEN term = $1 THEN 2 WHEN reading = $1 THEN 1 ELSE 0 END DESC, score DESC
       LIMIT 10`,
      [q]
    ),
    queryNeon(
      c,
      `SELECT word, reading, meanings, level, examples
       FROM jlpt_vocab
       WHERE word = $1 OR reading = $1
       LIMIT 3`,
      [q]
    ),
    kanjiChars.length > 0
      ? queryNeon(
        c,
        `SELECT character, onyomi, kunyomi, meanings_json FROM kanji WHERE character = ANY($1)`,
        [kanjiChars]
      ).catch(() => [])
      : Promise.resolve([]),
  ]);

  if ((!termRows || termRows.length === 0) && (!jlptRows || jlptRows.length === 0)) {
    return null;
  }

  const entries = [];
  for (const r of (termRows || []).slice(0, 5)) {
    const content = await _decompressContentBlob(r.content_blob);
    const rawGlosses = _extractGlossesFromContent(content);
    const seen = new Set();
    const deduped = [];
    for (const g of rawGlosses) {
      const low = g.toLowerCase();
      if (!seen.has(low)) {
        seen.add(low);
        deduped.push(g);
      }
    }
    const senses = deduped.length > 0
      ? deduped.slice(0, 8).map((g, i) => ({ index: i + 1, glosses: [g] }))
      : [];
    const tags = [
      ...String(r.def_tags || '').split(/\s+/).filter(Boolean),
      ...String(r.term_tags || '').split(/\s+/).filter(Boolean),
    ];
    entries.push({
      dictionary: r.dictionary || 'Jitendex',
      term: r.term || q,
      reading: r.reading || '',
      senses,
      tags,
    });
  }

  const jRow = (jlptRows && jlptRows[0]) || null;
  const jlptMeanings = jRow ? _parseJsonArray(jRow.meanings) : [];
  const jlptExamples = jRow ? _parseJsonArray(jRow.examples) : [];
  const ex0 = (jlptExamples[0] && typeof jlptExamples[0] === 'object') ? jlptExamples[0] : {};

  if (entries.length === 0 && jRow) {
    entries.push({
      dictionary: 'JLPT Reference',
      term: jRow.word || q,
      reading: jRow.reading || '',
      senses: jlptMeanings.map((m, i) => ({ index: i + 1, glosses: [String(m)] })),
      tags: jRow.level ? [jRow.level] : [],
    });
  }

  const primary = entries[0] || {};
  const primaryExpr = primary.term || jRow?.word || q;
  let resolvedKanjiRows = kanjiRows || [];
  if (resolvedKanjiRows.length === 0) {
    const exprKanji = Array.from(new Set(String(primaryExpr).match(/[\u4e00-\u9faf]/g) || [])).slice(0, 6);
    if (exprKanji.length > 0) {
      resolvedKanjiRows = await queryNeon(
        c,
        `SELECT character, onyomi, kunyomi, meanings_json FROM kanji WHERE character = ANY($1)`,
        [exprKanji]
      ).catch(() => []);
    }
  }
  const primarySenses = primary.senses || [];
  const meaningText = primarySenses.length > 0
    ? primarySenses.slice(0, 4).map((s) => (s.glosses || []).join(', ')).filter(Boolean).join('; ')
    : jlptMeanings.join('; ');

  const kanjiEntries = resolvedKanjiRows.map((k) => ({
    character: k.character,
    onyomi: k.onyomi || '',
    kunyomi: k.kunyomi || '',
    meanings: _parseJsonArray(k.meanings_json),
  }));

  return {
    query: q,
    expression: primary.term || jRow?.word || q,
    reading: primary.reading || jRow?.reading || '',
    meaning: meaningText,
    jlpt_level: jRow?.level || null,
    example_sentence: String(ex0.ja || ''),
    example_translation: String(ex0.en || ''),
    entries,
    kanji: kanjiEntries,
    kanji_entries: kanjiEntries,
  };
}

app.get('/api/dictionary/search-english', async (c, next) => {
  if (!c.env?.NEON_DATABASE_URL) return next();
  const hit = await _matchEdgeCache(c, c.req.raw);
  if (hit) return hit;

  const q = String(c.req.query('query') || c.req.query('q') || '').trim();
  const limit = Math.min(Math.max(1, parseInt(c.req.query('limit') || '20', 10)), 50);
  if (!q) return _edgeJsonWithCors(c, { entries: [], count: 0 });

  try {
    const hasJapanese = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/.test(q);
    const levelWeights = { N5: 50, N4: 40, N3: 30, N2: 20, N1: 10 };
    const scored = [];
    const seenKeys = new Set();

    if (hasJapanese) {
      const prefixLike = `${q}%`;
      const [jlptRows, termRows] = await Promise.all([
        queryNeon(
          c,
          `SELECT word, reading, meanings, level FROM jlpt_vocab
           WHERE word LIKE $1 OR reading LIKE $1 LIMIT 40`,
          [prefixLike]
        ),
        queryNeon(
          c,
          `SELECT term, reading, score, content_blob FROM terms
           WHERE term = $1 OR reading = $1 OR norm_term = $1 OR norm_reading = $1
              OR term LIKE $2 OR reading LIKE $2
           ORDER BY CASE WHEN term = $1 OR reading = $1 THEN 2 ELSE 0 END DESC, score DESC
           LIMIT 30`,
          [q, prefixLike]
        ),
      ]);

      for (const r of (jlptRows || [])) {
        const w = String(r.word || '').trim();
        const rd = String(r.reading || w).trim();
        const key = `${w}|${rd}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        const meaningsList = _parseJsonArray(r.meanings);
        const primaryGloss = String(meaningsList[0] || '');
        const lvl = String(r.level || '').toUpperCase();
        let score = levelWeights[lvl] || 0;
        if (w === q || rd === q) score += 200;
        else if (w.startsWith(q) || rd.startsWith(q)) score += 100;
        else score += 30;
        scored.push({
          score,
          term: w,
          expression: w,
          word: w,
          reading: rd,
          senses: [{ glosses: primaryGloss ? [primaryGloss] : [''] }],
          tags: lvl ? [lvl] : [],
          jlpt: lvl || null,
          jlpt_level: lvl || null,
          meaning: primaryGloss,
          meanings: meaningsList,
        });
      }

      const termCandidates = (termRows || []).filter((r) => !seenKeys.has(`${r.term}|${r.reading || r.term}`)).slice(0, 15);
      const decompressed = await Promise.all(termCandidates.map((r) => _decompressContentBlob(r.content_blob)));
      for (let i = 0; i < termCandidates.length; i++) {
        const r = termCandidates[i];
        const w = String(r.term || '').trim();
        const rd = String(r.reading || w).trim();
        const key = `${w}|${rd}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        const glosses = _extractGlossesFromContent(decompressed[i]).slice(0, 4);
        const primaryGloss = glosses.join('; ');
        let score = Number(r.score || 0) > 0 ? 15 : 5;
        if (w === q || rd === q) score += 190;
        else if (w.startsWith(q) || rd.startsWith(q)) score += 90;
        else score += 20;
        scored.push({
          score,
          term: w,
          expression: w,
          word: w,
          reading: rd,
          senses: [{ glosses: primaryGloss ? [primaryGloss] : [''] }],
          tags: [],
          jlpt: null,
          jlpt_level: null,
          meaning: primaryGloss,
          meanings: glosses,
        });
      }
      scored.sort((a, b) => (b.score - a.score) || (a.term.length - b.term.length));
    } else {
      const normQ = q.toLowerCase().replace(/^(to|a|an)\s+/, '');
      const words = normQ.match(/\b[a-z0-9'-]+\b/g) || [];
      if (words.length > 0) {
        const whereSql = words.map((_, idx) => `meanings ILIKE $${idx + 1}`).join(' AND ');
        const params = words.map((w) => `%${w}%`);
        const rows = await queryNeon(
          c,
          `SELECT word, reading, meanings, level FROM jlpt_vocab WHERE ${whereSql} LIMIT 100`,
          params
        );
        const wordRegexes = words.map((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'));
        const qLow = q.toLowerCase();
        for (const r of (rows || [])) {
          const meaningsList = _parseJsonArray(r.meanings);
          let matched = false;
          let exactGloss = false;
          let startsGloss = false;
          for (const m of meaningsList) {
            const mStr = String(m);
            if (wordRegexes.every((rx) => rx.test(mStr))) {
              matched = true;
              const mLow = mStr.toLowerCase();
              if (mLow === qLow || mLow === `to ${qLow}`) exactGloss = true;
              else if (mLow.startsWith(qLow) || mLow.startsWith(`to ${qLow}`)) startsGloss = true;
            }
          }
          if (!matched) continue;
          const lvl = String(r.level || '').toUpperCase();
          let score = levelWeights[lvl] || 0;
          if (exactGloss) score += 100;
          else if (startsGloss) score += 50;
          const w = String(r.word || '');
          const rd = String(r.reading || w);
          const primaryGloss = String(meaningsList[0] || '');
          scored.push({
            score,
            term: w,
            expression: w,
            word: w,
            reading: rd,
            senses: [{ glosses: primaryGloss ? [primaryGloss] : [''] }],
            tags: lvl ? [lvl] : [],
            jlpt: lvl || null,
            jlpt_level: lvl || null,
            meaning: primaryGloss,
            meanings: meaningsList,
          });
        }
        scored.sort((a, b) => b.score - a.score);
      }
    }

    const entries = scored.slice(0, limit).map(({ score, ...rest }) => rest);
    const payload = { entries, count: entries.length };
    _storeEdgeCache(c, c.req.raw, payload, 3600);
    return _edgeJsonWithCors(c, payload, 200, 'public, max-age=3600', { 'X-Kiroku-Edge-Source': 'neon' });
  } catch (err) {
    console.warn('[EdgeSearch] Neon fallback to Render:', err?.message);
    await next();
    c.res.headers.set('X-Kiroku-Edge-Fallback', String(err?.message || 'err').slice(0, 120));
    return;
  }
});

app.get('/api/dictionary/lookup', async (c, next) => {
  if (!c.env?.NEON_DATABASE_URL) return next();
  const hit = await _matchEdgeCache(c, c.req.raw);
  if (hit) return hit;

  const q = String(c.req.query('term') || c.req.query('keyword') || '').trim();
  if (!q) return _edgeJsonWithCors(c, { query: '', entries: [], kanji: [] });

  try {
    const payload = await _buildEdgeLookupPayload(c, q);
    if (!payload) return next();
    _storeEdgeCache(c, c.req.raw, payload, 86400);
    return _edgeJsonWithCors(c, payload, 200, 'public, max-age=86400', { 'X-Kiroku-Edge-Source': 'neon' });
  } catch (err) {
    console.warn('[EdgeLookup] Neon fallback to Render:', err?.message);
    await next();
    c.res.headers.set('X-Kiroku-Edge-Fallback', String(err?.message || 'err').slice(0, 120));
    return;
  }
});

app.post('/api/capture', async (c, next) => {
  if (!c.env?.NEON_DATABASE_URL) return next();
  let body = null;
  try {
    body = await c.req.raw.clone().json();
  } catch (_) {
    return next();
  }
  if (!body || body.auto_save) return next();

  const text = String(body.text || '').trim();
  if (!text) return next();

  const cacheKeyReq = new Request(`https://cache.kiroku.internal/api/capture?term=${encodeURIComponent(text)}`);
  let payload = null;
  const hit = await _matchEdgeCache(c, cacheKeyReq);
  if (hit) {
    try {
      payload = await hit.clone().json();
    } catch (_) {
      return hit;
    }
  }

  try {
    if (!payload) {
      const lookup = await _buildEdgeLookupPayload(c, text);
      if (!lookup) return next();
      payload = {
        expression: lookup.expression,
        reading: lookup.reading,
        meaning: lookup.meaning,
        jlpt_level: lookup.jlpt_level,
        example_sentence: lookup.example_sentence,
        example_translation: lookup.example_translation,
        entries: lookup.entries,
        kanji_entries: lookup.kanji_entries,
        status: 'draft',
      };
      _storeEdgeCache(c, cacheKeyReq, payload, 86400);
    }

    if (c.env?.TURSO_DATABASE_URL && payload?.expression) {
      try {
        const auth = await authenticateRequest(c);
        if (auth.authenticated && auth.user?.sub) {
          await initTursoSchema(c);
          const dupRes = await queryTurso(c, `
            SELECT id, payload FROM user_op_log
            WHERE user_id = ? AND op_type IN ('card_save', 'save_card', 'card')
              AND json_extract(payload, '$.expression') = ?
            ORDER BY created_at DESC LIMIT 1
          `, [auth.user.sub, payload.expression]);
          const r = dupRes?.rows?.[0];
          if (r) {
            let existing = {};
            try { existing = JSON.parse(String(_cellVal(r[1], '{}') || '{}')); } catch (_) { }
            const normPayloadRead = _normalizeCardReading(payload.reading);
            const normExistRead = _normalizeCardReading(existing?.reading);
            if (!normPayloadRead || !normExistRead || normPayloadRead === normExistRead) {
              payload = {
                ...payload,
                id: existing?.id || String(_cellVal(r[0], '') || ''),
                is_duplicate: true,
                status: 'already_saved',
                sync_status: existing?.sync_status || 'pending',
                deck_name: existing?.deck_name || payload.deck_name,
              };
            }
          }
        }
      } catch (_) { }
    }

    return _edgeJsonWithCors(c, payload, 200);
  } catch (err) {
    console.warn('[EdgeCapture] Neon fallback to Render:', err?.message);
    return next();
  }
});

app.get('/api/kanji/details/:character', async (c, next) => {
  if (!c.env?.NEON_DATABASE_URL) return next();
  const hit = await _matchEdgeCache(c, c.req.raw);
  if (hit) return hit;

  const rawChar = decodeURIComponent(c.req.param('character') || '').trim();
  const ch = rawChar ? Array.from(rawChar)[0] : '';
  if (!ch) return _edgeJsonWithCors(c, { error: 'Not found' }, 404);

  try {
    const jlptRows = await queryNeon(
      c,
      `SELECT character, level, strokes, grade, freq, onyomi, kunyomi, meanings
       FROM jlpt_kanji WHERE character = $1 LIMIT 1`,
      [ch]
    );
    let payload = null;
    if (jlptRows && jlptRows[0]) {
      const r = jlptRows[0];
      payload = {
        character: r.character,
        level: r.level || null,
        strokes: r.strokes != null ? Number(r.strokes) : null,
        grade: r.grade != null ? Number(r.grade) : null,
        freq: r.freq != null ? Number(r.freq) : null,
        onyomi: _parseJsonArray(r.onyomi),
        kunyomi: _parseJsonArray(r.kunyomi),
        meanings: _parseJsonArray(r.meanings),
      };
    } else {
      const kRows = await queryNeon(
        c,
        `SELECT character, onyomi, kunyomi, stats_json, meanings_json
         FROM kanji WHERE character = $1 LIMIT 1`,
        [ch]
      );
      if (kRows && kRows[0]) {
        const r = kRows[0];
        let stats = {};
        try { stats = typeof r.stats_json === 'string' ? JSON.parse(r.stats_json) : (r.stats_json || {}); } catch (_) { }
        payload = {
          character: r.character,
          level: null,
          strokes: stats.strokes != null ? Number(stats.strokes) : null,
          grade: stats.grade != null ? Number(stats.grade) : null,
          freq: stats.freq != null ? Number(stats.freq) : null,
          onyomi: String(r.onyomi || '').split(/\s+/).filter(Boolean),
          kunyomi: String(r.kunyomi || '').split(/\s+/).filter(Boolean),
          meanings: _parseJsonArray(r.meanings_json),
        };
      }
    }
    if (!payload) return next();
    _storeEdgeCache(c, c.req.raw, payload, 86400);
    return _edgeJsonWithCors(c, payload, 200, 'public, max-age=86400', { 'X-Kiroku-Edge-Source': 'neon' });
  } catch (err) {
    console.warn('[EdgeKanjiDetails] Neon fallback:', err?.message);
    return next();
  }
});

app.get('/api/kanji/browse', async (c, next) => {
  if (!c.env?.NEON_DATABASE_URL) return next();
  const hit = await _matchEdgeCache(c, c.req.raw);
  if (hit) return hit;

  const rawLevel = String(c.req.query('level') || 'N3').trim().toUpperCase();
  const targetLevel = rawLevel === 'JOYO' ? 'JOYO' : (/^N[1-5]$/.test(rawLevel) ? rawLevel : 'N3');
  const limit = Math.min(Math.max(1, parseInt(c.req.query('limit') || '50', 10)), 2500);
  const offset = Math.max(0, parseInt(c.req.query('offset') || '0', 10));

  try {
    const rows = targetLevel === 'JOYO'
      ? await queryNeon(
        c,
        `SELECT character, level, strokes, grade, freq, meanings, COUNT(*) OVER() AS total_count
           FROM jlpt_kanji WHERE grade IS NOT NULL
           ORDER BY grade ASC, freq ASC NULLS LAST LIMIT $1 OFFSET $2`,
        [limit, offset]
      )
      : await queryNeon(
        c,
        `SELECT character, level, strokes, grade, freq, meanings, COUNT(*) OVER() AS total_count
           FROM jlpt_kanji WHERE level = $1
           ORDER BY freq ASC NULLS LAST, id ASC LIMIT $2 OFFSET $3`,
        [targetLevel, limit, offset]
      );
    if (!rows) return next();
    const total = rows[0]?.total_count != null ? Number(rows[0].total_count) : 0;
    const kanji = rows.map((r) => ({
      character: r.character,
      level: r.level,
      strokes: r.strokes != null ? Number(r.strokes) : null,
      grade: r.grade != null ? Number(r.grade) : null,
      freq: r.freq != null ? Number(r.freq) : null,
      meanings: _parseJsonArray(r.meanings),
    }));
    const payload = { level: targetLevel, kanji, total };
    _storeEdgeCache(c, c.req.raw, payload, 86400);
    return _edgeJsonWithCors(c, payload, 200, 'public, max-age=86400', { 'X-Kiroku-Edge-Source': 'neon' });
  } catch (err) {
    console.warn('[EdgeKanjiBrowse] Neon fallback:', err?.message);
    return next();
  }
});

app.get('/api/kanji/strokes/:character', async (c, next) => {
  if (!c.env?.NEON_DATABASE_URL) return next();
  const hit = await _matchEdgeCache(c, c.req.raw);
  if (hit) return hit;

  const ch = decodeURIComponent(c.req.param('character') || '').trim();
  if (!ch) return next();
  const cpHex = ch.codePointAt(0)?.toString(16).toLowerCase() || '';
  const cpPadded = cpHex ? cpHex.padStart(5, '0') : '';
  try {
    const rows = await queryNeon(
      c,
      `SELECT svg FROM kanji_strokes WHERE character = $1 OR codepoint = $1 OR codepoint = $2 OR codepoint = $3 LIMIT 1`,
      [ch, cpPadded, cpHex]
    );
    const svg = rows?.[0]?.svg;
    if (!svg) return next();
    const headers = {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=604800',
      'X-Kiroku-Edge-Source': 'neon',
    };
    const origin = c.req.header('origin');
    if (origin && isAllowedOrigin(origin, c.env)) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Credentials'] = 'true';
    }
    const resp = new Response(svg, { status: 200, headers });
    try {
      if (typeof caches !== 'undefined' && caches.default) {
        c.executionCtx?.waitUntil(caches.default.put(c.req.raw, resp.clone()));
      }
    } catch (_) { }
    return resp;
  } catch (err) {
    console.warn('[EdgeKanjiStrokes] Neon fallback:', err?.message);
    return next();
  }
});

app.get('/api/kanji/compounds/:character', async (c, next) => {
  if (!c.env?.NEON_DATABASE_URL) return next();
  const hit = await _matchEdgeCache(c, c.req.raw);
  if (hit) return hit;

  const ch = decodeURIComponent(c.req.param('character') || '').trim();
  const limit = Math.min(Math.max(1, parseInt(c.req.query('limit') || '15', 10)), 50);
  if (!ch) return _edgeJsonWithCors(c, { character: '', compounds: [] });

  try {
    const rows = await queryNeon(
      c,
      `SELECT term, reading, score, content_blob FROM terms
       WHERE term LIKE $1 AND length(term) >= 2
       ORDER BY score DESC LIMIT $2`,
      [`%${ch}%`, limit]
    );
    if (!rows) return next();
    const decompressed = await Promise.all(rows.map((r) => _decompressContentBlob(r.content_blob)));
    const compounds = rows.map((r, i) => {
      const glosses = _extractGlossesFromContent(decompressed[i]).slice(0, 4);
      return {
        term: r.term,
        reading: r.reading || '',
        meaning: glosses.join(' · ') || 'Compound definition available',
        score: Number(r.score || 0),
      };
    });
    const payload = { character: ch, compounds };
    _storeEdgeCache(c, c.req.raw, payload, 86400);
    return _edgeJsonWithCors(c, payload, 200, 'public, max-age=86400', { 'X-Kiroku-Edge-Source': 'neon' });
  } catch (err) {
    console.warn('[EdgeKanjiCompounds] Neon fallback:', err?.message);
    return next();
  }
});

app.get('/api/link/jimaku-key', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  await initTursoSchema(c);
  const res = await queryTurso(c, `SELECT secret_value FROM user_secrets WHERE user_id = ? AND secret_key = 'jimaku_api_key' LIMIT 1`, [userId]).catch(() => null);
  const apiKey = String(_cellVal(res?.rows?.[0]?.[0], '') || '').trim();
  return c.json({ ok: true, api_key: apiKey, configured: Boolean(apiKey) });
});

app.post('/api/link/jimaku-key', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  const val = String(body?.api_key || '').trim();
  await initTursoSchema(c);
  if (val) {
    await queryTurso(
      c,
      `INSERT OR REPLACE INTO user_secrets (user_id, secret_key, secret_value, updated_at) VALUES (?, 'jimaku_api_key', ?, ?)`,
      [userId, val, Math.floor(Date.now() / 1000)]
    );
  } else {
    await queryTurso(
      c,
      `DELETE FROM user_secrets WHERE user_id = ? AND secret_key = 'jimaku_api_key'`,
      [userId]
    );
  }
  return c.json({ ok: true, configured: Boolean(val) });
});

app.post('/api/subtitle/annotate', async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return next();
  const userId = auth.user.sub;

  let body = {};
  try { body = await c.req.json(); } catch (_) { return next(); }

  const [overlay, prefRes] = await Promise.all([
    _getUserVocabOverlay(c, userId).catch(() => ({ knownMap: new Map(), minedSet: new Set() })),
    !body?.learner_level
      ? queryTurso(c, `SELECT learner_level FROM user_preferences WHERE user_id = ? LIMIT 1`, [userId]).catch(() => null)
      : Promise.resolve(null),
  ]);

  if (!body?.learner_level && prefRes?.rows?.[0]?.[0]) {
    const lvl = String(_cellVal(prefRes.rows[0][0], '') || '').trim().toUpperCase();
    if (/^N[1-5]$/.test(lvl)) body = { ...body, learner_level: lvl };
  }

  const renderBase = (c.env?.RENDER_BACKEND_URL || 'https://kiroku-backend-h0lv.onrender.com').replace(/\/$/, '');
  const headers = new Headers(c.req.raw.headers);
  headers.delete('host');
  headers.delete('content-length');
  headers.set('content-type', 'application/json');

  const upstream = await fetch(`${renderBase}/api/subtitle/annotate`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  }).catch(() => null);
  if (!upstream || !upstream.ok) return next();

  const data = await upstream.json().catch(() => null);
  if (!data || !Array.isArray(data.cues)) return next();

  for (const cue of data.cues) {
    for (const tok of (cue?.tokens || [])) {
      const surface = String(tok?.surface || '').trim();
      const lemma = String(tok?.lemma || surface).trim();
      if (!surface && !lemma) continue;
      if (overlay.minedSet.has(surface) || overlay.minedSet.has(lemma)) {
        tok.status = 'mined';
        tok.word_state = 'learning';
      } else if (
        overlay.knownMap.get(surface) === 'known' ||
        overlay.knownMap.get(lemma) === 'known'
      ) {
        tok.known = true;
        tok.status = 'known';
        tok.word_state = 'known';
      } else if (tok.status === 'mined' || tok.status === 'known' || tok.known) {
        tok.known = false;
        tok.status = tok.jlpt_level ? 'should_know' : 'unstyled';
        tok.word_state = 'unseen';
      }
    }
  }

  return _edgeJsonWithCors(c, data, 200);
});

// ---------------------------------------------------------------------------
// Render Python FastAPI Reverse Proxy
// Transparently routes all /api/* requests to canonical Python backend on Render
// ---------------------------------------------------------------------------
app.all('/api/*', async (c) => {
  const renderBase = (c.env?.RENDER_BACKEND_URL || 'https://kiroku-backend-h0lv.onrender.com').replace(/\/$/, '');
  const url = new URL(c.req.url);
  const targetUrl = `${renderBase}${url.pathname}${url.search}`;

  // Edge cache lookup for deterministic read-only endpoints (dictionary, conjugations, kanji)
  const isCacheableGet = c.req.method === 'GET' && (
    url.pathname.startsWith('/api/dictionary/lookup') ||
    url.pathname.startsWith('/api/dictionary/search') ||
    url.pathname.startsWith('/api/dictionary/search-english') ||
    url.pathname.startsWith('/api/vocab/conjugations') ||
    url.pathname.startsWith('/api/vocab/coverage') ||
    url.pathname.startsWith('/api/vocab/daily-word') ||
    url.pathname.startsWith('/api/vocab-practice/categories') ||
    url.pathname.startsWith('/api/irasutoya/lookup') ||
    url.pathname.startsWith('/api/kanji/strokes') ||
    url.pathname.startsWith('/api/kanji/browse') ||
    url.pathname.startsWith('/api/kanji/study-list') ||
    url.pathname.startsWith('/api/kanji/details/') ||
    url.pathname.startsWith('/api/kanji/compounds/')
  );
  let edgeCache = null;
  try {
    if (isCacheableGet && typeof caches !== 'undefined' && caches.default) {
      edgeCache = caches.default;
      const cached = await edgeCache.match(c.req.raw);
      if (cached) {
        const cachedHeaders = new Headers(cached.headers);
        cachedHeaders.set('X-Kiroku-Edge-Cache', 'HIT');
        const origin = c.req.header('origin');
        if (origin && isAllowedOrigin(origin, c.env)) {
          cachedHeaders.set('Access-Control-Allow-Origin', origin);
          cachedHeaders.set('Access-Control-Allow-Credentials', 'true');
        }
        return new Response(cached.body, {
          status: cached.status,
          statusText: cached.statusText,
          headers: cachedHeaders,
        });
      }
    }
  } catch (_) { }

  const headers = new Headers(c.req.raw.headers);
  headers.set('Host', new URL(renderBase).host);
  headers.set('X-Forwarded-Host', url.host);
  headers.set('X-Forwarded-Proto', url.protocol.replace(':', ''));

  const cookies = parseCookies(c.req.header('Cookie') || '');
  let verifiedCookieSession = null;
  if (!headers.get('Authorization') && cookies.session) {
    const cookieAuth = await authenticateRequest(c);
    if (cookieAuth?.authenticated && cookieAuth.source === 'cookie') {
      verifiedCookieSession = cookies.session;
      headers.set('Authorization', `Bearer ${cookies.session}`);
    }
  }

  const clientIp = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for');
  if (clientIp) headers.set('X-Forwarded-For', clientIp);

  const init = {
    method: c.req.method,
    headers,
    redirect: 'follow',
  };

  if (!['GET', 'HEAD'].includes(c.req.method)) {
    init.body = c.req.raw.body;
    init.duplex = 'half';
  }

  try {
    let res = await fetch(targetUrl, init);
    // If Render rejected a stale Bearer token but the browser carries a valid session cookie, retry with cookie JWT
    if (res.status === 401 && cookies.session && !verifiedCookieSession && ['GET', 'HEAD'].includes(c.req.method)) {
      const cookieAuth = await authenticateRequest(c);
      if (cookieAuth?.authenticated && cookieAuth.source === 'cookie' && headers.get('Authorization') !== `Bearer ${cookies.session}`) {
        headers.set('Authorization', `Bearer ${cookies.session}`);
        res = await fetch(targetUrl, { ...init, headers });
      }
    }
    const resHeaders = new Headers(res.headers);
    const origin = c.req.header('origin');
    if (origin && isAllowedOrigin(origin, c.env)) {
      resHeaders.set('Access-Control-Allow-Origin', origin);
      resHeaders.set('Access-Control-Allow-Credentials', 'true');
    }
    if (edgeCache && res.status === 200) {
      try {
        const cacheHeaders = new Headers(res.headers);
        if (!cacheHeaders.get('Cache-Control')) {
          cacheHeaders.set('Cache-Control', 'public, max-age=300');
        }
        const cacheClone = new Response(res.clone().body, {
          status: res.status,
          statusText: res.statusText,
          headers: cacheHeaders,
        });
        c.executionCtx?.waitUntil(edgeCache.put(c.req.raw, cacheClone));
      } catch (_) { }
    }
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: resHeaders,
    });
  } catch (err) {
    console.error('[Render Proxy Error]', err);
    return c.json({ error: 'Backend Gateway Error', detail: err.message }, 502);
  }
});

// ---------------------------------------------------------------------------
// Static Assets & Single Page Application (PWA) Fallback
// ---------------------------------------------------------------------------
app.all('*', async (c) => {
  if (c.env?.ASSETS) {
    const res = await c.env.ASSETS.fetch(c.req.raw);
    if (res.status === 404 && (c.req.header('Accept')?.includes('text/html') || !c.req.path.includes('.'))) {
      const url = new URL(c.req.url);
      url.pathname = '/index.html';
      return await c.env.ASSETS.fetch(new Request(url.toString(), c.req.raw));
    }
    return res;
  }
  return c.text('Not Found', 404);
});

// ---------------------------------------------------------------------------
// Scheduled Cron: Keepalive Ping for Render & Auto-Pruning Acknowledged Logs
// ---------------------------------------------------------------------------
export async function handleScheduled(event, env, ctx) {
  const renderBase = (env?.RENDER_BACKEND_URL || 'https://kiroku-backend-h0lv.onrender.com').replace(/\/$/, '');
  try {
    await fetch(`${renderBase}/api/health`, { signal: AbortSignal.timeout(20000) });
  } catch (err) {
    console.warn('[Cron] Render keepalive ping:', err.message);
  }

  const cutoffIso = new Date(Date.now() - 14 * 86400 * 1000).toISOString();
  try {
    const fakeContext = { env };
    await initTursoSchema(fakeContext);
    const result = await queryTurso(
      fakeContext,
      `DELETE FROM user_op_log WHERE ack = 1 AND op_type != 'card_save' AND created_at < ?`,
      [cutoffIso]
    );
    return { status: 'ok', pruned: true, cutoff: cutoffIso, result };
  } catch (err) {
    console.warn('[Cron] Auto-pruning error:', err.message);
    return { status: 'error', error: err.message };
  }
}

app.scheduled = handleScheduled;

export default {
  fetch: app.fetch,
  request: (...args) => app.request(...args),
  scheduled: handleScheduled,
};
