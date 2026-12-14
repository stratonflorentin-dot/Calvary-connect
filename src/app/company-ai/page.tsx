"use client";

import Link from "next/link";
import { motion } from "framer-motion";
import { ArrowRight, BookOpenText, MessagesSquare, ShieldCheck, Radar } from "lucide-react";
import { PageShell } from "@/components/shell";
import { useRole } from "@/hooks/use-role";
import { cn } from "@/lib/utils";
import { AGENT_METADATA, type AgentCategory } from "@/lib/ai-agents/metadata";
import { AgentCard } from "@/components/ai-agents/AgentCard";
import { ActivityFeed } from "@/components/ai-agents/ActivityFeed";
import { CATEGORY_ACCENT } from "@/components/ai-agents/agent-ui";
import { useAiAgentActivity } from "@/hooks/data/use-ai-agent-activity";
import { AiCore, aiCoreStyles } from "@/components/dashboard/ai-core";

const GROUPS: AgentCategory[] = ["operations", "finance", "people"];

export default function CompanyAiPage() {
  const { role } = useRole();
  const activity = useAiAgentActivity();
  if (!role) return null;

  let order = 0;
  return (
    <PageShell width="wide">
      {/* Hero: the AI core and what the agents can do */}
      <motion.section
        initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ type: "spring", stiffness: 200, damping: 24 }}
        className={cn(aiCoreStyles.console, "mb-8 rounded-3xl px-6 py-7 sm:px-8")}
      >
        <div className="relative z-[1] flex flex-col gap-6 lg:flex-row lg:items-center">
          <div className="flex items-center gap-5">
            <AiCore size={76} />
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.25em] text-[hsl(var(--sidebar-primary))]">Intelligence</p>
              <h1 className="mt-1 text-2xl font-bold tracking-tight text-white sm:text-3xl">Company AI</h1>
              <p className="mt-1 max-w-xl text-[13px] leading-relaxed text-[hsl(var(--sidebar-foreground))]/75">
                {AGENT_METADATA.length} agents, each watching one part of the business. They look up live records, explain what they find, and offer buttons that only act when you confirm.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 lg:ml-auto">
            {[
              { icon: Radar, text: "Live records" },
              { icon: ShieldCheck, text: "Asks before changing anything" },
            ].map(({ icon: Icon, text }) => (
              <span key={text} className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-[12px] text-white/85">
                <Icon className="size-3.5 text-[hsl(var(--sidebar-primary))]" /> {text}
              </span>
            ))}
          </div>
        </div>
      </motion.section>

      <div className="grid grid-cols-1 gap-8 xl:grid-cols-[1fr_340px]">
        <div className="space-y-8">
          {GROUPS.map((group) => {
            const agents = AGENT_METADATA.filter((a) => a.category === group);
            if (!agents.length) return null;
            const accent = CATEGORY_ACCENT[group];
            return (
              <section key={group}>
                <h2 className="mb-3 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.2em] text-muted-foreground">
                  <span className="size-1.5 rounded-full" style={{ background: accent.color }} /> {accent.label}
                </h2>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {agents.map((agent) => (
                    <AgentCard key={agent.id} agent={agent} index={order++} onRan={activity.refresh} />
                  ))}
                </div>
              </section>
            );
          })}

          <section>
            <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-muted-foreground">More ways to ask</h2>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {[
                { href: "/ai-insights", icon: MessagesSquare, title: "Ask anything", text: "The general analyst: any question about the company, by typing or by voice, in English or Swahili." },
                { href: "/reports/notebook", icon: BookOpenText, title: "Report Notebook", text: "Pick live reports or upload Excel and PDF files, then ask the AI to analyse them together." },
              ].map(({ href, icon: Icon, title, text }) => (
                <Link key={href} href={href}
                  className="group flex items-start gap-3 rounded-2xl border border-border bg-card p-5 transition hover:-translate-y-0.5 hover:border-primary/40">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><Icon className="size-5" /></span>
                  <span className="min-w-0">
                    <span className="flex items-center gap-1 font-semibold text-foreground">{title}<ArrowRight className="size-4 transition group-hover:translate-x-0.5" /></span>
                    <span className="mt-1 block text-[13px] text-muted-foreground">{text}</span>
                  </span>
                </Link>
              ))}
            </div>
          </section>
        </div>

        <aside className="xl:sticky xl:top-6 xl:self-start">
          <ActivityFeed items={activity.items} loading={activity.loading} error={activity.error} onRefresh={activity.refresh} />
        </aside>
      </div>
    </PageShell>
  );
}
