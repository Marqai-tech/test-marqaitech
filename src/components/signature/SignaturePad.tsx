'use client';

/**
 * SignaturePad — pen-style digital signature capture.
 *
 * The user signs with a mouse, finger (touch) or stylus directly on a canvas,
 * exactly like signing on paper with a pen. The captured signature is exported
 * as a PNG data URL and stored alongside the typed/recorded full name for the
 * audit trail (signature image + printed name + timestamp).
 *
 * Usage:
 *   const [sig, setSig] = useState<string | null>(null);
 *   <SignaturePad value={sig} onChange={setSig} />
 *   → sig === null until the user draws, then 'data:image/png;base64,...'
 *
 * Features:
 *   - Pointer Events (mouse + touch + stylus), pointer capture, no page
 *     scroll while signing (touch-action: none).
 *   - Smooth ink (quadratic midpoint interpolation), round caps/joins.
 *   - Fixed internal resolution (1000×300) scaled by CSS → crisp on HiDPI.
 *   - Clear / re-sign button; empty-state overlay hint.
 *   - Controlled: clearing `value` to null resets the canvas.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { FiRefreshCw, FiEdit3 } from 'react-icons/fi';

const CANVAS_W = 1000;
const CANVAS_H = 300;
const INK = '#0f172a'; // slate-900 ink
const INK_WIDTH = 3.2;

/** True when the given value is NOT a usable signature image. */
export function isBlankSignature(v: string | null | undefined): boolean {
  return !v || !v.startsWith('data:image/');
}

interface Point { x: number; y: number }

export interface SignaturePadProps {
  value: string | null;
  onChange: (dataUrl: string | null) => void;
  label?: string;
  hint?: string;
  disabled?: boolean;
  id?: string;
  /** Extra classes for the wrapper. */
  className?: string;
}

export default function SignaturePad({
  value,
  onChange,
  label = 'Signature',
  hint,
  disabled = false,
  id,
  className = '',
}: SignaturePadProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const pointsRef = useRef<Point[]>([]);
  /* True only while a stroke is in progress (set in event handlers, never in
   * effects) — hides the empty-state overlay the instant ink appears. Once the
   * stroke finishes, the exported PNG in `value` keeps the pad "signed". */
  const [strokeActive, setStrokeActive] = useState(false);

  /* Controlled clear — when the parent resets value to null, wipe the canvas
   * (pure DOM sync — no setState inside the effect). */
  useEffect(() => {
    if (value === null || value === undefined) {
      const c = canvasRef.current;
      if (c) {
        const ctx = c.getContext('2d');
        ctx?.clearRect(0, 0, c.width, c.height);
      }
      pointsRef.current = [];
      drawingRef.current = false;
    }
  }, [value]);

  const getPos = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const c = canvasRef.current!;
    const rect = c.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / Math.max(1, rect.width)) * c.width,
      y: ((e.clientY - rect.top) / Math.max(1, rect.height)) * c.height,
    };
  };

  const ctxOf = () => {
    const c = canvasRef.current;
    if (!c) return null;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = INK;
    ctx.fillStyle = INK;
    ctx.lineWidth = INK_WIDTH;
    return ctx;
  };

  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled) return;
    e.preventDefault();
    try { (e.target as HTMLElement).setPointerCapture(e.pointerId); } catch { /* best-effort */ }
    drawingRef.current = true;
    setStrokeActive(true);
    const p = getPos(e);
    pointsRef.current = [p];
    const ctx = ctxOf();
    if (ctx) {
      // Dot for a single tap.
      ctx.beginPath();
      ctx.arc(p.x, p.y, INK_WIDTH / 2, 0, Math.PI * 2);
      ctx.fill();
    }
  }, [disabled]);

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled || !drawingRef.current) return;
    e.preventDefault();
    const ctx = ctxOf();
    if (!ctx) return;
    const p = getPos(e);
    const pts = pointsRef.current;
    pts.push(p);
    const n = pts.length;
    if (n >= 3) {
      const mid1 = { x: (pts[n - 3].x + pts[n - 2].x) / 2, y: (pts[n - 3].y + pts[n - 2].y) / 2 };
      const mid2 = { x: (pts[n - 2].x + pts[n - 1].x) / 2, y: (pts[n - 2].y + pts[n - 1].y) / 2 };
      ctx.beginPath();
      ctx.moveTo(mid1.x, mid1.y);
      ctx.quadraticCurveTo(pts[n - 2].x, pts[n - 2].y, mid2.x, mid2.y);
      ctx.stroke();
    } else if (n === 2) {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[1].x, pts[1].y);
      ctx.stroke();
    }
  }, [disabled]);

  const finishStroke = useCallback(() => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    setStrokeActive(false);
    const c = canvasRef.current;
    if (c) {
      try {
        const dataUrl = c.toDataURL('image/png');
        onChange(dataUrl);
      } catch { /* canvas export failed — keep local ink state */ }
    }
  }, [onChange]);

  const clear = useCallback(() => {
    const c = canvasRef.current;
    if (c) {
      const ctx = c.getContext('2d');
      ctx?.clearRect(0, 0, c.width, c.height);
    }
    pointsRef.current = [];
    drawingRef.current = false;
    setStrokeActive(false);
    onChange(null);
  }, [onChange]);

  const signed = strokeActive || !isBlankSignature(value);

  return (
    <div className={`w-full ${className}`}>
      {label !== '' && (
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <label htmlFor={id} className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
            <FiEdit3 className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
            {label} <span className="text-emerald-600">*</span>
          </label>
          <button
            type="button"
            onClick={clear}
            disabled={disabled}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
            aria-label="Clear signature and sign again"
          >
            <FiRefreshCw className="h-3 w-3" aria-hidden="true" /> Clear
          </button>
        </div>
      )}
      <div className="relative overflow-hidden rounded-xl border-2 border-dashed border-slate-300 bg-white focus-within:border-emerald-400 focus-within:ring-2 focus-within:ring-emerald-500/15">
        <canvas
          ref={canvasRef}
          id={id}
          width={CANVAS_W}
          height={CANVAS_H}
          role="img"
          aria-label={signed ? 'Signature drawn — use Clear to sign again' : 'Empty signature area — draw your signature here'}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishStroke}
          onPointerLeave={finishStroke}
          onPointerCancel={finishStroke}
          onContextMenu={(e) => e.preventDefault()}
          className="block h-auto w-full touch-none select-none"
          style={{ cursor: disabled ? 'not-allowed' : 'crosshair', aspectRatio: '1000 / 300' }}
        />
        {!signed && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
            <p className="text-sm font-medium text-slate-300">Draw your signature here</p>
            <p className="mt-0.5 text-[11px] text-slate-300">Use your mouse, finger or stylus — like a pen on paper</p>
          </div>
        )}
        {/* Baseline guide */}
        <div className="pointer-events-none absolute inset-x-4 bottom-6 border-b-2 border-slate-100" aria-hidden="true" />
      </div>
      {hint && <p className="mt-1 text-[11px] text-slate-500">{hint}</p>}
      {signed && (
        <p className="mt-1 text-[11px] font-medium text-emerald-600">Signature captured — recorded with your name, date &amp; time.</p>
      )}
    </div>
  );
}

/**
 * SignatureThumb — small inline display of a stored signature PNG
 * (used by HR views and confirmation states).
 */
export function SignatureThumb({
  src,
  name,
  className = '',
}: {
  src?: string | null;
  name?: string | null;
  className?: string;
}) {
  if (isBlankSignature(src)) {
    return name ? <span className={`text-xs text-slate-500 ${className}`}>{name}</span> : null;
  }
  return (
    <span className={`inline-flex max-w-[150px] items-center justify-center rounded-md border border-slate-200 bg-white px-2 py-1 ${className}`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- small inline data-URL signature preview */}
      <img
        src={src as string}
        alt={name ? `Hand-drawn signature of ${name}` : 'Hand-drawn signature'}
        className="h-9 w-auto max-w-[130px] object-contain"
      />
    </span>
  );
}
