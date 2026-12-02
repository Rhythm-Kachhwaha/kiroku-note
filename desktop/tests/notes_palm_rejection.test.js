import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..');
const require = createRequire(path.join(repoRoot, 'desktop', 'package.json'));
const esbuild = require('esbuild');

function loadPalmRejectionModule() {
  const tsPath = path.join(repoRoot, 'desktop', 'src', 'notes', 'palm_rejection.ts');
  const src = fs.readFileSync(tsPath, 'utf8');
  const { code } = esbuild.transformSync(src, { loader: 'ts', format: 'cjs' });
  const mod = { exports: {} };
  const fn = new Function('exports', 'module', code);
  fn(mod.exports, mod);
  return mod.exports;
}

test('palm_rejection: rejects large palm contacts even when pencilOnly is off (non-Apple capacitive stylus)', () => {
  const pr = loadPalmRejectionModule();
  // Normal finger / capacitive stylus tip
  assert.equal(pr.isPalmPointer({ pointerType: 'touch', width: 16, height: 16 }), false);
  assert.equal(pr.isPalmPointer({ pointerType: 'touch', width: 1, height: 1 }), false);
  assert.equal(
    pr.shouldRejectDrawPointer({ pointerType: 'touch', width: 14, height: 14 }, { pencilOnly: false, lastPenTime: 0 }),
    false
  );

  // Palm / heel of hand
  assert.equal(pr.isPalmPointer({ pointerType: 'touch', width: 64, height: 48 }), true);
  assert.equal(
    pr.shouldRejectDrawPointer({ pointerType: 'touch', width: 64, height: 48 }, { pencilOnly: false, lastPenTime: 0 }),
    true
  );
});

test('palm_rejection: rejects touch while pen is active or cooling down, and allows after cooldown', () => {
  const pr = loadPalmRejectionModule();
  const now = 10000;
  assert.equal(
    pr.shouldRejectDrawPointer({ pointerType: 'touch', width: 12, height: 12 }, { pencilOnly: false, lastPenTime: now - 50, activePenCount: 0, now }),
    true
  );
  assert.equal(
    pr.shouldRejectDrawPointer({ pointerType: 'touch', width: 12, height: 12 }, { pencilOnly: false, lastPenTime: 0, activePenCount: 1, now }),
    true
  );
  assert.equal(
    pr.shouldRejectDrawPointer({ pointerType: 'touch', width: 12, height: 12 }, { pencilOnly: false, lastPenTime: now - 500, activePenCount: 0, now }),
    false
  );
});

test('palm_rejection: auto-enables pencilOnly on pen input unless user manually turned it off', () => {
  const pr = loadPalmRejectionModule();
  assert.equal(pr.shouldAutoEnablePencilOnly({ pointerType: 'pen' }, false, false), true);
  assert.equal(pr.shouldAutoEnablePencilOnly({ pointerType: 'pen' }, true, false), false);
  assert.equal(pr.shouldAutoEnablePencilOnly({ pointerType: 'pen' }, false, true), false);
  assert.equal(pr.shouldAutoEnablePencilOnly({ pointerType: 'touch' }, false, false), false);
});

test('palm_rejection: ignores pinch-zoom during active pen or palm touch, allows clean 2-finger pinch', () => {
  const pr = loadPalmRejectionModule();
  const now = 10000;
  const cleanTwoFingers = [
    { radiusX: 10, radiusY: 10 },
    { radiusX: 11, radiusY: 11 }
  ];
  const palmAndFinger = [
    { radiusX: 10, radiusY: 10 },
    { radiusX: 35, radiusY: 28 }
  ];

  assert.equal(pr.shouldIgnorePinchGesture(cleanTwoFingers, { lastPenTime: 0, activePenCount: 0, now }), false);
  assert.equal(pr.shouldIgnorePinchGesture(cleanTwoFingers, { lastPenTime: now, activePenCount: 1, now }), true);
  assert.equal(pr.shouldIgnorePinchGesture(cleanTwoFingers, { lastPenTime: now - 100, activePenCount: 0, now }), false);
  assert.equal(pr.shouldIgnorePinchGesture(palmAndFinger, { lastPenTime: 0, activePenCount: 0, now }), true);
});

test('palm_rejection: PageCanvas and ScratchpadDrawer enforce activePointerIdRef lock and palm rejection', () => {
  const pageCanvas = fs.readFileSync(path.join(repoRoot, 'desktop', 'src', 'notes', 'components', 'PageCanvas.tsx'), 'utf8');
  const scratchpad = fs.readFileSync(path.join(repoRoot, 'desktop', 'src', 'notes', 'components', 'ScratchpadDrawer.tsx'), 'utf8');
  const editor = fs.readFileSync(path.join(repoRoot, 'desktop', 'src', 'notes', 'components', 'Editor.tsx'), 'utf8');

  assert.ok(pageCanvas.includes('activePointerIdRef.current !== e.pointerId'));
  assert.ok(pageCanvas.includes('shouldRejectDrawPointer'));
  assert.ok(scratchpad.includes('activePointerIdRef.current !== e.pointerId'));
  assert.ok(scratchpad.includes('shouldRejectDrawPointer'));
  assert.ok(editor.includes('shouldIgnorePinchGesture'));
  assert.ok(editor.includes('shouldAutoEnablePencilOnly'));
});
