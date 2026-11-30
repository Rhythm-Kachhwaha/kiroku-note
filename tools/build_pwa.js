/**
 * Kiroku Note — PWA Build Script
 * Bundles the desktop web assets into public/ for Cloudflare Workers / PWA serving.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT_DIR = path.resolve(__dirname, '..');
const DESKTOP_SRC = path.join(ROOT_DIR, 'desktop', 'src');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const MAX_ASSET_SIZE_BYTES = 25 * 1024 * 1024; // Cloudflare Workers 25 MiB asset limit

const KEY_STATIC_ASSET_FILES = [
  path.join(PUBLIC_DIR, 'index.html'),
  path.join(DESKTOP_SRC, 'platform', 'web.js'),
  path.join(DESKTOP_SRC, 'ui', 'styles', 'tokens.css'),
  path.join(DESKTOP_SRC, 'ui', 'styles', 'responsive.css'),
  path.join(DESKTOP_SRC, 'ui', 'styles', 'views', 'grammar.css'),
  path.join(DESKTOP_SRC, 'ui', 'views', 'manga.js'),
  path.join(DESKTOP_SRC, 'ui', 'styles', 'views', 'manga.css'),
  path.join(DESKTOP_SRC, 'ui', 'services', 'manga_storage.js'),
  path.join(DESKTOP_SRC, 'ui', 'services', 'manga_transfer.js'),
  path.join(DESKTOP_SRC, 'ui', 'views', 'anime.js'),
  path.join(DESKTOP_SRC, 'ui', 'styles', 'views', 'anime.css'),
  path.join(DESKTOP_SRC, 'ui', 'services', 'link_store.js'),
  path.join(DESKTOP_SRC, 'ui', 'services', 'link_mine.js'),
  path.join(DESKTOP_SRC, 'ui', 'views', 'notes.js'),
  path.join(DESKTOP_SRC, 'ui', 'views', 'notes_bundle.js'),
  path.join(DESKTOP_SRC, 'ui', 'styles', 'views', 'notes.css'),
  path.join(DESKTOP_SRC, 'ui', 'services', 'notes_storage.js')
];

function copyDirRecursive(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  const entries = fs.readdirSync(src, { withFileTypes: true });

  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      const stat = fs.statSync(srcPath);
      if (stat.size > MAX_ASSET_SIZE_BYTES) {
        console.warn(`[build-pwa] Skipping oversized asset (>25MB for Cloudflare): ${entry.name} (${(stat.size / (1024 * 1024)).toFixed(2)} MB)`);
        continue;
      }
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function build() {
  console.log('[build-pwa] Starting PWA build...');

  // 1. Ensure public directory exists
  fs.mkdirSync(PUBLIC_DIR, { recursive: true });

  // 2. Copy ui directory from desktop/src/ui to public/ui
  console.log('[build-pwa] Copying UI assets, views, and styles...');
  copyDirRecursive(path.join(DESKTOP_SRC, 'ui'), path.join(PUBLIC_DIR, 'ui'));

  // 3. Copy platform shim to public/platform/web.js
  console.log('[build-pwa] Copying platform web shim...');
  fs.mkdirSync(path.join(PUBLIC_DIR, 'platform'), { recursive: true });
  fs.copyFileSync(
    path.join(DESKTOP_SRC, 'platform', 'web.js'),
    path.join(PUBLIC_DIR, 'platform', 'web.js')
  );


  // 3c. Copy login.html if present
  const loginSrc = path.join(DESKTOP_SRC, 'login.html');
  if (fs.existsSync(loginSrc)) {
    fs.copyFileSync(loginSrc, path.join(PUBLIC_DIR, 'login.html'));
  }

  // 3d. Copy icons to public/icons/ and favicon.ico
  console.log('[build-pwa] Copying app icons...');
  const iconsSrc = path.join(ROOT_DIR, 'assets', 'icons');
  if (fs.existsSync(iconsSrc)) {
    copyDirRecursive(iconsSrc, path.join(PUBLIC_DIR, 'icons'));
    const faviconSrc = path.join(iconsSrc, 'favicon.ico');
    if (fs.existsSync(faviconSrc)) {
      fs.copyFileSync(faviconSrc, path.join(PUBLIC_DIR, 'favicon.ico'));
    }
  }

  // 4. Adapt desktop/src/index.html into public/index.html
  console.log('[build-pwa] Generating public/index.html...');
  const srcHtmlPath = path.join(DESKTOP_SRC, 'index.html');
  let html = fs.readFileSync(srcHtmlPath, 'utf8');

  // Allow web connect-src for trusted PWA APIs (Cloudflare, Render, Neon, Turso)
  html = html.replace(
    "connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:*;",
    "connect-src 'self' https://*.neon.tech https://kiroku-cloud-queue.onrender.com https://*.turso.io http://127.0.0.1:* ws://127.0.0.1:*;"
  );

  // Inject PWA manifest and mobile tags
  const pwaHeadTags = `
  <!-- PWA Metadata & Icons -->
  <link rel="manifest" href="/manifest.json">
  <link rel="icon" type="image/png" sizes="192x192" href="/icons/icon-192.png">
  <link rel="icon" type="image/x-icon" href="/favicon.ico">
  <link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
  <meta name="theme-color" content="#0f1115">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <script type="module" src="./platform/web.js"></script>
`;
  html = html.replace('</head>', `${pwaHeadTags}\n</head>`);

  // Inject Service Worker registration before </body>
  const swScript = `
  <!-- PWA Service Worker Registration -->
  <script>
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('/service-worker.js').catch((err) => {
          console.warn('[PWA] ServiceWorker registration failed:', err);
        });
      });
    }
  </script>
</body>`;
  html = html.replace('</body>', swScript);

  fs.writeFileSync(path.join(PUBLIC_DIR, 'index.html'), html, 'utf8');

  // 5. Verify mandatory precache assets exist on disk
  console.log('[build-pwa] Verifying mandatory deployed assets...');
  const MANDATORY_DEPLOYED_ASSETS = [
    path.join(PUBLIC_DIR, 'index.html'),
    path.join(PUBLIC_DIR, 'manifest.json'),
    path.join(PUBLIC_DIR, 'service-worker.js'),
    path.join(PUBLIC_DIR, 'platform', 'web.js'),
    path.join(PUBLIC_DIR, 'ui', 'views', 'manga.js'),
    path.join(PUBLIC_DIR, 'ui', 'views', 'anime.js'),
    path.join(PUBLIC_DIR, 'ui', 'styles', 'views', 'anime.css'),
    path.join(PUBLIC_DIR, 'ui', 'services', 'manga_storage.js'),
    path.join(PUBLIC_DIR, 'ui', 'services', 'manga_transfer.js'),
    path.join(PUBLIC_DIR, 'ui', 'services', 'link_store.js'),
    path.join(PUBLIC_DIR, 'ui', 'services', 'link_mine.js'),
    path.join(PUBLIC_DIR, 'ui', 'vendor', 'pdf.worker.min.js'),
    path.join(PUBLIC_DIR, 'ui', 'vendor', 'pdf.min.js'),
    path.join(PUBLIC_DIR, 'ui', 'vendor', 'jszip.min.js')
  ];

  for (const assetPath of MANDATORY_DEPLOYED_ASSETS) {
    if (!fs.existsSync(assetPath)) {
      throw new Error(`[build-pwa] Mandatory PWA asset missing: ${assetPath}`);
    }
  }

  // 6. Stamp Service Worker CACHE_NAME with build timestamp/hash
  console.log('[build-pwa] Stamping service-worker.js with build hash...');
  const swPath = path.join(PUBLIC_DIR, 'service-worker.js');
  stampServiceWorker(swPath);

  console.log('[build-pwa] PWA build complete. Assets ready in public/.');
}

function collectUiSourceFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'vendor' || entry.name === 'lib' || entry.name === 'assets') continue;
      results.push(...collectUiSourceFiles(fullPath));
    } else if (/\.(js|css|html)$/i.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

function computeBuildHash(files) {
  const targetFiles = files || Array.from(new Set([
    ...KEY_STATIC_ASSET_FILES,
    ...collectUiSourceFiles(path.join(DESKTOP_SRC, 'ui'))
  ])).sort();
  const hash = crypto.createHash('sha256');
  let hasContent = false;
  for (const file of targetFiles) {
    if (fs.existsSync(file)) {
      hash.update(fs.readFileSync(file));
      hasContent = true;
    }
  }
  if (!hasContent) {
    return 'static_pwa_0';
  }
  return hash.digest('hex').slice(0, 10);
}

function stampServiceWorker(swPath, buildHash) {
  if (!fs.existsSync(swPath)) return null;
  const hash = buildHash || computeBuildHash();
  let swContent = fs.readFileSync(swPath, 'utf8');
  const stampedCacheName = `kiroku-pwa-${hash}`;
  swContent = swContent.replace(
    /const CACHE_NAME = ['"][^'"]+['"];/,
    `const CACHE_NAME = '${stampedCacheName}';`
  );
  const tmpPath = `${swPath}.tmp`;
  fs.writeFileSync(tmpPath, swContent, 'utf8');
  fs.renameSync(tmpPath, swPath);
  console.log(`[build-pwa] Stamped service worker CACHE_NAME: ${stampedCacheName}`);
  return stampedCacheName;
}

if (require.main === module) {
  build();
}

module.exports = { build, stampServiceWorker, computeBuildHash, KEY_STATIC_ASSET_FILES };
