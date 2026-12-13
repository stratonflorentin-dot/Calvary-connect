"use client";

import { useMemo } from "react";
import { africanCities } from "@/lib/african-cities";
import { calculateGeodesicDistance } from "@/lib/geo-utils";
import s from "./driver-route-grid.module.css";

/**
 * "My routes": the driver's own trip history drawn on a futuristic grid.
 * Light pulses race along the grid; each route the driver has completed
 * glows amber with a pulse travelling it, the current trip runs bright blue.
 * Cities come from the trip origin/destination names (african-cities);
 * trips whose cities aren't in that list are counted but not drawn.
 */

const VW = 640, VH = 320, PAD = 46, CELL = 32;

interface TripLike { id: string; origin?: string | null; destination?: string | null; status?: string | null }

function city(name?: string | null) {
  if (!name) return null;
  const n = name.split(",")[0].trim().toLowerCase();
  return africanCities.find((c) => c.name.toLowerCase() === n) ?? null;
}

export function DriverRouteGrid({ trips }: { trips: TripLike[] }) {
  const data = useMemo(() => {
    const done = new Set(["delivered", "completed"]);
    const live = new Set(["pending", "loading", "in_transit"]);
    const legs = trips
      .map((t) => ({ t, a: city(t.origin), b: city(t.destination), st: String(t.status ?? "").toLowerCase() }))
      .filter((l) => l.a && l.b && l.a !== l.b && (done.has(l.st) || live.has(l.st))) as
      { t: TripLike; a: NonNullable<ReturnType<typeof city>>; b: NonNullable<ReturnType<typeof city>>; st: string }[];

    const completed = trips.filter((t) => done.has(String(t.status ?? "").toLowerCase()));
    let km = 0;
    const cities = new Map<string, { lat: number; lng: number; visits: number; country: string }>();
    for (const l of legs) {
      if (done.has(l.st)) km += calculateGeodesicDistance(l.a.lat, l.a.lng, l.b.lat, l.b.lng) / 1000 * 1.25; // road ≈ 1.25 × straight line
      for (const c of [l.a, l.b]) {
        const e = cities.get(c.name) ?? { lat: c.lat, lng: c.lng, visits: 0, country: c.country };
        e.visits++;
        cities.set(c.name, e);
      }
    }

    // Fit every city into the frame (equirectangular, fine at this scale).
    const pts = [...cities.values()];
    const minLng = Math.min(...pts.map((p) => p.lng)), maxLng = Math.max(...pts.map((p) => p.lng));
    const minLat = Math.min(...pts.map((p) => p.lat)), maxLat = Math.max(...pts.map((p) => p.lat));
    const spanX = Math.max(maxLng - minLng, 2), spanY = Math.max(maxLat - minLat, 2);
    const k = Math.min((VW - PAD * 2) / spanX, (VH - PAD * 2) / spanY);
    const cLng = (minLng + maxLng) / 2, cLat = (minLat + maxLat) / 2;
    const proj = (lat: number, lng: number) => [VW / 2 + (lng - cLng) * k, VH / 2 - (lat - cLat) * k] as const;

    const curve = (a: { lat: number; lng: number }, b: { lat: number; lng: number }, bend: number) => {
      const [x1, y1] = proj(a.lat, a.lng), [x2, y2] = proj(b.lat, b.lng);
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2, dx = x2 - x1, dy = y2 - y1;
      const len = Math.hypot(dx, dy) || 1;
      return `M${x1.toFixed(1)} ${y1.toFixed(1)} Q${(mx - (dy / len) * bend).toFixed(1)} ${(my + (dx / len) * bend).toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
    };

    // Several trips on the same corridor fan out instead of overlapping.
    const seen = new Map<string, number>();
    const paths = legs.map((l) => {
      const key = [l.a.name, l.b.name].sort().join("|");
      const n = seen.get(key) ?? 0; seen.set(key, n + 1);
      return { id: l.t.id, d: curve(l.a, l.b, 18 + n * 10), live: live.has(l.st) };
    });

    return {
      paths,
      nodes: [...cities.entries()].map(([name, c]) => ({ name, visits: c.visits, xy: proj(c.lat, c.lng) })),
      stats: {
        routes: completed.length,
        km: Math.round(km / 10) * 10,
        cities: cities.size,
        countries: new Set(pts.map((p) => p.country)).size,
      },
    };
  }, [trips]);

  const cols = Math.ceil(VW / CELL), rows = Math.ceil(VH / CELL);

  return (
    <section className={s.wrap}>
      <div className={s.head}>
        <div>
          <p className={s.kicker}>My routes</p>
          <h2 className={s.title}>Where you've driven</h2>
        </div>
        <div className={s.stats}>
          {[
            [data.stats.routes, "Trips delivered"],
            [data.stats.km.toLocaleString(), "Km driven (est.)"],
            [data.stats.cities, "Cities"],
            [data.stats.countries, "Countries"],
          ].map(([v, l]) => (
            <div key={l as string} className={s.stat}><div className={s.statV}>{v}</div><div className={s.statL}>{l}</div></div>
          ))}
        </div>
      </div>

      <svg className={s.svg} viewBox={`0 0 ${VW} ${VH}`} aria-label={`Map of ${data.paths.length} routes across ${data.stats.cities} cities`} role="img">
        {Array.from({ length: cols + 1 }).map((_, i) => <line key={`v${i}`} className={s.cell} x1={i * CELL} y1="0" x2={i * CELL} y2={VH} />)}
        {Array.from({ length: rows + 1 }).map((_, i) => <line key={`h${i}`} className={s.cell} x1="0" y1={i * CELL} x2={VW} y2={i * CELL} />)}
        {Array.from({ length: cols + 1 }).filter((_, i) => i % 3 === 1).map((_, j) => {
          const x = (j * 3 + 1) * CELL;
          return <line key={`sv${x}`} className={s.spark} x1={x} y1="0" x2={x} y2={VH} style={{ animationDelay: `${(j * 0.83) % 4}s` }} />;
        })}
        {Array.from({ length: rows + 1 }).filter((_, i) => i % 2 === 1).map((_, j) => {
          const y = (j * 2 + 1) * CELL;
          return <line key={`sh${y}`} className={s.spark} x1="0" y1={y} x2={VW} y2={y} style={{ animationDelay: `${(j * 1.27 + 0.5) % 4}s`, animationDuration: "5s" }} />;
        })}
        {Array.from({ length: 18 }).map((_, i) => (
          <circle key={`d${i}`} className={s.dot} cx={((i * 7) % cols) * CELL} cy={((i * 5) % rows) * CELL} r="1.8" style={{ animationDelay: `${(i * 0.37) % 3}s` }} />
        ))}

        {data.paths.filter((p) => !p.live).map((p, i) => (
          <g key={p.id}>
            <path className={s.route} d={p.d} />
            <path className={s.routePulse} d={p.d} style={{ animationDelay: `${(i * 0.45) % 3.4}s` }} />
          </g>
        ))}
        {data.paths.filter((p) => p.live).map((p) => (
          <g key={p.id}>
            <path className={s.active} d={p.d} />
            <path className={s.activePulse} d={p.d} />
          </g>
        ))}

        {data.nodes.map((n, i) => (
          <g key={n.name}>
            <circle className={s.nodeRing} cx={n.xy[0]} cy={n.xy[1]} r={4 + Math.min(n.visits, 6)} style={{ animationDelay: `${i * 0.4}s` }} />
            <circle className={s.node} cx={n.xy[0]} cy={n.xy[1]} r={3 + Math.min(n.visits, 6) * 0.6} />
            <text className={s.label} x={n.xy[0] + 9} y={n.xy[1] - 7}>{n.name}</text>
          </g>
        ))}
      </svg>

      {data.paths.length === 0 && (
        <div className={s.empty}>Your routes will light up here as you complete trips.</div>
      )}

      <div className={s.legend}>
        <span><i style={{ background: "hsl(var(--sidebar-primary))" }} />Delivered</span>
        <span><i style={{ background: "hsl(var(--warning))" }} />Current trip</span>
      </div>
    </section>
  );
}
