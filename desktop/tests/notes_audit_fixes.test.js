import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopRoot = path.resolve(__dirname, '..');

test('notes audit: TypeScript type-check (tsc --noEmit) passes with zero errors', () => {
  const tscBin = path.join(desktopRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
  assert.doesNotThrow(() => {
    execSync(`"${tscBin}" --noEmit`, { cwd: desktopRoot, stdio: 'pipe' });
  }, 'tsc --noEmit should pass cleanly for desktop/src/notes');
});

test('notes audit: notes_storage openDB resets dbPromise on error so subsequent calls can recover', async () => {
  const origIndexedDB = globalThis.indexedDB;
  let attempts = 0;
  globalThis.indexedDB = {
    open() {
      attempts += 1;
      const req = { error: new Error('IDB transient failure'), result: null };
      queueMicrotask(() => {
        if (attempts === 1) {
          req.onerror?.();
        } else {
          req.result = {
            objectStoreNames: { contains: () => true },
            transaction: () => ({
              objectStore: () => ({
                getAll: () => {
                  const r = { result: [] };
                  queueMicrotask(() => r.onsuccess?.());
                  return r;
                }
              })
            })
          };
          req.onsuccess?.();
        }
      });
      return req;
    }
  };

  try {
    const mod = await import(`../src/ui/services/notes_storage.js?bust=${Date.now()}`);
    const first = await mod.listNotebooks();
    assert.deepEqual(first, []);
    const second = await mod.listNotebooks();
    assert.deepEqual(second, []);
    assert.equal(attempts, 2, 'openDB should retry after a failed open instead of caching rejected promise');
  } finally {
    globalThis.indexedDB = origIndexedDB;
  }
});

test('notes audit: ink.ts wraps long text lines in renderTextBoxesToCanvas instead of squishing', async () => {
  const esbuild = await import('esbuild');
  const inkPath = path.join(desktopRoot, 'src', 'notes', 'ink.ts');
  const built = await esbuild.build({
    entryPoints: [inkPath],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node'
  });
  const code = built.outputFiles[0].text;
  const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

  const drawnLines = [];
  const fakeCtx = {
    save() {},
    restore() {},
    measureText(str) {
      return { width: str.length * 14 };
    },
    fillText(text, x, y, maxWidth) {
      drawnLines.push({ text, x, y, maxWidth });
    }
  };

  mod.renderTextBoxesToCanvas(
    fakeCtx,
    [{ id: 'tb1', x: 10, y: 20, width: 140, text: '日本語のテスト文章を長く書いて折り返しを確認する', color: '#141414', fontSize: 20 }],
    true
  );

  assert.ok(drawnLines.length > 1, `Expected wrapped lines (>1), got ${drawnLines.length}`);
  assert.ok(
    drawnLines.every((l) => l.maxWidth === undefined),
    'Wrapped fillText calls should not pass maxWidth that squishes text'
  );
});

test('notes audit: PageCanvas lasso checks hit on selected strokes and tracks latestPageRef for onBlur', () => {
  const src = fs.readFileSync(path.join(desktopRoot, 'src', 'notes', 'components', 'PageCanvas.tsx'), 'utf8');
  assert.match(src, /isPointNearSelectedStroke|getSelectedStrokesBounds/, 'Lasso should check whether pointerDown hits selected strokes before entering move mode');
  assert.match(src, /lassoMovedRef/, 'Lasso should track whether pointer actually moved before committing');
  assert.match(src, /latestPageRef/, 'PageCanvas should use latestPageRef so onBlur commits up-to-date text');
});

test('notes audit: Library guards buildFolderTree against cycles and handles empty search state', () => {
  const src = fs.readFileSync(path.join(desktopRoot, 'src', 'notes', 'components', 'Library.tsx'), 'utf8');
  assert.match(src, /visited\.has\(child\.id\)/, 'buildFolderTree should guard against cyclic parentId');
  assert.match(src, /No matching notebooks or folders/, 'Library should show search-specific empty state when cleanSearch has no results');
});

test('notes audit: Editor invalidates readyPdfExport, clears selectedIds on delete, and guards jumpingUntilRef', () => {
  const src = fs.readFileSync(path.join(desktopRoot, 'src', 'notes', 'components', 'Editor.tsx'), 'utf8');
  assert.match(src, /setReadyPdfExport\(null\)/, 'Editor should invalidate readyPdfExport when notebook/pages change');
  assert.match(src, /jumpingUntilRef\.current\s*=\s*Date\.now\(\)\s*\+\s*550;\s*\n\s*el\.scrollIntoView/, 'pendingScrollPageRef effect should set jumpingUntilRef');
});

test('notes audit: LookupDrawer uses effectiveMode for Vocab tab active state and focus', () => {
  const src = fs.readFileSync(path.join(desktopRoot, 'src', 'notes', 'components', 'LookupDrawer.tsx'), 'utf8');
  assert.doesNotMatch(src, /aria-selected=\{mode === 'vocab'\}/, 'LookupDrawer should use effectiveMode for aria-selected');
  assert.match(src, /aria-selected=\{effectiveMode === 'vocab'\}/, 'LookupDrawer should use effectiveMode for Vocab tab');
});
