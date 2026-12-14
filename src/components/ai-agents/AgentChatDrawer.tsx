"use client";

import { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Loader2, Send, Trash2, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { useRole } from "@/hooks/use-role";
import { useSupabase } from "@/components/supabase-provider";
import type { AgentMetadata } from "@/lib/ai-agents/metadata";
import { AiCore, AiThinking, aiCoreStyles } from "@/components/dashboard/ai-core";
import { AiActionButtons, type SuggestedAction } from "@/components/dashboard/ai-action-buttons";
import { FormattedAiReport, LOOKUP_META } from "@/components/dashboard/ai-report-text";
import { agentFetch, useAgentPages, CATEGORY_ACCENT } from "./agent-ui";
import type { AgentRun } from "./AgentCard";

interface ChatMessage {
  id?: string;
  role: "user" | "assistant";
  content: string;
  actions?: SuggestedAction[];
  lookedUp?: string[];
}

function LookedUp({ tools }: { tools?: string[] }) {
  if (!tools?.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1">
      {[...new Set(tools)].map((t) => {
        const meta = LOOKUP_META[t];
        if (!meta) return null;
        const Icon = meta.icon;
        return (
          <span key={t} className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 text-[10px] text-muted-foreground">
            <Icon className="size-3" /> {meta.label}
          </span>
        );
      })}
    </div>
  );
}

export function AgentChatDrawer({
  agent,
  open,
  onOpenChange,
  report,
}: {
  agent: AgentMetadata;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The agent's latest run, shown at the top so the user can ask about it. */
  report?: AgentRun | null;
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const pages = useAgentPages();
  const { role } = useRole();
  const { user } = useSupabase();
  const accent = CATEGORY_ACCENT[agent.category];

  useEffect(() => {
    if (!open) return;
    let mounted = true;
    (async () => {
      setLoadingHistory(true);
      setError(null);
      try {
        const json = await agentFetch(`/api/ai-agents/${agent.id}/chat`);
        if (mounted) setMessages(json.messages || []);
      } catch (err: any) {
        if (mounted) setError(err.message || "Couldn't load this chat.");
      } finally {
        if (mounted) setLoadingHistory(false);
      }
    })();
    return () => { mounted = false; };
  }, [open, agent.id]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, sending]);

  const send = async (preset?: string) => {
    const text = (preset ?? input).trim();
    if (!text || sending) return;
    setMessages((prev) => [...prev, { role: "user", content: text }]);
    setInput("");
    setSending(true);
    setError(null);
    try {
      // If the user is asking about a fresh run, give the agent that report as context.
      const withReport = report && messages.length === 0 ? `About your latest report:\n${report.summary.slice(0, 3000)}\n\nMy question: ${text}` : text;
      const json = await agentFetch(`/api/ai-agents/${agent.id}/chat`, { method: "POST", body: JSON.stringify({ message: withReport, pages }) });
      setMessages((prev) => [...prev, { role: "assistant", content: json.reply, actions: json.actions, lookedUp: json.lookedUp }]);
    } catch (err: any) {
      setError(err.message || "The agent couldn't answer.");
    } finally {
      setSending(false);
    }
  };

  const handleClear = async () => {
    if (clearing || messages.length === 0) return;
    if (!window.confirm(`Clear your conversation with ${agent.name}? This can't be undone.`)) return;
    setClearing(true);
    setError(null);
    try {
      await agentFetch(`/api/ai-agents/${agent.id}/chat`, { method: "DELETE" });
      setMessages([]);
    } catch (err: any) {
      setError(err.message || "Couldn't clear the chat.");
    } finally {
      setClearing(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-xl">
        <SheetHeader className={cn(aiCoreStyles.console, "space-y-0 p-5 pr-12 text-left")}>
          <div className="relative z-[1] flex items-center gap-3">
            <AiCore state={sending ? "thinking" : "idle"} size={40} />
            <div className="min-w-0 flex-1">
              <SheetTitle className="text-[hsl(var(--sidebar-foreground))]">{agent.name}</SheetTitle>
              <SheetDescription className="flex items-center gap-1.5 text-[12px] text-[hsl(var(--sidebar-foreground))]/70">
                <span className={cn(aiCoreStyles.dot, sending && aiCoreStyles.dotBusy)} />
                {sending ? "Looking it up…" : "Reads live records · asks before changing anything"}
              </SheetDescription>
            </div>
            {messages.length > 0 && (
              <Button type="button" variant="ghost" size="sm" onClick={handleClear} disabled={clearing}
                className="h-7 gap-1.5 px-2 text-xs text-[hsl(var(--sidebar-foreground))]/70 hover:bg-white/10 hover:text-white">
                {clearing ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />} Clear
              </Button>
            )}
          </div>
        </SheetHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-sm">
          {report && (
            <div className="rounded-2xl border p-4" style={{ borderColor: `color-mix(in srgb, ${accent.color} 35%, transparent)`, background: `color-mix(in srgb, ${accent.color} 6%, transparent)` }}>
              <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider" style={{ color: accent.color }}>
                Latest report{report.ranAt ? ` · ${new Date(report.ranAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}
              </p>
              <FormattedAiReport text={report.summary} />
              <LookedUp tools={report.lookedUp} />
              {!!report.actions?.length && <div className="mt-2"><AiActionButtons actions={report.actions} actorId={user?.id ?? ""} actorRole={role} /></div>}
            </div>
          )}

          {loadingHistory && (
            <div className="flex items-center justify-center py-8 text-muted-foreground"><Loader2 className="size-5 animate-spin" /></div>
          )}

          {!loadingHistory && messages.length === 0 && (
            <div className="rounded-2xl border border-dashed border-border p-4">
              <p className="flex items-center gap-1.5 text-[12px] font-medium text-foreground"><Sparkles className="size-3.5 text-primary" /> Try asking</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {agent.starters.map((q, i) => (
                  <motion.button key={q} type="button" onClick={() => send(q)} disabled={sending}
                    initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.06 }}
                    whileHover={{ y: -1 }} whileTap={{ scale: 0.97 }}
                    className="rounded-full border border-border bg-background px-3 py-1.5 text-[12px] text-foreground hover:border-primary/50 hover:text-primary">
                    {q}
                  </motion.button>
                ))}
              </div>
            </div>
          )}

          <AnimatePresence initial={false}>
            {messages.map((m, i) => (
              <motion.div key={m.id || i}
                initial={m.role === "assistant" ? { opacity: 0, y: 8, filter: "blur(4px)" } : { opacity: 0, x: 12 }}
                animate={{ opacity: 1, y: 0, x: 0, filter: "blur(0px)" }}
                transition={{ type: "spring", stiffness: 260, damping: 26 }}
                className={cn("max-w-[92%] rounded-2xl p-3 leading-relaxed",
                  m.role === "user" ? "ml-auto rounded-tr-sm bg-primary text-primary-foreground" : "mr-auto rounded-tl-sm border bg-muted/40 text-foreground")}>
                {m.role === "user"
                  ? <div className="whitespace-pre-line text-[13px]">{m.content.replace(/^About your latest report:[\s\S]*?\n\nMy question: /, "")}</div>
                  : <>
                      <FormattedAiReport text={m.content} />
                      <LookedUp tools={m.lookedUp} />
                      {!!m.actions?.length && <div className="mt-2"><AiActionButtons actions={m.actions} actorId={user?.id ?? ""} actorRole={role} /></div>}
                    </>}
              </motion.div>
            ))}
          </AnimatePresence>

          {sending && (
            <div className="mr-auto rounded-2xl rounded-tl-sm border bg-muted/40 px-3 py-2.5"><AiThinking /></div>
          )}
          {error && <p className="text-xs text-destructive">{error}</p>}
          <div ref={endRef} />
        </div>

        <form onSubmit={(e) => { e.preventDefault(); void send(); }} className="flex gap-2 border-t p-3">
          <Input value={input} onChange={(e) => setInput(e.target.value)} placeholder={`Ask ${agent.name}…`} disabled={sending} className="h-11 flex-1 rounded-xl" />
          <Button type="submit" size="icon" disabled={sending || !input.trim()} className="size-11 rounded-xl">
            {sending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
          </Button>
        </form>
      </SheetContent>
    </Sheet>
  );
}
