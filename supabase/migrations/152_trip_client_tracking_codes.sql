-- 152_trip_client_tracking_codes.sql
-- Client cargo tracking.
--
-- Every trip gets a private tracking code (e.g. CAL-7K3M-9QX2) the moment it is
-- created. Staff send the client a link (calvary.co.tz/?track=CODE). On the
-- website the client sees the trip's progress and, while the truck is loading or
-- on the road, its approximate live position. Once the cargo is delivered (or the
-- trip is cancelled) the position is no longer shown, only the delivery status;
-- 30 days after delivery the code stops answering at all.
--
-- Why a random code and not the SH-/TRP- numbers: those are sequential, so anyone
-- could guess another client's number and follow their truck. 8 random characters
-- from a 31-letter alphabet give ~852 billion combinations, and the public lookup
-- is rate limited.
--
-- The lookup itself runs in /api/public/track with the service-role client; no
-- anon policy is added to trips.
--
-- Idempotent. Apply in the Supabase SQL editor.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

ALTER TABLE public.trips ADD COLUMN IF NOT EXISTS tracking_code text;
ALTER TABLE public.trips ADD COLUMN IF NOT EXISTS departed_at timestamptz;
ALTER TABLE public.trips ADD COLUMN IF NOT EXISTS delivered_at timestamptz;
ALTER TABLE public.trips ADD COLUMN IF NOT EXISTS pod_uploaded_at timestamptz; -- live already (database/003); guard only

CREATE UNIQUE INDEX IF NOT EXISTS trips_tracking_code_key ON public.trips (tracking_code);

-- No 0/O, 1/I/L: codes are read out over the phone and typed on small screens.
CREATE OR REPLACE FUNCTION public.new_tracking_code()
RETURNS text LANGUAGE plpgsql VOLATILE SET search_path = public, extensions AS $$
DECLARE
  alphabet constant text := '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  bytes bytea;
  code text;
BEGIN
  LOOP
    bytes := gen_random_bytes(8);
    code := 'CAL-';
    FOR i IN 0..7 LOOP
      IF i = 4 THEN code := code || '-'; END IF;
      code := code || substr(alphabet, (get_byte(bytes, i) % length(alphabet)) + 1, 1);
    END LOOP;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM trips WHERE tracking_code = code);
  END LOOP;
  RETURN code;
END;
$$;

-- Code on creation; departure and delivery moments stamped when the status
-- moves, whichever screen (dispatch board, trips list, driver app) moves it.
CREATE OR REPLACE FUNCTION public.trips_tracking_lifecycle()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, extensions AS $$
DECLARE
  s text := lower(coalesce(NEW.status, ''));
BEGIN
  IF NEW.tracking_code IS NULL THEN
    NEW.tracking_code := public.new_tracking_code();
  END IF;

  IF s IN ('in_transit', 'in transit', 'in_progress', 'active') AND NEW.departed_at IS NULL THEN
    NEW.departed_at := now();
  END IF;

  IF s IN ('delivered', 'completed') AND NEW.delivered_at IS NULL THEN
    NEW.delivered_at := coalesce(NEW.pod_uploaded_at, now());
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trips_tracking_lifecycle ON public.trips;
CREATE TRIGGER trips_tracking_lifecycle
  BEFORE INSERT OR UPDATE OF status, tracking_code ON public.trips
  FOR EACH ROW EXECUTE FUNCTION public.trips_tracking_lifecycle();

-- Backfill existing trips (one statement per row so each gets its own code).
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT id FROM trips WHERE tracking_code IS NULL LOOP
    UPDATE trips SET tracking_code = public.new_tracking_code() WHERE id = r.id;
  END LOOP;

  UPDATE trips SET delivered_at = coalesce(pod_uploaded_at, updated_at, created_at)
   WHERE delivered_at IS NULL AND lower(coalesce(status, '')) IN ('delivered', 'completed');
END $$;

ALTER TABLE public.trips ALTER COLUMN tracking_code SET NOT NULL;

REVOKE ALL ON FUNCTION public.new_tracking_code() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.new_tracking_code() TO authenticated, service_role;

INSERT INTO public.schema_migrations (version) VALUES ('152_trip_client_tracking_codes.sql')
ON CONFLICT (version) DO NOTHING;

NOTIFY pgrst, 'reload schema';
