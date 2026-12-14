"use client";

// Shared bits for the Company AI agents: icons and accent colours per agent,
// the signed-in person's pages (sent to the AI so its "open page" buttons
// only point where this person can go), and a small authorised fetch.
import { useMemo } from "react";
import {
  Route, Wrench, Fuel, Crown, Gauge, Handshake, Wallet, ShieldCheck, type LucideIcon,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { getMenuByRole } from "@/lib/route-config";
import { useRole } from "@/hooks/use-role";
import { useSupabase } from "@/components/supabase-provider";
import type { AgentIcon, AgentCategory } from "@/lib/ai-agents/metadata";

export const AGENT_ICONS: Record<AgentIcon, LucideIcon> = {
  dispatch: Route,
  maintenance: Wrench,
  fuel: Fuel,
  ceo: Crown,
  drivers: Gauge,
  customers: Handshake,
  cash: Wallet,
  compliance: ShieldCheck,
};

/** Accent per category, from the system's chart tokens. */
export const CATEGORY_ACCENT: Record<AgentCategory, { label: string; color: string }> = {
  operations: { label: "Operations", color: "hsl(var(--sidebar-primary))" },
  finance: { label: "Finance", color: "hsl(var(--chart-8))" },
  people: { label: "People", color: "hsl(var(--success))" },
};

export function useAgentPages() {
  const { role } = useRole();
  const { user } = useSupabase();
  return useMemo(
    () => (role ? getMenuByRole(role as any, false, {}, user?.email).map((r) => ({ label: r.label, path: r.path, category: r.category })) : []),
    [role, user?.email],
  );
}

export async function agentFetch(path: string, init: RequestInit = {}) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error("You're signed out. Sign in again.");
  const res = await fetch(path, {
    ...init,
    headers: { ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers || {}), Authorization: `Bearer ${session.access_token}` },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || "The AI request failed.");
  return json;
}
