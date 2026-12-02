export const PALM_CONTACT_PX = 38;
export const PALM_TOUCH_RADIUS_PX = 32;
export const PEN_COOLDOWN_MS = 280;
export const PINCH_CANCEL_STROKE_MS = 220;

export interface PointerLike {
  pointerId?: number;
  pointerType?: string;
  button?: number;
  width?: number;
  height?: number;
}

export interface TouchLike {
  radiusX?: number;
  radiusY?: number;
}

export function isPalmPointer(e: PointerLike): boolean {
  if (e.pointerType !== 'touch') return false;
  const w = Number(e.width || 0);
  const h = Number(e.height || 0);
  return w > PALM_CONTACT_PX || h > PALM_CONTACT_PX;
}

export function isPalmTouchList(touches: ArrayLike<TouchLike>): boolean {
  for (let i = 0; i < touches.length; i += 1) {
    const t = touches[i];
    const rx = Number(t?.radiusX || 0);
    const ry = Number(t?.radiusY || 0);
    if (rx > PALM_TOUCH_RADIUS_PX || ry > PALM_TOUCH_RADIUS_PX) {
      return true;
    }
  }
  return false;
}

export function isPenCoolingDown(lastPenTime: number, activePenCount = 0, now = Date.now()): boolean {
  if (activePenCount > 0 && (!lastPenTime || now - lastPenTime < 5000)) return true;
  if (!lastPenTime) return false;
  return now - lastPenTime < PEN_COOLDOWN_MS;
}

export function shouldRejectDrawPointer(
  e: PointerLike,
  opts: {
    pencilOnly: boolean;
    lastPenTime: number;
    activePenCount?: number;
    now?: number;
  }
): boolean {
  if (e.pointerType === 'mouse' && (e.button ?? 0) !== 0) {
    return true;
  }
  if (e.pointerType === 'touch') {
    if (opts.pencilOnly) return true;
    if (isPalmPointer(e)) return true;
    if (isPenCoolingDown(opts.lastPenTime, opts.activePenCount ?? 0, opts.now)) return true;
  }
  return false;
}

export function shouldAutoEnablePencilOnly(
  e: PointerLike,
  currentPencilOnly: boolean,
  userExplicitlyDisabled: boolean
): boolean {
  return e.pointerType === 'pen' && !currentPencilOnly && !userExplicitlyDisabled;
}

export function shouldIgnorePinchGesture(
  touches: ArrayLike<TouchLike>,
  opts: { lastPenTime: number; activePenCount: number; now?: number }
): boolean {
  const now = opts.now ?? Date.now();
  if (opts.activePenCount > 0 && (!opts.lastPenTime || now - opts.lastPenTime < 5000)) return true;
  return isPalmTouchList(touches);
}
