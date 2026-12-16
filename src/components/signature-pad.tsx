"use client";

// Signature pad that works with a finger on a phone.
// - The canvas matches its on-screen size × the screen's pixel density, so
//   ink lands under the finger and stays sharp (the old pad drew at a
//   fixed 400×120 and was stretched, so lines were offset and blurry).
// - Pointer events (finger, pen, mouse) with smooth curves and a thick line.
// - "Full screen" gives the customer the whole phone to sign on.
// - Saved as a PNG on white, so it shows on dark screens and in reports.

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Maximize2, Minimize2, RotateCcw, Check } from "lucide-react";

interface Props {
  onSave: (dataUrl: string) => void;
}

type Pt = { x: number; y: number };

function Pad({ onInk, canvasRef, className }: { onInk: (has: boolean) => void; canvasRef: React.RefObject<HTMLCanvasElement | null>; className: string }) {
  const drawing = useRef(false);
  const last = useRef<Pt | null>(null);
  const mid = useRef<Pt | null>(null);

  // Size the canvas to its box. Only on a real size change (a phone's
  // address bar showing/hiding fires resize too), since resizing clears it.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const fit = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const w = Math.round(rect.width * dpr), h = Math.round(rect.height * dpr);
      if (!w || !h || (canvas.width === w && canvas.height === h)) return;
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.strokeStyle = "#0b1220";
        ctx.fillStyle = "#0b1220";
        ctx.lineWidth = Math.max(3, Math.min(5, rect.width / 140));
      }
      onInk(false);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [canvasRef, onInk]);

  const pos = (e: { clientX: number; clientY: number }): Pt => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    e.preventDefault();
    try { canvasRef.current!.setPointerCapture(e.pointerId); } catch { /* not all pointers can be captured */ }
    drawing.current = true;
    const p = pos(e);
    last.current = p;
    mid.current = p;
    // A tap leaves a dot (dots on i's, full stops).
    ctx.beginPath();
    ctx.arc(p.x, p.y, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
    onInk(true);
  };

  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx || !last.current || !mid.current) return;
    e.preventDefault();
    const events = (e.nativeEvent as PointerEvent).getCoalescedEvents?.() ?? [e.nativeEvent];
    for (const ev of events.length ? events : [e.nativeEvent]) {
      const p = pos(ev);
      const m = { x: (last.current.x + p.x) / 2, y: (last.current.y + p.y) / 2 };
      ctx.beginPath();
      ctx.moveTo(mid.current.x, mid.current.y);
      ctx.quadraticCurveTo(last.current.x, last.current.y, m.x, m.y);
      ctx.stroke();
      last.current = p;
      mid.current = m;
    }
  };

  const up = () => {
    drawing.current = false;
    last.current = null;
    mid.current = null;
  };

  return (
    <canvas
      ref={canvasRef}
      className={className}
      style={{ touchAction: "none" }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onContextMenu={(e) => e.preventDefault()}
    />
  );
}

export function SignaturePad({ onSave }: Props) {
  const inlineRef = useRef<HTMLCanvasElement>(null);
  const fullRef = useRef<HTMLCanvasElement>(null);
  const [full, setFull] = useState(false);
  const [hasInk, setHasInk] = useState(false);
  const onInk = useCallback((v: boolean) => setHasInk(v), []);

  const active = () => (full ? fullRef.current : inlineRef.current);

  const clear = () => {
    const c = active();
    const ctx = c?.getContext("2d");
    if (c && ctx) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.restore();
    }
    setHasInk(false);
  };

  const save = () => {
    const c = active();
    if (!c || !hasInk) return;
    // White background, so the signature is visible anywhere it is shown.
    const out = document.createElement("canvas");
    out.width = c.width;
    out.height = c.height;
    const ctx = out.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(c, 0, 0);
    onSave(out.toDataURL("image/png"));
    setFull(false);
  };

  // Lock page scroll while signing full screen.
  useEffect(() => {
    if (!full) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, [full]);

  const toggleFull = () => { setHasInk(false); setFull((f) => !f); };

  const surface = (ref: React.RefObject<HTMLCanvasElement | null>, tall: boolean) => (
    <div className={`relative rounded-xl bg-white ring-1 ring-black/10 overflow-hidden ${tall ? "flex-1" : "h-52 sm:h-56"}`}>
      <Pad canvasRef={ref} onInk={onInk} className="absolute inset-0 h-full w-full cursor-crosshair" />
      {/* Signing line and hint (not part of the saved image). */}
      <div className="pointer-events-none absolute inset-x-6 bottom-10 border-b-2 border-dashed border-slate-300" />
      <span className="pointer-events-none absolute left-6 bottom-3 text-xs font-medium text-slate-400">✕ Sign above the line</span>
      {!hasInk && (
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-base text-slate-300">
          Sign here with your finger
        </span>
      )}
    </div>
  );

  const actions = (
    <div className="flex gap-2">
      <Button type="button" variant="outline" className="h-11 flex-1 gap-2" onClick={clear} disabled={!hasInk}>
        <RotateCcw className="size-4" /> Clear
      </Button>
      <Button type="button" variant="outline" className="h-11 gap-2" onClick={toggleFull} aria-label={full ? "Exit full screen" : "Sign full screen"}>
        {full ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
        <span className="hidden sm:inline">{full ? "Smaller" : "Full screen"}</span>
      </Button>
      <Button type="button" className="h-11 flex-1 gap-2" onClick={save} disabled={!hasInk}>
        <Check className="size-4" /> Save signature
      </Button>
    </div>
  );

  if (full) {
    return (
      <div className="fixed inset-0 z-[100] flex flex-col gap-3 bg-background p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-[max(0.75rem,env(safe-area-inset-top))]">
        <p className="text-sm text-muted-foreground">Customer, please sign below. Turn the phone sideways for more room.</p>
        {surface(fullRef, true)}
        {actions}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {surface(inlineRef, false)}
      {actions}
    </div>
  );
}
