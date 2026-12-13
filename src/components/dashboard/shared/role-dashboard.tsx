"use client";

import { ReactNode } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { LucideIcon } from "lucide-react";
import { StatCard, SectionCard, RefreshControl } from "@/components/shell";
import { cn } from "@/lib/utils";
import { RoleHero, type HeroHighlight } from "./role-hero";

/**
 * Reusable role-dashboard skeleton.
 *
 * Every non-executive role dashboard shares the same rhythm: an animated
 * role hero (its own palette and scene per role), KPI strip, and a set of
 * section cards that rise in one after another. Each role passes its data in;
 * layout stays consistent.
 */

export interface RoleKpi {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  icon?: LucideIcon;
  accent?: string;
  href?: string;
  delta?: number;
}

export interface RoleSection {
  title: string;
  subtitle?: ReactNode;
  href?: string;
  padded?: boolean;
  colSpan?: number;
  content: ReactNode;
}

interface RoleDashboardProps {
  eyebrow?: string;
  /** Leave out for the time-of-day greeting with the user's first name. */
  title?: string;
  subtitle?: ReactNode;
  /** Two or three headline numbers shown inside the hero. */
  highlights?: HeroHighlight[];
  onRefresh: () => Promise<unknown> | unknown;
  storageKey: string;
  kpis: RoleKpi[];
  sections: RoleSection[];
  quickActions?: { href: string; label: string; icon: LucideIcon; tone?: string }[];
}

const rise = {
  hidden: { opacity: 0, y: 14 },
  show: { opacity: 1, y: 0, transition: { type: "spring" as const, stiffness: 260, damping: 26 } },
};
const stagger = (gap: number, delay = 0) => ({ hidden: {}, show: { transition: { staggerChildren: gap, delayChildren: delay } } });

export function RoleDashboard({
  eyebrow,
  title,
  subtitle,
  highlights,
  onRefresh,
  storageKey,
  kpis,
  sections,
  quickActions,
}: RoleDashboardProps) {
  return (
    <div className="space-y-6">
      <RoleHero
        eyebrow={eyebrow}
        title={title}
        subtitle={subtitle}
        highlights={highlights}
        actions={<RefreshControl onRefresh={onRefresh} storageKey={storageKey} compact />}
      />

      {kpis.length > 0 && (
        <motion.div variants={stagger(0.06, 0.15)} initial="hidden" animate="show" className={cn("grid gap-4",
          kpis.length <= 2 ? "grid-cols-2" :
          kpis.length <= 4 ? "grid-cols-2 md:grid-cols-4" :
          "grid-cols-2 md:grid-cols-3 lg:grid-cols-6",
        )}>
          {kpis.map((k, i) => (
            <motion.div key={i} variants={rise}>
            <StatCard
              key={i}
              label={k.label}
              value={k.value}
              sub={k.sub}
              icon={k.icon}
              accent={k.accent}
              href={k.href}
              delta={k.delta}
            />
            </motion.div>
          ))}
        </motion.div>
      )}

      {sections.length > 0 && (
        <motion.div variants={stagger(0.09, 0.35)} initial="hidden" animate="show" className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {sections.map((s, i) => (
            <motion.div key={i} variants={rise} className={SPAN[s.colSpan ?? 1] ?? SPAN[1]}>
              <SectionCard title={s.title} subtitle={s.subtitle} href={s.href} padded={s.padded ?? true}>
                {s.content}
              </SectionCard>
            </motion.div>
          ))}
        </motion.div>
      )}

      {quickActions && quickActions.length > 0 && (
        <SectionCard title="Quick actions" subtitle="Jump to what you need">
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2">
            {quickActions.map((a) => {
              const Icon = a.icon;
              return (
                <Link key={a.href} href={a.href} className="group flex flex-col items-center gap-2 p-3 rounded-xl border border-border hover:border-primary/30 hover:bg-muted/30 hover:-translate-y-0.5 transition-all">
                  <div className={cn("p-2 rounded-lg transition-transform duration-300 group-hover:scale-110 group-hover:-rotate-6", a.tone ?? "bg-primary/10 text-primary")}>
                    <Icon className="w-4 h-4" />
                  </div>
                  <span className="text-xs font-bold text-foreground text-center">{a.label}</span>
                </Link>
              );
            })}
          </div>
        </SectionCard>
      )}
    </div>
  );
}

// Literal class names so Tailwind keeps them ("lg:col-span-" + n is purged).
const SPAN: Record<number, string> = { 1: "lg:col-span-1", 2: "lg:col-span-2", 3: "lg:col-span-3" };
