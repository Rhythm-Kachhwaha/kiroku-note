/**
 * Kiroku Note Desktop — Authentic Cat Companion Rive Controller
 * Optimizes startup and refresh latency via clean WebAssembly pre-warming and
 * parallel in-memory ArrayBuffer pre-fetching. Ensures zero pop-in layout shifts
 * and seamless fallback to static SVG mascot if runtime or asset fails.
 *
 * Golden Rule: Zero emojis anywhere across code, UI, or logs.
 */

export const PRIMARY_COMPANION_ASSET = 'muza_-_your_cat_companion._jp.riv';

let wasmInitPromise = null;
let rivBufferPromise = null;

export function markPerf(name) {
  if (typeof window !== 'undefined' && window.__KIROKU_PERF_DEBUG__) {
    try {
      performance.mark(name);
    } catch (e) {
      console.debug('[Home] Perf mark warning:', e);
    }
  }
}

/**
 * Pre-warms the Rive WebAssembly runtime and pre-fetches the cat .riv asset bytes
 * concurrently at application shell boot, storing promises in a module-level cache.
 */
export function prefetchRiveAssets() {
  if (typeof window === 'undefined') {
    return { wasmInitPromise: null, rivBufferPromise: null };
  }

  if (!wasmInitPromise) {
    if (window.rive?.RuntimeLoader) {
      if (typeof window.rive.RuntimeLoader.setWasmUrl === 'function') {
        window.rive.RuntimeLoader.setWasmUrl('./ui/vendor/rive.wasm');
      }
      if (typeof window.rive.RuntimeLoader.awaitInstance === 'function') {
        markPerf('wasm:start');
        wasmInitPromise = window.rive.RuntimeLoader.awaitInstance().then((res) => {
          markPerf('wasm:compiled');
          return res;
        }).catch(() => null);
      } else {
        wasmInitPromise = Promise.resolve();
      }
    } else {
      wasmInitPromise = Promise.resolve();
    }
  }

  if (!rivBufferPromise) {
    rivBufferPromise = (async () => {
      try {
        markPerf('getRiveAssetBuffer:start');
        if (window.desktopAPI?.getRiveAssetBuffer) {
          try {
            const buf = await window.desktopAPI.getRiveAssetBuffer(PRIMARY_COMPANION_ASSET);
            if (buf && (buf.byteLength > 0 || buf.length > 0)) {
              markPerf('riv:buffer_received_ipc');
              return buf instanceof ArrayBuffer ? buf : buf.buffer || buf;
            }
          } catch (e) {
            console.debug('[Mascot] desktopAPI.getRiveAssetBuffer fallback:', e);
          }
        }

        markPerf('getRiveAssetUrl:start');
        let src;
        if (window.desktopAPI?.getRiveAssetUrl) {
          try {
            src = await window.desktopAPI.getRiveAssetUrl(PRIMARY_COMPANION_ASSET);
          } catch (e) {
            console.debug('[Mascot] desktopAPI.getRiveAssetUrl fallback:', e);
            src = `./ui/assets/riv/${PRIMARY_COMPANION_ASSET}`;
          }
        } else {
          src = `./ui/assets/riv/${PRIMARY_COMPANION_ASSET}`;
        }
        markPerf('getRiveAssetUrl:resolved');

        const cacheKey = src;
        if (typeof caches !== 'undefined') {
          try {
            const cache = await caches.open('kiroku-rive-v1');
            const cached = await cache.match(cacheKey);
            if (cached) {
              const buf = await cached.arrayBuffer();
              if (buf && buf.byteLength > 0) {
                markPerf('riv:bytes_received_cache');
                return buf;
              }
            }
          } catch (_) {}
        }

        const response = await fetch(src);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status} ${response.statusText}`);
        }
        if (typeof caches !== 'undefined') {
          try {
            const cache = await caches.open('kiroku-rive-v1');
            await cache.put(cacheKey, response.clone());
          } catch (_) {}
        }
        const buf = await response.arrayBuffer();
        markPerf('riv:bytes_received');
        return buf;
      } catch (err) {
        console.warn('[Mascot] Prefetch error for companion asset:', err?.message || err);
        return null;
      }
    })();
  }

  return { wasmInitPromise, rivBufferPromise };
}

// Automatically trigger early prefetch on module evaluation
if (typeof window !== 'undefined') {
  try {
    prefetchRiveAssets();
  } catch (_) {}
}
