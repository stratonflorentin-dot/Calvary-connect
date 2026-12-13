"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { rateVehicle } from "@/lib/fleet/vehicle-rating";
import { TruckShowroom, type ShowroomVehicle } from "./truck-showroom";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The truck already on the trip, so the showroom opens on it. */
  currentId?: string | null;
  onPick: (id: string) => void;
}

const ORDER = { available: 0, in_use: 1, maintenance: 2 } as const;

/** Trip form "Browse showroom": pick a truck by looking at it and its readiness.
 *  Loads full vehicle records only when opened; the trip form's own query is unchanged. */
export function TruckShowroomDialog({ open, onOpenChange, currentId, onPick }: Props) {
  const [vehicles, setVehicles] = useState<ShowroomVehicle[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [onlyAvailable, setOnlyAvailable] = useState(true);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setError(null);
    supabase
      .from("vehicles")
      .select("*")
      .in("type", ["DUMP_TRUCK", "TRUCK_HEAD"])
      .order("plate_number")
      .then(({ data, error: e }) => {
        if (!alive) return;
        if (e) setError("Couldn't load the trucks. Use the list instead, or try again.");
        setVehicles((data ?? []) as ShowroomVehicle[]);
      });
    return () => { alive = false; };
  }, [open]);

  // Available trucks first, best-rated first, so the obvious pick is in bay 01.
  const shown = useMemo(() => {
    const list = (vehicles ?? []).map((v) => ({ v, r: rateVehicle(v) }));
    const filtered = onlyAvailable ? list.filter((x) => x.r.bucket === "available" || x.v.id === currentId) : list;
    return filtered
      .sort((a, b) => ORDER[a.r.bucket] - ORDER[b.r.bucket] || (b.r.overall ?? -1) - (a.r.overall ?? -1))
      .map((x) => x.v);
  }, [vehicles, onlyAvailable, currentId]);

  const counts = useMemo(() => {
    const all = vehicles ?? [];
    return { all: all.length, available: all.filter((v) => rateVehicle(v).bucket === "available").length };
  }, [vehicles]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[980px] max-h-[92vh] overflow-y-auto p-4 sm:p-5">
        <DialogHeader>
          <DialogTitle>Choose a truck</DialogTitle>
        </DialogHeader>
        <div className="flex items-center gap-2 -mt-1">
          {([[true, `Available (${counts.available})`], [false, `All trucks (${counts.all})`]] as const).map(([val, label]) => (
            <button
              key={label}
              type="button"
              onClick={() => setOnlyAvailable(val)}
              className={cn(
                "px-3 py-1.5 text-xs font-bold rounded-full border transition-colors",
                onlyAvailable === val ? "border-primary bg-[hsl(var(--primary-soft))] text-primary" : "border-border bg-card hover:bg-muted",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
        {vehicles == null ? (
          <div className="grid place-items-center h-64 text-muted-foreground"><Loader2 className="size-5 animate-spin" /></div>
        ) : (
          <TruckShowroom
            vehicles={shown}
            mode="pick"
            initialId={currentId}
            onChoose={(id) => { onPick(id); onOpenChange(false); }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
