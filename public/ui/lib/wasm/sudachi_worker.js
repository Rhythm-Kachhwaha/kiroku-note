/**
 * Kiroku Note — Sudachi WebAssembly Web Worker for Desktop UI
 * Runs morphological analysis in a dedicated background thread to prevent UI freezing.
 */

let wasmInstance = null;
let isInitialized = false;

self.onmessage = async function(e) {
  const { id, type, text, mode, wasmBytes, dictBytes } = e.data || {};

  if (type === 'init') {
    try {
      if (!isInitialized) {
        if (wasmBytes && dictBytes) {
          const wasmModule = await WebAssembly.compile(wasmBytes);
          wasmInstance = await WebAssembly.instantiate(wasmModule, {
            env: {
              memory: new WebAssembly.Memory({ initial: 256, maximum: 2048 }),
              abort: () => console.error('WASM abort called')
            }
          });
        }
        isInitialized = true;
      }
      self.postMessage({ id, status: 'ready' });
    } catch (err) {
      self.postMessage({ id, status: 'error', error: err.message });
    }
    return;
  }

  if (type === 'tokenize') {
    try {
      if (!text || typeof text !== 'string') {
        self.postMessage({ id, tokens: [] });
        return;
      }

      // If WASM engine is loaded and active, use it
      if (wasmInstance && wasmInstance.exports?.tokenize) {
        const tokens = wasmInstance.exports.tokenize(text, mode || 'C');
        self.postMessage({ id, tokens, source: 'sudachi_wasm' });
        return;
      }

      self.postMessage({ id, tokens: [], error: 'Sudachi WASM not loaded' });
    } catch (err) {
      self.postMessage({ id, tokens: [], error: err.message });
    }
  }
};

