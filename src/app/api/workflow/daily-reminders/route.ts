import { NextRequest, NextResponse } from "next/server";
import { runDailyReminders } from "@/lib/workflow/daily-reminders";
import { apiErrorResponse, requireStaff } from "@/lib/api-auth";

export const dynamic = "force-dynamic";

// The managers who can already send these reminders by hand from the
// Compliance pages. The daily job runs it with CRON_SECRET.
const REMINDER_ROLES = ["CEO", "ADMIN", "OPERATOR", "HR"];

/**
 * POST /api/workflow/daily-reminders
 *
 * Vehicle and driver document expiry reminders, and one overdue-invoice
 * summary a day for finance. Safe to run more than once a day: a reminder
 * already sent in the last 3 days, or today's summary, is not sent again.
 */
export async function POST(req: NextRequest) {
  try {
    const ctx = await requireStaff(req, REMINDER_ROLES, { allowCron: true });
    const result = await runDailyReminders(ctx.admin);
    return NextResponse.json({ ok: result.errors.length === 0, ...result }, { status: result.errors.length ? 207 : 200 });
  } catch (err) {
    return apiErrorResponse(err, "Reminders failed");
  }
}
