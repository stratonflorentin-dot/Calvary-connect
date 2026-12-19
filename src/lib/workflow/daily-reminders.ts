import type { SupabaseClient } from "@supabase/supabase-js";
import { DRIVER_DOCUMENT_TYPES } from "@/lib/compliance/driver-documents";
import { DOC_TYPE_LABELS, daysRemaining, REMINDER_THRESHOLDS } from "@/lib/compliance/status";

/**
 * The reminders that used to need someone to press "Run reminders" on the
 * Compliance and Driver Compliance pages, plus a daily overdue-invoice
 * summary for finance. Run every morning by .github/workflows/daily-jobs.yml.
 *
 * notifications.module is NOT NULL (see migration 027), so every row sets it.
 * Messages are worded exactly as on those pages, and a message already sent
 * in the last 3 days is not sent again. A manual run and the daily run never
 * double up.
 */

const COMPLIANCE_MANAGERS = ["CEO", "ADMIN", "OPERATOR", "HR"];
const FINANCE_ROLES = ["CEO", "ADMIN", "ACCOUNTANT"];
const OPEN_INVOICE = ["sent", "partial", "overdue", "unpaid", "pending"];

export interface DailyRemindersResult {
  vehicleDocuments: number;
  driverDocuments: number;
  overdueInvoiceDigests: number;
  errors: string[];
}

const dueIn = (days: number) =>
  days < 0 ? `expired ${Math.abs(days)} day(s) ago` : days === 0 ? "expires today" : `expires in ${days} day(s)`;
const atThreshold = (days: number | null) =>
  days !== null && (days < 0 || (REMINDER_THRESHOLDS as readonly number[]).includes(days));

export async function runDailyReminders(db: SupabaseClient): Promise<DailyRemindersResult> {
  const result: DailyRemindersResult = { vehicleDocuments: 0, driverDocuments: 0, overdueInvoiceDigests: 0, errors: [] };

  const since = new Date(Date.now() - 3 * 86_400_000).toISOString();
  const { data: recent } = await db.from("notifications").select("message").eq("type", "compliance").gte("created_at", since);
  const alreadySent = new Set((recent ?? []).map((n: { message: string }) => n.message));

  const { data: managerRows } = await db.from("user_profiles").select("id").in("role", COMPLIANCE_MANAGERS);
  const managers = (managerRows ?? []).map((m: { id: string }) => m.id);

  const notify = async (userIds: Iterable<string>, title: string, message: string) => {
    const rows = Array.from(new Set(userIds)).map((user_id) => ({ user_id, type: "compliance", module: "compliance", title, message, read: false }));
    if (rows.length === 0) return false;
    const { error } = await db.from("notifications").insert(rows);
    if (error) {
      result.errors.push(`notify: ${error.message}`);
      return false;
    }
    alreadySent.add(message);
    return true;
  };

  // ── 1. Vehicle documents and insurance (same rows as Fleet > Compliance) ──
  try {
    const [{ data: vehicles }, { data: insurance }, { data: docs }] = await Promise.all([
      db.from("vehicles").select("id, plate_number"),
      db.from("truck_insurance").select("*"),
      db.from("vehicle_documents").select("*"),
    ]);
    const plate = new Map((vehicles ?? []).map((v: any) => [v.id, v.plate_number as string]));
    // A document that has been renewed is replaced by its renewal: don't nag about the old one.
    const renewed = new Set((docs ?? []).map((d: any) => d.renewed_from).filter(Boolean));
    const items = [
      ...(docs ?? [])
        .filter((d: any) => !renewed.has(d.id) && !["superseded", "renewed", "archived", "cancelled"].includes(String(d.status ?? "").toLowerCase()))
        .map((d: any) => ({
          label: (DOC_TYPE_LABELS as Record<string, string>)[d.doc_type ?? "other"] ?? "Document",
          plate: plate.get(d.vehicle_id) ?? "—",
          number: d.document_number ?? d.doc_name ?? null,
          expiry: d.expiry_date as string | null,
        })),
      ...(insurance ?? [])
        .filter((i: any) => !["cancelled", "renewed", "superseded"].includes(String(i.status ?? "").toLowerCase()))
        .map((i: any) => ({
          label: (DOC_TYPE_LABELS as Record<string, string>).insurance ?? "Insurance",
          plate: plate.get(i.vehicle_id) ?? "—",
          number: i.policy_number ?? i.tira_reference_number ?? null,
          expiry: i.expiry_date as string | null,
        })),
    ];
    for (const it of items) {
      const days = daysRemaining(it.expiry);
      if (!atThreshold(days)) continue;
      const message = `${it.label} for ${it.plate} (${it.number ?? "no ref"}) ${dueIn(days!)}`;
      if (alreadySent.has(message)) continue;
      if (await notify(managers, days! < 0 ? "Compliance document EXPIRED" : "Compliance renewal due", message)) {
        result.vehicleDocuments += 1;
      }
    }
  } catch (err) {
    result.errors.push(`vehicle documents: ${err instanceof Error ? err.message : String(err)}`);
  }

  // ── 2. Driver documents (same rows as HR > Driver Compliance) ──
  try {
    const { data: drivers } = await db
      .from("user_profiles")
      .select(`id, name, status, ${DRIVER_DOCUMENT_TYPES.map((d) => d.key).join(", ")}`)
      .eq("role", "DRIVER");
    for (const driver of (drivers ?? []) as any[]) {
      if (["deleted", "inactive", "suspended"].includes(String(driver.status ?? "").toLowerCase())) continue;
      for (const doc of DRIVER_DOCUMENT_TYPES) {
        const days = daysRemaining(driver[doc.key]);
        if (!atThreshold(days)) continue;
        const message = `${doc.label} for ${driver.name} ${dueIn(days!)}`;
        if (alreadySent.has(message)) continue;
        if (await notify([driver.id, ...managers], days! < 0 ? "Driver document EXPIRED" : "Driver document renewal due", message)) {
          result.driverDocuments += 1;
        }
      }
    }
  } catch (err) {
    result.errors.push(`driver documents: ${err instanceof Error ? err.message : String(err)}`);
  }

  // ── 3. One overdue-invoice summary a day for finance ──
  try {
    const today = new Date().toISOString().slice(0, 10);
    const { data: overdue } = await db
      .from("invoices")
      .select("total_amount, amount, paid_amount, currency, due_date")
      .neq("type", "payable")
      .in("status", OPEN_INVOICE)
      .lt("due_date", today);
    const byCcy = new Map<string, { n: number; owed: number }>();
    for (const inv of (overdue ?? []) as any[]) {
      const owed = Number(inv.total_amount ?? inv.amount ?? 0) - Number(inv.paid_amount ?? 0);
      if (owed <= 0.005) continue;
      const ccy = String(inv.currency || "TZS").toUpperCase();
      const t = byCcy.get(ccy) ?? { n: 0, owed: 0 };
      t.n += 1;
      t.owed += owed;
      byCcy.set(ccy, t);
    }
    if (byCcy.size > 0) {
      const count = Array.from(byCcy.values()).reduce((s, t) => s + t.n, 0);
      const amounts = Array.from(byCcy.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([ccy, t]) => `${ccy} ${Math.round(t.owed).toLocaleString("en-US")}`)
        .join(", ");
      const title = "Overdue customer invoices";
      const message = `${count} invoice(s) are past their due date: ${amounts} outstanding.`;
      const startOfDay = `${today}T00:00:00Z`;
      const { data: sentToday } = await db.from("notifications").select("user_id").eq("title", title).gte("created_at", startOfDay);
      const skip = new Set((sentToday ?? []).map((n: { user_id: string }) => n.user_id));
      const { data: finance } = await db.from("user_profiles").select("id").in("role", FINANCE_ROLES);
      const rows = (finance ?? [])
        .filter((u: { id: string }) => !skip.has(u.id))
        .map((u: { id: string }) => ({
          user_id: u.id, type: "warning", module: "finance", title, message,
          action_url: "/finance/reports/aging-report", read: false,
        }));
      if (rows.length > 0) {
        const { error } = await db.from("notifications").insert(rows);
        if (error) result.errors.push(`overdue digest: ${error.message}`);
        else result.overdueInvoiceDigests = rows.length;
      }
    }
  } catch (err) {
    result.errors.push(`overdue invoices: ${err instanceof Error ? err.message : String(err)}`);
  }

  return result;
}
