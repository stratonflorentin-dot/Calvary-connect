-- 153_vehicle_status_follows_trips.sql
-- A truck's status now follows its trips.
--
-- Before this, nothing changed vehicles.status when a trip started or ended:
-- a truck only became 'in_use' if someone edited it by hand. Fleet utilization
-- on the CEO, Operator and Fleet screens (all read vehicles.status) therefore
-- under-reported, and a truck on the road could still show as "Available".
--
-- Rule: a vehicle (truck or trailer) is 'in_use' while it is on any trip that is
-- loading or in transit, either as the trip's own truck/trailer or through
-- trip_assignments (multi-truck trips). When its last such trip ends, is
-- cancelled, or it is taken off the trip, it goes back to 'available'.
--
-- It only ever switches between available/active and in_use. A vehicle in
-- 'maintenance', 'out_of_service', 'sold' or 'decommissioned' is never touched,
-- so a workshop decision always wins over a trip.
--
-- Safe to run more than once.

CREATE OR REPLACE FUNCTION public.vehicle_on_active_trip(p_vehicle uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM trips t
     WHERE (t.truck_id = p_vehicle OR t.trailer_id = p_vehicle)
       AND lower(coalesce(t.status, '')) IN ('loading', 'in_transit', 'in transit', 'in_progress', 'active')
  ) OR EXISTS (
    SELECT 1 FROM trip_assignments a
      JOIN trips t ON t.id = a.trip_id
     WHERE (a.truck_id = p_vehicle OR a.trailer_id = p_vehicle)
       AND lower(coalesce(t.status, '')) IN ('loading', 'in_transit', 'in transit', 'in_progress', 'active')
  );
$$;

CREATE OR REPLACE FUNCTION public.sync_vehicle_trip_status(p_vehicle uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_vehicle IS NULL THEN
    RETURN;
  END IF;

  IF public.vehicle_on_active_trip(p_vehicle) THEN
    UPDATE vehicles SET status = 'in_use'
     WHERE id = p_vehicle
       AND lower(coalesce(status, 'available')) IN ('available', 'active');
  ELSE
    UPDATE vehicles SET status = 'available'
     WHERE id = p_vehicle
       AND lower(coalesce(status, '')) = 'in_use';
  END IF;
END;
$$;

-- Trips: re-check the old and new truck/trailer, and every vehicle on the trip's
-- extra assignments (their trip just started or ended too).
CREATE OR REPLACE FUNCTION public.trg_trips_sync_vehicle_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r record;
  v_trip uuid := coalesce(NEW.id, OLD.id);
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM public.sync_vehicle_trip_status(OLD.truck_id);
    PERFORM public.sync_vehicle_trip_status(OLD.trailer_id);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    PERFORM public.sync_vehicle_trip_status(NEW.truck_id);
    PERFORM public.sync_vehicle_trip_status(NEW.trailer_id);
  END IF;

  FOR r IN SELECT truck_id, trailer_id FROM trip_assignments WHERE trip_id = v_trip LOOP
    PERFORM public.sync_vehicle_trip_status(r.truck_id);
    PERFORM public.sync_vehicle_trip_status(r.trailer_id);
  END LOOP;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trips_sync_vehicle_status ON public.trips;
CREATE TRIGGER trips_sync_vehicle_status
  AFTER INSERT OR DELETE OR UPDATE OF status, truck_id, trailer_id ON public.trips
  FOR EACH ROW EXECUTE FUNCTION public.trg_trips_sync_vehicle_status();

-- Extra trucks on multi-truck trips.
CREATE OR REPLACE FUNCTION public.trg_trip_assignments_sync_vehicle_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM public.sync_vehicle_trip_status(OLD.truck_id);
    PERFORM public.sync_vehicle_trip_status(OLD.trailer_id);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    PERFORM public.sync_vehicle_trip_status(NEW.truck_id);
    PERFORM public.sync_vehicle_trip_status(NEW.trailer_id);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trip_assignments_sync_vehicle_status ON public.trip_assignments;
CREATE TRIGGER trip_assignments_sync_vehicle_status
  AFTER INSERT OR DELETE OR UPDATE OF truck_id, trailer_id, trip_id ON public.trip_assignments
  FOR EACH ROW EXECUTE FUNCTION public.trg_trip_assignments_sync_vehicle_status();

-- Bring every vehicle into line with the trips that are running right now.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT id FROM vehicles LOOP
    PERFORM public.sync_vehicle_trip_status(r.id);
  END LOOP;
END $$;

-- Only the triggers call these.
REVOKE ALL ON FUNCTION public.vehicle_on_active_trip(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_vehicle_trip_status(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_trips_sync_vehicle_status() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_trip_assignments_sync_vehicle_status() FROM PUBLIC, anon, authenticated;

INSERT INTO public.schema_migrations (version) VALUES ('153_vehicle_status_follows_trips.sql')
ON CONFLICT (version) DO NOTHING;

NOTIFY pgrst, 'reload schema';
