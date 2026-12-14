"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import styles from "./ai-core.module.css";

export type AiCoreState = "idle" | "thinking" | "speaking" | "listening";

/** The company AI's animated core (see ai-core.module.css). */
export function AiCore({ state = "idle", size = 44, className }: { state?: AiCoreState; size?: number; className?: string }) {
  return (
    <div
      aria-hidden
      className={cn(styles.core, state !== "idle" && styles[state], className)}
      style={{ ["--size" as any]: `${size}px` }}
    >
      <span className={styles.scan} />
      <span className={styles.ring} />
      <span className={styles.ring2} />
      <span className={styles.ripple} />
      <span className={styles.ripple} />
      <span className={styles.heart} />
    </div>
  );
}

const STEPS = [
  "Reading your question",
  "Checking live trips and fleet",
  "Looking through finance records",
  "Cross-checking the workflows",
  "Writing the answer",
];

/** Thinking line: cycles through what the AI is doing, with a moving sheen. */
export function AiThinking() {
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setI((n) => Math.min(n + 1, STEPS.length - 1)), 1600);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="mr-auto flex items-center gap-3 rounded-2xl border border-border bg-muted/50 px-4 py-3" role="status" aria-live="polite">
      <AiCore state="thinking" size={30} />
      <div className="min-w-0">
        <p key={i} className={cn("text-xs font-semibold animate-in fade-in slide-in-from-bottom-1 duration-300", styles.shimmer)}>
          {STEPS[i]}…
        </p>
        <div className="mt-1.5 flex gap-1">
          {STEPS.map((_, n) => (
            <span
              key={n}
              className={cn("h-1 w-5 rounded-full transition-colors duration-500", n <= i ? "bg-[hsl(var(--sidebar-primary))]" : "bg-border")}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

export const aiCoreStyles = styles;
