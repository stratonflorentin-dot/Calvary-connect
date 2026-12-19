"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Download, Route, TrendingDown, TrendingUp, Truck } from "lucide-react";
import { PageHeader, SectionCard, StatCard, DataTable, type DataTableColumn } from "@/components/shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatCurrency } from "@/components/ui/currency-badge";
import { supabase } from "@/lib/supabase";
import { isMissingFunction } from "@/lib/finance/customer-payment";
import { useRole } from "@/hooks/use-role";

/**
 * Profit per trip (migration 159, trip_profitability()).
 * One row per trip and currency: revenue (invoiced, without VAT, less POD
 * claims; or the trip price while it isn't invoiced) minus fuel, other
 * vehicle costs, driver receipts and subcontractor bills. Currencies are
 * never added together, so totals are shown per currency.
 */

interface TripRow {
  trip_id: string;
  trip_number: string | null;
  trip_date: string;
  origin: string | null;
  destination: string | null;
  status: string | null;
  plate_number: string | null;
  customer_name: string | null;
  distance_km: number | null;
  currency: string;
  revenue: number;
  revenue_source: "invoiced" | "trip_price" | "none";
  fuel_cost: number;
  other_vehicle_cost: number;
  driver_expenses: number;
  subcontractor_cost: number;
  total_cost: number;
  profit: number;
  margin_pct: number | null;
  profit_per_km: number | null;
}

const ALLOWED = ["CEO", "ADMIN", "ACCOUNTANT"];
const iso = (d: Date) => d.toISOString().slice(0, 10);
const num = (v: unknown) => Number(v ?? 0);

function monthStart(offset = 0) {
  const now = new Date();
  return new Date(Date.UTC(now.getFullYear(), now.getMonth() + offset, 1));
}

export default function TripProfitabilityPage() {
  const { role } = useRole();
  const allowed = ALLOWED.includes(String(role || "").toUpperCase());

  const [from, setFrom] = useState(iso(monthStart(0)));
  const [to, setTo] = useState(iso(new Date()));
  const [rows, setRows] = useState<TripRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [currency, setCurrency] = useState<string>("all");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const { data, error: rpcError } = await supabase.rpc("trip_profitability", { p_from: from, p_to: to });
    if (rpcError) {
      setRows([]);
      setError(isMissingFunction(rpcError)
        ? "Trip profitability needs database migration 159. Run it in the Supabase SQL Editor, then reload."
        : rpcError.message);
    } else {
      setRows(((data ?? []) as any[]).map((r) => ({
        ...r,
        revenue: num(r.revenue), fuel_cost: num(r.fuel_cost), other_vehicle_cost: num(r.other_vehicle_cost),
        driver_expenses: num(r.driver_expenses), subcontractor_cost: num(r.subcontractor_cost),
        total_cost: num(r.total_cost), profit: num(r.profit),
        margin_pct: r.margin_pct == null ? null : num(r.margin_pct),
        profit_per_km: r.profit_per_km == null ? null : num(r.profit_per_km),
        distance_km: r.distance_km == null ? null : num(r.distance_km),
      })));
    }
    setLoading(false);
  }, [from, to]);

  useEffect(() => {
    if (allowed) load();
  }, [allowed, load]);

  const currencies = useMemo(() => Array.from(new Set(rows.map((r) => r.currency))).sort(), [rows]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) =>
      (currency === "all" || r.currency === currency) &&
      (!q || [r.trip_number, r.origin, r.destination, r.plate_number, r.customer_name]
        .some((v) => String(v ?? "").toLowerCase().includes(q))));
  }, [rows, search, currency]);

  // Totals per currency: never one blended figure.
  const totals = useMemo(() => {
    const m = new Map<string, { trips: Set<string>; revenue: number; cost: number; profit: number; loss: number; uninvoiced: number }>();
    for (const r of filtered) {
      const t = m.get(r.currency) ?? { trips: new Set<string>(), revenue: 0, cost: 0, profit: 0, loss: 0, uninvoiced: 0 };
      t.trips.add(r.trip_id);
      t.revenue += r.revenue;
      t.cost += r.total_cost;
      t.profit += r.profit;
      if (r.profit < 0) t.loss += 1;
      if (r.revenue_source === "trip_price") t.uninvoiced += 1;
      m.set(r.currency, t);
    }
    return Array.from(m.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [filtered]);

  const exportCsv = () => {
    const head = ["Trip", "Date", "From", "To", "Vehicle", "Customer", "Currency", "Revenue", "Revenue source",
      "Fuel", "Other vehicle costs", "Driver expenses", "Subcontractor", "Total cost", "Profit", "Margin %", "Distance km", "Profit per km"];
    const esc = (v: unknown) => {
      const s = v == null ? "" : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [head, ...filtered.map((r) => [
      r.trip_number, String(r.trip_date).slice(0, 10), r.origin, r.destination, r.plate_number, r.customer_name, r.currency,
      r.revenue, r.revenue_source === "invoiced" ? "Invoiced" : r.revenue_source === "trip_price" ? "Trip price (not invoiced)" : "",
      r.fuel_cost, r.other_vehicle_cost, r.driver_expenses, r.subcontractor_cost, r.total_cost, r.profit,
      r.margin_pct ?? "", r.distance_km ?? "", r.profit_per_km ?? "",
    ])].map((l) => l.map(esc).join(","));
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `trip-profitability_${from}_${to}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const money = (v: number, ccy: string) => formatCurrency(v, ccy);

  const columns: DataTableColumn<TripRow>[] = [
    {
      key: "trip", header: "Trip",
      accessor: (r) => (
        <div className="min-w-0">
          <div className="font-medium">{r.trip_number ?? r.trip_id.slice(0, 8)}</div>
          <div className="text-xs text-muted-foreground truncate">{r.origin ?? "?"} → {r.destination ?? "?"}</div>
        </div>
      ),
      sortValue: (r) => r.trip_number ?? "",
    },
    {
      key: "date", header: "Date", hideBelow: "md",
      accessor: (r) => <span className="text-xs text-muted-foreground">{new Date(r.trip_date).toLocaleDateString("en-GB")}</span>,
      sortValue: (r) => String(r.trip_date),
    },
    {
      key: "who", header: "Vehicle / customer", hideBelow: "lg",
      accessor: (r) => (
        <div className="text-xs">
          <div>{r.plate_number ?? "—"}</div>
          <div className="text-muted-foreground truncate">{r.customer_name ?? "—"}</div>
        </div>
      ),
    },
    {
      key: "revenue", header: "Revenue", align: "right",
      accessor: (r) => (
        <div>
          <div>{money(r.revenue, r.currency)}</div>
          {r.revenue_source === "trip_price" && <Badge variant="outline" className="mt-0.5 text-[10px]">Not invoiced</Badge>}
        </div>
      ),
      sortValue: (r) => r.revenue,
    },
    {
      key: "fuel", header: "Fuel", align: "right", hideBelow: "md",
      accessor: (r) => money(r.fuel_cost, r.currency), sortValue: (r) => r.fuel_cost,
    },
    {
      key: "other", header: "Other costs", align: "right", hideBelow: "lg",
      accessor: (r) => (
        <span title={`Vehicle ${money(r.other_vehicle_cost, r.currency)} · Driver ${money(r.driver_expenses, r.currency)} · Subcontractor ${money(r.subcontractor_cost, r.currency)}`}>
          {money(r.other_vehicle_cost + r.driver_expenses + r.subcontractor_cost, r.currency)}
        </span>
      ),
      sortValue: (r) => r.other_vehicle_cost + r.driver_expenses + r.subcontractor_cost,
    },
    {
      key: "profit", header: "Profit", align: "right",
      accessor: (r) => (
        <div className={r.profit < 0 ? "text-destructive font-medium" : "font-medium"}>
          {money(r.profit, r.currency)}
          <div className="text-xs font-normal text-muted-foreground">
            {r.margin_pct == null ? "—" : `${r.margin_pct.toFixed(1)}%`}
            {r.profit_per_km != null && ` · ${money(r.profit_per_km, r.currency)}/km`}
          </div>
        </div>
      ),
      sortValue: (r) => r.profit,
    },
  ];

  if (!role) return null;
  if (!allowed) {
    return (
      <div className="space-y-6 pb-8">
        <PageHeader eyebrow="Finance" title="Trip Profitability" icon={Route} />
        <p className="text-sm text-muted-foreground">Only the CEO, admins and accountants can see trip profitability.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-8">
      <PageHeader
        eyebrow="Finance reports"
        title="Trip Profitability"
        subtitle="What each trip earned after fuel, vehicle costs, driver expenses and subcontractors. Revenue is shown without VAT."
        icon={Route}
        actions={
          <Link href="/finance/reports" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft className="w-4 h-4" /> Reports
          </Link>
        }
      />

      <SectionCard title="Period">
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label className="text-xs" htmlFor="tp-from">From</Label>
            <Input id="tp-from" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="w-[160px]" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs" htmlFor="tp-to">To</Label>
            <Input id="tp-to" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className="w-[160px]" />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {[
              { label: "This month", f: monthStart(0), t: new Date() },
              { label: "Last month", f: monthStart(-1), t: new Date(monthStart(0).getTime() - 86_400_000) },
              { label: "Last 3 months", f: monthStart(-2), t: new Date() },
            ].map((p) => (
              <Button key={p.label} size="sm" variant="outline" onClick={() => { setFrom(iso(p.f)); setTo(iso(p.t)); }}>
                {p.label}
              </Button>
            ))}
          </div>
        </div>
      </SectionCard>

      {!loading && !error && totals.length > 0 && (
        <div className="space-y-3">
          {totals.map(([ccy, t]) => (
            <div key={ccy} className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <StatCard label={`Revenue (${ccy})`} value={money(t.revenue, ccy)} sub={`${t.trips.size} trip${t.trips.size === 1 ? "" : "s"}${t.uninvoiced ? `, ${t.uninvoiced} not invoiced` : ""}`} icon={Truck} />
              <StatCard label={`Costs (${ccy})`} value={money(t.cost, ccy)} icon={TrendingDown} accent="bg-rose-100 text-rose-700" />
              <StatCard label={`Profit (${ccy})`} value={money(t.profit, ccy)} sub={t.revenue > 0 ? `${((t.profit / t.revenue) * 100).toFixed(1)}% margin` : undefined}
                icon={TrendingUp} accent={t.profit < 0 ? "bg-rose-100 text-rose-700" : "bg-emerald-100 text-emerald-700"} />
              <StatCard label={`Loss-making (${ccy})`} value={t.loss} sub={t.loss ? "trips cost more than they earned" : "none"}
                icon={TrendingDown} accent={t.loss ? "bg-amber-100 text-amber-700" : "bg-muted text-muted-foreground"} />
            </div>
          ))}
        </div>
      )}

      <SectionCard title="Trips">
        <DataTable
          data={filtered}
          columns={columns}
          getRowId={(r) => `${r.trip_id}:${r.currency}`}
          loading={loading}
          error={error}
          onRetry={load}
          search={search}
          onSearchChange={setSearch}
          searchPlaceholder="Trip, route, vehicle or customer"
          filters={currencies.length > 1 ? (
            <Select value={currency} onValueChange={setCurrency}>
              <SelectTrigger className="w-[130px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All currencies</SelectItem>
                {currencies.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
              </SelectContent>
            </Select>
          ) : undefined}
          toolbarActions={
            <Button size="sm" variant="outline" onClick={exportCsv} disabled={!filtered.length} className="gap-1.5">
              <Download className="w-3.5 h-3.5" /> CSV
            </Button>
          }
          initialSort={{ key: "profit", dir: "asc" }}
          emptyIcon={Route}
          emptyTitle="No trips in this period"
          emptyDescription="Trips count on the day they were delivered, or the day they left if still on the road."
          pageSize={25}
        />
        <p className="mt-3 text-xs text-muted-foreground">
          Costs count when they are tagged with the trip. If fuel is recorded both as a vehicle cost and as a driver
          receipt for the same trip, it is counted twice: use one of the two for each trip.
        </p>
      </SectionCard>
    </div>
  );
}
