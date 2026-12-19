-- 159: Profit per trip.
--
-- view_trip_profitability (061) is not used by any page, and gives wrong
-- figures:
--   - revenue comes from trip_revenue, a mirror table that is empty in
--     practice;
--   - it adds amounts in different currencies together and labels the
--     result TZS.
-- trip_profitability() replaces it for reporting. It returns one row per
-- trip and currency, for trips dated in a range:
--   revenue   invoices for the trip, without VAT, less POD shortage and
--             damage credit notes. When the trip has no invoice yet, the
--             trip's own price, marked revenue_source = 'trip_price'.
--   fuel      vehicle_costs, cost_type 'fuel', tagged with the trip.
--   other     every other vehicle_costs type tagged with the trip
--             (maintenance, tolls, ...).
--   driver    receipts settled against the driver's trip advance.
--   subcontr. subcontractor bills (vendor_bills) posted or paid for the trip.
-- Costs count only in the trip's own currency, so they never blend. A cost
-- recorded in another currency appears on its own row for that currency.
-- The 061 note still holds: fuel entered both in vehicle_costs and as a
-- driver settlement is counted twice. Use one way per trip.

CREATE OR REPLACE FUNCTION public.trip_profitability(p_from date, p_to date)
RETURNS TABLE (
  trip_id uuid,
  trip_number text,
  trip_date date,
  origin text,
  destination text,
  status text,
  plate_number text,
  customer_name text,
  distance_km numeric,
  currency text,
  revenue numeric,
  revenue_source text,
  fuel_cost numeric,
  other_vehicle_cost numeric,
  driver_expenses numeric,
  subcontractor_cost numeric,
  total_cost numeric,
  profit numeric,
  margin_pct numeric,
  profit_per_km numeric
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  IF current_user_role() NOT IN ('CEO', 'ADMIN', 'ACCOUNTANT') THEN
    RAISE EXCEPTION 'Your role cannot view trip profitability';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN
    RAISE EXCEPTION 'Choose a valid date range';
  END IF;

  RETURN QUERY
  WITH t AS (
    SELECT tr.id,
           to_jsonb(tr) AS j,
           COALESCE((to_jsonb(tr)->>'delivered_at')::timestamptz, (to_jsonb(tr)->>'departed_at')::timestamptz, tr.created_at)::date AS d,
           upper(COALESCE(NULLIF(to_jsonb(tr)->>'currency', ''), 'TZS')) AS ccy
      FROM trips tr
     WHERE COALESCE((to_jsonb(tr)->>'delivered_at')::timestamptz, (to_jsonb(tr)->>'departed_at')::timestamptz, tr.created_at)::date
           BETWEEN p_from AND p_to
       AND lower(COALESCE(to_jsonb(tr)->>'status', '')) NOT IN ('cancelled', 'canceled', 'rejected')
  ),
  inv AS (
    SELECT i.trip_id, upper(COALESCE(i.currency, 'TZS')) AS ccy,
           sum(COALESCE(i.amount, i.subtotal, i.total_amount - COALESCE(i.vat_amount, 0), 0)) AS net,
           sum(COALESCE(i.total_amount, 0)) AS gross
      FROM invoices i
     WHERE i.trip_id IN (SELECT id FROM t)
       AND COALESCE(i.type, 'receivable') <> 'payable'
       AND COALESCE(i.status, '') NOT IN ('cancelled', 'void')
     GROUP BY 1, 2
  ),
  claims AS (
    -- Credit notes include VAT; take off the same share of VAT as the invoice.
    SELECT i.trip_id, upper(COALESCE(cn.currency, 'TZS')) AS ccy,
           sum(cn.total_amount * CASE WHEN COALESCE(i.total_amount, 0) > 0
                                      THEN COALESCE(i.amount, i.subtotal, i.total_amount) / i.total_amount ELSE 1 END) AS net
      FROM credit_notes cn JOIN invoices i ON i.id = cn.original_invoice_id
     WHERE i.trip_id IN (SELECT id FROM t) AND cn.status = 'issued' AND cn.reason LIKE 'POD_%'
     GROUP BY 1, 2
  ),
  vc AS (
    SELECT c.trip_id, upper(COALESCE(c.currency, 'TZS')) AS ccy,
           sum(CASE WHEN c.cost_type = 'fuel' THEN c.amount ELSE 0 END) AS fuel,
           sum(CASE WHEN c.cost_type = 'fuel' THEN 0 ELSE c.amount END) AS other
      FROM vehicle_costs c
     WHERE c.trip_id IN (SELECT id FROM t)
     GROUP BY 1, 2
  ),
  drv AS (
    SELECT a.trip_id, upper(COALESCE(a.currency, 'TZS')) AS ccy, sum(s.amount) AS amt
      FROM trip_advance_settlements s JOIN trip_advances a ON a.id = s.trip_advance_id
     WHERE a.trip_id IN (SELECT id FROM t)
     GROUP BY 1, 2
  ),
  sub AS (
    SELECT b.trip_id, upper(COALESCE(b.currency, 'TZS')) AS ccy, sum(b.gross_amount) AS amt
      FROM vendor_bills b
     WHERE b.trip_id IN (SELECT id FROM t) AND b.status IN ('posted', 'paid')
     GROUP BY 1, 2
  ),
  -- Every currency a trip has money in: its own, plus any its costs use.
  keys AS (
    SELECT id AS trip_id, ccy FROM t
    UNION SELECT trip_id, ccy FROM inv
    UNION SELECT trip_id, ccy FROM vc
    UNION SELECT trip_id, ccy FROM drv
    UNION SELECT trip_id, ccy FROM sub
  ),
  per_ccy AS (
    SELECT k.trip_id, k.ccy, t.j, t.d,
           CASE
             WHEN inv.trip_id IS NOT NULL THEN inv.net - COALESCE(claims.net, 0)
             WHEN k.ccy = t.ccy THEN COALESCE(NULLIF(t.j->>'sales_amount', '')::numeric, NULLIF(t.j->>'salesAmount', '')::numeric,
                                              NULLIF(t.j->>'total_amount', '')::numeric, NULLIF(t.j->>'totalAmount', '')::numeric, 0)
             ELSE 0
           END AS revenue,
           CASE WHEN inv.trip_id IS NOT NULL THEN 'invoiced'
                WHEN k.ccy = t.ccy THEN 'trip_price' ELSE 'none' END AS revenue_source,
           COALESCE(vc.fuel, 0) AS fuel, COALESCE(vc.other, 0) AS other,
           COALESCE(drv.amt, 0) AS driver, COALESCE(sub.amt, 0) AS subc
      FROM keys k
      JOIN t ON t.id = k.trip_id
      LEFT JOIN inv ON inv.trip_id = k.trip_id AND inv.ccy = k.ccy
      LEFT JOIN claims ON claims.trip_id = k.trip_id AND claims.ccy = k.ccy
      LEFT JOIN vc ON vc.trip_id = k.trip_id AND vc.ccy = k.ccy
      LEFT JOIN drv ON drv.trip_id = k.trip_id AND drv.ccy = k.ccy
      LEFT JOIN sub ON sub.trip_id = k.trip_id AND sub.ccy = k.ccy
  )
  SELECT r.trip_id,
         r.j->>'trip_number',
         r.d,
         r.j->>'origin',
         r.j->>'destination',
         r.j->>'status',
         v.plate_number::text,
         COALESCE(NULLIF(r.j->>'client_name', ''), NULLIF(r.j->>'customer_name', ''), NULLIF(r.j->>'client', ''),
                  (SELECT COALESCE(to_jsonb(c)->>'company_name', to_jsonb(c)->>'name') FROM customers c
                    WHERE c.id = NULLIF(r.j->>'customer_id', '')::uuid)),
         NULLIF(r.j->>'distance_km', '')::numeric,
         r.ccy,
         round(r.revenue, 2),
         r.revenue_source,
         round(r.fuel, 2),
         round(r.other, 2),
         round(r.driver, 2),
         round(r.subc, 2),
         round(r.fuel + r.other + r.driver + r.subc, 2),
         round(r.revenue - (r.fuel + r.other + r.driver + r.subc), 2),
         CASE WHEN r.revenue > 0 THEN round((r.revenue - (r.fuel + r.other + r.driver + r.subc)) / r.revenue * 100, 1) END,
         CASE WHEN COALESCE(NULLIF(r.j->>'distance_km', '')::numeric, 0) > 0
              THEN round((r.revenue - (r.fuel + r.other + r.driver + r.subc)) / (r.j->>'distance_km')::numeric, 2) END
    FROM per_ccy r
    LEFT JOIN vehicles v ON v.id = COALESCE(NULLIF(r.j->>'vehicle_id', '')::uuid, NULLIF(r.j->>'truck_id', '')::uuid)
   ORDER BY r.d DESC, r.j->>'trip_number', r.ccy;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.trip_profitability(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.trip_profitability(date, date) TO authenticated;

COMMENT ON VIEW view_trip_profitability IS
  'Superseded by trip_profitability(date, date) (migration 159): this view reads revenue from the empty trip_revenue table and blends currencies.';

INSERT INTO public.schema_migrations (version) VALUES ('159_trip_profitability.sql')
ON CONFLICT (version) DO NOTHING;

NOTIFY pgrst, 'reload schema';
