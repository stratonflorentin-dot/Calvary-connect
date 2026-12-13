import { vehicleStatusBucket, type VehicleStatusBucket } from "@/lib/fleet/vehicle-status";

/**
 * Trip-readiness rating for the truck showroom, built only from columns the
 * vehicles table already has. A part with no data on file is `null` and is
 * left out of the overall score (and shown as "Not on file"), so a truck is
 * never rated on numbers we made up.
 *
 * Bands match VehicleHealthBadge: above 75 is good, 50-75 fair, below 50 poor.
 */
export interface RateableVehicle {
  status?: string | null;
  health_score?: number | null;
  insurance_expiry?: string | null;
  insuranceExpiry?: string | null;
  registration_expiry?: string | null;
  registrationExpiry?: string | null;
  road_license_expiry?: string | null;
  inspection_expiry?: string | null;
  next_service_date?: string | null;
  next_maintenance_due?: string | null;
}

export interface RatingPart {
  key: "health" | "documents" | "service";
  label: string;
  score: number | null;
  note: string;
}

export interface VehicleRating {
  overall: number | null;
  /** 0-5 in half steps; null when nothing is on file. */
  stars: number | null;
  verdict: "ready" | "check" | "not_ready" | "unknown";
  verdictLabel: string;
  bucket: VehicleStatusBucket;
  parts: RatingPart[];
}

const DAY = 86_400_000;

function daysUntil(date?: string | null): number | null {
  if (!date) return null;
  const t = new Date(date).getTime();
  return Number.isNaN(t) ? null : Math.floor((t - Date.now()) / DAY);
}

function docScore(days: number): number {
  if (days < 0) return 0;
  if (days <= 14) return 50;
  if (days <= 30) return 80;
  return 100;
}

export function rateVehicle(v: RateableVehicle): VehicleRating {
  const bucket = vehicleStatusBucket(v.status);

  const health = typeof v.health_score === "number" && Number.isFinite(v.health_score)
    ? Math.max(0, Math.min(100, v.health_score)) : null;

  const docs = [
    ["Insurance", v.insurance_expiry ?? v.insuranceExpiry],
    ["Registration", v.registration_expiry ?? v.registrationExpiry],
    ["Road licence", v.road_license_expiry],
    ["Inspection", v.inspection_expiry],
  ] as const;
  const docDays = docs.map(([name, d]) => [name, daysUntil(d)] as const).filter(([, d]) => d != null) as [string, number][];
  const documents = docDays.length ? Math.round(docDays.reduce((s, [, d]) => s + docScore(d), 0) / docDays.length) : null;
  const worstDoc = docDays.sort((a, b) => a[1] - b[1])[0];
  const docNote = !worstDoc ? "Not on file"
    : worstDoc[1] < 0 ? `${worstDoc[0]} expired ${Math.abs(worstDoc[1])}d ago`
    : worstDoc[1] <= 30 ? `${worstDoc[0]} expires in ${worstDoc[1]}d`
    : `All ${docDays.length} valid`;

  const svcDays = daysUntil(v.next_service_date ?? v.next_maintenance_due);
  const service = svcDays == null ? null : svcDays < 0 ? 20 : svcDays <= 7 ? 60 : 100;
  const svcNote = svcDays == null ? "Not scheduled" : svcDays < 0 ? `Overdue by ${Math.abs(svcDays)}d` : `Due in ${svcDays}d`;

  const parts: RatingPart[] = [
    { key: "health", label: "Mechanical health", score: health, note: health == null ? "Not on file" : `${health}%` },
    { key: "documents", label: "Documents", score: documents, note: docNote },
    { key: "service", label: "Service", score: service, note: svcNote },
  ];

  const known = parts.map((p) => p.score).filter((s): s is number => s != null);
  const overall = known.length ? Math.round(known.reduce((a, b) => a + b, 0) / known.length) : null;
  const stars = overall == null ? null : Math.round((overall / 20) * 2) / 2;

  // An expired document or a truck in the workshop is never "ready", whatever the average says.
  const blocked = bucket === "maintenance" || (worstDoc != null && worstDoc[1] < 0);
  let verdict: VehicleRating["verdict"];
  if (overall == null) verdict = blocked ? "not_ready" : "unknown";
  else if (blocked || overall < 50) verdict = "not_ready";
  else if (overall <= 75) verdict = "check";
  else verdict = "ready";

  const verdictLabel = {
    ready: "Ready for a trip",
    check: "Check before dispatch",
    not_ready: bucket === "maintenance" ? "In the workshop" : "Not ready",
    unknown: "No records yet",
  }[verdict];

  return { overall, stars, verdict, verdictLabel, bucket, parts };
}
