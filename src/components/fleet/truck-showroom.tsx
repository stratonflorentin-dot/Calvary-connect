"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ChevronLeft, ChevronRight, Star, StarHalf, Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { rateVehicle, type RateableVehicle } from "@/lib/fleet/vehicle-rating";
import s from "./truck-showroom.module.css";

export interface ShowroomVehicle extends RateableVehicle {
  id: string;
  plate_number: string;
  make?: string | null;
  model?: string | null;
  year?: number | null;
  type?: string | null;
  photo_url?: string | null;
  cargo_capacity_tons?: number | null;
  odometer_km?: number | null;
  mileage?: number | null;
}

/** Calvary's own truck photos (from the website), used only when a vehicle
 *  has no photo on file. Each is labelled "Fleet photo" on screen so nobody
 *  mistakes it for that exact truck. */
const FLEET_PHOTOS = [
  "truck-closeup-hd.jpg", "heavy-machinery.jpg", "container-port.jpg", "sep16-0.jpg", "sep16-2.jpg",
  "sep16-4.jpg", "oct27-a.jpg", "oct31-a.jpg", "kigoma-a.jpg", "sep16-5.jpg",
].map((f) => `/site/assets/${f}`);

function photoFor(v: ShowroomVehicle): { src: string; fallback: boolean } {
  if (v.photo_url) return { src: v.photo_url, fallback: false };
  let h = 0;
  for (const c of v.id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return { src: FLEET_PHOTOS[h % FLEET_PHOTOS.length], fallback: true };
}

const TYPE_LABEL: Record<string, string> = { DUMP_TRUCK: "Dump truck", TRUCK_HEAD: "Truck head", TRAILER: "Trailer", ESCORT_CAR: "Escort car" };
const BUCKET_LABEL = { available: "Available", in_use: "On a trip", maintenance: "Workshop" } as const;

function barColour(score: number) {
  return score > 75 ? "hsl(var(--success))" : score >= 50 ? "hsl(var(--warning))" : "hsl(var(--destructive))";
}

function Stars({ value }: { value: number }) {
  return (
    <span className={s.stars} aria-label={`${value} out of 5 stars`}>
      {[0, 1, 2, 3, 4].map((i) => {
        const left = value - i;
        if (left >= 1) return <Star key={i} className="size-4 fill-current" />;
        if (left >= 0.5) return <StarHalf key={i} className="size-4 fill-current" />;
        return <Star key={i} className="size-4 opacity-25" />;
      })}
    </span>
  );
}

interface Props {
  vehicles: ShowroomVehicle[];
  /** browse: Fleet page ("View details"). pick: trip form ("Assign this truck"). */
  mode?: "browse" | "pick";
  /** Truck to open on, e.g. the one already assigned to the trip. */
  initialId?: string | null;
  onChoose?: (id: string) => void;
  chooseLabel?: string;
  className?: string;
}

export function TruckShowroom({ vehicles, mode = "browse", initialId, onChoose, chooseLabel, className }: Props) {
  const reduce = useReducedMotion();
  const rated = useMemo(() => vehicles.map((v) => ({ v, r: rateVehicle(v), p: photoFor(v) })), [vehicles]);
  const [index, setIndex] = useState(0);
  const [dir, setDir] = useState(1);
  const stripRef = useRef<HTMLDivElement>(null);

  // Open on the requested truck; keep the index valid when the list is filtered.
  useEffect(() => {
    const i = initialId ? rated.findIndex((x) => x.v.id === initialId) : -1;
    setIndex(i >= 0 ? i : 0);
  }, [initialId, rated]);
  const i = Math.min(index, Math.max(0, rated.length - 1));
  const cur = rated[i];

  useEffect(() => {
    const el = stripRef.current?.querySelector<HTMLElement>(`[data-bay="${i}"]`);
    el?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, [i, reduce]);

  const go = (to: number) => {
    if (to < 0 || to >= rated.length || to === i) return;
    setDir(to > i ? 1 : -1);
    setIndex(to);
  };

  if (!cur) {
    return (
      <div className={cn(s.root, className)}>
        <div className={s.empty}><Truck className="mx-auto mb-2 size-6 opacity-60" />No trucks in this view.</div>
      </div>
    );
  }

  const { v, r, p } = cur;
  const km = v.odometer_km ?? v.mileage;
  const bay = String(i + 1).padStart(2, "0");

  return (
    <div
      className={cn(s.root, className)}
      tabIndex={0}
      role="region"
      aria-roledescription="carousel"
      aria-label="Truck showroom. Use the left and right arrow keys to move between trucks."
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") { e.preventDefault(); go(i + 1); }
        else if (e.key === "ArrowLeft") { e.preventDefault(); go(i - 1); }
        else if (e.key === "Enter" && e.target === e.currentTarget && onChoose) onChoose(v.id);
      }}
    >
      <div className={s.ceiling} aria-hidden><span className={s.strip} /><span className={s.strip} /><span className={s.strip} /></div>

      <div className={s.stage}>
        <div className={s.bay}>
          <div className={s.cone} aria-hidden />
          <div className={s.floor} aria-hidden>
            <svg viewBox="0 0 600 120" preserveAspectRatio="none">
              <defs>
                <pattern id="sr-hex" width="34" height="58.9" patternUnits="userSpaceOnUse" patternTransform="scale(.9)">
                  <path className={s.hex} d="M17 0l17 9.8v19.6L17 39.3 0 29.4V9.8zM17 39.3v19.6" />
                </pattern>
              </defs>
              <rect width="600" height="120" fill="url(#sr-hex)" />
            </svg>
          </div>
          <div className={s.floorGlow} aria-hidden />

          <div className={s.plateBlock}>
            <div className={s.bayNo}>Bay {bay}</div>
            <div className={s.plate}>{v.plate_number}</div>
            <div className={s.model}>{[v.make, v.model, v.year].filter(Boolean).join(" ") || "Make not on file"}</div>
          </div>
          <div className={s.counter} aria-live="polite">{i + 1} / {rated.length}</div>

          <AnimatePresence mode="popLayout" initial={false} custom={dir}>
            <motion.div
              key={v.id}
              className={s.truck}
              custom={dir}
              initial={reduce ? { opacity: 0 } : { opacity: 0, x: dir * 120, scale: .94 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={reduce ? { opacity: 0 } : { opacity: 0, x: dir * -120, scale: .94 }}
              transition={{ type: "spring", stiffness: 260, damping: 30 }}
              drag={reduce ? false : "x"}
              dragConstraints={{ left: 0, right: 0 }}
              dragElastic={0.25}
              onDragEnd={(_, info) => {
                if (info.offset.x < -60) go(i + 1);
                else if (info.offset.x > 60) go(i - 1);
              }}
            >
              <img src={p.src} alt={`${v.plate_number}${p.fallback ? " (Calvary fleet photo)" : ""}`} className={s.photo} draggable={false} />
              {p.fallback && <span className={s.fallbackTag}>Fleet photo</span>}
              <div className={s.reflection} aria-hidden><img src={p.src} alt="" draggable={false} /></div>
            </motion.div>
          </AnimatePresence>

          <button type="button" className={cn(s.arrow, s.prev)} onClick={() => go(i - 1)} disabled={i === 0} aria-label="Previous truck"><ChevronLeft className="size-5" /></button>
          <button type="button" className={cn(s.arrow, s.next)} onClick={() => go(i + 1)} disabled={i === rated.length - 1} aria-label="Next truck"><ChevronRight className="size-5" /></button>
        </div>

        <div className={s.panel}>
          <span className={cn(s.verdict, s[`v_${r.verdict}`])}>
            <span className={cn(s.dot, s[`d_${r.bucket}`])} />
            {r.verdictLabel}{r.bucket !== "maintenance" && ` · ${BUCKET_LABEL[r.bucket]}`}
          </span>

          <div className={s.scoreRow}>
            <span className={s.score}>{r.overall ?? "—"}</span>
            <span className={s.scoreOf}>{r.overall == null ? "no rating yet" : "/ 100 readiness"}</span>
            {r.stars != null && <Stars value={r.stars} />}
          </div>

          <div className={s.bars}>
            {r.parts.map((part, k) => (
              <div key={part.key}>
                <div className={s.barHead}>
                  <span className={s.barLabel}>{part.label}</span>
                  <span className={s.barNote}>{part.note}</span>
                </div>
                <div className={s.track}>
                  {part.score != null && (
                    <div
                      key={`${v.id}-${part.key}`}
                      className={s.fill}
                      style={{ width: `${Math.max(part.score, 4)}%`, background: barColour(part.score), animationDelay: `${.1 + k * .08}s` }}
                    />
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className={s.specs}>
            <div className={s.spec}><div className={s.specV}>{v.cargo_capacity_tons != null ? `${v.cargo_capacity_tons} t` : "—"}</div><div className={s.specL}>Capacity</div></div>
            <div className={s.spec}><div className={s.specV}>{km != null ? `${Number(km).toLocaleString()} km` : "—"}</div><div className={s.specL}>Odometer</div></div>
            <div className={s.spec}><div className={s.specV}>{(v.type && TYPE_LABEL[v.type]) || "—"}</div><div className={s.specL}>Type</div></div>
            <div className={s.spec}><div className={s.specV}>{v.year ?? "—"}</div><div className={s.specL}>Year</div></div>
          </div>

          {onChoose && (
            <div className={s.actions}>
              <Button
                type="button"
                onClick={() => onChoose(v.id)}
                className="flex-1 bg-[hsl(var(--sidebar-primary))] text-white hover:bg-[hsl(var(--sidebar-primary))]/90"
              >
                {chooseLabel ?? (mode === "pick" ? `Assign ${v.plate_number}` : "View details")}
              </Button>
            </div>
          )}
          {mode === "pick" && r.verdict === "not_ready" && (
            <p className="text-[11px] text-[hsl(var(--warning))]">This truck isn't ready. You can still assign it, but check with the workshop first.</p>
          )}
        </div>
      </div>

      <div className={s.strip2} ref={stripRef} role="tablist" aria-label="Bays">
        {rated.map((x, k) => (
          <button
            key={x.v.id}
            type="button"
            role="tab"
            aria-selected={k === i}
            data-bay={k}
            className={cn(s.thumb, k === i && s.thumbOn)}
            onClick={() => go(k)}
          >
            <img src={x.p.src} alt="" loading="lazy" draggable={false} />
            <div className={s.thumbPlate}>{x.v.plate_number}</div>
            <div className={s.thumbMeta}>
              <span>Bay {String(k + 1).padStart(2, "0")}</span>
              <span className="flex items-center gap-1"><span className={cn(s.dot, s[`d_${x.r.bucket}`])} />{x.r.overall ?? "—"}</span>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
