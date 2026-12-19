/**
 * Preventive maintenance scheduler.
 *
 * Scans the fleet and opens a maintenance_requests row for any vehicle whose
 * `next_maintenance_due` date has arrived or whose mileage has passed a
 * service interval, provided there isn't already an open request for that
 * vehicle.
 *
 * Runs are idempotent: an already-open `requested`/`scheduled`/`in_progress`
 * record for the vehicle blocks a duplicate from being created.
 */

import { supabase } from "@/lib/supabase";

/** Default km interval between preventive services when the vehicle doesn't declare one. */
const DEFAULT_SERVICE_INTERVAL_KM = 10_000;
/** How many days *before* next_maintenance_due to open the ticket. */
const LEAD_DAYS = 5;

interface Vehicle {
  id: string;
  plate_number?: string;
  make?: string;
  model?: string;
  mileage?: number;
  last_service_mileage?: number;
  next_maintenance_due?: string | null;
  service_interval_km?: number | null;
}

interface OpenRequest {
  vehicle_id: string;
}

export interface ScheduleResult {
  scanned: number;
  created: number;
  skipped: number;
  createdIds: string[];
  errors: string[];
}

function daysUntil(date: string | Date): number {
  const d = new Date(date).getTime();
  return (d - Date.now()) / (1000 * 60 * 60 * 24);
}

/**
 * Decide whether a vehicle needs a preventive maintenance ticket right now.
 * Returns a short reason string when it does, or null when it does not.
 */
function reasonToSchedule(v: Vehicle): string | null {
  if (v.next_maintenance_due) {
    const days = daysUntil(v.next_maintenance_due);
    if (days <= LEAD_DAYS) {
      return days < 0
        ? `Service overdue by ${Math.abs(days).toFixed(0)} days`
        : `Service due in ${days.toFixed(0)} days`;
    }
  }
  if (v.mileage != null) {
    const interval = Number(v.service_interval_km ?? DEFAULT_SERVICE_INTERVAL_KM);
    const last = Number(v.last_service_mileage ?? 0);
    const since = v.mileage - last;
    if (since >= interval) {
      return `Mileage interval reached (${since.toLocaleString()} km since last service)`;
    }
  }
  return null;
}

export async function runPreventiveMaintenanceScheduler(
  actorId = "system",
  // The server route passes its service-role client: the shared browser
  // client has no session on the server, so its queries ran as "anon".
  db: typeof supabase = supabase,
): Promise<ScheduleResult> {
  const result: ScheduleResult = {
    scanned: 0,
    created: 0,
    skipped: 0,
    createdIds: [],
    errors: [],
  };

  const { data: vehicles, error: vErr } = await db.from("vehicles").select("*");
  if (vErr) {
    result.errors.push(`vehicles: ${vErr.message}`);
    return result;
  }

  const list = (vehicles ?? []) as Vehicle[];
  result.scanned = list.length;
  if (list.length === 0) return result;

  const { data: openRows, error: openErr } = await db
    .from("maintenance_records")
    .select("vehicle_id")
    .in("status", ["requested", "scheduled", "in_progress"]);
  if (openErr) result.errors.push(`open lookup: ${openErr.message}`);

  const alreadyOpen = new Set((openRows ?? []).map((r: OpenRequest) => r.vehicle_id));

  const rowsToInsert: any[] = [];
  const reasons: Record<string, string> = {};
  for (const v of list) {
    const reason = reasonToSchedule(v);
    if (!reason) {
      result.skipped += 1;
      continue;
    }
    if (alreadyOpen.has(v.id)) {
      result.skipped += 1;
      continue;
    }
    const record = {
      vehicle_id: v.id,
      title: `Preventive service — ${v.plate_number ?? v.id}`,
      description: reason,
      type: "preventive",
      priority: "medium",
      status: "requested",
      record_number: `PM-${Date.now().toString(36).toUpperCase()}-${v.id.slice(0, 4)}`,
      created_at: new Date().toISOString(),
    };
    reasons[record.record_number] = reason;
    rowsToInsert.push(record);
  }

  if (rowsToInsert.length === 0) return result;

  const { data: inserted, error: insertErr } = await db
    .from("maintenance_records")
    .insert(rowsToInsert)
    .select();
  if (insertErr) {
    result.errors.push(`insert: ${insertErr.message}`);
    return result;
  }

  result.created = inserted?.length ?? 0;
  result.createdIds = (inserted ?? []).map((r: any) => r.id);

  // Audit and notifications go through the same client as the inserts:
  // AuditTrailService and createNotification use the browser client, which
  // has no session on the server, so those writes were silently refused.
  // user_id holds a user id, so a scheduled run is logged without one.
  const auditUser = /^[0-9a-f-]{36}$/i.test(actorId) ? actorId : null;
  const { error: auditErr } = await db.from("audit_trail").insert(
    (inserted ?? []).map((r: any) => ({
      user_id: auditUser,
      module: "maintenance",
      action: "create",
      entity_type: "maintenance_request",
      entity_id: r.id,
      new_value: r,
      description: `Preventive maintenance auto-created${auditUser ? "" : " by the daily scan"}: ${r.description}`,
    })),
  );
  if (auditErr) result.errors.push(`audit: ${auditErr.message}`);

  try {
    const { data: managers } = await db.from("user_profiles").select("id").in("role", ["OPERATOR", "CEO", "ADMIN"]);
    if ((managers ?? []).length > 0 && result.created > 0) {
      const now = new Date().toISOString();
      await db.from("notifications").insert(
        (managers ?? []).map((m: { id: string }) => ({
          user_id: m.id,
          title: "Preventive maintenance queued",
          message: `${result.created} vehicle(s) now have preventive tickets awaiting scheduling.`,
          type: "warning",
          module: "maintenance",
          entity_type: "maintenance_request",
          action_url: "/maintenance",
          read: false,
          created_at: now,
        })),
      );
    }
  } catch {
    // Notification failure is non-fatal.
  }

  return result;
}
