const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.join(__dirname, '..', '..');

test('manga iPad fix: clamps oversized canvas dimensions and avoids dead cMapUrl', async () => {
  const mangaSrc = fs.readFileSync(
    path.join(repoRoot, 'desktop', 'src', 'ui', 'views', 'manga.js'),
    'utf8'
  );
  assert.equal(mangaSrc.includes('/ui/vendor/cmaps/'), false, 'must not reference missing cmaps directory');
  assert.ok(mangaSrc.includes('_clampCanvasDimensions'), 'must define _clampCanvasDimensions helper');
  assert.ok(
    mangaSrc.includes("if (this.activeMode === 'library') {\n            this.render();") ||
      mangaSrc.includes("if (this.activeMode === 'library') {\r\n            this.render();"),
    'fetchCloudBooks must only re-render while in library mode'
  );

  const mangaCss = fs.readFileSync(
    path.join(repoRoot, 'desktop', 'src', 'ui', 'styles', 'views', 'manga.css'),
    'utf8'
  );
  assert.ok(
    mangaCss.includes('body.manga-reader-active #view-container > .router-view-host:not([hidden])'),
    'manga.css must include class-based reader host height lock alongside :has()'
  );
});

test('home portrait fix: iPad portrait keeps 3-column hero row and phone uses .bento-card-grammar span', () => {
  const homeCss = fs.readFileSync(
    path.join(repoRoot, 'desktop', 'src', 'ui', 'styles', 'views', 'home.css'),
    'utf8'
  );
  const responsiveCss = fs.readFileSync(
    path.join(repoRoot, 'desktop', 'src', 'ui', 'styles', 'responsive.css'),
    'utf8'
  );

  assert.ok(
    homeCss.includes('@media (max-width: 1024px) and (orientation: portrait), (max-width: 820px)'),
    'home.css must handle tablet portrait consistently with landscape bento rows'
  );
  assert.ok(responsiveCss.includes('@media (max-width: 560px)'), 'responsive.css must scope 2+1 layout to narrow phones');
  assert.ok(responsiveCss.includes('.bento-card-grammar'), 'responsive.css must target real .bento-card-grammar class');
});

test('notes PDF iPad & cloud sync fix: off-screen file input, durable storage, SQL verify optimization', () => {
  const libTsx = fs.readFileSync(
    path.join(repoRoot, 'desktop', 'src', 'notes', 'components', 'Library.tsx'),
    'utf8'
  );
  const syncTs = fs.readFileSync(
    path.join(repoRoot, 'desktop', 'src', 'notes', 'sync.ts'),
    'utf8'
  );
  const workerJs = fs.readFileSync(
    path.join(repoRoot, 'worker', 'index.js'),
    'utf8'
  );
  const transferJs = fs.readFileSync(
    path.join(repoRoot, 'desktop', 'src', 'ui', 'services', 'manga_transfer.js'),
    'utf8'
  );

  assert.equal(libTsx.includes("display: 'none'"), false, 'Notes file input must not use display: none on iOS/iPadOS');
  assert.ok(syncTs.includes('storeBookFile(cloudId'), 'Notes sync must back up PDFs to OPFS/manga_storage fallback');
  assert.ok(syncTs.includes('NOTES_PDF_CHUNK_SIZE'), 'Notes sync must use mobile-safe PDF chunk size');
  assert.ok(workerJs.includes('LENGTH(chunk_data) AS b64_len'), 'Worker upload/verify must compute chunk byte lengths in SQL');
  assert.ok(transferJs.includes('768 * 1024'), 'manga_transfer default chunk size must be 768 KiB');
});
