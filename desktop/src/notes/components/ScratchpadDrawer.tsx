import { useEffect, useRef, useState } from 'preact/hooks';
import { renderPaperTemplate, renderStroke, renderStrokesToCanvas } from '../ink';
import { shouldRejectDrawPointer } from '../palm_rejection';
import type { InkPoint, InkStroke } from '../types';
import { TrashLidIcon, UndoIcon } from './AnimatedIcons';

const SCRATCHPAD_KEY = 'kiroku.notes.scratchpad_v1';
const SCRATCH_W = 680;
const SCRATCH_H = 880;
const SCRATCH_COLORS = ['#f4efe6', '#d64527', '#3498db', '#e67e22'];

interface ScratchpadDrawerProps {
  isOpen: boolean;
  pencilOnly?: boolean;
  lastPenTimeRef?: { current: number };
  activePenCountRef?: { current: number };
  onPenStateChange?: (isDown: boolean) => void;
  onAutoPencilOnly?: (pointerType?: string) => void;
  onClose: () => void;
}

function loadScratchStrokes(): InkStroke[] {
  try {
    const raw = localStorage.getItem(SCRATCHPAD_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (_) {}
  return [];
}

export function ScratchpadDrawer({
  isOpen,
  pencilOnly = false,
  lastPenTimeRef,
  activePenCountRef,
  onPenStateChange,
  onAutoPencilOnly,
  onClose
}: ScratchpadDrawerProps) {
  const [strokes, setStrokes] = useState<InkStroke[]>(() => loadScratchStrokes());
  const [tool, setTool] = useState<'pen' | 'eraser'>('pen');
  const [color, setColor] = useState<string>(SCRATCH_COLORS[0]);

  const bgRef = useRef<HTMLCanvasElement | null>(null);
  const inkRef = useRef<HTMLCanvasElement | null>(null);
  const activeStrokeRef = useRef<InkStroke | null>(null);
  const isDownRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);
  const activePointerTypeRef = useRef<string>('');

  useEffect(() => {
    if (!isOpen) return;
    const bg = bgRef.current;
    if (!bg) return;
    bg.width = SCRATCH_W;
    bg.height = SCRATCH_H;
    const ctx = bg.getContext('2d');
    if (ctx) renderPaperTemplate(ctx, 'grid', SCRATCH_W, SCRATCH_H, false);
  }, [isOpen]);

  const redraw = (list: InkStroke[] = strokes, active: InkStroke | null = activeStrokeRef.current) => {
    const ink = inkRef.current;
    if (!ink) return;
    if (ink.width !== SCRATCH_W || ink.height !== SCRATCH_H) {
      ink.width = SCRATCH_W;
      ink.height = SCRATCH_H;
    }
    const ctx = ink.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, SCRATCH_W, SCRATCH_H);
    renderStrokesToCanvas(ctx, list);
    if (active) renderStroke(ctx, active);
  };

  useEffect(() => {
    if (isOpen) redraw(strokes);
  }, [isOpen, strokes]);

  const saveStrokes = (next: InkStroke[]) => {
    setStrokes(next);
    try {
      localStorage.setItem(SCRATCHPAD_KEY, JSON.stringify(next));
    } catch (_) {}
  };

  const getPoint = (e: PointerEvent): InkPoint => {
    const c = inkRef.current!;
    const rect = c.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) * SCRATCH_W) / (rect.width || 1),
      y: ((e.clientY - rect.top) * SCRATCH_H) / (rect.height || 1),
      pressure: e.pressure && e.pressure > 0 ? e.pressure : 0.5
    };
  };

  if (!isOpen) return null;

  return (
    <aside class="notes-scratchpad-drawer" aria-label="Draft Scratchpad">
      <div class="notes-drawer-header">
        <div class="notes-scratch-title-wrap">
          <span class="notes-drawer-title">Scratchpad</span>
          <span class="notes-scratch-sub">Quick draft</span>
        </div>
        <button type="button" class="notes-drawer-close" onClick={onClose} aria-label="Close scratchpad">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>

      <div class="notes-scratch-bar">
        <div class="notes-scratch-tools">
          <button
            type="button"
            class={`notes-tool-btn ${tool === 'pen' ? 'is-active' : ''}`}
            title="Pen"
            onClick={() => setTool('pen')}
          >
            Pen
          </button>
          <button
            type="button"
            class={`notes-tool-btn ${tool === 'eraser' ? 'is-active' : ''}`}
            title="Eraser"
            onClick={() => setTool('eraser')}
          >
            Era
          </button>
        </div>

        <div class="notes-scratch-colors">
          {SCRATCH_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              class={`notes-color-dot ${color === c ? 'is-active' : ''}`}
              style={{ background: c }}
              aria-label={`Scratchpad color ${c}`}
              onClick={() => {
                setColor(c);
                setTool('pen');
              }}
            />
          ))}
        </div>

        <div class="notes-scratch-tools">
          <button
            type="button"
            class="notes-tool-btn"
            title="Undo"
            aria-label="Undo scratchpad stroke"
            onClick={() => strokes.length > 0 && saveStrokes(strokes.slice(0, -1))}
          >
            <UndoIcon size={14} />
          </button>
          <button
            type="button"
            class="notes-tool-btn"
            title="Clear scratchpad"
            aria-label="Clear scratchpad"
            onClick={() => saveStrokes([])}
          >
            <TrashLidIcon size={14} />
          </button>
        </div>
      </div>

      <div class="notes-scratch-canvas-wrap">
        <canvas ref={bgRef} class="notes-bg-canvas" />
        <canvas
          ref={inkRef}
          class="notes-ink-canvas"
          onPointerDown={(e: any) => {
            if (e.pointerType === 'pen') {
              onAutoPencilOnly?.(e.pointerType);
              if (activePointerIdRef.current !== null && activePointerTypeRef.current !== 'pen') {
                isDownRef.current = false;
                activePointerIdRef.current = null;
                activePointerTypeRef.current = '';
                activeStrokeRef.current = null;
                redraw(strokes, null);
              }
            }
            if (
              shouldRejectDrawPointer(e, {
                pencilOnly,
                lastPenTime: lastPenTimeRef?.current || 0,
                activePenCount: activePenCountRef?.current || 0
              })
            ) {
              return;
            }
            if (activePointerIdRef.current !== null) return;
            isDownRef.current = true;
            activePointerIdRef.current = e.pointerId;
            activePointerTypeRef.current = e.pointerType || '';
            if (e.pointerType === 'pen') {
              onPenStateChange?.(true);
            }
            e.currentTarget?.setPointerCapture?.(e.pointerId);
            activeStrokeRef.current = {
              id: `sc_${Date.now()}`,
              tool,
              color,
              width: tool === 'eraser' ? 8 : 4,
              points: [getPoint(e)]
            };
            redraw(strokes, activeStrokeRef.current);
          }}
          onPointerMove={(e: any) => {
            if (!isDownRef.current || activePointerIdRef.current !== e.pointerId || !activeStrokeRef.current) return;
            if (e.pointerType === 'pen' && lastPenTimeRef) {
              lastPenTimeRef.current = Date.now();
            }
            const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
            const events = coalesced.length > 0 ? coalesced : [e];
            for (const ev of events) {
              activeStrokeRef.current.points.push(getPoint(ev));
            }
            redraw(strokes, activeStrokeRef.current);
          }}
          onPointerUp={(e: any) => {
            if (!isDownRef.current || activePointerIdRef.current !== e.pointerId) return;
            isDownRef.current = false;
            activePointerIdRef.current = null;
            if (activePointerTypeRef.current === 'pen') {
              onPenStateChange?.(false);
            }
            activePointerTypeRef.current = '';
            if (activeStrokeRef.current) {
              const next = [...strokes, activeStrokeRef.current];
              activeStrokeRef.current = null;
              saveStrokes(next);
            }
          }}
          onPointerCancel={(e: any) => {
            if (!isDownRef.current || activePointerIdRef.current !== e.pointerId) return;
            isDownRef.current = false;
            activePointerIdRef.current = null;
            if (activePointerTypeRef.current === 'pen') {
              onPenStateChange?.(false);
            }
            activePointerTypeRef.current = '';
            activeStrokeRef.current = null;
            redraw(strokes, null);
          }}
          onLostPointerCapture={(e: any) => {
            if (!isDownRef.current || activePointerIdRef.current !== e.pointerId) return;
            isDownRef.current = false;
            activePointerIdRef.current = null;
            if (activePointerTypeRef.current === 'pen') {
              onPenStateChange?.(false);
            }
            activePointerTypeRef.current = '';
            activeStrokeRef.current = null;
            redraw(strokes, null);
          }}
        />
      </div>
    </aside>
  );
}
