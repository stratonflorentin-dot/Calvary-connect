"use client";

import { ReactNode, useEffect, useState } from "react";
import { useRole } from "@/hooks/use-role";
import { useSupabase } from "@/components/supabase-provider";
import { useLanguage } from "@/hooks/use-language";
import s from "./role-hero.module.css";

/**
 * Living header for every role dashboard. Each role gets its own palette and
 * an animated scene that says what that job is about at a glance: trucks on
 * the road for operations, a speedometer for drivers, gears for the workshop,
 * a ledger drawing itself for finance, and so on.
 *
 * Purely decorative motion: transform/opacity/dash-offset only, hidden from
 * screen readers, and off for visitors who prefer reduced motion.
 */

type Scene = "gauges" | "shield" | "road" | "pulse" | "gears" | "people" | "ledger" | "coins" | "funnel" | "shelves";

/** The system's own palette (globals.css): navy sidebar surfaces with Calvary
 *  Cyan, so heroes match the sidebar and the mobile app bars and follow dark
 *  mode. Every role shares it; what changes per role is the scene. Amber
 *  (--warning) appears only where something needs attention. */
const BRAND = { a: "hsl(var(--sidebar-background))", b: "hsl(var(--sidebar-accent))", glow: "hsl(var(--sidebar-primary))" };
const WARN = "hsl(var(--warning))";
const INK = "hsl(var(--sidebar-background))";
const GOLD = "hsl(var(--chart-8))";

interface Theme { label: string; sw: string; a: string; b: string; glow: string; scene: Scene }

export const ROLE_THEMES: Record<string, Theme> = {
  CEO:             { label: "Executive command", sw: "Uongozi mkuu",      a: BRAND.a, b: BRAND.b, glow: BRAND.glow, scene: "gauges" },
  ADMIN:           { label: "System control",    sw: "Udhibiti wa mfumo", a: BRAND.a, b: BRAND.b, glow: BRAND.glow, scene: "shield" },
  OPERATOR:        { label: "Operations console", sw: "Kituo cha operesheni", a: BRAND.a, b: BRAND.b, glow: BRAND.glow, scene: "road" },
  DRIVER:          { label: "Driver cockpit",    sw: "Dashibodi ya dereva", a: BRAND.a, b: BRAND.b, glow: BRAND.glow, scene: "pulse" },
  MECHANIC:        { label: "Workshop floor",    sw: "Karakana",          a: BRAND.a, b: BRAND.b, glow: BRAND.glow, scene: "gears" },
  HR:              { label: "People & culture",  sw: "Rasilimali watu",   a: BRAND.a, b: BRAND.b, glow: BRAND.glow, scene: "people" },
  ACCOUNTANT:      { label: "Finance desk",      sw: "Dawati la fedha",   a: BRAND.a, b: BRAND.b, glow: BRAND.glow, scene: "ledger" },
  CASHIER:         { label: "Cash desk",         sw: "Dirisha la malipo", a: BRAND.a, b: BRAND.b, glow: BRAND.glow, scene: "coins" },
  SALESMAN:        { label: "Sales pipeline",    sw: "Mauzo",             a: BRAND.a, b: BRAND.b, glow: BRAND.glow, scene: "funnel" },
  WAREHOUSE_STAFF: { label: "Warehouse floor",   sw: "Ghala",             a: BRAND.a, b: BRAND.b, glow: BRAND.glow, scene: "shelves" },
};

function greeting(sw: boolean) {
  const h = new Date().getHours();
  if (sw) return h < 12 ? "Habari za asubuhi" : h < 16 ? "Habari za mchana" : "Habari za jioni";
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

export interface HeroHighlight { label: string; value: ReactNode }

interface RoleHeroProps {
  /** Overrides the role's own label in the chip. */
  eyebrow?: string;
  /** Overrides the time-of-day greeting. */
  title?: string;
  subtitle?: ReactNode;
  highlights?: HeroHighlight[];
  /** Top-right slot, e.g. the refresh control. */
  actions?: ReactNode;
  /** Force a role theme (defaults to the signed-in user's role). */
  role?: string;
}

export function RoleHero({ eyebrow, title, subtitle, highlights, actions, role: forced }: RoleHeroProps) {
  const { role } = useRole();
  const { user } = useSupabase();
  const { lang } = useLanguage();
  const sw = lang === "sw";
  const theme = ROLE_THEMES[String(forced ?? role ?? "CEO").toUpperCase()] ?? ROLE_THEMES.CEO;
  const first = (user?.name ?? "").trim().split(/\s+/)[0];

  // Client-only clock/greeting so server and client never disagree on time.
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);

  const heading = title ?? `${now ? greeting(sw) : sw ? "Karibu" : "Welcome"}${first ? `, ${first}` : ""}`;
  const words = heading.split(" ");

  return (
    <section
      className={s.hero}
      style={{ ["--a" as any]: theme.a, ["--b" as any]: theme.b, ["--glow" as any]: theme.glow }}
    >
      <div className={`${s.aurora} ${s.aurora1}`} aria-hidden />
      <div className={`${s.aurora} ${s.aurora2}`} aria-hidden />
      {theme.scene === "pulse" && <div className={s.grid} aria-hidden />}
      <SceneArt scene={theme.scene} glow={theme.glow} />

      <div className={s.side}>
        {now && (
          <span className={s.clock}>
            {now.toLocaleDateString(sw ? "sw-TZ" : "en-GB", { weekday: "short", day: "numeric", month: "short" })} ·{" "}
            {now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}
          </span>
        )}
        {actions}
      </div>

      <div className={s.content}>
        <span className={s.chip}><span className={s.live} />{eyebrow ?? (sw ? theme.sw : theme.label)}</span>
        <div>
          <h1 className={s.title}>
            {words.map((w, i) => (
              <span key={i} className={s.titleWord} style={{ animationDelay: `${i * 70}ms` }}>{w}&nbsp;</span>
            ))}
          </h1>
          {subtitle && <p className={`${s.subtitle} mt-2`}>{subtitle}</p>}
        </div>
        {highlights && highlights.length > 0 && (
          <div className={s.highlights}>
            {highlights.map((h, i) => (
              <div key={h.label} className={s.highlight} style={{ animationDelay: `${200 + i * 90}ms` }}>
                <div className={s.highlightValue}>{h.value}</div>
                <div className={s.highlightLabel}>{h.label}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- scenes */

const W = "hsl(var(--sidebar-foreground) / .6)";
const W2 = "hsl(var(--sidebar-foreground) / .22)";

function gearPath(cx: number, cy: number, teeth: number, r: number, R: number) {
  const pts: string[] = [];
  const step = (Math.PI * 2) / (teeth * 2);
  for (let i = 0; i < teeth * 2; i++) {
    const rad = i % 2 === 0 ? R : r;
    const a1 = i * step - step / 2, a2 = i * step + step / 2;
    pts.push(`${cx + rad * Math.cos(a1)},${cy + rad * Math.sin(a1)}`, `${cx + rad * Math.cos(a2)},${cy + rad * Math.sin(a2)}`);
  }
  return `M${pts.join("L")}Z`;
}

function Truck({ y, scale = 1, glow }: { y: number; scale?: number; glow: string }) {
  return (
    <g transform={`translate(0 ${y}) scale(${scale})`}>
      <rect x="0" y="-14" width="46" height="16" rx="2" fill={W2} stroke={W} strokeWidth="1" />
      <path d="M48 -12h10l7 7v7H48z" fill={W} />
      <circle cx="10" cy="4" r="3.2" fill={INK} stroke={W} />
      <circle cx="36" cy="4" r="3.2" fill={INK} stroke={W} />
      <circle cx="58" cy="4" r="3.2" fill={INK} stroke={W} />
      <circle cx="66" cy="-3" r="1.6" fill={glow} className={s.blink} />
    </g>
  );
}

function SceneArt({ scene, glow }: { scene: Scene; glow: string }) {
  const common = { className: s.scene, viewBox: "0 0 320 180", fill: "none", "aria-hidden": true as const };

  switch (scene) {
    case "road":
      return (
        <svg {...common}>
          {[52, 100, 148].map((y) => <line key={y} x1="0" x2="320" y1={y} y2={y} stroke={W2} />)}
          {[76, 124].map((y) => <line key={y} x1="0" x2="320" y1={y} y2={y} stroke={W} strokeWidth="1.5" className={s.lane} />)}
          <g className={s.drive}><Truck y={70} glow={glow} /></g>
          <g className={s.drive2}><Truck y={118} scale={0.85} glow={glow} /></g>
          <g className={s.drive3}><g transform="scale(-1 1)"><Truck y={142} scale={0.7} glow={glow} /></g></g>
          {[40, 160, 280].map((x, i) => <circle key={x} cx={x} cy="30" r="3" fill={glow} className={s.pulse} style={{ animationDelay: `${i * .6}s` }} />)}
          <path d="M40 30 C100 10 120 40 160 30 S240 12 280 30" stroke={glow} strokeOpacity=".7" className={s.flowSlow} />
        </svg>
      );

    case "pulse": {
      // Grid pulse: light runs along the grid like trucks on a network, the
      // driver's own route glowing amber across it.
      const xs = [40, 80, 120, 160, 200, 240, 280], ys = [30, 60, 90, 120, 150];
      return (
        <svg {...common}>
          {xs.map((x) => <line key={`v${x}`} x1={x} y1="10" x2={x} y2="170" stroke={W2} />)}
          {ys.map((y) => <line key={`h${y}`} x1="20" y1={y} x2="300" y2={y} stroke={W2} />)}
          {xs.map((x, i) => (
            <line key={`pv${x}`} x1={x} y1="10" x2={x} y2="170" stroke={glow} strokeWidth="2" strokeLinecap="round"
              className={s.spark} style={{ animationDelay: `${i * .7}s`, animationDuration: `${3 + (i % 3)}s` }} />
          ))}
          {ys.map((y, i) => (
            <line key={`ph${y}`} x1="20" y1={y} x2="300" y2={y} stroke={glow} strokeWidth="2" strokeLinecap="round"
              className={s.spark} style={{ animationDelay: `${i * .9 + .4}s`, animationDuration: `${4 + (i % 2)}s` }} />
          ))}
          <path d="M40 150 H120 V90 H200 V60 H280 V30" stroke={glow} strokeWidth="3" strokeOpacity=".35" strokeLinejoin="round" />
          <path d="M40 150 H120 V90 H200 V60 H280 V30" stroke={glow} strokeWidth="3" strokeLinejoin="round" className={s.comet} />
          {[[40, 150], [120, 90], [200, 60], [280, 30]].map(([x, y], i) => (
            <g key={i}>
              <circle cx={x} cy={y} r="4" fill={glow} />
              <circle cx={x} cy={y} r="10" stroke={glow} className={s.ripple} style={{ animationDelay: `${i * .6}s` }} />
            </g>
          ))}
        </svg>
      );
    }

    case "gauges": {
      // CEO: the executive read-out. Utilization, collections, on-time.
      const rings = [{ r: 62, v: .78 }, { r: 46, v: .64 }, { r: 30, v: .9 }];
      return (
        <svg {...common}>
          {rings.map(({ r, v }, i) => {
            const c = 2 * Math.PI * r;
            return (
              <g key={r} transform="rotate(-90 230 90)">
                <circle cx="230" cy="90" r={r} stroke={W2} strokeWidth="9" />
                <circle cx="230" cy="90" r={r} stroke={i === 0 ? glow : i === 1 ? W : "hsl(var(--sidebar-foreground))"} strokeWidth="9" strokeLinecap="round"
                  strokeDasharray={`${c * v} ${c}`} className={s.gauge} style={{ ["--c" as any]: c, animationDelay: `${i * .25}s` }} />
              </g>
            );
          })}
          <circle cx="230" cy="90" r="6" fill={glow} className={s.pulse} />
          <polyline points="20,150 52,138 84,142 116,118 148,122 170,98" stroke={glow} strokeWidth="2.5" strokeLinejoin="round" className={s.draw} />
          {[[52, 138], [116, 118], [170, 98]].map(([x, y], i) => <circle key={i} cx={x} cy={y} r="3" fill="hsl(var(--sidebar-foreground))" className={s.blink} style={{ animationDelay: `${i * .5}s` }} />)}
        </svg>
      );
    }

    case "shield": {
      // Admin: users, access and the audit trail.
      const lines = [0, 1, 2, 3, 4, 5, 6, 7];
      return (
        <svg {...common}>
          <clipPath id="rh-log"><rect x="20" y="22" width="150" height="136" rx="10" /></clipPath>
          <rect x="20" y="22" width="150" height="136" rx="10" fill={W2} fillOpacity=".35" stroke={W2} />
          <g clipPath="url(#rh-log)">
            <g className={s.scrollLog}>
              {[...lines, ...lines].map((i, k) => (
                <g key={k} transform={`translate(0 ${34 + k * 17})`}>
                  <circle cx="34" cy="0" r="3" fill={i % 3 === 0 ? glow : W} />
                  <rect x="44" y="-3" width={60 + ((i * 23) % 50)} height="5" rx="2.5" fill={W2} />
                  <rect x="140" y="-3" width="18" height="5" rx="2.5" fill={W} fillOpacity=".5" />
                </g>
              ))}
            </g>
          </g>
          <path d="M250 28 l46 16v32c0 32-20 50-46 60-26-10-46-28-46-60V44z" fill={glow} fillOpacity=".14" stroke={glow} strokeWidth="2" />
          <path d="M232 84 l13 13 25-28" stroke="hsl(var(--sidebar-foreground))" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" className={s.draw} />
          <circle cx="250" cy="84" r="58" stroke={glow} className={s.ripple} />
        </svg>
      );
    }

    case "gears":
      return (
        <svg {...common}>
          <path d={gearPath(200, 88, 12, 40, 50)} fill={W2} stroke={W} className={s.spin} />
          <circle cx="200" cy="88" r="14" fill={INK} stroke={W} />
          <path d={gearPath(271, 52, 8, 22, 30)} fill={glow} fillOpacity=".35" stroke={glow} className={s.spinRev} />
          <circle cx="271" cy="52" r="8" fill={INK} stroke={glow} />
          <path d={gearPath(268, 140, 9, 22, 30)} fill={W2} stroke={W} className={s.spinRev} />
          <circle cx="268" cy="140" r="8" fill={INK} stroke={W} />
          <path d="M70 150 l40 -40 m-6 -10 a14 14 0 1 0 16 16" stroke={W} strokeWidth="5" strokeLinecap="round" />
        </svg>
      );

    case "people":
      return (
        <svg {...common}>
          <circle cx="200" cy="90" r="40" stroke={W2} /><circle cx="200" cy="90" r="72" stroke={W2} strokeDasharray="3 6" />
          <circle cx="200" cy="90" r="16" fill={glow} fillOpacity=".35" stroke={glow} />
          <circle cx="200" cy="85" r="5" fill="hsl(var(--sidebar-foreground))" /><path d="M191 99 a9 7 0 0 1 18 0" fill="hsl(var(--sidebar-foreground))" />
          <g className={s.orbit1}>
            {[0, 120, 240].map((d) => { const a = (d * Math.PI) / 180; return <circle key={d} cx={200 + 40 * Math.cos(a)} cy={90 + 40 * Math.sin(a)} r="7" fill="hsl(var(--sidebar-foreground))" fillOpacity=".85" />; })}
          </g>
          <g className={s.orbit2}>
            {[30, 95, 160, 230, 300].map((d) => { const a = (d * Math.PI) / 180; return <circle key={d} cx={200 + 72 * Math.cos(a)} cy={90 + 72 * Math.sin(a)} r="5.5" fill={glow} fillOpacity=".8" />; })}
          </g>
        </svg>
      );

    case "ledger":
      return (
        <svg {...common}>
          {[40, 80, 120, 160].map((y) => <line key={y} x1="40" x2="300" y1={y} y2={y} stroke={W2} />)}
          {[60, 95, 70, 120, 105, 140, 125].map((h, i) => (
            <rect key={i} x={52 + i * 36} y={160 - h} width="18" height={h} rx="3" fill={i === 6 ? glow : W2} className={s.grow} style={{ animationDelay: `${i * .12}s` }} />
          ))}
          <polyline points="61,104 97,70 133,96 169,46 205,60 241,28 277,40" stroke={glow} strokeWidth="2.5" strokeLinejoin="round" className={s.draw} />
        </svg>
      );

    case "coins":
      return (
        <svg {...common}>
          {[[150, 5], [205, 8], [260, 3]].map(([x, n]) => (
            <g key={x}>{Array.from({ length: n }).map((_, i) => (
              <ellipse key={i} cx={x} cy={160 - i * 9} rx="22" ry="7" fill={i === n - 1 ? GOLD : W2} stroke={W} />
            ))}</g>
          ))}
          <g className={s.fall}><ellipse cx="205" cy="80" rx="22" ry="7" fill={GOLD} stroke="hsl(var(--sidebar-foreground))" /></g>
          <text x="60" y="70" fill={W} fontSize="34" fontWeight="900" className={s.blink}>TSh</text>
        </svg>
      );

    case "funnel": {
      // Sales: leads → quotes → bookings, deals dropping through the pipeline.
      return (
        <svg {...common}>
          {[[150, 30, 170, 26], [168, 64, 134, 26], [186, 98, 98, 26], [204, 132, 62, 26]].map(([x, y, w, h], i) => (
            <rect key={i} x={x - w / 2 + 40} y={y} width={w} height={h - 4} rx="6" fill={i === 3 ? glow : W2} fillOpacity={i === 3 ? .8 : 1} stroke={W} strokeOpacity=".5" />
          ))}
          {[0, 1, 2, 3, 4].map((i) => (
            <circle key={i} cx={210 + ((i * 17) % 40) - 20} cy="20" r="4" fill={i % 2 ? W : "hsl(var(--sidebar-foreground))"} className={s.drop} style={{ animationDelay: `${i * .55}s` }} />
          ))}
          <text x="276" y="150" fill={glow} fontSize="22" fontWeight="900" className={s.blink}>✓</text>
          <polyline points="20,150 50,140 80,144 110,120" stroke={glow} strokeWidth="2.5" className={s.draw} />
        </svg>
      );
    }

    case "shelves": {
      // Warehouse: stock on the racks; the low ones blink for reorder.
      const levels = [[.9, .7, .25, .8], [.5, .15, .95, .6], [.75, .85, .4, .2]];
      return (
        <svg {...common}>
          {[0, 1, 2].map((r) => (
            <g key={r}>
              <line x1="130" x2="310" y1={58 + r * 46} y2={58 + r * 46} stroke={W} strokeWidth="3" strokeLinecap="round" />
              {levels[r].map((lv, c) => {
                const low = lv < .3, h = 34 * lv;
                return (
                  <rect key={c} x={140 + c * 42} y={56 + r * 46 - h} width="32" height={h} rx="3"
                    fill={low ? WARN : W2} stroke={low ? WARN : W} strokeOpacity=".6"
                    className={low ? s.blink : s.grow} style={{ animationDelay: `${(r * 4 + c) * .15}s` }} />
                );
              })}
            </g>
          ))}
          <line x1="130" y1="20" x2="130" y2="160" stroke={W} strokeWidth="3" /><line x1="310" y1="20" x2="310" y2="160" stroke={W} strokeWidth="3" />
          <g className={s.drive2}><rect x="0" y="146" width="26" height="14" rx="2" fill={W} /><rect x="26" y="136" width="4" height="24" fill={W} /><line x1="30" y1="158" x2="44" y2="158" stroke={W} strokeWidth="3" /></g>
        </svg>
      );
    }


  }
}
