import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";

/**
 * Live facts for the public website, read from the dispatch system so the site
 * never shows invented numbers: fleet size, trucks on the road, deliveries this
 * year and the latest completed routes.
 *
 * Deliberately public-safe: aggregate counts and city-to-city routes only. No
 * client names, drivers, plates, prices or exact dates. Cached for 10 minutes at
 * the edge. Set WEBSITE_PUBLIC_STATS=off to stop publishing the numbers.
 */

export const revalidate = 600;

const DONE = ["delivered", "completed", "closed"];
const MOVING = ["in_transit", "in transit", "active", "loading", "on_route", "en_route"];
const RETIRED = ["sold", "disposed", "retired", "written_off", "inactive"];

const cache = { "Cache-Control": "public, s-maxage=600, stale-while-revalidate=3600" };

function city(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const c = v.split(",")[0].trim();
  return c.length >= 2 && c.length <= 40 ? c.replace(/\b\w/g, (m) => m.toUpperCase()) : null;
}

export async function GET() {
  if (process.env.WEBSITE_PUBLIC_STATS === "off") return NextResponse.json({ ok: false }, { headers: cache });

  try {
    const db = supabaseAdmin();
    const yearStart = `${new Date().getUTCFullYear()}-01-01`;

    const [vehicles, trips, recent] = await Promise.all([
      db.from("vehicles").select("status, type"),
      db.from("trips").select("status, created_at").gte("created_at", yearStart),
      db.from("trips").select("origin, destination, status, cargo_type, updated_at")
        .order("updated_at", { ascending: false }).limit(60),
    ]);

    const fleet = (vehicles.data ?? []).filter((v) => {
      const s = String(v.status ?? "").toLowerCase();
      const t = String(v.type ?? "").toLowerCase();
      return !RETIRED.includes(s) && !t.includes("trailer") && !t.includes("escort");
    }).length;

    const yearTrips = trips.data ?? [];
    const deliveredThisYear = yearTrips.filter((t) => DONE.includes(String(t.status ?? "").toLowerCase())).length;

    const allRecent = recent.data ?? [];
    const onTheRoad = allRecent.filter((t) => MOVING.includes(String(t.status ?? "").toLowerCase())).length;

    const seen = new Set<string>();
    const latest = allRecent
      .filter((t) => DONE.includes(String(t.status ?? "").toLowerCase()))
      .map((t) => ({ from: city(t.origin), to: city(t.destination), cargo: typeof t.cargo_type === "string" ? t.cargo_type.slice(0, 40) : null }))
      .filter((t) => t.from && t.to && t.from !== t.to && !seen.has(`${t.from}>${t.to}`) && seen.add(`${t.from}>${t.to}`))
      .slice(0, 4);

    return NextResponse.json(
      {
        ok: !vehicles.error || !trips.error,
        fleet: vehicles.error ? null : fleet,
        deliveredThisYear: trips.error ? null : deliveredThisYear,
        onTheRoad: recent.error ? null : onTheRoad,
        latest,
        updatedAt: new Date().toISOString(),
      },
      { headers: cache },
    );
  } catch (error) {
    console.error("[website site-feed]", error);
    return NextResponse.json({ ok: false }, { headers: { "Cache-Control": "public, s-maxage=60" } });
  }
}
