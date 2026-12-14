"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowUpRight, Check, Loader2, ShieldCheck, X } from "lucide-react";
import { motion } from "framer-motion";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { aiCoreStyles } from "@/components/dashboard/ai-core";
import { applyTransition } from "@/lib/workflow/engine";
import type { EntityKind } from "@/lib/workflow/state-machines";

/** An action the company AI suggested. Shape matches AiAction in lib/ai-tools. */
export interface SuggestedAction {
  type: "workflow" | "open_page";
  label: string;
  why?: string;
  path?: string;
  kind?: EntityKind;
  id?: string;
  toState?: string;
  reason?: string;
  current?: string;
}

type Status = { state: "idle" | "asking" | "running" | "done" | "error"; message?: string };

/**
 * Buttons under an AI answer. Page links open straight away. Status changes
 * ask "Confirm?" first, then run through the same workflow engine as the
 * normal action buttons, so roles, approval limits and database rules all
 * apply. The AI itself never changes anything.
 */
export function AiActionButtons({
  actions,
  actorId,
  actorRole,
}: {
  actions: SuggestedAction[];
  actorId: string;
  actorRole?: string | null;
}) {
  const [status, setStatus] = useState<Record<number, Status>>({});
  const set = (i: number, s: Status) => setStatus((prev) => ({ ...prev, [i]: s }));

  const run = async (i: number, a: SuggestedAction) => {
    if (!a.kind || !a.id || !a.toState) return;
    set(i, { state: "running" });
    const result = await applyTransition({
      kind: a.kind,
      entityId: a.id,
      toState: a.toState,
      actorId,
      actorRole: (actorRole as any) ?? undefined,
      payload: a.reason ? { reason: a.reason } : undefined,
    });
    set(i, result.ok ? { state: "done", message: "Done" } : { state: "error", message: result.message });
  };

  if (!actions?.length) return null;

  return (
    <div className="mt-3 space-y-2 border-t border-border/70 pt-3">
      {actions.map((a, i) => {
        const s = status[i] ?? { state: "idle" };
        if (a.type === "open_page" && a.path) {
          return (
            <div key={i} className="space-y-0.5">
              <Button asChild size="sm" variant="outline" className="h-8 gap-1.5 text-xs">
                <Link href={a.path}>
                  {a.label}
                  <ArrowUpRight className="size-3.5" />
                </Link>
              </Button>
              {a.why && <p className="text-[11px] text-muted-foreground">{a.why}</p>}
            </div>
          );
        }
        return (
          <motion.div
            key={i}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.25 + i * 0.1, type: "spring", stiffness: 300, damping: 26 }}
            className={cn("rounded-lg bg-background/80 p-2.5 space-y-1.5", aiCoreStyles.actionGlow)}
          >
            <div className="flex items-start gap-2">
              <ShieldCheck className="size-4 text-primary shrink-0 mt-0.5" />
              <div className="min-w-0 text-xs">
                <p className="font-semibold">{a.label}</p>
                {a.why && <p className="text-muted-foreground">{a.why}</p>}
                {a.current && a.toState && (
                  <p className="text-muted-foreground">
                    Status: {a.current.replace(/_/g, " ")} → <span className="font-medium text-foreground">{a.toState.replace(/_/g, " ")}</span>
                    {a.reason ? ` · Reason: ${a.reason}` : ""}
                  </p>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 pl-6">
              {s.state === "idle" && (
                <Button size="sm" className="h-7 text-xs" onClick={() => set(i, { state: "asking" })}>
                  Review
                </Button>
              )}
              {s.state === "asking" && (
                <>
                  <span className="text-xs font-medium">Make this change?</span>
                  <Button size="sm" className="h-7 gap-1 text-xs" onClick={() => run(i, a)}>
                    <Check className="size-3.5" /> Confirm
                  </Button>
                  <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs" onClick={() => set(i, { state: "idle" })}>
                    <X className="size-3.5" /> Cancel
                  </Button>
                </>
              )}
              {s.state === "running" && (
                <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" /> Saving…
                </span>
              )}
              {s.state === "done" && (
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[hsl(var(--success))]">
                  <Check className="size-3.5" /> Done
                </span>
              )}
              {s.state === "error" && (
                <span className="text-xs font-medium text-destructive">{s.message || "That change wasn't allowed."}</span>
              )}
            </div>
          </motion.div>
        );
      })}
    </div>
  );
}
