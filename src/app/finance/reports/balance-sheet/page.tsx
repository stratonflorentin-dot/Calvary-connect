"use client";

// Balance Sheet from the general ledger.
//
// The old page added up bank_accounts.balance, invoices of type "AR"/"AP"
// (the real types are receivable/payable, so both were always 0), unpaid
// expenses as "accrued expenses", and income minus unpaid expenses as
// "retained earnings". None of it came from the books, so it never balanced
// and never matched the Trial Balance.
//
// Now every figure is the balance of a Chart of Accounts account from posted
// journal lines up to the "as of" date, per currency (accounts are
// per-currency, so currencies are never added together):
//   Assets = Liabilities + Equity + profit not yet closed to equity
// (profit = revenue - costs over all posted entries up to the date).

import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { Building2, Calendar, CheckCircle2, Download, FileText, Loader2, RefreshCw, Scale, TrendingUp, Wallet, AlertTriangle } from "lucide-react";
import { CurrencyBadge, formatCurrency } from "@/components/ui/currency-badge";
import { sortCurrencyKeys } from "@/lib/finance/multi-currency";
import { fetchAllLedgerLines, inRange, sectionOf, type LedgerLine } from "@/lib/finance/ledger";
import * as ExcelJS from "exceljs";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";

interface Account { code: string; name: string; category: string | null; currency: string | null }
interface Row { code: string; name: string; amount: number }
interface Sheet {
  assets: Row[];
  liabilities: Row[];
  equity: Row[];
  profit: number;
  totalAssets: number;
  totalLiabilities: number;
  totalEquity: number; // equity accounts + profit not yet closed
  difference: number; // assets - (liabilities + equity); 0 when the books balance
}

const today = () => new Date().toISOString().slice(0, 10);

function buildSheets(accounts: Account[], lines: LedgerLine[], asOf: string): Record<string, Sheet> {
  const byCode = new Map(accounts.map((a) => [a.code, a]));
  // currency -> code -> {debit, credit}
  const sums: Record<string, Map<string, { debit: number; credit: number }>> = {};
  for (const l of lines) {
    if (!l.posted || !inRange(l.entry_date, null, asOf)) continue;
    const m = (sums[l.currency] ??= new Map());
    const s = m.get(l.account_code) ?? { debit: 0, credit: 0 };
    s.debit += l.debit;
    s.credit += l.credit;
    m.set(l.account_code, s);
  }

  const out: Record<string, Sheet> = {};
  for (const [cur, m] of Object.entries(sums)) {
    const sheet: Sheet = { assets: [], liabilities: [], equity: [], profit: 0, totalAssets: 0, totalLiabilities: 0, totalEquity: 0, difference: 0 };
    for (const [code, s] of m) {
      const acc = byCode.get(code);
      const section = sectionOf(acc?.category);
      const name = acc?.name ?? `${code} (not in Chart of Accounts)`;
      const debitBal = s.debit - s.credit;
      if (section === "asset") sheet.assets.push({ code, name, amount: debitBal });
      else if (section === "liability") sheet.liabilities.push({ code, name, amount: -debitBal });
      else if (section === "equity") sheet.equity.push({ code, name, amount: -debitBal });
      else if (section === "revenue") sheet.profit += -debitBal;
      else if (section === "expense") sheet.profit -= debitBal;
      // Unknown category: shown with assets so nothing silently disappears.
      else sheet.assets.push({ code, name: `${name} (no category)`, amount: debitBal });
    }
    const keep = (rows: Row[]) => rows.filter((r) => Math.abs(r.amount) >= 0.005).sort((a, b) => a.code.localeCompare(b.code));
    sheet.assets = keep(sheet.assets);
    sheet.liabilities = keep(sheet.liabilities);
    sheet.equity = keep(sheet.equity);
    sheet.totalAssets = sheet.assets.reduce((t, r) => t + r.amount, 0);
    sheet.totalLiabilities = sheet.liabilities.reduce((t, r) => t + r.amount, 0);
    sheet.totalEquity = sheet.equity.reduce((t, r) => t + r.amount, 0) + sheet.profit;
    sheet.difference = sheet.totalAssets - (sheet.totalLiabilities + sheet.totalEquity);
    if (sheet.assets.length || sheet.liabilities.length || sheet.equity.length || Math.abs(sheet.profit) >= 0.005) out[cur] = sheet;
  }
  return out;
}

export default function BalanceSheetPage() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [lines, setLines] = useState<LedgerLine[]>([]);
  const [asOf, setAsOf] = useState(today);

  const load = async () => {
    setLoading(true);
    try {
      const [coa, ledger] = await Promise.all([
        supabase.from("accounts").select("code, name, category, currency"),
        fetchAllLedgerLines(),
      ]);
      if (coa.error) throw coa.error;
      setAccounts((coa.data ?? []) as Account[]);
      setLines(ledger);
    } catch (err: any) {
      console.error("[balance-sheet]", err);
      toast({ title: "Couldn't load the ledger", description: err?.message ?? String(err), variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const sheets = useMemo(() => buildSheets(accounts, lines, asOf || today()), [accounts, lines, asOf]);
  const currencies = sortCurrencyKeys(Object.keys(sheets));

  const sectionRows = (s: Sheet): [string, string, number][] => [
    ...s.assets.map((r): [string, string, number] => ["Assets", `${r.code} ${r.name}`, r.amount]),
    ["Assets", "Total assets", s.totalAssets],
    ...s.liabilities.map((r): [string, string, number] => ["Liabilities", `${r.code} ${r.name}`, r.amount]),
    ["Liabilities", "Total liabilities", s.totalLiabilities],
    ...s.equity.map((r): [string, string, number] => ["Equity", `${r.code} ${r.name}`, r.amount]),
    ["Equity", "Profit not yet closed to equity", s.profit],
    ["Equity", "Total equity", s.totalEquity],
    ["", "Total liabilities and equity", s.totalLiabilities + s.totalEquity],
  ];

  const exportExcel = async () => {
    const wb = new ExcelJS.Workbook();
    for (const cur of currencies) {
      const sheet = wb.addWorksheet(cur);
      sheet.columns = [
        { header: "Section", key: "section", width: 14 },
        { header: "Line", key: "line", width: 44 },
        { header: "Amount", key: "amount", width: 20 },
      ];
      sheet.addRows(sectionRows(sheets[cur]).map(([section, line, amount]) => ({ section, line, amount: Math.round(amount * 100) / 100 })));
      sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
      sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0369A1" } };
    }
    const buffer = await wb.xlsx.writeBuffer();
    const url = URL.createObjectURL(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `balance-sheet-${asOf}.xlsx`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportPDF = () => {
    const doc = new jsPDF();
    doc.setFontSize(18);
    doc.text("Balance Sheet", 14, 22);
    doc.setFontSize(11);
    doc.text(`As of ${asOf}`, 14, 30);
    let y = 38;
    for (const cur of currencies) {
      doc.setFontSize(13);
      doc.text(cur, 14, y);
      autoTable(doc, {
        startY: y + 4,
        head: [["Section", "Line", "Amount"]],
        body: sectionRows(sheets[cur]).map(([s, l, a]) => [s, l, formatCurrency(a, cur)]),
        theme: "grid",
        headStyles: { fillColor: [3, 105, 161] },
      });
      y = (doc as any).lastAutoTable.finalY + 12;
    }
    doc.save(`balance-sheet-${asOf}.pdf`);
  };

  const Section = ({ title, icon: Icon, rows, total, cur, extra }: { title: string; icon: any; rows: Row[]; total: number; cur: string; extra?: Row }) => (
    <Card className="border border-border">
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-2"><Icon className="size-4" />{title}</CardTitle>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow><TableHead>Account</TableHead><TableHead className="text-right">Amount</TableHead></TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 && !extra && (
              <TableRow><TableCell colSpan={2} className="text-muted-foreground text-sm">Nothing posted</TableCell></TableRow>
            )}
            {rows.map((r) => (
              <TableRow key={r.code}>
                <TableCell><span className="font-mono text-xs text-muted-foreground mr-2">{r.code}</span>{r.name}</TableCell>
                <TableCell className="text-right tabular-nums">{formatCurrency(r.amount, cur)}</TableCell>
              </TableRow>
            ))}
            {extra && (
              <TableRow>
                <TableCell className="italic">{extra.name}</TableCell>
                <TableCell className="text-right tabular-nums italic">{formatCurrency(extra.amount, cur)}</TableCell>
              </TableRow>
            )}
            <TableRow className="bg-muted/40">
              <TableCell className="font-semibold">Total {title.toLowerCase()}</TableCell>
              <TableCell className="text-right font-bold tabular-nums">{formatCurrency(total, cur)}</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Balance Sheet</h1>
          <p className="text-muted-foreground">From the general ledger: posted journal entries up to the date below.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" className="gap-2" onClick={exportExcel} disabled={!currencies.length}><Download className="size-4" />Excel</Button>
          <Button variant="outline" className="gap-2" onClick={exportPDF} disabled={!currencies.length}><FileText className="size-4" />PDF</Button>
        </div>
      </div>

      <Card className="border border-border">
        <CardContent className="py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <Calendar className="size-4" />
            As of
            <Input type="date" value={asOf} max={today()} onChange={(e) => setAsOf(e.target.value)} className="h-8 w-44" />
          </label>
          <Button variant="outline" size="sm" onClick={load} disabled={loading}>
            {loading ? <Loader2 className="size-4 mr-2 animate-spin" /> : <RefreshCw className="size-4 mr-2" />}Refresh
          </Button>
        </CardContent>
      </Card>

      {loading ? (
        <div className="flex justify-center py-16"><Loader2 className="size-6 animate-spin text-muted-foreground" /></div>
      ) : currencies.length === 0 ? (
        <Card><CardContent className="py-12 text-center text-muted-foreground">No posted journal entries up to {asOf}.</CardContent></Card>
      ) : (
        currencies.map((cur) => {
          const s = sheets[cur];
          const balanced = Math.abs(s.difference) < 0.5;
          return (
            <Card key={cur} className="border border-border">
              <CardHeader className="bg-muted/50">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-lg flex items-center gap-3"><Scale className="size-5" /><CurrencyBadge currency={cur} /></CardTitle>
                  {balanced ? (
                    <Badge variant="outline" className="gap-1 text-success border-success/40"><CheckCircle2 className="size-3.5" />Balances</Badge>
                  ) : (
                    <Badge variant="outline" className="gap-1 text-destructive border-destructive/40">
                      <AlertTriangle className="size-3.5" />Out by {formatCurrency(s.difference, cur)}
                    </Badge>
                  )}
                </div>
                {!balanced && (
                  <p className="text-xs text-muted-foreground mt-2">
                    Assets don&apos;t equal liabilities plus equity in {cur}. Usually an entry posted with lines in two currencies, or a line on an account with no category. Check the Trial Balance for {cur}.
                  </p>
                )}
              </CardHeader>
              <CardContent className="pt-6 space-y-6">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {[
                    { label: "Total assets", value: s.totalAssets, icon: Wallet, tone: "text-emerald-700 dark:text-emerald-400" },
                    { label: "Total liabilities", value: s.totalLiabilities, icon: Building2, tone: "text-red-700 dark:text-red-400" },
                    { label: "Total equity", value: s.totalEquity, icon: TrendingUp, tone: "text-blue-700 dark:text-blue-400" },
                  ].map((k) => (
                    <Card key={k.label}>
                      <CardHeader className="pb-2"><CardTitle className="text-sm font-medium flex items-center gap-2"><k.icon className="size-4" />{k.label}</CardTitle></CardHeader>
                      <CardContent><p className={`text-2xl font-bold tabular-nums ${k.tone}`}>{formatCurrency(k.value, cur)}</p></CardContent>
                    </Card>
                  ))}
                </div>
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <Section title="Assets" icon={Wallet} rows={s.assets} total={s.totalAssets} cur={cur} />
                  <div className="space-y-6">
                    <Section title="Liabilities" icon={Building2} rows={s.liabilities} total={s.totalLiabilities} cur={cur} />
                    <Section title="Equity" icon={TrendingUp} rows={s.equity} total={s.totalEquity} cur={cur}
                      extra={{ code: "", name: "Profit not yet closed to equity", amount: s.profit }} />
                  </div>
                </div>
              </CardContent>
            </Card>
          );
        })
      )}
    </div>
  );
}
