import { describe, it, expect } from "vitest";
import { runDailyReminders } from "@/lib/workflow/daily-reminders";

// A tiny stand-in for the Supabase client: supports the filters the
// reminder job uses and records every insert.
function fakeDb(tables: Record<string, any[]>) {
  const inserts: { table: string; rows: any[] }[] = [];
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    const q: any = {
      select: () => q,
      eq: (c: string, v: any) => ((rows = rows.filter((r) => r[c] === v)), q),
      neq: (c: string, v: any) => ((rows = rows.filter((r) => r[c] !== v)), q),
      in: (c: string, vs: any[]) => ((rows = rows.filter((r) => vs.includes(r[c]))), q),
      gte: (c: string, v: any) => ((rows = rows.filter((r) => r[c] >= v)), q),
      lt: (c: string, v: any) => ((rows = rows.filter((r) => r[c] < v)), q),
      insert: async (r: any) => {
        const list = Array.isArray(r) ? r : [r];
        inserts.push({ table, rows: list });
        (tables[table] ??= []).push(...list.map((x) => ({ ...x, created_at: new Date().toISOString() })));
        return { error: null };
      },
      then: (res: any) => res({ data: rows, error: null }),
    };
    return q;
  };
  return { db: { from } as any, inserts };
}

// Local calendar date, as daysRemaining() counts in local time.
const day = (offset: number) => {
  const d = new Date(Date.now() + offset * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

describe("runDailyReminders", () => {
  it("sends expiry reminders at thresholds, once, with module set, and one overdue digest per finance user", async () => {
    const tables: Record<string, any[]> = {
      user_profiles: [
        { id: "m1", role: "OPERATOR" },
        { id: "a1", role: "ACCOUNTANT" },
        { id: "d1", role: "DRIVER", name: "Juma", status: "active", license_expiry: day(7), medical_cert_expiry: day(45) },
        { id: "d2", role: "DRIVER", name: "Gone", status: "inactive", license_expiry: day(-1) },
      ],
      vehicles: [{ id: "v1", plate_number: "T 123 ABC" }],
      truck_insurance: [{ id: "i1", vehicle_id: "v1", policy_number: "POL-9", expiry_date: day(30), status: "active" }],
      vehicle_documents: [
        { id: "old", vehicle_id: "v1", doc_type: "road_license", document_number: "RL-1", expiry_date: day(-3) },
        { id: "new", vehicle_id: "v1", doc_type: "road_license", document_number: "RL-2", expiry_date: day(300), renewed_from: "old" },
      ],
      invoices: [
        { type: "receivable", status: "sent", currency: "TZS", total_amount: 1_180_000, paid_amount: 180_000, due_date: day(-10) },
        { type: "receivable", status: "partial", currency: "USD", total_amount: 500, paid_amount: 0, due_date: day(-2) },
        { type: "receivable", status: "sent", currency: "TZS", total_amount: 999, paid_amount: 0, due_date: day(5) },
        { type: "payable", status: "sent", currency: "TZS", total_amount: 50, paid_amount: 0, due_date: day(-5) },
      ],
      notifications: [],
    };
    const { db, inserts } = fakeDb(tables);
    const first = await runDailyReminders(db);

    expect(first.errors).toEqual([]);
    expect(first.vehicleDocuments).toBe(1); // insurance at 30 days; the renewed licence is skipped
    expect(first.driverDocuments).toBe(1); // licence at 7 days; 45 is not a threshold; inactive driver skipped
    expect(first.overdueInvoiceDigests).toBe(1); // the one accountant

    const all = inserts.flatMap((i) => i.rows);
    expect(all.every((r) => r.module)).toBe(true);
    const digest = all.find((r) => r.title === "Overdue customer invoices");
    expect(digest.message).toBe("2 invoice(s) are past their due date: TZS 1,000,000, USD 500 outstanding.");
    const licence = all.filter((r) => r.message === "Driving License for Juma expires in 7 day(s)");
    expect(licence.map((r) => r.user_id).sort()).toEqual(["d1", "m1"]);

    const second = await runDailyReminders(db);
    expect(second).toEqual({ vehicleDocuments: 0, driverDocuments: 0, overdueInvoiceDigests: 0, errors: [] });
  });
});
