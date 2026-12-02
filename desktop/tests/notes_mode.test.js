import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..');

test('notes_mode: Test tab UI files are completely removed', () => {
  assert.equal(fs.existsSync(path.join(repoRoot, 'desktop', 'src', 'ui', 'views', 'test.js')), false);
  assert.equal(fs.existsSync(path.join(repoRoot, 'desktop', 'src', 'ui', 'styles', 'views', 'test.css')), false);

  const routerCode = fs.readFileSync(path.join(repoRoot, 'desktop', 'src', 'ui', 'router.js'), 'utf8');
  assert.equal(routerCode.includes('TestView'), false);
  assert.ok(routerCode.includes('NotesView'));
  assert.match(routerCode, /['"]notes['"]:\s*(?:\(\)\s*=>\s*import\(['"]\.\/views\/notes\.js['"]\)|NotesView)/);

  const bundleCss = fs.readFileSync(path.join(repoRoot, 'desktop', 'src', 'ui', 'styles', 'bundle.css'), 'utf8');
  assert.equal(bundleCss.includes('test.css'), false);
  assert.ok(bundleCss.includes("./views/notes.css"));
});

test('notes_mode: bottom_dock swaps test slot to notes', () => {
  const dockCode = fs.readFileSync(path.join(repoRoot, 'desktop', 'src', 'ui', 'shell', 'bottom_dock.js'), 'utf8');
  assert.ok(dockCode.includes("id: 'notes'"));
  assert.equal(dockCode.includes("id: 'test'"), false);
});

test('notes_mode: notes_bundle.js is built and exports mountNotesApp / unmountNotesApp', () => {
  const bundlePath = path.join(repoRoot, 'desktop', 'src', 'ui', 'views', 'notes_bundle.js');
  assert.ok(fs.existsSync(bundlePath), 'notes_bundle.js must exist');
  const code = fs.readFileSync(bundlePath, 'utf8');
  assert.ok(code.includes('mountNotesApp'));
  assert.ok(code.includes('unmountNotesApp'));
});

test('notes_mode: worker and turso schema include notes notebooks and pages endpoints', () => {
  const tursoCode = fs.readFileSync(path.join(repoRoot, 'worker', 'turso.js'), 'utf8');
  assert.ok(tursoCode.includes('user_notes_notebooks'));
  assert.ok(tursoCode.includes('user_notes_pages'));

  const workerCode = fs.readFileSync(path.join(repoRoot, 'worker', 'index.js'), 'utf8');
  assert.ok(workerCode.includes('/api/user/notes/notebooks'));
  assert.ok(workerCode.includes('/api/user/notes/:notebook_id/pages'));
});
