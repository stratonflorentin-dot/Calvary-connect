"use client";

import { motion } from "framer-motion";
import { Activity, RefreshCw, Loader2, MessageSquare, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { AGENT_METADATA } from "@/lib/ai-agents/metadata";
import type { AgentActivityItem } from "@/hooks/data/use-ai-agent-activity";
import { AGENT_ICONS, CATEGORY_ACCENT } from "./agent-ui";

const agentById = new Map(AGENT_METADATA.map((a) => [a.id, a]));

function plain(text: string) {
  return text.replace(/\|/g, " ").replace(/[#*_`>]/g, "").replace(/-{3,}/g, " ").replace(/\s+/g, " ").trim();
}

function ago(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

export function ActivityFeed({ items, loading, error, onRefresh }: {
  items: AgentActivityItem[];
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
}) {
  return (
    <section className="rounded-2xl border border-border bg-card">
      <header className="flex items-center justify-between border-b border-border px-4 py-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><Activity className="size-4 text-primary" /> Agent activity</h2>
        <Button size="sm" variant="ghost" onClick={onRefresh} disabled={loading} aria-label="Refresh activity">
          {loading ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
        </Button>
      </header>
      <div className="max-h-[640px] overflow-y-auto p-4">
        {error && <p className="mb-2 text-xs text-destructive">{error}</p>}
        {!loading && items.length === 0 && !error && (
          <p className="text-xs text-muted-foreground">Nothing yet. Run an agent or start a chat, and its findings will appear here.</p>
        )}
        <ol className="relative space-y-4 border-l border-border pl-5">
          {items.map((item, i) => {
            const agent = agentById.get(item.agentId);
            const Icon = agent ? AGENT_ICONS[agent.icon] : Activity;
            const color = agent ? CATEGORY_ACCENT[agent.category].color : "hsl(var(--muted-foreground))";
            return (
              <motion.li key={`${item.kind}-${item.id}`} initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: Math.min(i, 10) * 0.03 }} className="relative">
                <span className="absolute -left-[30px] top-0.5 grid size-5 place-items-center rounded-full ring-4 ring-card"
                  style={{ background: `color-mix(in srgb, ${color} 18%, hsl(var(--card)))`, color }}>
                  <Icon className="size-3" />
                </span>
                <div className="flex items-center gap-1.5 text-[12px]">
                  <span className="font-semibold text-foreground">{agent?.name || item.agentId}</span>
                  <span className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground">
                    {item.kind === "run" ? <Play className="size-2.5" /> : <MessageSquare className="size-2.5" />}
                    {item.kind === "run" ? "ran" : "replied"} · {ago(item.createdAt)}
                  </span>
                </div>
                <p className={cn("mt-0.5 line-clamp-3 text-[12px] leading-snug", item.status === "error" ? "text-destructive" : "text-muted-foreground")}>
                  {plain(item.text)}
                </p>
              </motion.li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}
