"use client";

import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { MessageSquare, Play, Maximize2, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useRole } from "@/hooks/use-role";
import { useSupabase } from "@/components/supabase-provider";
import type { AgentMetadata } from "@/lib/ai-agents/metadata";
import { AiCore, AiThinking, aiCoreStyles } from "@/components/dashboard/ai-core";
import { AiActionButtons, type SuggestedAction } from "@/components/dashboard/ai-action-buttons";
import { FormattedAiReport, LOOKUP_META } from "@/components/dashboard/ai-report-text";
import { AgentChatDrawer } from "./AgentChatDrawer";
import { AGENT_ICONS, CATEGORY_ACCENT, agentFetch, useAgentPages } from "./agent-ui";

export interface AgentRun {
  status: "ok" | "error";
  summary: string;
  actions?: SuggestedAction[];
  lookedUp?: string[];
  provider?: string;
  ranAt?: string;
}

export function AgentCard({ agent, index = 0, onRan }: { agent: AgentMetadata; index?: number; onRan?: () => void }) {
  const [running, setRunning] = useState(false);
  const [run, setRun] = useState<AgentRun | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const pages = useAgentPages();
  const { role } = useRole();
  const { user } = useSupabase();
  const Icon = AGENT_ICONS[agent.icon];
  const accent = CATEGORY_ACCENT[agent.category];

  const handleRun = async () => {
    setRunning(true);
    try {
      const json = await agentFetch(`/api/ai-agents/${agent.id}/run`, { method: "POST", body: JSON.stringify({ pages }) });
      setRun(json);
      onRan?.();
    } catch (err: any) {
      setRun({ status: "error", summary: err.message || "The agent could not run." });
    } finally {
      setRunning(false);
    }
  };

  return (
    <motion.article
      layout
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: "spring", stiffness: 260, damping: 26, delay: index * 0.05 }}
      className={cn(
        "group relative flex flex-col rounded-2xl border border-border bg-card p-5 transition-shadow",
        "hover:shadow-[0_0_0_1px_var(--accent),0_12px_40px_-16px_var(--accent)]",
        running && aiCoreStyles.actionGlow,
      )}
      style={{ ["--accent" as any]: accent.color }}
    >
      <div className="flex items-start gap-3">
        <div className="relative grid size-11 shrink-0 place-items-center rounded-xl"
          style={{ background: `color-mix(in srgb, ${accent.color} 14%, transparent)`, color: accent.color }}>
          {running ? <AiCore state="thinking" size={30} /> : <Icon className="size-5" />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-[15px] font-semibold text-foreground">{agent.name}</h3>
            <span className="ml-auto shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider"
              style={{ background: `color-mix(in srgb, ${accent.color} 12%, transparent)`, color: accent.color }}>
              {accent.label}
            </span>
          </div>
          <p className="mt-1 text-[13px] leading-snug text-muted-foreground">{agent.description}</p>
        </div>
      </div>

      <AnimatePresence mode="wait" initial={false}>
        {running && (
          <motion.div key="busy" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}
            className="mt-4 overflow-hidden rounded-xl border border-border bg-muted/30 px-3 py-2.5">
            <AiThinking />
          </motion.div>
        )}
        {!running && run && (
          <motion.div key={run.ranAt || run.summary.slice(0, 20)}
            initial={{ opacity: 0, y: 8, filter: "blur(4px)" }} animate={{ opacity: 1, y: 0, filter: "blur(0px)" }} exit={{ opacity: 0 }}
            transition={{ type: "spring", stiffness: 240, damping: 26 }}
            className={cn("mt-4 rounded-xl border p-3",
              run.status === "ok" ? "border-border bg-muted/30" : "border-destructive/30 bg-destructive/10 text-destructive")}>
            {run.status === "error" ? (
              <p className="flex items-start gap-2 text-[13px]"><AlertTriangle className="mt-0.5 size-4 shrink-0" />{run.summary}</p>
            ) : (
              <>
                <div className="relative max-h-52 overflow-hidden">
                  <FormattedAiReport text={run.summary} />
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-card to-transparent" />
                </div>
                {!!run.lookedUp?.length && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {[...new Set(run.lookedUp)].map((t, i) => {
                      const meta = LOOKUP_META[t];
                      if (!meta) return null;
                      const ChipIcon = meta.icon;
                      return (
                        <motion.span key={t} initial={{ opacity: 0, scale: 0.85 }} animate={{ opacity: 1, scale: 1 }} transition={{ delay: 0.1 + i * 0.05 }}
                          className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 text-[10px] text-muted-foreground">
                          <ChipIcon className="size-3" /> {meta.label}
                        </motion.span>
                      );
                    })}
                  </div>
                )}
                {!!run.actions?.length && (
                  <div className="mt-2">
                    <AiActionButtons actions={run.actions} actorId={user?.id ?? ""} actorRole={role} />
                  </div>
                )}
                <button type="button" onClick={() => setChatOpen(true)}
                  className="mt-2 inline-flex items-center gap-1 text-[12px] font-medium text-primary hover:underline">
                  <Maximize2 className="size-3.5" /> Read the full report and ask follow-ups
                </button>
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <div className="mt-auto flex gap-2 pt-4">
        <Button size="sm" onClick={handleRun} disabled={running} className="flex-1 gap-2">
          <Play className="size-4" />
          {running ? "Working…" : run ? "Run again" : "Run now"}
        </Button>
        <Button size="sm" variant="outline" onClick={() => setChatOpen(true)} className="gap-2">
          <MessageSquare className="size-4" /> Chat
        </Button>
      </div>

      <AgentChatDrawer agent={agent} open={chatOpen} onOpenChange={setChatOpen} report={run?.status === "ok" ? run : null} />
    </motion.article>
  );
}
