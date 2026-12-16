"use client";

import { useEffect, useMemo, useState, useRef } from "react";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { formatCurrency } from "@/components/ui/currency-badge";
import { useSupabase } from "@/components/supabase-provider";
import { AuditTrailService } from "@/services/audit-trail-service";
import {
  AGING_BUCKETS,
  bucketFor,
  daysOverdue,
  isOpenForAging,
  summarize,
  summarizeByCurrency,
} from "@/lib/finance/aging";
import { normalizeCurrency, sortCurrencyKeys } from "@/lib/finance/multi-currency";
import { isMissingFunction } from "@/lib/finance/customer-payment";
import { resolvePayableAccountCode } from "@/lib/finance/ar-ap-accounts";
import {
  Building2,
  CheckCircle2,
  ChevronRight,
  CircleDollarSign,
  Flame,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Wallet,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";

const CURRENCIES = ["TZS", "USD", "EUR", "KES"];
// Accounts a supplier bill's cost can go to.
const COST_CATEGORIES = ["COST_OF_SALES", "OPERATING_EXPENSES", "OTHER_EXPENSES", "ASSETS"];
type CostAccount = { code: string; name: string; category: string; currency: string | null };
const fmt = (v: number, cur = "TZS") => formatCurrency(v, cur);

const STATUS_BADGES: Record<string, string> = {
  paid: "bg-success/10 text-success border-success/20",
  pending: "bg-warning/10 text-warning border-warning/20",
  overdue: "bg-destructive/10 text-destructive border-destructive/20",
  partial: "bg-info/10 text-info border-info/20",
  cancelled: "bg-muted text-muted-foreground border-border",
};

type FilterKey = "all" | "open" | "overdue" | "due_this_week" | "paid";

function within7Days(due: string | null | undefined): boolean {
  if (!due) return false;
  const d = new Date(due).getTime();
  const now = Date.now();
  const week = 7 * 24 * 60 * 60 * 1000;
  return d >= now && d - now <= week;
}

export default function VendorBillsPage() {
  const { toast } = useToast();
  const { user } = useSupabase();
  // One key per payment submission: a double-click or retry can't post it twice.
  const payKeyRef = useRef<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [bills, setBills] = useState<any[]>([]);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<FilterKey>("all");
  const [creating, setCreating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [paying, setPaying] = useState<any | null>(null);
  const [payAmount, setPayAmount] = useState("");
  const [payMethod, setPayMethod] = useState("bank_transfer");
  const [payBankAccountId, setPayBankAccountId] = useState("");
  const [bankAccounts, setBankAccounts] = useState<any[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [costAccounts, setCostAccounts] = useState<CostAccount[]>([]);
  // Bills whose cost is in the books (migration 156). null = that migration
  // isn't run yet, so the page can't tell and works the old way.
  const [inBooks, setInBooks] = useState<Set<string> | null>(null);
  const [payExpenseCode, setPayExpenseCode] = useState("");
  const [booking, setBooking] = useState<any | null>(null);
  const [bookCode, setBookCode] = useState("");

  const [form, setForm] = useState({
    vendor: "",
    invoice_number: "",
    amount: "",
    currency: "TZS",
    due_date: "",
    description: "",
    category: "",
    expense_account_code: "",
  });

  const loadBills = async () => {
    setLoading(true);
    try {
      const [{ data, error }, { data: accounts }, { data: coa }] = await Promise.all([
        supabase.from("invoices").select("*").eq("type", "payable").order("due_date", { ascending: true }),
        supabase.from("bank_accounts").select("id, account_name, account_number, currency").eq("is_active", true),
        supabase.from("accounts").select("code, name, category, currency").in("category", COST_CATEGORIES).eq("is_postable", true).order("code"),
      ]);
      if (error) throw error;
      setBills(data ?? []);
      setBankAccounts(accounts ?? []);
      setCostAccounts((coa ?? []) as CostAccount[]);
      const ids = (data ?? []).map((b: any) => b.id);
      if (ids.length === 0) {
        setInBooks(new Set());
      } else {
        const { data: booked, error: bookedErr } = await supabase.rpc("supplier_bills_in_books", { p_bill_ids: ids });
        if (bookedErr) {
          if (!isMissingFunction(bookedErr)) console.error("[bills] in-books check", bookedErr);
          setInBooks(null);
        } else {
          setInBooks(new Set(((booked ?? []) as any[]).map((r) => (typeof r === "string" ? r : r.supplier_bills_in_books ?? r.reference_id))));
        }
      }
      if (accounts && accounts.length > 0) {
        setPayBankAccountId((prev) => prev || accounts[0].id);
      }
    } catch (err: any) {
      console.error("[bills]", err);
      setBills([]);
      toast({ title: "Load error", description: err?.message ?? "Failed to load", variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadBills();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const inputs = useMemo(
    () =>
      bills.map((b) => ({
        amount: b.total_amount ?? b.amount,
        due_date: b.due_date,
        status: b.status,
        vendor: b.customer_name ?? b.vendor,
        invoice_number: b.invoice_number,
        id: b.id,
        currency: normalizeCurrency(b.currency),
      })),
    [bills],
  );

  const summaryByCcy = useMemo(() => summarizeByCurrency(inputs), [inputs]);
  const currencies = useMemo(() => sortCurrencyKeys(Object.keys(summaryByCcy)), [summaryByCcy]);
  const summary = useMemo(() => summarize(inputs), [inputs]);

  const kpis = useMemo(() => {
    const open = bills.filter((b) => isOpenForAging(b.status));
    const paid = bills.filter((b) => b.status === "paid");
    const overdue = open.filter((b) => daysOverdue(b.due_date) > 0);
    const dueThisWeek = open.filter((b) => within7Days(b.due_date));
    return {
      openCount: open.length,
      overdueCount: overdue.length,
      paidCount: paid.length,
      dueThisWeekCount: dueThisWeek.length,
    };
  }, [bills]);

  const dueThisWeekByCcy = useMemo(() => {
    const map: Record<string, number> = {};
    for (const b of bills) {
      if (!isOpenForAging(b.status) || !within7Days(b.due_date)) continue;
      const cur = normalizeCurrency(b.currency);
      map[cur] = (map[cur] ?? 0) + (Number(b.total_amount ?? b.amount ?? 0) - Number(b.paid_amount ?? 0));
    }
    return map;
  }, [bills]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return bills.filter((b) => {
      if (q) {
        const hay = [b.customer_name, b.vendor, b.invoice_number, b.description].filter(Boolean).join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (filter === "open") return isOpenForAging(b.status);
      if (filter === "overdue") return isOpenForAging(b.status) && daysOverdue(b.due_date) > 0;
      if (filter === "due_this_week") return isOpenForAging(b.status) && within7Days(b.due_date);
      if (filter === "paid") return b.status === "paid";
      return true;
    });
  }, [bills, search, filter]);

  const selectedTotalsByCcy = useMemo(() => {
    const map: Record<string, number> = {};
    for (const b of filtered) {
      if (!selectedIds.has(b.id)) continue;
      const cur = normalizeCurrency(b.currency);
      const bal = Number(b.total_amount ?? b.amount ?? 0) - Number(b.paid_amount ?? 0);
      map[cur] = (map[cur] ?? 0) + bal;
    }
    return map;
  }, [selectedIds, filtered]);

  const selectedTotalLabel = useMemo(() => {
    const keys = sortCurrencyKeys(Object.keys(selectedTotalsByCcy));
    if (keys.length === 0) return "";
    return keys.map((c) => fmt(selectedTotalsByCcy[c], c)).join(" · ");
  }, [selectedTotalsByCcy]);

  const saveBill = async () => {
    if (!form.vendor || !form.amount || !form.due_date) {
      toast({ title: "Missing fields", description: "Vendor, amount and due date are required.", variant: "destructive" });
      return;
    }
    const amount = parseFloat(form.amount) || 0;
    if (amount <= 0) {
      toast({ title: "Enter an amount above 0", variant: "destructive" });
      return;
    }
    if (inBooks !== null && !form.expense_account_code) {
      toast({ title: "Choose the expense account", description: "The bill's cost goes into the books under this account.", variant: "destructive" });
      return;
    }
    setSubmitting(true);
    try {
      // One step (migration 156): save the bill and record its cost
      // (Dr expense / Cr Accounts Payable) together.
      const { data: created, error: rpcError } = await supabase.rpc("create_supplier_bill", {
        p_vendor: form.vendor,
        p_amount: amount,
        p_currency: form.currency,
        p_due_date: form.due_date,
        p_expense_account_code: form.expense_account_code || null,
        p_bill_number: form.invoice_number || null,
        p_description: form.description || null,
        p_category: form.category || null,
        p_issue_date: new Date().toISOString().split("T")[0],
        p_source_expense_id: null,
      });
      if (!rpcError) {
        const bill = created as any;
        if (bill?.id) {
          await AuditTrailService.logCreate("finance", "invoice", bill.id, bill, user?.id, `Bill ${bill.invoice_number} from ${form.vendor}`);
        }
        await loadBills();
        setCreating(false);
        setForm({ vendor: "", invoice_number: "", amount: "", currency: "TZS", due_date: "", description: "", category: "", expense_account_code: "" });
        toast({ variant: "success", title: "Bill saved and recorded in the books", description: `${bill?.invoice_number ?? ""} for ${fmt(amount, form.currency)}` });
        return;
      }
      if (!isMissingFunction(rpcError)) throw rpcError;

      const billNum = form.invoice_number || `BILL-${Date.now().toString().slice(-8)}`;
      const { data, error } = await supabase.from("invoices").insert({
        customer_name: form.vendor,
        vendor: form.vendor,
        invoice_number: billNum,
        amount,
        subtotal: amount,
        total_amount: amount,
        currency: form.currency,
        due_date: form.due_date,
        issue_date: new Date().toISOString().split("T")[0],
        description: form.description,
        category: form.category,
        status: "pending",
        type: "payable",
      }).select().maybeSingle();
      if (error) throw error;

      if (data?.id) {
        await AuditTrailService.logCreate("finance", "invoice", data.id, data, user?.id, `Bill ${billNum} from ${form.vendor}`);
      }

      await loadBills();
      setCreating(false);
      setForm({ vendor: "", invoice_number: "", amount: "", currency: "TZS", due_date: "", description: "", category: "", expense_account_code: "" });
      toast({ variant: "success", title: "Bill saved", description: `${billNum} for ${fmt(amount, form.currency)}` });
    } catch (err: any) {
      toast({ title: "Failed", description: err?.message, variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  };

  // Pays one bill. Uses the one-step database function from migration 155
  // (bank, journal, payment record and bill balance together, checked
  // against the balance in the database). Until that migration is run it
  // falls back to the older steps, which now refuse to post without an
  // Accounts Payable account and no longer overwrite the bill's own journal
  // entry link.
  const payBill = async (bill: any, amount: number, method: string, key: string, expenseCode?: string) => {
    const args: Record<string, unknown> = {
      p_bill_id: bill.id,
      p_bank_account_id: payBankAccountId,
      p_amount: amount,
      p_method: method,
      p_payment_date: new Date().toISOString().slice(0, 10),
      p_reference: bill.invoice_number ?? null,
      p_idempotency_key: key,
    };
    // Migration 156's version also records a bill that isn't in the books
    // yet, under this expense account, before paying it.
    if (inBooks !== null) args.p_expense_account_code = expenseCode || null;
    const { error: rpcError } = await supabase.rpc("record_bill_payment", args);
    if (!rpcError) return;
    if (!isMissingFunction(rpcError)) throw rpcError;

    const { data: fresh, error: readError } = await supabase
      .from("invoices").select("paid_amount, total_amount, amount, currency").eq("id", bill.id).single();
    if (readError) throw readError;
    const total = Number(fresh.total_amount ?? fresh.amount ?? 0);
    const prevPaid = Number(fresh.paid_amount ?? 0);
    if (amount > total - prevPaid + 0.01) {
      throw new Error(`Only ${fmt(total - prevPaid, fresh.currency)} is left to pay on this bill.`);
    }
    const currency = fresh.currency || "TZS";
    const contraCode = await resolvePayableAccountCode(currency);
    if (!contraCode) {
      throw new Error(`No "Accounts Payable" account exists in ${currency} — add one to the Chart of Accounts first.`);
    }
    const { error: txError } = await supabase.rpc("post_bank_transaction", {
      p_bank_account_id: payBankAccountId,
      p_amount: amount,
      p_direction: "out",
      p_transaction_type: "withdrawal",
      p_currency: currency,
      p_description: `Vendor bill payment ${bill.invoice_number} - ${bill.vendor ?? bill.customer_name ?? ""}`,
      p_reference: bill.invoice_number,
      p_reference_type: "invoice",
      p_reference_id: bill.id,
      p_contra_account_code: contraCode,
      p_idempotency_key: key,
    });
    if (txError) throw txError;
    const newPaid = prevPaid + amount;
    const isPaid = newPaid >= total - 0.01;
    const { error } = await supabase.from("invoices").update({
      paid_amount: newPaid,
      status: isPaid ? "paid" : "partial",
      ...(isPaid ? { paid_at: new Date().toISOString() } : {}),
      payment_method: method,
    }).eq("id", bill.id);
    if (error) throw error;
  };

  const recordPayment = async () => {
    if (!paying) return;
    const amt = Number(payAmount);
    if (!amt || amt <= 0) {
      toast({ title: "Invalid amount", variant: "destructive" });
      return;
    }
    if (!payBankAccountId) {
      toast({ title: "Select a bank account", variant: "destructive" });
      return;
    }
    const needsBooking = inBooks !== null && !inBooks.has(paying.id);
    if (needsBooking && !payExpenseCode) {
      toast({ title: "Choose the expense account", description: "This bill isn't in the books yet; it is recorded under this account before it is paid.", variant: "destructive" });
      return;
    }
    const total = Number(paying.total_amount ?? paying.amount ?? 0);
    const newPaid = Number(paying.paid_amount ?? 0) + amt;
    const newStatus = newPaid >= total - 0.01 ? "paid" : "partial";

    try {
      await payBill(paying, amt, payMethod, (payKeyRef.current ??= crypto.randomUUID()), needsBooking ? payExpenseCode : undefined);
      payKeyRef.current = null;
    } catch (err: any) {
      toast({ title: "Payment failed", description: err?.message ?? String(err), variant: "destructive" });
      return;
    }

    await AuditTrailService.log({
      user_id: user?.id,
      module: "finance",
      action: "update",
      entity_type: "payment",
      entity_id: paying.id,
      new_value: { amount: amt, method: payMethod, running_total: newPaid, status: newStatus },
      description: `Vendor payment ${fmt(amt, paying.currency)} recorded via ${payMethod.replace(/_/g, " ")}`,
    });

    toast({
      variant: "success",
      title: newStatus === "paid" ? "Bill fully paid" : "Partial payment recorded",
      description: `${fmt(amt, paying.currency)} · balance ${fmt(total - newPaid, paying.currency)}`,
    });
    setPaying(null);
    setPayAmount("");
    setPayExpenseCode("");
    loadBills();
  };

  // Records an older bill's cost in the books (Dr expense / Cr Accounts Payable).
  const recordInBooks = async () => {
    if (!booking || !bookCode) {
      toast({ title: "Choose the expense account", variant: "destructive" });
      return;
    }
    setSubmitting(true);
    try {
      const { error } = await supabase.rpc("post_supplier_bill", { p_bill_id: booking.id, p_expense_account_code: bookCode });
      if (error) throw error;
      await AuditTrailService.log({
        user_id: user?.id,
        module: "finance",
        action: "update",
        entity_type: "invoice",
        entity_id: booking.id,
        new_value: { expense_account_code: bookCode, recorded_in_books: true },
        description: `Bill ${booking.invoice_number} recorded in the books under ${bookCode}`,
      });
      toast({ variant: "success", title: "Recorded in the books", description: `${booking.invoice_number} under account ${bookCode}` });
      setBooking(null);
      setBookCode("");
      loadBills();
    } catch (err: any) {
      toast({ title: "Couldn't record the bill", description: err?.message ?? String(err), variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  };

  const accountsFor = (currency: string | null | undefined) => {
    const cur = normalizeCurrency(currency);
    return costAccounts.filter((a) => normalizeCurrency(a.currency) === cur);
  };

  const AccountSelect = ({ value, onChange, currency }: { value: string; onChange: (v: string) => void; currency: string | null | undefined }) => {
    const options = accountsFor(currency);
    return (
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger><SelectValue placeholder={options.length ? "Choose account" : `No ${normalizeCurrency(currency)} expense accounts`} /></SelectTrigger>
        <SelectContent>
          {options.map((a) => (
            <SelectItem key={a.code} value={a.code}>{a.code} · {a.name}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  };

  const runPayBatch = async () => {
    if (selectedIds.size === 0) return;
    if (!payBankAccountId) {
      toast({ title: "Select a bank account first", description: "Use the Pay dialog on any bill to pick an account, then retry the batch.", variant: "destructive" });
      return;
    }
    // Uses the payment method last chosen in the Pay dialog (default: bank transfer).
    const method = payMethod || "bank_transfer";
    let paidCount = 0;
    let skippedCount = 0;
    let unbookedCount = 0;
    for (const bill of filtered.filter((b) => selectedIds.has(b.id))) {
      const total = Number(bill.total_amount ?? bill.amount ?? 0);
      const balance = total - Number(bill.paid_amount ?? 0);
      if (balance <= 0) continue;
      // A bill not in the books needs its expense account chosen first.
      if (inBooks !== null && !inBooks.has(bill.id)) {
        unbookedCount += 1;
        continue;
      }
      try {
        await payBill(bill, balance, method, crypto.randomUUID());
      } catch (err) {
        // Skip (don't mark paid) any bill whose payment fails, e.g. a
        // missing exchange rate or Payable account for its currency.
        console.error("[runPayBatch]", bill.id, err);
        skippedCount += 1;
        continue;
      }
      await AuditTrailService.log({
        user_id: user?.id,
        module: "finance",
        action: "update",
        entity_type: "payment",
        entity_id: bill.id,
        new_value: { amount: balance, method, batch: true },
        description: `Batch pay ${fmt(balance, bill.currency)} for ${bill.vendor ?? bill.customer_name}`,
      });
      paidCount += 1;
    }
    toast({
      variant: paidCount > 0 ? "success" : "default",
      title: "Pay run complete",
      description: `${paidCount} bill(s) settled.${skippedCount ? ` ${skippedCount} skipped — check console for errors.` : ""}${unbookedCount ? ` ${unbookedCount} not in the books yet — use "Record in books" first.` : ""}`,
    });
    setSelectedIds(new Set());
    loadBills();
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const filterChips: { key: FilterKey; label: string; count: number; tone: string }[] = [
    { key: "all", label: "All", count: bills.length, tone: "border-border bg-card text-foreground" },
    { key: "open", label: "Open", count: kpis.openCount, tone: "border-warning/20 bg-warning/10 text-warning" },
    { key: "due_this_week", label: "Due ≤ 7d", count: kpis.dueThisWeekCount, tone: "border-info/20 bg-info/10 text-info" },
    { key: "overdue", label: "Overdue", count: kpis.overdueCount, tone: "border-destructive/20 bg-destructive/10 text-destructive" },
    { key: "paid", label: "Paid", count: kpis.paidCount, tone: "border-success/20 bg-success/10 text-success" },
  ];

  return (
    <div className="space-y-6 pb-8 pb-safe-bottom">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="text-[10px] font-black text-warning uppercase tracking-widest px-2 py-0.5 bg-warning/10 rounded-full">Accounts Payable</span>
            <Link href="/finance" className="text-[10px] text-muted-foreground hover:text-foreground flex items-center gap-0.5">
              Finance <ChevronRight className="w-3 h-3" />
            </Link>
          </div>
          <h1 className="text-xl sm:text-2xl font-black text-foreground">Vendor Bills</h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
            {kpis.openCount} open · {kpis.overdueCount} overdue · {kpis.dueThisWeekCount} due ≤ 7d
            {currencies.length > 0 && (
              <>
                {" — "}
                {currencies.map((c) => fmt(summaryByCcy[c].totalOutstanding, c)).join(" · ")}
              </>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={loadBills} className="h-9 gap-2">
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </Button>
          <Button size="sm" className="h-9 gap-2 bg-warning hover:bg-warning/90 text-warning-foreground" onClick={() => setCreating(true)}>
            <Plus className="w-3.5 h-3.5" /> Enter Bill
          </Button>
        </div>
      </div>

      {/* Aging strip — per currency */}
      {currencies.length === 0 ? null : currencies.map((cur) => {
        const s = summaryByCcy[cur];
        const dueWeek = dueThisWeekByCcy[cur] ?? 0;
        return (
          <div key={`strip-${cur}`} className="bg-card border border-border rounded-2xl p-5">
            <div className="flex items-baseline justify-between mb-4">
              <div className="flex items-baseline gap-2 flex-wrap">
                <span className="text-[10px] font-black uppercase tracking-widest px-2 py-0.5 rounded-full bg-muted text-foreground">{cur}</span>
                <h2 className="text-sm font-black text-foreground">Payables aging</h2>
                <span className="text-xs text-muted-foreground">{fmt(s.totalOutstanding, cur)} · {fmt(s.totalOverdue, cur)} overdue · {fmt(dueWeek, cur)} due ≤ 7d</span>
              </div>
              <Link href="/finance/reports/aging-report" className="text-xs font-bold text-primary hover:text-primary/70 flex items-center gap-1">
                Full report <ChevronRight className="w-3.5 h-3.5" />
              </Link>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
              {AGING_BUCKETS.map((b) => (
                <div key={b.key} className={cn("rounded-xl border p-4", b.color)}>
                  <p className={cn("text-[10px] font-black uppercase tracking-widest", b.textColor)}>{b.label}</p>
                  <p className="text-lg font-black text-foreground mt-1">{fmt(s.totals[b.key], cur)}</p>
                  <p className="text-[10px] text-muted-foreground mt-0.5">{s.counts[b.key]} bill{s.counts[b.key] === 1 ? "" : "s"}</p>
                </div>
              ))}
            </div>
          </div>
        );
      })}

      {/* Filter chips + search + pay run */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {filterChips.map((c) => (
            <button
              key={c.key}
              onClick={() => setFilter(c.key)}
              className={cn(
                "flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-bold transition-colors",
                filter === c.key ? "border-primary bg-primary/10 text-primary shadow-sm" : c.tone,
              )}
            >
              {c.label}
              <span className="text-[10px] font-black bg-background/60 rounded-full px-1.5">{c.count}</span>
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 w-full sm:w-auto">
          {selectedIds.size > 0 && (
            <Button size="sm" onClick={runPayBatch} className="h-8 gap-1 bg-success hover:bg-success/90 text-success-foreground">
              <Wallet className="w-3.5 h-3.5" /> Pay {selectedIds.size} · {selectedTotalLabel}
            </Button>
          )}
          <div className="relative w-full sm:w-64">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input placeholder="Search vendor, bill #…" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9 h-9" />
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="bg-card border border-border rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-muted/40 border-b border-border">
              <tr className="text-left text-[10px] font-black uppercase tracking-widest text-muted-foreground">
                <th className="px-4 py-3 w-8"></th>
                <th className="px-4 py-3">Bill #</th>
                <th className="px-4 py-3">Vendor</th>
                <th className="px-4 py-3">Due</th>
                <th className="px-4 py-3">Aging</th>
                <th className="px-4 py-3 text-right">Total</th>
                <th className="px-4 py-3 text-right">Paid</th>
                <th className="px-4 py-3 text-right">Balance</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 w-40"></th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={10} className="text-center py-16 text-muted-foreground"><Loader2 className="w-6 h-6 animate-spin mx-auto mb-2" /> Loading…</td></tr>
              ) : filtered.length === 0 ? (
                <tr><td colSpan={10} className="text-center py-16 text-muted-foreground"><Building2 className="w-8 h-8 mx-auto mb-2 opacity-40" /> No bills match the current filter.</td></tr>
              ) : filtered.map((bill) => {
                const total = Number(bill.total_amount ?? bill.amount ?? 0);
                const paid = Number(bill.paid_amount ?? 0);
                const balance = total - paid;
                const overdue = isOpenForAging(bill.status) && daysOverdue(bill.due_date) > 0;
                const bucket = bucketFor(bill.due_date);
                const bucketMeta = AGING_BUCKETS.find((b) => b.key === bucket);
                const badgeStatus = overdue ? "overdue" : bill.status ?? "pending";
                const selectable = isOpenForAging(bill.status);
                return (
                  <tr key={bill.id} className="border-b border-border hover:bg-muted/40 transition-colors">
                    <td className="px-4 py-3">
                      <input
                        type="checkbox"
                        disabled={!selectable}
                        checked={selectedIds.has(bill.id)}
                        onChange={() => toggleSelect(bill.id)}
                        className="rounded border-border accent-primary"
                      />
                    </td>
                    <td className="px-4 py-3 font-mono text-xs font-black text-foreground">{bill.invoice_number}</td>
                    <td className="px-4 py-3 font-medium text-foreground">{bill.customer_name ?? bill.vendor ?? "—"}</td>
                    <td className={cn("px-4 py-3 text-xs", overdue ? "text-destructive font-bold" : "text-muted-foreground")}>
                      {bill.due_date ? new Date(bill.due_date).toLocaleDateString() : "—"}
                    </td>
                    <td className="px-4 py-3">
                      {isOpenForAging(bill.status) ? (
                        <span className={cn("text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full border", bucketMeta?.color, bucketMeta?.textColor)}>
                          {overdue && <Flame className="inline w-2.5 h-2.5 mr-1" />}
                          {bucketMeta?.label}
                        </span>
                      ) : (
                        <span className="text-[10px] text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-bold text-foreground">{fmt(total, bill.currency)}</td>
                    <td className="px-4 py-3 text-right text-success text-xs font-semibold">{paid > 0 ? fmt(paid, bill.currency) : "—"}</td>
                    <td className="px-4 py-3 text-right font-black text-foreground">{fmt(balance, bill.currency)}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-col items-start gap-1">
                        <Badge className={cn("text-[10px] uppercase font-black tracking-wider border", STATUS_BADGES[badgeStatus] ?? STATUS_BADGES.pending)}>
                          {badgeStatus}
                        </Badge>
                        {inBooks !== null && !inBooks.has(bill.id) && bill.status !== "cancelled" && (
                          <span className="text-[10px] font-bold text-destructive whitespace-nowrap">Not in books</span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5">
                      {inBooks !== null && !inBooks.has(bill.id) && bill.status !== "cancelled" && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8 text-xs whitespace-nowrap"
                          onClick={() => { setBooking(bill); setBookCode(bill.expense_account_code ?? ""); }}
                        >
                          Record in books
                        </Button>
                      )}
                      {bill.status !== "paid" && bill.status !== "cancelled" && (
                        <Button
                          size="sm"
                          className="h-8 gap-1 bg-success hover:bg-success/90 text-success-foreground text-xs"
                          onClick={() => { setPaying(bill); setPayAmount(String(balance)); }}
                        >
                          <CircleDollarSign className="w-3.5 h-3.5" /> Pay
                        </Button>
                      )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create modal */}
      {creating && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="w-full max-w-lg bg-card border border-border rounded-2xl shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <div>
                <h3 className="text-base font-black text-foreground">Enter Vendor Bill</h3>
                <p className="text-xs text-muted-foreground">Record a payable from a supplier</p>
              </div>
              <Button variant="ghost" size="icon" onClick={() => setCreating(false)}><X className="w-4 h-4" /></Button>
            </div>
            <div className="p-5 space-y-3">
              <div className="space-y-1">
                <Label className="text-xs">Vendor *</Label>
                <Input value={form.vendor} onChange={(e) => setForm({ ...form, vendor: e.target.value })} placeholder="e.g. Puma Energy" />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Bill Number</Label>
                <Input value={form.invoice_number} onChange={(e) => setForm({ ...form, invoice_number: e.target.value })} placeholder="Auto-generated if blank" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs">Amount *</Label>
                  <Input type="number" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Currency</Label>
                  <Select value={form.currency} onValueChange={(v) => setForm({ ...form, currency: v, expense_account_code: "" })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>{CURRENCIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs">Due Date *</Label>
                  <Input type="date" value={form.due_date} onChange={(e) => setForm({ ...form, due_date: e.target.value })} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Category</Label>
                  <Input value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="Fuel, parts, rent…" />
                </div>
              </div>
              {inBooks !== null && (
                <div className="space-y-1">
                  <Label className="text-xs">Expense account *</Label>
                  <AccountSelect value={form.expense_account_code} onChange={(v) => setForm({ ...form, expense_account_code: v })} currency={form.currency} />
                  <p className="text-[10px] text-muted-foreground">The bill is recorded in the books under this account (and Accounts Payable) as soon as it's saved.</p>
                </div>
              )}
              <div className="space-y-1">
                <Label className="text-xs">Description</Label>
                <Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} rows={3} placeholder="Reference number, PO, notes…" />
              </div>
            </div>
            <div className="flex justify-end gap-2 px-5 py-4 border-t border-border bg-muted/20">
              <Button variant="outline" onClick={() => setCreating(false)} disabled={submitting}>Cancel</Button>
              <Button onClick={saveBill} disabled={submitting} className="bg-warning hover:bg-warning/90 text-warning-foreground">
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4 mr-1" />} Save Bill
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Payment modal */}
      {paying && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="w-full max-w-md bg-card border border-border rounded-2xl shadow-2xl">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <div>
                <h3 className="text-base font-black text-foreground">Pay Vendor</h3>
                <p className="text-xs text-muted-foreground font-mono">{paying.invoice_number}</p>
              </div>
              <Button variant="ghost" size="icon" onClick={() => { setPaying(null); setPayExpenseCode(""); }}><X className="w-4 h-4" /></Button>
            </div>
            <div className="p-5 space-y-3">
              <div className="rounded-xl bg-muted/30 border border-border p-3 text-xs space-y-1">
                <div className="flex justify-between"><span className="text-muted-foreground">Vendor</span><span className="font-bold text-foreground">{paying.customer_name ?? paying.vendor}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Bill total</span><span className="text-foreground">{fmt(Number(paying.total_amount ?? paying.amount ?? 0), paying.currency)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Paid so far</span><span className="text-foreground">{fmt(Number(paying.paid_amount ?? 0), paying.currency)}</span></div>
                <div className="flex justify-between font-black text-foreground pt-1 border-t border-border"><span>Outstanding</span><span>{fmt(Number(paying.total_amount ?? paying.amount ?? 0) - Number(paying.paid_amount ?? 0), paying.currency)}</span></div>
              </div>
              {inBooks !== null && !inBooks.has(paying.id) && (
                <div className="space-y-1">
                  <Label className="text-xs">Expense account *</Label>
                  <AccountSelect value={payExpenseCode} onChange={setPayExpenseCode} currency={paying.currency} />
                  <p className="text-[10px] text-muted-foreground">This bill isn't in the books yet. It's recorded under this account first, then paid.</p>
                </div>
              )}
              <div className="space-y-1">
                <Label className="text-xs">Amount to pay</Label>
                <Input type="number" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Method</Label>
                <Select value={payMethod} onValueChange={setPayMethod}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="bank_transfer">Bank Transfer</SelectItem>
                    <SelectItem value="mobile_money">Mobile Money</SelectItem>
                    <SelectItem value="cash">Cash</SelectItem>
                    <SelectItem value="cheque">Cheque</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Pay From</Label>
                <Select value={payBankAccountId} onValueChange={setPayBankAccountId}>
                  <SelectTrigger><SelectValue placeholder="Select bank account" /></SelectTrigger>
                  <SelectContent>
                    {bankAccounts.map((a) => (
                      <SelectItem key={a.id} value={a.id}>{a.account_name} - {a.account_number} ({a.currency})</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="flex justify-end gap-2 px-5 py-4 border-t border-border bg-muted/20">
              <Button variant="outline" onClick={() => { setPaying(null); setPayExpenseCode(""); }}>Cancel</Button>
              <Button onClick={recordPayment} className="bg-success hover:bg-success/90 text-success-foreground gap-2">
                <CheckCircle2 className="w-4 h-4" /> Record Payment
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Record an older bill in the books */}
      {booking && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="w-full max-w-md bg-card border border-border rounded-2xl shadow-2xl">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <div>
                <h3 className="text-base font-black text-foreground">Record in books</h3>
                <p className="text-xs text-muted-foreground font-mono">{booking.invoice_number} · {booking.customer_name ?? booking.vendor}</p>
              </div>
              <Button variant="ghost" size="icon" onClick={() => setBooking(null)}><X className="w-4 h-4" /></Button>
            </div>
            <div className="p-5 space-y-3">
              <p className="text-xs text-muted-foreground">
                Records {fmt(Number(booking.total_amount ?? booking.amount ?? 0), booking.currency)} as a cost under the account below and as owed to the supplier (Accounts Payable). Payments already made on this bill then clear that amount.
              </p>
              <div className="space-y-1">
                <Label className="text-xs">Expense account *</Label>
                <AccountSelect value={bookCode} onChange={setBookCode} currency={booking.currency} />
              </div>
            </div>
            <div className="flex justify-end gap-2 px-5 py-4 border-t border-border bg-muted/20">
              <Button variant="outline" onClick={() => setBooking(null)} disabled={submitting}>Cancel</Button>
              <Button onClick={recordInBooks} disabled={submitting || !bookCode} className="gap-2">
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />} Record
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
