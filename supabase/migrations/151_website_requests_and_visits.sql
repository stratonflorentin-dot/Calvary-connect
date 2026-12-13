-- 151_website_requests_and_visits.sql
-- Connects the public website (public/site, served at calvary.co.tz) to Calvary Connect.
--
--   website_booking_requests  quote/booking requests sent from the website form
--   website_visits            anonymous page views (no cookies, no IP stored)
--
-- Writes come ONLY from the server routes /api/public/booking-request and
-- /api/public/visit, which use the service-role client after validation and
-- rate limiting. anon/authenticated have no INSERT policy, so the browser can
-- never write these tables directly. Staff read through RLS by role.
--
-- New requests notify CEO / ADMIN / SALESMAN / OPERATOR through the existing
-- notifications table, and both tables are added to supabase_realtime so the
-- /website inbox updates live.
--
-- Idempotent. Apply in the Supabase SQL editor.

-- ─── Booking requests ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.website_booking_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_number  text UNIQUE NOT NULL DEFAULT
                    'WEB-' || to_char(now() AT TIME ZONE 'Africa/Dar_es_Salaam', 'YYMMDD') || '-' ||
                    upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 5)),
  cargo_type      text NOT NULL,
  origin          text NOT NULL,
  destination     text NOT NULL,
  weight_or_size  text,
  ready_date      date,
  contact_name    text NOT NULL,
  contact_phone   text,
  contact_email   text,
  notes           text,
  source_page     text,
  referrer        text,
  visitor_id      text,
  status          text NOT NULL DEFAULT 'new'
                    CHECK (status IN ('new', 'contacted', 'quoted', 'converted', 'closed')),
  booking_id      uuid REFERENCES public.bookings(id) ON DELETE SET NULL,
  handled_by      uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  handled_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS website_booking_requests_created_idx ON public.website_booking_requests (created_at DESC);
CREATE INDEX IF NOT EXISTS website_booking_requests_status_idx  ON public.website_booking_requests (status);

ALTER TABLE public.website_booking_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS website_requests_staff_read   ON public.website_booking_requests;
DROP POLICY IF EXISTS website_requests_staff_update ON public.website_booking_requests;

CREATE POLICY website_requests_staff_read ON public.website_booking_requests
  FOR SELECT TO authenticated
  USING (public.current_user_role() IN ('CEO', 'ADMIN', 'SALESMAN', 'OPERATOR', 'ACCOUNTANT'));

CREATE POLICY website_requests_staff_update ON public.website_booking_requests
  FOR UPDATE TO authenticated
  USING (public.current_user_role() IN ('CEO', 'ADMIN', 'SALESMAN', 'OPERATOR'))
  WITH CHECK (public.current_user_role() IN ('CEO', 'ADMIN', 'SALESMAN', 'OPERATOR'));

REVOKE ALL ON public.website_booking_requests FROM anon;
GRANT SELECT, UPDATE ON public.website_booking_requests TO authenticated;

CREATE OR REPLACE FUNCTION public.website_requests_touch()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  NEW.updated_at := now();
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.handled_at IS NULL THEN
    NEW.handled_at := now();
    NEW.handled_by := auth.uid();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS website_requests_touch ON public.website_booking_requests;
CREATE TRIGGER website_requests_touch BEFORE UPDATE ON public.website_booking_requests
  FOR EACH ROW EXECUTE FUNCTION public.website_requests_touch();

-- Notify the people who answer customers.
CREATE OR REPLACE FUNCTION public.website_requests_notify()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_user uuid;
BEGIN
  FOR v_user IN
    SELECT id FROM user_profiles
    WHERE role IN ('CEO', 'ADMIN', 'SALESMAN', 'OPERATOR')
      AND coalesce(status, 'active') <> 'inactive'
  LOOP
    INSERT INTO notifications (user_id, title, message, type, module, entity_type, entity_id, action_url)
    VALUES (
      v_user,
      'New website request',
      NEW.contact_name || ' wants to move ' || NEW.cargo_type || ' from ' || NEW.origin || ' to ' || NEW.destination || '.',
      'info',
      'sales',
      'website_booking_requests',
      NEW.id::text,
      '/website?request=' || NEW.id::text
    );
  END LOOP;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- A notification problem must never lose a customer's request.
  RAISE WARNING 'website_requests_notify failed: %', SQLERRM;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS website_requests_notify ON public.website_booking_requests;
CREATE TRIGGER website_requests_notify AFTER INSERT ON public.website_booking_requests
  FOR EACH ROW EXECUTE FUNCTION public.website_requests_notify();

-- ─── Visits ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.website_visits (
  id           bigserial PRIMARY KEY,
  visitor_id   text NOT NULL,          -- daily-rotating hash of IP + user agent; not reversible
  session_id   text NOT NULL,          -- random per browser tab
  event        text NOT NULL DEFAULT 'view' CHECK (event IN ('view', 'ping', 'section', 'cta')),
  path         text NOT NULL DEFAULT '/',
  section      text,
  referrer     text,                   -- host only
  utm_source   text,
  device       text,                   -- mobile | tablet | desktop
  country      text,                   -- 2-letter code from the hosting edge
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS website_visits_created_idx ON public.website_visits (created_at DESC);
CREATE INDEX IF NOT EXISTS website_visits_session_idx ON public.website_visits (session_id, created_at DESC);

ALTER TABLE public.website_visits ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS website_visits_staff_read ON public.website_visits;
CREATE POLICY website_visits_staff_read ON public.website_visits
  FOR SELECT TO authenticated
  USING (public.current_user_role() IN ('CEO', 'ADMIN', 'SALESMAN', 'OPERATOR', 'ACCOUNTANT'));

REVOKE ALL ON public.website_visits FROM anon;
GRANT SELECT ON public.website_visits TO authenticated;

-- One call returns everything the dashboard needs, so the browser never pulls raw rows.
CREATE OR REPLACE FUNCTION public.website_stats(p_days int DEFAULT 30)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_since timestamptz := now() - make_interval(days => greatest(1, least(p_days, 365)));
  v_today timestamptz := date_trunc('day', now() AT TIME ZONE 'Africa/Dar_es_Salaam') AT TIME ZONE 'Africa/Dar_es_Salaam';
  v_result jsonb;
BEGIN
  IF coalesce(public.current_user_role(), '') NOT IN ('CEO', 'ADMIN', 'SALESMAN', 'OPERATOR', 'ACCOUNTANT') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'live_now',        (SELECT count(DISTINCT session_id) FROM website_visits WHERE created_at > now() - interval '5 minutes'),
    'views_today',     (SELECT count(*) FROM website_visits WHERE event = 'view' AND created_at >= v_today),
    'visitors_today',  (SELECT count(DISTINCT visitor_id) FROM website_visits WHERE created_at >= v_today),
    'views_period',    (SELECT count(*) FROM website_visits WHERE event = 'view' AND created_at >= v_since),
    'visitors_period', (SELECT count(DISTINCT visitor_id) FROM website_visits WHERE created_at >= v_since),
    'requests_today',  (SELECT count(*) FROM website_booking_requests WHERE created_at >= v_today),
    'requests_period', (SELECT count(*) FROM website_booking_requests WHERE created_at >= v_since),
    'converted_period',(SELECT count(*) FROM website_booking_requests WHERE status = 'converted' AND created_at >= v_since),
    'daily', coalesce((
      SELECT jsonb_agg(jsonb_build_object('day', d.day, 'views', d.views, 'visitors', d.visitors, 'requests', d.requests) ORDER BY d.day)
      FROM (
        SELECT g.day::date AS day,
          (SELECT count(*) FROM website_visits v WHERE v.event = 'view'
             AND (v.created_at AT TIME ZONE 'Africa/Dar_es_Salaam')::date = g.day::date) AS views,
          (SELECT count(DISTINCT visitor_id) FROM website_visits v
             WHERE (v.created_at AT TIME ZONE 'Africa/Dar_es_Salaam')::date = g.day::date) AS visitors,
          (SELECT count(*) FROM website_booking_requests r
             WHERE (r.created_at AT TIME ZONE 'Africa/Dar_es_Salaam')::date = g.day::date) AS requests
        FROM generate_series((v_since AT TIME ZONE 'Africa/Dar_es_Salaam')::date,
                             (now() AT TIME ZONE 'Africa/Dar_es_Salaam')::date, interval '1 day') AS g(day)
      ) d), '[]'::jsonb),
    'sources', coalesce((
      SELECT jsonb_agg(jsonb_build_object('name', s.name, 'visits', s.n) ORDER BY s.n DESC)
      FROM (SELECT coalesce(nullif(utm_source, ''), nullif(referrer, ''), 'Direct') AS name, count(DISTINCT session_id) AS n
            FROM website_visits WHERE event = 'view' AND created_at >= v_since
            GROUP BY 1 ORDER BY 2 DESC LIMIT 6) s), '[]'::jsonb),
    'sections', coalesce((
      SELECT jsonb_agg(jsonb_build_object('name', s.section, 'sessions', s.n) ORDER BY s.n DESC)
      FROM (SELECT section, count(DISTINCT session_id) AS n
            FROM website_visits WHERE event = 'section' AND section IS NOT NULL AND created_at >= v_since
            GROUP BY 1 ORDER BY 2 DESC LIMIT 10) s), '[]'::jsonb),
    'devices', coalesce((
      SELECT jsonb_object_agg(coalesce(device, 'unknown'), n)
      FROM (SELECT device, count(DISTINCT session_id) AS n FROM website_visits
            WHERE event = 'view' AND created_at >= v_since GROUP BY 1) s), '{}'::jsonb),
    'countries', coalesce((
      SELECT jsonb_agg(jsonb_build_object('code', s.country, 'visitors', s.n) ORDER BY s.n DESC)
      FROM (SELECT coalesce(country, '??') AS country, count(DISTINCT visitor_id) AS n
            FROM website_visits WHERE created_at >= v_since GROUP BY 1 ORDER BY 2 DESC LIMIT 6) s), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.website_stats(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.website_stats(int) TO authenticated;

-- Retention promised in /site/privacy.html: visit events 13 months; requests
-- that never became a booking 24 months. Runs nightly through pg_cron
-- (already used by migration 140).
CREATE OR REPLACE FUNCTION public.website_visits_prune()
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  DELETE FROM website_visits WHERE created_at < now() - interval '13 months';
  DELETE FROM website_booking_requests
   WHERE status <> 'converted' AND booking_id IS NULL AND created_at < now() - interval '24 months';
$$;
REVOKE ALL ON FUNCTION public.website_visits_prune() FROM PUBLIC, anon, authenticated;

CREATE EXTENSION IF NOT EXISTS pg_cron;
DO $$
BEGIN
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'website-data-retention';
  PERFORM cron.schedule('website-data-retention', '17 2 * * *', 'select public.website_visits_prune()');
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Could not schedule website-data-retention (run public.website_visits_prune() manually): %', SQLERRM;
END $$;

-- ─── Realtime ────────────────────────────────────────────────────────────────
DO $$
BEGIN
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.website_booking_requests; EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.website_visits;           EXCEPTION WHEN duplicate_object THEN NULL; END;
END $$;

INSERT INTO public.schema_migrations (version) VALUES ('151_website_requests_and_visits.sql')
ON CONFLICT (version) DO NOTHING;

NOTIFY pgrst, 'reload schema';
