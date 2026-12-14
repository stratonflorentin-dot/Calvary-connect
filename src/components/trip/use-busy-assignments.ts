"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

/**
 * Who and what is already committed to another trip, for the trip form's
 * double-booking check. Covers the trip's own driver/truck/trailer and the
 * extra trucks on multi-truck trips (trip_assignments).
 *
 * "On the road" (loading / in transit) is a real clash and the form asks for
 * confirmation. "Not started" (pending) is only shown as a note: planning a
 * truck's next trip while it is still on this one is normal.
 */
export interface BusyInfo {
  tripId: string;
  tripNumber: string;
  route: string;
  onRoad: boolean;
}

export interface BusyAssignments {
  vehicles: Map<string, BusyInfo>;
  drivers: Map<string, BusyInfo>;
}

const ON_ROAD = ["loading", "in_transit", "in transit", "in_progress", "active"];
const NOT_STARTED = ["pending"];
// Older rows use upper-case statuses; the filter is case-sensitive.
const STATUSES = [...ON_ROAD, ...NOT_STARTED].flatMap((s) => [s, s.toUpperCase()]);

const EMPTY: BusyAssignments = { vehicles: new Map(), drivers: new Map() };

export function useBusyAssignments(open: boolean, currentTripId?: string | null): BusyAssignments {
  const [busy, setBusy] = useState<BusyAssignments>(EMPTY);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    (async () => {
      const { data: trips, error } = await supabase
        .from("trips")
        .select("id, trip_number, status, origin, destination, driver_id, truck_id, trailer_id")
        .in("status", STATUSES);
      if (error || !alive) {
        if (error) console.error("Double-booking check: couldn't load active trips", error);
        return;
      }
      const others = (trips ?? []).filter((t) => t.id !== currentTripId);
      const byId = new Map(others.map((t) => [t.id, t]));

      const { data: extras } = others.length
        ? await supabase.from("trip_assignments").select("trip_id, driver_id, truck_id, trailer_id").in("trip_id", others.map((t) => t.id))
        : { data: [] as any[] };
      if (!alive) return;

      const vehicles = new Map<string, BusyInfo>();
      const drivers = new Map<string, BusyInfo>();
      // An "on the road" clash outranks a "not started" one for the same truck or driver.
      const put = (map: Map<string, BusyInfo>, id: string | null | undefined, info: BusyInfo) => {
        if (!id) return;
        const cur = map.get(id);
        if (!cur || (!cur.onRoad && info.onRoad)) map.set(id, info);
      };
      const infoFor = (t: any): BusyInfo => ({
        tripId: t.id,
        tripNumber: t.trip_number || "another trip",
        route: [t.origin, t.destination].filter(Boolean).join(" → "),
        onRoad: ON_ROAD.includes(String(t.status).toLowerCase()),
      });

      for (const t of others) {
        const info = infoFor(t);
        put(drivers, t.driver_id, info);
        put(vehicles, t.truck_id, info);
        put(vehicles, t.trailer_id, info);
      }
      for (const a of extras ?? []) {
        const t = byId.get(a.trip_id);
        if (!t) continue;
        const info = infoFor(t);
        put(drivers, a.driver_id, info);
        put(vehicles, a.truck_id, info);
        put(vehicles, a.trailer_id, info);
      }
      setBusy({ vehicles, drivers });
    })();
    return () => { alive = false; };
  }, [open, currentTripId]);

  return busy;
}
