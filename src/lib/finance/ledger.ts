import { supabase } from "@/lib/supabase";
import { normalizeCurrency } from "@/lib/finance/multi-currency";

/**
 * Every journal line, for the ledger-based reports (Trial Balance, Profit &
 * Loss, Balance Sheet).
 *
 * Supabase returns at most 1,000 rows per request unless asked for more, and
 * these reports used to make a single request, so once the ledger passed
 * 1,000 lines the reports silently left the rest out. This reads page by
 * page until everything is loaded.
 *
 * Amounts are journal_entry_lines.debit_amount / credit_amount (the columns
 * every posting function writes). Currency is the line's own currency, then
 * the entry's.
 */
export interface LedgerLine {
  account_code: string;
  debit: number;
  credit: number;
  currency: string;
  entry_date: string | null;
  posted: boolean;
}

const PAGE = 1000;

export async function fetchAllLedgerLines(): Promise<LedgerLine[]> {
  const out: LedgerLine[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("journal_entry_lines")
      .select("id, account_code, debit_amount, credit_amount, currency, journal_entries(entry_date, date, status, is_posted, currency)")
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) throw error;
    for (const l of (data ?? []) as any[]) {
      const je = Array.isArray(l.journal_entries) ? l.journal_entries[0] : l.journal_entries;
      if (!l.account_code) continue;
      out.push({
        account_code: l.account_code,
        debit: Number(l.debit_amount) || 0,
        credit: Number(l.credit_amount) || 0,
        currency: normalizeCurrency(l.currency ?? je?.currency),
        entry_date: je?.entry_date ?? je?.date ?? null,
        posted: je ? je.status === "posted" || je.is_posted === true : false,
      });
    }
    if (!data || data.length < PAGE) break;
  }
  return out;
}

/** Inclusive day range check on a YYYY-MM-DD (or ISO) date; open ends allowed. */
export function inRange(date: string | null, from?: string | null, to?: string | null): boolean {
  if (!date) return !from; // undated lines only count for "from the beginning"
  const d = date.slice(0, 10);
  if (from && d < from) return false;
  if (to && d > to) return false;
  return true;
}

export type LedgerSection = "asset" | "liability" | "equity" | "revenue" | "expense" | "unknown";

/** Account category (ASSETS, LIABILITIES, EQUITY, REVENUE, COST_OF_SALES, OPERATING_EXPENSES, OTHER_EXPENSES). */
export function sectionOf(category?: string | null): LedgerSection {
  const c = (category ?? "").toUpperCase();
  if (c.startsWith("ASSET")) return "asset";
  if (c.startsWith("LIAB")) return "liability";
  if (c.startsWith("EQUITY") || c.includes("CAPITAL")) return "equity";
  if (c.startsWith("REVENUE") || c.includes("INCOME")) return "revenue";
  if (c.includes("EXPENSE") || c.includes("COST")) return "expense";
  return "unknown";
}
