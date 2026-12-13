import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { allow } from "@/lib/public-site";
import { africanCities } from "@/lib/african-cities";
import { calculateGeodesicDistance } from "@/lib/geo-utils";

/**
 * Public cargo tracking for clients, by private tracking code (CAL-XXXX-XXXX,
 * created for every trip by migration 152).
 *
 * What a client sees:
 *   - booked / loading / on the road / delivered / cancelled
 *   - while loading or on the road: the truck's APPROXIMATE position (rounded to
 *     ~1 km), when it was last seen, whether it is moving, and progress toward
 *     the destination when both cities are known
 *   - once delivered or cancelled: status only, never the position again
 *   - 30 days after delivery: the code stops answering
 *
 * Never returned: client name, driver, plate, phone numbers, amounts, notes.
 */

const CODE = /^CAL-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/;
const EXPIRE_DAYS = 30;
const STALE_HOURS = 12;

type Stage = "booked" | "loading" | "on_the_road" | "delivered" | "cancelled";

function stageOf(status: unknown): Stage {
  const s = String(status ?? "").toLowerCase().replace(/[\s-]+/g, "_");
  if (["delivered", "completed", "closed"].includes(s)) return "delivered";
  if (["cancelled", "canceled", "rejected"].includes(s)) return "cancelled";
  if (["in_transit", "in_progress", "active", "en_route", "on_route"].includes(s)) return "on_the_road";
  if (["loading", "loaded"].includes(s)) return "loading";
  return "booked";
}

function findCity(name: unknown) {
  if (typeof name !== "string" || !name.trim()) return null;
  const n = name.split(",")[0].trim().toLowerCase();
  return africanCities.find((c) => c.name.toLowerCase() === n) ?? null;
}

const noStore = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };
const notFound = () =>
  NextResponse.json({ ok: false, error: "We couldn't find that tracking code. Check it and try again, or call +255 713 459 686." }, { status: 404, headers: noStore });

export async function GET(request: NextRequest) {
  if (!allow("track", request, 30, 60_000)) {
    return NextResponse.json({ ok: false, error: "Too many lookups. Please wait a minute and try again." }, { status: 429, headers: { ...noStore, "Retry-After": "60" } });
  }

  const code = (request.nextUrl.searchParams.get("code") ?? "").trim().toUpperCase().replace(/\s+/g, "");
  if (!CODE.test(code)) return notFound();

  const db = supabaseAdmin();
  const { data: trip, error } = await db
    .from("trips")
    .select("id, tracking_code, origin, destination, status, cargo_type, truck_id, driver_id, created_at, departed_at, delivered_at, estimated_arrival")
    .eq("tracking_code", code)
    .maybeSingle();

  if (error) {
    console.error("[public track]", error);
    return NextResponse.json({ ok: false, error: "Tracking is temporarily unavailable. Please call +255 713 459 686." }, { status: 503, headers: noStore });
  }
  if (!trip) return notFound();

  const stage = stageOf(trip.status);
  const deliveredAt = trip.delivered_at as string | null;

  if (stage === "delivered" && deliveredAt && Date.now() - new Date(deliveredAt).getTime() > EXPIRE_DAYS * 86_400_000) {
    return NextResponse.json(
      { ok: false, expired: true, error: "This tracking code has expired. The delivery was completed more than 30 days ago." },
      { status: 410, headers: noStore },
    );
  }

  const base = {
    ok: true,
    code: trip.tracking_code,
    stage,
    from: trip.origin ?? null,
    to: trip.destination ?? null,
    cargo: typeof trip.cargo_type === "string" ? trip.cargo_type.slice(0, 60) : null,
    bookedAt: trip.created_at,
    departedAt: trip.departed_at ?? null,
    deliveredAt: stage === "delivered" ? deliveredAt ?? null : null,
    eta: stage === "loading" || stage === "on_the_road" ? trip.estimated_arrival ?? null : null,
    position: null as null | {
      lat: number; lng: number; updatedAt: string; stale: boolean; moving: boolean | null;
      progress: number | null; kmToGo: number | null;
    },
  };

  // Location only while the cargo is with us and moving toward the client.
  if (stage === "loading" || stage === "on_the_road") {
    const [veh, drv] = await Promise.all([
      trip.truck_id
        ? db.from("vehicle_locations").select("latitude, longitude, speed, updated_at").eq("vehicle_id", trip.truck_id).maybeSingle()
        : Promise.resolve({ data: null }),
      trip.driver_id
        ? db.from("driver_locations").select("latitude, longitude, speed, last_updated").eq("driver_id", trip.driver_id).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);

    const candidates = [
      veh.data && { lat: veh.data.latitude, lng: veh.data.longitude, speed: veh.data.speed, at: veh.data.updated_at },
      // Browser geolocation reports m/s; the GPS trackers report km/h.
      drv.data && { lat: drv.data.latitude, lng: drv.data.longitude, speed: typeof drv.data.speed === "number" ? drv.data.speed * 3.6 : null, at: drv.data.last_updated },
    ].filter((c): c is { lat: number; lng: number; speed: number | null; at: string } =>
      !!c && Number.isFinite(c.lat) && Number.isFinite(c.lng) && !!c.at && Math.abs(c.lat) <= 90 && Math.abs(c.lng) <= 180);

    // Never show a position recorded before this trip departed (it would be the previous job).
    const since = new Date(trip.departed_at ?? trip.created_at).getTime() - 2 * 3_600_000;
    const best = candidates
      .filter((c) => new Date(c.at).getTime() >= since)
      .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())[0];

    if (best) {
      const from = findCity(trip.origin);
      const to = findCity(trip.destination);
      let progress: number | null = null;
      let kmToGo: number | null = null;
      if (to) {
        const toGo = calculateGeodesicDistance(best.lat, best.lng, to.lat, to.lng);
        kmToGo = Math.round(toGo / 1000 / 5) * 5; // rounded to 5 km
        if (from) {
          const done = calculateGeodesicDistance(from.lat, from.lng, best.lat, best.lng);
          progress = Math.max(0, Math.min(99, Math.round((done / (done + toGo)) * 100)));
        }
      }
      base.position = {
        lat: Math.round(best.lat * 100) / 100, // ~1 km: enough for the client, not for anyone else
        lng: Math.round(best.lng * 100) / 100,
        updatedAt: best.at,
        stale: Date.now() - new Date(best.at).getTime() > STALE_HOURS * 3_600_000,
        moving: typeof best.speed === "number" ? best.speed > 5 : null,
        progress,
        kmToGo,
      };
    }
  }

  return NextResponse.json(base, { headers: noStore });
}
