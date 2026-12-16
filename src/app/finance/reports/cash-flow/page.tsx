"use client";

// Cash Flow from real bank and cash movements (bank_transactions).
//
// The old page treated recorded income minus every recorded expense (paid
// or not) as "operating cash", counted customer receipts as "financing",
// and read bank_accounts.balance instead of current_balance. Cash flow is
// about money that actually moved, so this reads the bank and mobile money
// movements themselves (credit = money in, debit = money out, the way
// post_bank_transaction and bank transfers write them), per account
// currency:
//   - moves between the company's own accounts are shown apart and left
//     out of the totals (they are not cash in or out of the business);
//   - investing: vehicle/asset purchases; financing: loans and capital;
//   - operating: everything else, broken down by what it was for.
// Opening cash = cash at the end date minus the period's net movement;
// cash at the end date = today's balances minus movements after it.

import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { ArrowDown, ArrowUp, Calendar, Download, FileText, Loader2, RefreshCw, Wallet, ArrowLeftRight } from "lucide-react";
import { CurrencyBadge, formatCurrency } from "@/components/ui/currency-badge";
import { sortCurrencyKeys } from "@/lib/finance/multi-currency";
import * as ExcelJS from "exceljs";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";

type Activity = "operating" | "investing" | "financing" | "transfer";

interface Txn {
  bank_account_id: string;
  transaction_date: string | null;
  transaction_type: string | null;
  reference_type: string | null;
  debit: number | null;
  credit: number | null;
  amount: number | null;
  currency: string | null;
}

const LINE_LABEL: Record<string, string> = {
  customer_receipts: "Received from customers",
  supplier_payments: "Paid to suppliers",
  payroll: "Salaries and allowances",
  cash_advances: "Cash advances and cash requests",
  petty_cash: "Petty cash",
  expenses: "Expenses paid",
  reversals: "Reversed payments",
  other_in: "Other money in",
  other_out: "Other money out",
  assets: "Vehicles and other assets",
  loans: "Loans and capital",
  transfers: "Moved between own accounts",
};

function netOf(t: Txn): number {
  const credit = Number(t.credit) || 0;
  const debit = Number(t.debit) || 0;
  if (credit || debit) return credit - debit;
  // Rows without debit/credit: sign the amount from the type.
  const amt = Number(t.amount) || 0;
  return /out|withdraw|payment|expense|disburse/i.test(t.transaction_type ?? "") ? -amt : amt;
}

function classify(t: Txn, net: number): { activity: Activity; line: string } {
  const type = (t.transaction_type ?? "").toLowerCase();
  const ref = (t.reference_type ?? "").toLowerCase();
  if (type.startsWith("transfer") || ref === "bank_transfer") return { activity: "transfer", line: "transfers" };
  if (/loan|capital|dividend|equity/.test(type + " " + ref)) return { activity: "financing", line: "loans" };
  if (/asset|vehicle_acquisition|vehicle_purchase/.test(type + " " + ref)) return { activity: "investing", line: "assets" };
  if (type === "payment_reversal" || type === "reversal") return { activity: "operating", line: "reversals" };
  if (ref === "customer" || type === "invoice_payment" || (ref === "invoice" && net > 0)) return { activity: "operating", line: "customer_receipts" };
  if (ref === "vendor_bill" || (ref === "invoice" && net < 0)) return { activity: "operating", line: "supplier_payments" };
  if (ref === "payroll" || /salary|payroll|allowance/.test(type)) return { activity: "operating", line: "payroll" };
  if (ref === "cash_request" || type.startsWith("cash_advance")) return { activity: "operating", line: "cash_advances" };
  if (ref === "petty_cash" || type.startsWith("petty_cash")) return { activity: "operating", line: "petty_cash" };
  if (ref === "expense") return { activity: "operating", line: "expenses" };
  return { activity: "operating", line: net >= 0 ? "other_in" : "other_out" };
}

interface Flow {
  lines: Record<string, number>;
  operating: number;
  investing: number;
  financing: number;
  transfers: number;
  net: number; // operating + investing + financing + transfers (transfers net to ~0 within a currency)
  opening: number;
  closing: number;
  accounts: number;
}

const PAGE = 1000;
const today = () => new Date().toISOString().slice(0, 10);

export default function CashFlowPage() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [txns, setTxns] = useState<Txn[]>([]);
  const [accounts, setAccounts] = useState<{ id: string; currency: string | null; current_balance: number | null }[]>([]);
  const [startDate, setStartDate] = useState(() => new Date(new Date().getFullYear(), 0, 1).toISOString().slice(0, 10));
  const [endDate, setEndDate] = useState(today);

  const load = async () => {
    setLoading(true);
    try {
      // Everything from the start date on: the period itself, plus later
      // movements to work back from today's balance to the end date.
      const all: Txn[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await supabase
          .from("bank_transactions")
          .select("id, bank_account_id, transaction_date, transaction_type, reference_type, debit, credit, amount, currency")
          .gte("transaction_date", startDate)
          .order("id")
          .range(from, from + PAGE - 1);
        if (error) throw error;
        all.push(...((data ?? []) as Txn[]));
        if (!data || data.length < PAGE) break;
      }
      const { data: banks, error: bankErr } = await supabase.from("bank_accounts").select("id, currency, current_balance");
      if (bankErr) throw bankErr;
      setTxns(all);
      setAccounts(banks ?? []);
    } catch (err: any) {
      console.error("[cash-flow]", err);
      toast({ title: "Couldn't load bank movements", description: err?.message ?? String(err), variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [startDate]);

  const flows = useMemo(() => {
    const currencyOfAccount = new Map(accounts.map((a) => [a.id, (a.currency ?? "TZS").toUpperCase()]));
    const out: Record<string, Flow> = {};
    const get = (cur: string) => (out[cur] ??= { lines: {}, operating: 0, investing: 0, financing: 0, transfers: 0, net: 0, opening: 0, closing: 0, accounts: 0 });

    for (const a of accounts) {
      const f = get((a.currency ?? "TZS").toUpperCase());
      f.closing += Number(a.current_balance) || 0; // today's balance for now
      f.accounts += 1;
    }
    const end = endDate || today();
    for (const t of txns) {
      const cur = (t.currency ?? currencyOfAccount.get(t.bank_account_id) ?? "TZS").toUpperCase();
      const f = get(cur);
      const net = netOf(t);
      const d = (t.transaction_date ?? "").slice(0, 10);
      if (d > end) { f.closing -= net; continue; } // after the period: undo it
      const { activity, line } = classify(t, net);
      f.lines[line] = (f.lines[line] ?? 0) + net;
      if (activity === "transfer") f.transfers += net;
      else f[activity] += net;
    }
    for (const f of Object.values(out)) {
      f.net = f.operating + f.investing + f.financing + f.transfers;
      f.opening = f.closing - f.net;
    }
    for (const [cur, f] of Object.entries(out)) {
      if (!f.accounts && !Object.keys(f.lines).length) delete out[cur];
    }
    return out;
  }, [txns, accounts, endDate]);

  const currencies = sortCurrencyKeys(Object.keys(flows));

  const rowsFor = (f: Flow): [string, string, number][] => {
    const lines = (activity: Activity) =>
      Object.entries(f.lines)
        .filter(([line]) => (activity === "operating" ? !["assets", "loans", "transfers"].includes(line) : activity === "investing" ? line === "assets" : activity === "financing" ? line === "loans" : line === "transfers"))
        .map(([line, v]): [string, string, number] => [activity, LINE_LABEL[line] ?? line, v]);
    return [
      ["", "Cash at start", f.opening],
      ...lines("operating"),
      ["operating", "Net cash from operations", f.operating],
      ...lines("investing"),
      ["investing", "Net cash from investing", f.investing],
      ...lines("financing"),
      ["financing", "Net cash from financing", f.financing],
      ...lines("transfer"),
      ["", "Cash at end", f.closing],
    ];
  };

  const exportExcel = async () => {
    const wb = new ExcelJS.Workbook();
    for (const cur of currencies) {
      const ws = wb.addWorksheet(cur);
      ws.columns = [{ header: "Activity", key: "a", width: 14 }, { header: "Line", key: "l", width: 40 }, { header: "Amount", key: "v", width: 20 }];
      ws.addRows(rowsFor(flows[cur]).map(([a, l, v]) => ({ a, l, v: Math.round(v * 100) / 100 })));
      ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
      ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0369A1" } };
    }
    const buffer = await wb.xlsx.writeBuffer();
    const url = URL.createObjectURL(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `cash-flow-${startDate}-to-${endDate}.xlsx`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportPDF = () => {
    const doc = new jsPDF();
    doc.setFontSize(18);
    doc.text("Cash Flow", 14, 22);
    doc.setFontSize(11);
    doc.text(`${startDate} to ${endDate}`, 14, 30);
    let y = 38;
    for (const cur of currencies) {
      doc.setFontSize(13);
      doc.text(cur, 14, y);
      autoTable(doc, { startY: y + 4, head: [["Activity", "Line", "Amount"]], body: rowsFor(flows[cur]).map(([a, l, v]) => [a, l, formatCurrency(v, cur)]), theme: "grid", headStyles: { fillColor: [3, 105, 161] } });
      y = (doc as any).lastAutoTable.finalY + 12;
    }
    doc.save(`cash-flow-${startDate}-to-${endDate}.pdf`);
  };

  const Amount = ({ v, cur, strong }: { v: number; cur: string; strong?: boolean }) => (
    <span className={`tabular-nums ${strong ? "font-bold" : ""} ${v < 0 ? "text-red-700 dark:text-red-400" : v > 0 ? "text-emerald-700 dark:text-emerald-400" : ""}`}>
      {formatCurrency(v, cur)}
    </span>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Cash Flow</h1>
          <p className="text-muted-foreground">Money that actually moved through the bank and mobile money accounts.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" className="gap-2" onClick={exportExcel} disabled={!currencies.length}><Download className="size-4" />Excel</Button>
          <Button variant="outline" className="gap-2" onClick={exportPDF} disabled={!currencies.length}><FileText className="size-4" />PDF</Button>
        </div>
      </div>

      <Card className="border border-border">
        <CardContent className="py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <Calendar className="size-4" />
            <Input type="date" value={startDate} max={endDate} onChange={(e) => setStartDate(e.target.value)} className="h-8 w-40" />
            to
            <Input type="date" value={endDate} min={startDate} max={today()} onChange={(e) => setEndDate(e.target.value)} className="h-8 w-40" />
          </div>
          <Button variant="outline" size="sm" onClick={load} disabled={loading}>
            {loading ? <Loader2 className="size-4 mr-2 animate-spin" /> : <RefreshCw className="size-4 mr-2" />}Refresh
          </Button>
        </CardContent>
      </Card>

      {loading ? (
        <div className="flex justify-center py-16"><Loader2 className="size-6 animate-spin text-muted-foreground" /></div>
      ) : currencies.length === 0 ? (
        <Card><CardContent className="py-12 text-center text-muted-foreground">No bank accounts or movements in this period.</CardContent></Card>
      ) : (
        currencies.map((cur) => {
          const f = flows[cur];
          return (
            <Card key={cur} className="border border-border">
              <CardHeader className="bg-muted/50">
                <CardTitle className="text-lg flex items-center gap-3"><Wallet className="size-5" /><CurrencyBadge currency={cur} />
                  <Badge variant="outline" className="font-normal">{f.accounts} account{f.accounts === 1 ? "" : "s"}</Badge>
                </CardTitle>
              </CardHeader>
              <CardContent className="pt-6 space-y-6">
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                  {[
                    { label: "Cash at start", v: f.opening, icon: Wallet },
                    { label: "From operations", v: f.operating, icon: f.operating >= 0 ? ArrowUp : ArrowDown },
                    { label: "Investing + financing", v: f.investing + f.financing, icon: ArrowLeftRight },
                    { label: "Cash at end", v: f.closing, icon: Wallet },
                  ].map((k) => (
                    <Card key={k.label}>
                      <CardHeader className="pb-2"><CardTitle className="text-sm font-medium flex items-center gap-2"><k.icon className="size-4" />{k.label}</CardTitle></CardHeader>
                      <CardContent><p className="text-xl font-bold"><Amount v={k.v} cur={cur} /></p></CardContent>
                    </Card>
                  ))}
                </div>
                <Table>
                  <TableHeader><TableRow><TableHead>Line</TableHead><TableHead className="text-right">Amount</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {rowsFor(f).map(([activity, label, v], i) => {
                      const total = label.startsWith("Net cash") || label.startsWith("Cash at");
                      return (
                        <TableRow key={i} className={total ? "bg-muted/40" : ""}>
                          <TableCell className={total ? "font-semibold" : "pl-8"}>
                            {label}
                            {activity === "transfer" && <span className="ml-2 text-xs text-muted-foreground">(not counted: own money)</span>}
                          </TableCell>
                          <TableCell className="text-right"><Amount v={v} cur={cur} strong={total} /></TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          );
        })
      )}
    </div>
  );
}
