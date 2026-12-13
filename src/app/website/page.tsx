"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  Activity, ArrowUpRight, CalendarPlus, CheckCircle2, ExternalLink, Eye, Globe, Inbox,
  Mail, MessageCircle, Phone, Radio, Search, Smartphone, Users,
} from "lucide-react";
import { PageShell, PageHeader, StatCard, SectionCard, EmptyState } from "@/components/shell";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { useRole } from "@/hooks/use-role";
import { supabase } from "@/lib/supabase";
import { cn } from "@/lib/utils";

type Status = "new" | "contacted" | "quoted" | "converted" | "closed";

interface WebRequest {
  id: string;
  request_number: string;
  cargo_type: string;
  origin: string;
  destination: string;
  weight_or_size: string | null;
  ready_date: string | null;
  contact_name: string;
  contact_phone: string | null;
  contact_email: string | null;
  notes: string | null;
  referrer: string | null;
  status: Status;
  booking_id: string | null;
  created_at: string;
}

interface Stats {
  live_now: number;
  views_today: number;
  visitors_today: number;
  views_period: number;
  visitors_period: number;
  requests_today: number;
  requests_period: number;
  converted_period: number;
  daily: { day: string; views: number; visitors: number; requests: number }[];
  sources: { name: string; visits: number }[];
  sections: { name: string; sessions: number }[];
  devices: Record<string, number>;
  countries: { code: string; visitors: number }[];
}

const STATUS_STYLE: Record<Status, string> = {
  new: "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30",
  contacted: "bg-sky-500/15 text-sky-600 dark:text-sky-400 border-sky-500/30",
  quoted: "bg-violet-500/15 text-violet-600 dark:text-violet-400 border-violet-500/30",
  converted: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30",
  closed: "bg-muted text-muted-foreground border-border",
};

const SECTION_LABELS: Record<string, string> = {
  top: "Hero video", about: "Company", services: "Services", corridors: "Routes map",
  fleet: "Fleet", road: "Reels", gallery: "Gallery", track: "Tracking", quote: "Quote form",
};

const STAFF = ["CEO", "ADMIN", "SALESMAN", "OPERATOR", "ACCOUNTANT"];
const EDITORS = ["CEO", "ADMIN", "SALESMAN", "OPERATOR"];

function ago(iso: string) {
  const s = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function waLink(phone: string, r: WebRequest) {
  const digits = phone.replace(/[^\d]/g, "").replace(/^0/, "255");
  const text = `Hello ${r.contact_name}, this is Calvary Transport about your request ${r.request_number} (${r.cargo_type}, ${r.origin} to ${r.destination}).`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

function WebsiteInner() {
  const { role, isLoading } = useRole();
  const { toast } = useToast();
  const params = useSearchParams();
  const [requests, setRequests] = useState<WebRequest[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [days, setDays] = useState(30);
  const [filter, setFilter] = useState<Status | "all">("all");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(params.get("request"));
  const [live, setLive] = useState(false);
  const [setupNeeded, setSetupNeeded] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const statsTimer = useRef<number | undefined>(undefined);

  const allowed = !!role && STAFF.includes(String(role));
  const canEdit = !!role && EDITORS.includes(String(role));

  const loadRequests = useCallback(async () => {
    const { data, error } = await supabase
      .from("website_booking_requests")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(200);
    if (error) {
      if (error.code === "42P01" || /does not exist|schema cache/i.test(error.message)) setSetupNeeded(true);
      return;
    }
    setRequests((data ?? []) as WebRequest[]);
  }, []);

  const loadStats = useCallback(async () => {
    const { data, error } = await supabase.rpc("website_stats", { p_days: days });
    if (!error && data) setStats(data as Stats);
  }, [days]);

  useEffect(() => {
    if (!allowed) return;
    void loadRequests();
  }, [allowed, loadRequests]);

  useEffect(() => {
    if (!allowed) return;
    void loadStats();
    window.clearInterval(statsTimer.current);
    statsTimer.current = window.setInterval(() => void loadStats(), 60_000);
    return () => window.clearInterval(statsTimer.current);
  }, [allowed, loadStats]);

  // Live: new requests appear instantly; visits refresh the numbers (throttled).
  useEffect(() => {
    if (!allowed) return;
    let pending: number | undefined;
    const channel = supabase
      .channel("website-live")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "website_booking_requests" }, (payload) => {
        const row = payload.new as WebRequest;
        setRequests((prev) => [row, ...prev.filter((r) => r.id !== row.id)]);
        setFlash(row.id);
        window.setTimeout(() => setFlash(null), 4000);
        toast({ title: "New website request", description: `${row.contact_name}: ${row.origin} to ${row.destination}` });
        void loadStats();
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "website_booking_requests" }, (payload) => {
        const row = payload.new as WebRequest;
        setRequests((prev) => prev.map((r) => (r.id === row.id ? { ...r, ...row } : r)));
      })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "website_visits" }, () => {
        if (pending) return;
        pending = window.setTimeout(() => { pending = undefined; void loadStats(); }, 5000);
      })
      .subscribe((status) => setLive(status === "SUBSCRIBED"));
    return () => { window.clearTimeout(pending); void supabase.removeChannel(channel); };
  }, [allowed, loadStats, toast]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return requests.filter((r) =>
      (filter === "all" || r.status === filter) &&
      (!q || [r.contact_name, r.origin, r.destination, r.cargo_type, r.request_number, r.contact_phone ?? ""].join(" ").toLowerCase().includes(q)),
    );
  }, [requests, filter, query]);

  const current = requests.find((r) => r.id === selected) ?? shown[0] ?? null;
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: requests.length };
    for (const r of requests) c[r.status] = (c[r.status] ?? 0) + 1;
    return c;
  }, [requests]);

  async function setStatus(r: WebRequest, status: Status) {
    const before = r.status;
    setRequests((prev) => prev.map((x) => (x.id === r.id ? { ...x, status } : x)));
    const { error } = await supabase.from("website_booking_requests").update({ status }).eq("id", r.id);
    if (error) {
      setRequests((prev) => prev.map((x) => (x.id === r.id ? { ...x, status: before } : x)));
      toast({ title: "Could not update", description: error.message, variant: "destructive" });
    }
  }

  function bookingHref(r: WebRequest) {
    const p = new URLSearchParams({ name: r.contact_name, origin: r.origin, destination: r.destination, website_request: r.id });
    if (r.contact_phone) p.set("phone", r.contact_phone);
    if (r.contact_email) p.set("email", r.contact_email);
    return `/bookings?${p.toString()}`;
  }

  if (isLoading) return <PageShell><p className="text-sm text-muted-foreground">Checking access…</p></PageShell>;
  if (!allowed) return <PageShell><EmptyState icon={Globe} title="Access required" description="Website requests are available to sales, operations and management." /></PageShell>;

  const conversion = stats && stats.visitors_period ? ((stats.requests_period / stats.visitors_period) * 100).toFixed(1) : "0";
  const deviceTotal = stats ? Object.values(stats.devices).reduce((a, b) => a + b, 0) : 0;
  const maxSection = Math.max(1, ...(stats?.sections ?? []).map((s) => s.sessions));

  return (
    <PageShell width="wide">
      <div className="space-y-6">
        <PageHeader
          eyebrow="Sales"
          title="Website"
          subtitle="Booking requests and visitors from calvary.co.tz, live."
          icon={Globe}
          actions={
            <div className="flex items-center gap-2">
              <span className={cn("inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium",
                live ? "border-emerald-500/30 text-emerald-600 dark:text-emerald-400" : "text-muted-foreground")}>
                <span className={cn("h-2 w-2 rounded-full", live ? "bg-emerald-500 animate-pulse" : "bg-muted-foreground/50")} />
                {live ? "Live" : "Connecting"}
              </span>
              <Button asChild variant="outline" size="sm">
                <a href="/site" target="_blank" rel="noopener">Open website <ExternalLink className="ml-1.5 h-3.5 w-3.5" /></a>
              </Button>
            </div>
          }
        />

        {setupNeeded && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
            <p className="font-semibold">One-time setup needed</p>
            <p className="mt-1 text-muted-foreground">Run <code className="rounded bg-muted px-1">supabase/migrations/151_website_requests_and_visits.sql</code> in the Supabase SQL editor. Until then the website falls back to WhatsApp for quotes.</p>
          </div>
        )}

        <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
          <StatCard label="On the site now" value={stats?.live_now ?? "–"} icon={Radio} accent="bg-emerald-500/10 text-emerald-500" sub="Last 5 minutes" />
          <StatCard label="Views today" value={stats?.views_today ?? "–"} icon={Eye} accent="bg-primary/10 text-primary" sub={`${stats?.visitors_today ?? 0} unique visitors`} />
          <StatCard label={`Visitors, ${days} days`} value={stats?.visitors_period ?? "–"} icon={Users} accent="bg-sky-500/10 text-sky-500" sub={`${stats?.views_period ?? 0} page views`} />
          <StatCard label="Requests today" value={stats?.requests_today ?? counts.new ?? 0} icon={Inbox} accent="bg-amber-500/10 text-amber-500" sub={`${counts.new ?? 0} waiting for a reply`} />
          <StatCard label="Visitor → request" value={`${conversion}%`} icon={Activity} accent="bg-violet-500/10 text-violet-500" sub={`${stats?.converted_period ?? 0} became bookings`} />
        </div>

        <div className="grid gap-6 xl:grid-cols-[1.6fr_1fr]">
          <SectionCard
            title="Traffic"
            subtitle="Daily views, unique visitors and requests"
            icon={Activity}
            actions={
              <div className="flex gap-1">
                {[7, 30, 90].map((d) => (
                  <Button key={d} size="sm" variant={d === days ? "default" : "ghost"} onClick={() => setDays(d)}>{d}d</Button>
                ))}
              </div>
            }
          >
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={stats?.daily ?? []} margin={{ left: -18, right: 8, top: 8 }}>
                  <defs>
                    <linearGradient id="wv" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="hsl(var(--primary))" stopOpacity={0.35} /><stop offset="100%" stopColor="hsl(var(--primary))" stopOpacity={0} /></linearGradient>
                    <linearGradient id="wu" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#f6a623" stopOpacity={0.35} /><stop offset="100%" stopColor="#f6a623" stopOpacity={0} /></linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" className="stroke-border" vertical={false} />
                  <XAxis dataKey="day" tickFormatter={(d) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short" })} tick={{ fontSize: 11 }} className="fill-muted-foreground" minTickGap={24} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11 }} className="fill-muted-foreground" />
                  <Tooltip contentStyle={{ borderRadius: 12, fontSize: 12 }} labelFormatter={(d) => new Date(d).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })} />
                  <Area type="monotone" dataKey="views" name="Views" stroke="hsl(var(--primary))" fill="url(#wv)" strokeWidth={2} />
                  <Area type="monotone" dataKey="visitors" name="Visitors" stroke="#f6a623" fill="url(#wu)" strokeWidth={2} />
                  <Area type="monotone" dataKey="requests" name="Requests" stroke="#10b981" fill="transparent" strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </SectionCard>

          <SectionCard title="Audience" subtitle="Where visitors come from and what they read" icon={Users}>
            <div className="space-y-5 text-sm">
              <div>
                <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Sources</p>
                <div className="flex flex-wrap gap-2">
                  {(stats?.sources.length ? stats.sources : [{ name: "No visits yet", visits: 0 }]).map((s) => (
                    <span key={s.name} className="rounded-full border px-3 py-1">{s.name} <b className="ml-1">{s.visits}</b></span>
                  ))}
                </div>
              </div>
              <div>
                <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Sections people reach</p>
                <div className="space-y-1.5">
                  {(stats?.sections ?? []).slice(0, 6).map((s) => (
                    <div key={s.name} className="flex items-center gap-3">
                      <span className="w-24 shrink-0 truncate">{SECTION_LABELS[s.name] ?? s.name}</span>
                      <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary transition-all" style={{ width: `${(s.sessions / maxSection) * 100}%` }} /></div>
                      <span className="w-8 text-right tabular-nums text-muted-foreground">{s.sessions}</span>
                    </div>
                  ))}
                  {!stats?.sections.length && <p className="text-muted-foreground">Appears after the first visits.</p>}
                </div>
              </div>
              <div className="flex items-center gap-4">
                <Smartphone className="h-4 w-4 text-muted-foreground" />
                {["mobile", "desktop", "tablet"].map((d) => (
                  <span key={d} className="capitalize">{d} <b>{deviceTotal ? Math.round(((stats?.devices[d] ?? 0) / deviceTotal) * 100) : 0}%</b></span>
                ))}
              </div>
            </div>
          </SectionCard>
        </div>

        <SectionCard
          title="Booking requests"
          subtitle="Sent from the quote form on the website"
          icon={Inbox}
          padded={false}
          actions={
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name, route…" className="h-9 w-56 pl-8" />
            </div>
          }
        >
          <div className="flex flex-wrap gap-1 border-b px-4 py-2">
            {(["all", "new", "contacted", "quoted", "converted", "closed"] as const).map((s) => (
              <Button key={s} size="sm" variant={filter === s ? "secondary" : "ghost"} onClick={() => setFilter(s)} className="capitalize">
                {s} {counts[s] ? <span className="ml-1.5 rounded-full bg-background px-1.5 text-xs">{counts[s]}</span> : null}
              </Button>
            ))}
          </div>

          {shown.length === 0 ? (
            <div className="p-8"><EmptyState icon={Inbox} title="No requests here yet" description="New requests from the website appear here the moment they are sent." /></div>
          ) : (
            <div className="grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
              <ul className="max-h-[560px] divide-y overflow-y-auto lg:border-r">
                {shown.map((r) => (
                  <li key={r.id}>
                    <button
                      onClick={() => setSelected(r.id)}
                      className={cn("flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50",
                        current?.id === r.id && "bg-muted/70", flash === r.id && "animate-pulse bg-amber-500/10")}
                    >
                      <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", r.status === "new" ? "bg-amber-500" : "bg-transparent")} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center justify-between gap-2">
                          <span className="truncate font-medium">{r.contact_name}</span>
                          <span className="shrink-0 text-xs text-muted-foreground">{ago(r.created_at)}</span>
                        </span>
                        <span className="block truncate text-sm text-muted-foreground">{r.cargo_type} · {r.origin} → {r.destination}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>

              {current && (
                <div className="space-y-5 p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-xs text-muted-foreground">{current.request_number} · {new Date(current.created_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}</p>
                      <h3 className="mt-1 text-xl font-semibold">{current.origin} → {current.destination}</h3>
                    </div>
                    <Badge variant="outline" className={cn("capitalize", STATUS_STYLE[current.status])}>{current.status}</Badge>
                  </div>

                  <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
                    <div><dt className="text-muted-foreground">Cargo</dt><dd className="font-medium">{current.cargo_type}</dd></div>
                    <div><dt className="text-muted-foreground">Weight / size</dt><dd className="font-medium">{current.weight_or_size || "Not given"}</dd></div>
                    <div><dt className="text-muted-foreground">Ready from</dt><dd className="font-medium">{current.ready_date ? new Date(current.ready_date).toLocaleDateString("en-GB", { dateStyle: "medium" }) : "Flexible"}</dd></div>
                    <div><dt className="text-muted-foreground">Came from</dt><dd className="font-medium">{current.referrer ?? "Direct"}</dd></div>
                    <div className="col-span-2"><dt className="text-muted-foreground">Contact</dt><dd className="font-medium">{current.contact_name}{current.contact_phone ? ` · ${current.contact_phone}` : ""}{current.contact_email ? ` · ${current.contact_email}` : ""}</dd></div>
                    {current.notes && <div className="col-span-2"><dt className="text-muted-foreground">Notes</dt><dd className="whitespace-pre-wrap">{current.notes}</dd></div>}
                  </dl>

                  <div className="flex flex-wrap gap-2">
                    {current.contact_phone && (
                      <>
                        <Button asChild size="sm" className="bg-[#25d366] text-white hover:bg-[#1eb957]">
                          <a href={waLink(current.contact_phone, current)} target="_blank" rel="noopener" onClick={() => canEdit && current.status === "new" && void setStatus(current, "contacted")}>
                            <MessageCircle className="mr-1.5 h-4 w-4" />WhatsApp
                          </a>
                        </Button>
                        <Button asChild size="sm" variant="outline"><a href={`tel:${current.contact_phone}`}><Phone className="mr-1.5 h-4 w-4" />Call</a></Button>
                      </>
                    )}
                    {current.contact_email && (
                      <Button asChild size="sm" variant="outline"><a href={`mailto:${current.contact_email}?subject=${encodeURIComponent(`Your Calvary request ${current.request_number}`)}`}><Mail className="mr-1.5 h-4 w-4" />Email</a></Button>
                    )}
                    {canEdit && (
                      <Button asChild size="sm" variant="default">
                        <Link href={bookingHref(current)}><CalendarPlus className="mr-1.5 h-4 w-4" />Create booking</Link>
                      </Button>
                    )}
                    <Button asChild size="sm" variant="ghost"><Link href="/quotations/new">Quotation <ArrowUpRight className="ml-1 h-3.5 w-3.5" /></Link></Button>
                  </div>

                  {canEdit && (
                    <div className="border-t pt-4">
                      <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Mark as</p>
                      <div className="flex flex-wrap gap-1.5">
                        {(["new", "contacted", "quoted", "converted", "closed"] as Status[]).map((s) => (
                          <Button key={s} size="sm" variant={current.status === s ? "secondary" : "outline"} className="capitalize" onClick={() => void setStatus(current, s)}>
                            {current.status === s && <CheckCircle2 className="mr-1 h-3.5 w-3.5" />}{s}
                          </Button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </SectionCard>
      </div>
    </PageShell>
  );
}

export default function WebsitePage() {
  return (
    <Suspense fallback={null}>
      <WebsiteInner />
    </Suspense>
  );
}
