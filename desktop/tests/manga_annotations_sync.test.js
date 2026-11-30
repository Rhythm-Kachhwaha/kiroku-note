import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..');

test('manga_storage: storePageAnnotations accepts optional cloud updatedAtMs', () => {
  const storagePath = path.join(repoRoot, 'desktop', 'src', 'ui', 'services', 'manga_storage.js');
  const code = fs.readFileSync(storagePath, 'utf8');
  assert.ok(
    code.includes('export async function storePageAnnotations(bookId, pageNum, strokes = [], updatedAtMs = null)'),
    'storePageAnnotations must accept updatedAtMs'
  );
  assert.ok(
    code.includes('updatedAt: Number.isFinite(ts) && ts > 0 ? ts : Date.now()'),
    'storePageAnnotations must preserve valid updatedAtMs'
  );
});

test('manga.js: fetchCloudAnnotations applies empty strokes tombstone when cloud is newer', () => {
  const mangaPath = path.join(repoRoot, 'desktop', 'src', 'ui', 'views', 'manga.js');
  const code = fs.readFileSync(mangaPath, 'utf8');
  assert.ok(
    code.includes('(strokes.length > 0 && (!existing || existing.length === 0))')
      && code.includes('(cloudUpdatedSec > 0 && cloudUpdatedSec > localUpdatedSec)'),
    'fetchCloudAnnotations must apply newer cloud empty strokes'
  );
  assert.ok(
    code.includes("data_json: '[]'"),
    'clearCurrentPageAnnotations must enqueue empty strokes tombstone'
  );
});

test('manga.css: drawing and eraser modes set touch-action: none globally for iPad/touch', () => {
  const cssPath = path.join(repoRoot, 'desktop', 'src', 'ui', 'styles', 'views', 'manga.css');
  const css = fs.readFileSync(cssPath, 'utf8');
  assert.match(
    css,
    /\.manga-canvas-wrapper\.is-drawing-mode\s*\{[^}]*touch-action:\s*none;/,
    'drawing mode must set touch-action: none'
  );
  assert.match(
    css,
    /\.manga-canvas-wrapper\.is-eraser-mode\s*\{[^}]*touch-action:\s*none;/,
    'eraser mode must set touch-action: none'
  );
});

test('worker/index.js: annotation endpoints guard null strokes and malformed JSON', () => {
  const workerPath = path.join(repoRoot, 'worker', 'index.js');
  const code = fs.readFileSync(workerPath, 'utf8');
  assert.ok(
    code.includes('Array.isArray(body.strokes) ? JSON.stringify(body.strokes)'),
    'POST annotations must check Array.isArray(body.strokes)'
  );
  assert.ok(
    code.includes('if (Array.isArray(parsed)) strokes = parsed;'),
    'GET annotations must safely parse data_json'
  );
});
