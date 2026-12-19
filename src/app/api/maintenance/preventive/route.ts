import { NextRequest, NextResponse } from "next/server";
import { runPreventiveMaintenanceScheduler } from "@/lib/workflow/preventive-maintenance";
import { apiErrorResponse, requireStaff } from "@/lib/api-auth";

export const dynamic = "force-dynamic";

// Who may start a scan by hand (the Maintenance page's button). A scheduled
// job may also run it by presenting CRON_SECRET.
const SCAN_ROLES = ["CEO", "ADMIN", "OPERATOR", "MECHANIC"];

/**
 * POST /api/maintenance/preventive
 *
 * Runs the preventive maintenance scan and opens tickets for vehicles that
 * hit their date or mileage thresholds. Needs a signed-in CEO, admin,
 * operator or mechanic, or the CRON_SECRET. (It was open to anyone, and
 * also ran on GET, so a link preview or crawler could trigger it.)
 */
export async function POST(req: NextRequest) {
  try {
    const ctx = await requireStaff(req, SCAN_ROLES, { allowCron: true });
    const result = await runPreventiveMaintenanceScheduler(ctx.user?.id ?? "cron", ctx.admin);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return apiErrorResponse(err, "Scheduler failed");
  }
}
