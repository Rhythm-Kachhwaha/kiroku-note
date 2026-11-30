import test from 'node:test';
import assert from 'node:assert/strict';
import { MascotHost } from '../src/ui/shell/mascot_host.js';

function createMockElement(tag) {
  return {
    tagName: tag.toUpperCase(),
    className: '',
    style: {},
    clientWidth: 200,
    clientHeight: 200,
    width: 200,
    height: 200,
    parentNode: null,
    children: [],
    setAttribute() {},
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
    },
    remove() {
      this.parentNode = null;
    }
  };
}

test('MascotHost hides canvas until onLoad + 2 frames, and resets Chin hold & zero-size on resume', async () => {
  const chinInput = { name: 'Chin hold', type: 59, value: true };
  let startRenderingCalls = 0;
  let playCalls = 0;
  let resizeSurfaceCalls = 0;

  globalThis.document = {
    hidden: false,
    createElement: (tag) => createMockElement(tag),
    addEventListener() {},
    removeEventListener() {},
    getElementById: () => null
  };
  globalThis.requestAnimationFrame = (cb) => {
    cb();
    return 1;
  };
  globalThis.window = {
    devicePixelRatio: 2,
    matchMedia: () => ({ matches: true }),
    rive: {
      Fit: { Contain: 'contain' },
      Alignment: { Center: 'center' },
      Layout: class {},
      Rive: class {
        constructor(params) {
          this.params = params;
          this._hasZeroSize = true;
          this.isPaused = true;
          globalThis.__triggerRiveLoad = () => params.onLoad?.();
        }
        play() { playCalls++; this.isPaused = false; }
        startRendering() { startRenderingCalls++; }
        stopRendering() {}
        resizeDrawingSurfaceToCanvas() { resizeSurfaceCalls++; }
        stateMachineInputs() { return [chinInput]; }
        cleanup() {}
      }
    }
  };

  const host = new MascotHost({
    loadAssets: async () => [Promise.resolve(), new ArrayBuffer(8)]
  });
  await host.ensureCreated();
  assert.equal(host.canvas.style.opacity, '0', 'canvas must start hidden before first cat frame');

  globalThis.__triggerRiveLoad();
  await host.whenReady(500);
  assert.equal(host.canvas.style.opacity, '1', 'canvas must reveal after onLoad + 2 frames');
  assert.equal(host.params?.autoplay ?? host.instance.params.autoplay, true, 'autoplay must not be blocked by reduced-motion');

  chinInput.value = true;
  host.instance._hasZeroSize = true;
  host.instance.isPaused = true;
  host.resume();

  assert.equal(chinInput.value, false, 'resume must clear stuck Chin hold');
  assert.equal(host.instance._hasZeroSize, false, 'resume must clear _hasZeroSize');
  assert.ok(startRenderingCalls >= 1, 'resume must call startRendering');
  assert.ok(playCalls >= 2, 'resume must restart paused state machine');
  assert.ok(resizeSurfaceCalls >= 1, 'resume must resize drawing surface');

  host.destroy();
});
