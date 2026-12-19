-- 157: Customer invoices and POD verification, each in one step.
--
-- 1. create_customer_invoice(): the Customer Invoices page inserted the row
--    from the browser. The number came from the clock (INV-<8 digits>), the
--    credit limit was checked only in the browser, and the totals were
--    whatever the browser sent. Now the database:
--      - numbers the invoice from the shared 'invoice' series (unless a
--        number is typed in);
--      - works out VAT and WHT with the same rules as tanzania-tax-rules.ts;
--      - enforces the customer's credit limit;
--      - optionally sends the invoice (posts it to the books) in the same
--        transaction.
--
-- 2. verify_pod(): verifying a POD took four separate browser writes:
--      a. update the POD;
--      b. insert the invoice;
--      c. post it;
--      d. update the trip.
--    A failure in the middle left a verified POD with no invoice, or an
--    invoice that was never posted. The POD update also wrote the user's
--    role ("CEO") into verified_by, which holds a user id, so it could fail
--    on its own. Now all of it happens together, or none of it does.
--    Verifying twice can't bill twice: the POD row is locked, and an
--    existing invoice for the POD or trip is reused.
--    Operators may verify a POD but not post to the books. For them the
--    invoice is created as a draft, and an accountant sends it.

-- ── helper: VAT and WHT, as in src/lib/tanzania-tax-rules.ts ───────────────
CREATE OR REPLACE FUNCTION public.invoice_tax_totals(
  p_subtotal numeric, p_vat_applicable boolean, p_wht_applicable boolean,
  OUT vat_amount numeric, OUT wht_amount numeric, OUT total_amount numeric, OUT total_payable numeric
)
LANGUAGE sql IMMUTABLE
AS $$
  SELECT v.vat, w.wht, p_subtotal + v.vat, p_subtotal + v.vat - w.wht
    FROM (SELECT CASE WHEN p_vat_applicable THEN round(p_subtotal * 0.18, 2) ELSE 0 END AS vat) v,
         (SELECT CASE WHEN p_wht_applicable AND p_subtotal > 1000000 THEN round(p_subtotal * 0.05, 2) ELSE 0 END AS wht) w;
$$;

-- ── helper: refuse an invoice that takes a customer over their limit ──────
-- Same rule as src/lib/finance/credit-check.ts: open invoices in the same
-- currency, total minus paid. Only CEO, admin and accountant may override.
CREATE OR REPLACE FUNCTION public.assert_credit_limit(
  p_customer_id uuid, p_currency text, p_new_amount numeric, p_override boolean
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_limit numeric;
  v_limit_ccy text;
  v_name text;
  v_open numeric;
BEGIN
  IF p_customer_id IS NULL OR COALESCE(p_new_amount, 0) <= 0 THEN RETURN; END IF;

  SELECT (to_jsonb(c)->>'credit_limit')::numeric,
         upper(COALESCE(to_jsonb(c)->>'credit_limit_currency', 'TZS')),
         COALESCE(to_jsonb(c)->>'company_name', to_jsonb(c)->>'name', 'This customer')
    INTO v_limit, v_limit_ccy, v_name
    FROM customers c WHERE c.id = p_customer_id;
  IF COALESCE(v_limit, 0) <= 0 OR v_limit_ccy <> upper(COALESCE(p_currency, 'TZS')) THEN RETURN; END IF;

  SELECT COALESCE(sum(greatest(COALESCE(total_amount, amount, 0) - COALESCE(paid_amount, 0), 0)), 0)
    INTO v_open
    FROM invoices
   WHERE customer_id = p_customer_id
     AND upper(COALESCE(currency, 'TZS')) = v_limit_ccy
     AND status IN ('pending', 'sent', 'partial', 'overdue', 'unpaid');

  IF v_open + p_new_amount > v_limit THEN
    IF p_override AND current_user_role() IN ('CEO', 'ADMIN', 'ACCOUNTANT') THEN RETURN; END IF;
    RAISE EXCEPTION 'CREDIT_LIMIT: % has % % outstanding against a % % credit limit.',
      v_name, round(v_open, 2), v_limit_ccy, round(v_limit, 2), v_limit_ccy;
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.assert_credit_limit(uuid, text, numeric, boolean) FROM PUBLIC, anon, authenticated;

-- ── 1. create_customer_invoice ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.create_customer_invoice(
  p_customer_name text,
  p_subtotal numeric,
  p_currency text,
  p_due_date date,
  p_customer_id uuid DEFAULT NULL,
  p_vat_applicable boolean DEFAULT true,
  p_wht_applicable boolean DEFAULT false,
  p_invoice_number text DEFAULT NULL,
  p_description text DEFAULT NULL,
  p_payment_terms text DEFAULT NULL,
  p_quotation_id uuid DEFAULT NULL,
  p_issue_date date DEFAULT CURRENT_DATE,
  p_override_credit boolean DEFAULT false,
  p_send boolean DEFAULT false
)
RETURNS invoices
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_inv invoices;
  v_tax record;
  v_number text;
  v_ccy text := upper(COALESCE(NULLIF(trim(p_currency), ''), 'TZS'));
BEGIN
  IF current_user_role() NOT IN ('CEO', 'ADMIN', 'ACCOUNTANT') THEN
    RAISE EXCEPTION 'Your role cannot raise customer invoices';
  END IF;
  IF NULLIF(trim(COALESCE(p_customer_name, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Customer is required';
  END IF;
  IF COALESCE(p_subtotal, 0) <= 0 THEN
    RAISE EXCEPTION 'Amount must be more than zero';
  END IF;
  IF p_due_date IS NULL THEN
    RAISE EXCEPTION 'Due date is required';
  END IF;
  IF p_due_date < COALESCE(p_issue_date, CURRENT_DATE) THEN
    RAISE EXCEPTION 'Due date can''t be before the invoice date';
  END IF;

  SELECT * INTO v_tax FROM invoice_tax_totals(p_subtotal, COALESCE(p_vat_applicable, false), COALESCE(p_wht_applicable, false));
  PERFORM assert_credit_limit(p_customer_id, v_ccy, v_tax.total_amount, p_override_credit);

  v_number := NULLIF(trim(COALESCE(p_invoice_number, '')), '');
  IF v_number IS NULL THEN
    v_number := next_doc_number('invoice');
  ELSIF EXISTS (SELECT 1 FROM invoices WHERE invoice_number = v_number) THEN
    RAISE EXCEPTION 'Invoice number % is already used', v_number;
  END IF;

  INSERT INTO invoices (
    invoice_number, client_name, customer_name, customer_id,
    amount, subtotal, vat_applicable, vat_amount, wht_applicable, wht_amount,
    total_amount, total_payable, currency, due_date, issue_date,
    description, payment_terms, status, type, quotation_id, created_by
  ) VALUES (
    v_number, trim(p_customer_name), trim(p_customer_name), p_customer_id,
    p_subtotal, p_subtotal, COALESCE(p_vat_applicable, false), v_tax.vat_amount,
    v_tax.wht_amount > 0, v_tax.wht_amount,
    v_tax.total_amount, v_tax.total_payable, v_ccy, p_due_date, COALESCE(p_issue_date, CURRENT_DATE),
    NULLIF(trim(COALESCE(p_description, '')), ''), p_payment_terms, 'draft', 'receivable', p_quotation_id, auth.uid()
  )
  RETURNING * INTO v_inv;

  IF p_send THEN
    v_inv := send_invoice(v_inv.id);
  END IF;
  RETURN v_inv;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.create_customer_invoice(text, numeric, text, date, uuid, boolean, boolean, text, text, text, uuid, date, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_customer_invoice(text, numeric, text, date, uuid, boolean, boolean, text, text, text, uuid, date, boolean, boolean) TO authenticated;

-- ── 2. verify_pod ─────────────────────────────────────────────────────────
-- Returns the POD id, the invoice (if the trip has a price), and whether
-- the invoice is in the books.
CREATE OR REPLACE FUNCTION public.verify_pod(p_pod_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_role text := current_user_role();
  v_pod record;
  v_trip jsonb;
  v_trip_id uuid;
  v_revenue numeric;
  v_vat_applicable boolean;
  v_tax record;
  v_ccy text;
  v_customer_name text;
  v_inv invoices;
  v_created boolean := false;
  v_posted boolean := false;
  v_note text;
BEGIN
  IF v_role NOT IN ('CEO', 'ADMIN', 'OPERATOR', 'ACCOUNTANT') THEN
    RAISE EXCEPTION 'Your role cannot verify proof of delivery';
  END IF;

  SELECT id, trip_id, pod_number, status INTO v_pod FROM proof_of_delivery WHERE id = p_pod_id FOR UPDATE;
  IF v_pod.id IS NULL THEN RAISE EXCEPTION 'Proof of delivery not found'; END IF;
  IF v_pod.status = 'rejected' THEN
    RAISE EXCEPTION 'POD % was rejected. Record a new POD for this delivery.', v_pod.pod_number;
  END IF;
  v_trip_id := v_pod.trip_id;

  SELECT to_jsonb(t) INTO v_trip FROM trips t WHERE t.id = v_trip_id FOR UPDATE;
  IF v_trip IS NULL THEN RAISE EXCEPTION 'The trip for POD % no longer exists', v_pod.pod_number; END IF;

  UPDATE proof_of_delivery
     SET verified = true, status = 'verified', verified_by = auth.uid(), verified_at = COALESCE(verified_at, now())
   WHERE id = p_pod_id;

  -- One invoice per delivery, however often Verify is pressed.
  SELECT * INTO v_inv FROM invoices
   WHERE COALESCE(type, 'receivable') <> 'payable'
     AND (pod_id = p_pod_id OR trip_id = v_trip_id)
     AND status <> 'cancelled'
   ORDER BY created_at NULLS LAST
   LIMIT 1;

  v_revenue := COALESCE(
    NULLIF(v_trip->>'sales_amount', '')::numeric, NULLIF(v_trip->>'salesAmount', '')::numeric,
    NULLIF(v_trip->>'total_amount', '')::numeric, NULLIF(v_trip->>'totalAmount', '')::numeric, 0);

  IF v_inv.id IS NULL AND v_revenue > 0 THEN
    v_vat_applicable := lower(COALESCE(v_trip->>'trip_type', v_trip->>'tripType', '')) <> 'transit';
    SELECT * INTO v_tax FROM invoice_tax_totals(v_revenue, v_vat_applicable, false);
    v_ccy := upper(COALESCE(NULLIF(v_trip->>'currency', ''), 'TZS'));
    v_customer_name := COALESCE(NULLIF(v_trip->>'client_name', ''), NULLIF(v_trip->>'customer_name', ''), NULLIF(v_trip->>'client', ''));
    IF v_customer_name IS NULL AND NULLIF(v_trip->>'customer_id', '') IS NOT NULL THEN
      SELECT COALESCE(to_jsonb(c)->>'company_name', to_jsonb(c)->>'name') INTO v_customer_name
        FROM customers c WHERE c.id = (v_trip->>'customer_id')::uuid;
    END IF;

    INSERT INTO invoices (
      invoice_number, client_name, customer_name, customer_id,
      trip_id, pod_id, shipment_id, auto_generated, generated_after_pod,
      amount, subtotal, vat_applicable, vat_amount, wht_applicable, wht_amount,
      total_amount, total_payable, currency, due_date, issue_date,
      description, status, type, created_by
    ) VALUES (
      next_doc_number('invoice'), COALESCE(v_customer_name, 'Customer'), v_customer_name,
      NULLIF(v_trip->>'customer_id', '')::uuid,
      v_trip_id, p_pod_id, NULLIF(v_trip->>'shipment_id', '')::uuid, true, true,
      v_revenue, v_revenue, v_vat_applicable, v_tax.vat_amount, false, 0,
      v_tax.total_amount, v_tax.total_payable, v_ccy, CURRENT_DATE + 30, CURRENT_DATE,
      'Transport ' || COALESCE(v_trip->>'origin', '') || ' to ' || COALESCE(v_trip->>'destination', '')
        || COALESCE(' (trip ' || (v_trip->>'trip_number') || ')', '') || ', POD ' || v_pod.pod_number,
      'draft', 'receivable', auth.uid()
    )
    RETURNING * INTO v_inv;
    v_created := true;
  ELSIF v_inv.id IS NULL THEN
    v_note := 'The trip has no price, so no invoice was raised. Add the price on the trip, then verify again.';
  END IF;

  IF v_inv.id IS NOT NULL THEN
    IF v_inv.pod_id IS NULL THEN
      UPDATE invoices SET pod_id = p_pod_id WHERE id = v_inv.id AND pod_id IS NULL;
    END IF;
    IF v_inv.status IN ('draft', 'pending') AND v_inv.journal_entry_id IS NULL THEN
      IF v_role IN ('CEO', 'ADMIN', 'ACCOUNTANT') THEN
        v_inv := send_invoice(v_inv.id);
        v_posted := true;
      ELSE
        v_note := 'Invoice ' || v_inv.invoice_number || ' is a draft. An accountant needs to send it.';
      END IF;
    ELSE
      v_posted := v_inv.journal_entry_id IS NOT NULL;
    END IF;
  END IF;

  -- The trip is delivered. pod_status is set only where the column exists.
  UPDATE trips SET status = 'delivered' WHERE id = v_trip_id;
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'trips' AND column_name = 'pod_status') THEN
    EXECUTE 'UPDATE trips SET pod_status = ''verified'' WHERE id = $1' USING v_trip_id;
  END IF;

  RETURN jsonb_build_object(
    'pod_id', p_pod_id,
    'invoice_id', v_inv.id,
    'invoice_number', v_inv.invoice_number,
    'invoice_created', v_created,
    'invoice_posted', v_posted,
    'note', v_note
  );
END;
$$;
REVOKE EXECUTE ON FUNCTION public.verify_pod(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_pod(uuid) TO authenticated;

INSERT INTO public.schema_migrations (version) VALUES ('157_customer_invoice_and_pod_verify.sql')
ON CONFLICT (version) DO NOTHING;

NOTIFY pgrst, 'reload schema';
