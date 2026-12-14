-- 155: Customer receipts and supplier-bill payments become one all-or-nothing
-- database step each, and payment reversal is fixed.
--
-- Problems this fixes (all in production code before this migration):
--
-- 1. Recording a customer payment was 4-5 separate browser calls: move the
--    bank money + post the journal, then insert the payment, then the
--    allocations, then update each invoice. If any later step failed (network
--    drop, RLS, a constraint) the money had already moved and been posted, but
--    the payment record or the invoice balance was missing.
-- 2. The invoice's new paid_amount was computed in the browser from the
--    value it had loaded earlier. Two people (or two tabs) recording against
--    the same invoice overwrote each other's payment.
-- 3. Each click made a fresh idempotency key, so a double-click or retry
--    could post the same receipt twice.
-- 4. Supplier bill payments (invoices with type = 'payable'):
--    - no check against the balance: a bill could be paid more than it owed;
--    - if no "Accounts Payable" account existed in the bill's currency, the
--      bank balance dropped but no journal entry was posted;
--    - the bill's own journal_entry_id (its accrual entry) was overwritten
--      with the payment's entry;
--    - no `payments` row was created, so supplier payments never appeared in
--      the Payments list and could not be reconciled or reversed.
-- 5. reverse_customer_payment() always moved money OUT of the bank, and took
--    every allocation off the invoice, including cross-currency allocations
--    that were never added to it in the first place.
--
-- Safe to run more than once. Run in the Supabase SQL editor.

-- Columns the app already writes; added only if this database lacks them.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS payment_method text;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS vendor text;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS paid_at timestamptz;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS paid_amount numeric NOT NULL DEFAULT 0;

-- ─── Shared: apply a same-currency amount to an invoice's cached balance ────
-- Locks the invoice row and works from the value in the database, never from
-- a value a browser loaded earlier.
CREATE OR REPLACE FUNCTION public.apply_invoice_payment(p_invoice_id uuid, p_amount numeric, p_currency text, p_method text DEFAULT NULL)
RETURNS invoices
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_inv invoices%ROWTYPE;
  v_total numeric;
  v_paid numeric;
BEGIN
  SELECT * INTO v_inv FROM invoices WHERE id = p_invoice_id FOR UPDATE;
  IF v_inv.id IS NULL THEN
    RAISE EXCEPTION 'Invoice % not found.', p_invoice_id;
  END IF;
  -- Cross-currency allocations are recorded but left for manual settlement,
  -- as before.
  IF upper(COALESCE(v_inv.currency, 'TZS')) <> upper(COALESCE(p_currency, 'TZS')) THEN
    RETURN v_inv;
  END IF;

  v_total := COALESCE(v_inv.total_amount, v_inv.amount, 0);
  v_paid := GREATEST(0, COALESCE(v_inv.paid_amount, 0) + p_amount);

  UPDATE invoices
     SET paid_amount = v_paid,
         status = CASE
                    WHEN v_paid >= v_total - 0.01 THEN 'paid'
                    WHEN v_paid > 0.01 THEN 'partial'
                    WHEN invoices.status IN ('paid', 'partial') THEN
                      CASE WHEN invoices.type = 'payable' THEN 'pending' ELSE 'unpaid' END
                    ELSE invoices.status
                  END,
         paid_at = CASE WHEN v_paid >= v_total - 0.01 THEN COALESCE(invoices.paid_at, now()) ELSE NULL END,
         payment_method = COALESCE(p_method, invoices.payment_method)
   WHERE id = p_invoice_id
   RETURNING * INTO v_inv;
  RETURN v_inv;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.apply_invoice_payment(uuid, numeric, text, text) FROM PUBLIC, anon, authenticated;

-- ─── Postable account by name pattern + currency (same rule as the app) ─────
CREATE OR REPLACE FUNCTION public.find_postable_account(p_name_pattern text, p_category text, p_currency text)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT code FROM accounts
   WHERE name ILIKE p_name_pattern AND category = p_category AND currency = p_currency
     AND is_postable AND is_active
   ORDER BY code LIMIT 1
$$;
REVOKE EXECUTE ON FUNCTION public.find_postable_account(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.find_postable_account(text, text, text) TO authenticated;

-- ─── Customer receipt: one step ─────────────────────────────────────────────
-- p_allocations: [{"invoice_id": "...", "amount": 123.45}, ...]
CREATE OR REPLACE FUNCTION public.record_customer_payment(
  p_customer_id uuid,
  p_customer_name text,
  p_bank_account_id uuid,
  p_amount numeric,
  p_currency text,
  p_payment_date date,
  p_method text,
  p_notes text DEFAULT NULL,
  p_allocations jsonb DEFAULT '[]'::jsonb,
  p_idempotency_key uuid DEFAULT NULL
)
RETURNS payments
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_ar text;
  v_alloc jsonb;
  v_alloc_total numeric := 0;
  v_count int := 0;
  v_ref text;
  v_numbers text[] := '{}';
  v_inv invoices%ROWTYPE;
  v_txn bank_transactions%ROWTYPE;
  v_payment payments%ROWTYPE;
BEGIN
  IF current_user_role() NOT IN ('CEO','ADMIN','ACCOUNTANT','CASHIER') THEN
    RAISE EXCEPTION 'Only CEO/ADMIN/ACCOUNTANT/CASHIER may record payments';
  END IF;
  IF p_customer_id IS NULL THEN RAISE EXCEPTION 'A customer is required.'; END IF;
  IF p_bank_account_id IS NULL THEN RAISE EXCEPTION 'Choose which bank account received this payment.'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'Amount must be greater than 0.'; END IF;

  -- A retry of the same submission returns the payment already recorded.
  IF p_idempotency_key IS NOT NULL THEN
    SELECT p.* INTO v_payment FROM payments p
      JOIN bank_transactions t ON t.id = p.bank_transaction_id
     WHERE t.bank_account_id = p_bank_account_id AND t.idempotency_key = p_idempotency_key;
    IF v_payment.id IS NOT NULL THEN RETURN v_payment; END IF;
  END IF;

  v_ar := find_postable_account('%receivable%', 'ASSETS', p_currency);
  IF v_ar IS NULL THEN
    RAISE EXCEPTION 'No "Accounts Receivable" account exists in % — add one to the Chart of Accounts first.', p_currency;
  END IF;

  -- Validate allocations before any money moves.
  FOR v_alloc IN SELECT * FROM jsonb_array_elements(COALESCE(p_allocations, '[]'::jsonb)) LOOP
    IF COALESCE((v_alloc->>'amount')::numeric, 0) <= 0 THEN CONTINUE; END IF;
    SELECT * INTO v_inv FROM invoices WHERE id = (v_alloc->>'invoice_id')::uuid;
    IF v_inv.id IS NULL THEN RAISE EXCEPTION 'Invoice in this payment was not found.'; END IF;
    IF v_inv.customer_id IS DISTINCT FROM p_customer_id THEN
      RAISE EXCEPTION 'Invoice % belongs to a different customer.', v_inv.invoice_number;
    END IF;
    IF v_inv.status IN ('draft', 'cancelled') THEN
      RAISE EXCEPTION 'Invoice % is % and cannot take a payment.', v_inv.invoice_number, v_inv.status;
    END IF;
    IF upper(COALESCE(v_inv.currency,'TZS')) = upper(p_currency)
       AND COALESCE(v_inv.paid_amount,0) + (v_alloc->>'amount')::numeric > COALESCE(v_inv.total_amount, v_inv.amount, 0) + 0.01 THEN
      RAISE EXCEPTION 'Invoice % only has % % left to pay.', v_inv.invoice_number,
        round(COALESCE(v_inv.total_amount, v_inv.amount, 0) - COALESCE(v_inv.paid_amount,0), 2), v_inv.currency;
    END IF;
    v_alloc_total := v_alloc_total + (v_alloc->>'amount')::numeric;
    v_count := v_count + 1;
    v_numbers := v_numbers || COALESCE(v_inv.invoice_number, '');
  END LOOP;
  IF v_alloc_total > p_amount + 0.01 THEN
    RAISE EXCEPTION 'Allocated more than the payment amount. Reduce an allocation or increase the payment amount.';
  END IF;
  v_ref := CASE WHEN v_count = 0 THEN NULL WHEN v_count <= 3 THEN array_to_string(v_numbers, ', ') ELSE v_count || ' invoices' END;

  v_txn := post_bank_transaction(
    p_bank_account_id := p_bank_account_id, p_amount := p_amount, p_direction := 'in',
    p_transaction_type := 'deposit', p_currency := p_currency,
    p_description := 'Payment received from ' || COALESCE(p_customer_name, 'customer'),
    p_reference := CASE WHEN v_count = 1 THEN v_numbers[1] ELSE NULL END,
    p_reference_type := 'customer', p_reference_id := p_customer_id,
    p_transaction_date := COALESCE(p_payment_date, CURRENT_DATE),
    p_contra_account_code := v_ar, p_idempotency_key := COALESCE(p_idempotency_key, gen_random_uuid())
  );

  INSERT INTO payments (payment_number, direction, counterparty_type, counterparty_id, counterparty_name,
                        bank_account_id, amount, currency, payment_date, method, reference, notes, status,
                        bank_transaction_id, journal_entry_id, created_by)
  VALUES (next_doc_number('payment'), 'in', 'customer', p_customer_id, p_customer_name,
          p_bank_account_id, p_amount, p_currency, COALESCE(p_payment_date, CURRENT_DATE), p_method, v_ref,
          NULLIF(btrim(COALESCE(p_notes,'')), ''), 'posted', v_txn.id, v_txn.journal_entry_id, auth.uid())
  RETURNING * INTO v_payment;

  FOR v_alloc IN SELECT * FROM jsonb_array_elements(COALESCE(p_allocations, '[]'::jsonb)) LOOP
    IF COALESCE((v_alloc->>'amount')::numeric, 0) <= 0 THEN CONTINUE; END IF;
    INSERT INTO payment_allocations (payment_id, invoice_id, amount)
    VALUES (v_payment.id, (v_alloc->>'invoice_id')::uuid, (v_alloc->>'amount')::numeric);
    PERFORM apply_invoice_payment((v_alloc->>'invoice_id')::uuid, (v_alloc->>'amount')::numeric, p_currency, p_method);
  END LOOP;

  RETURN v_payment;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.record_customer_payment(uuid, text, uuid, numeric, text, date, text, text, jsonb, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_customer_payment(uuid, text, uuid, numeric, text, date, text, text, jsonb, uuid) TO authenticated;

-- ─── Supplier bill payment: one step ────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.record_bill_payment(
  p_bill_id uuid,
  p_bank_account_id uuid,
  p_amount numeric,
  p_method text,
  p_payment_date date DEFAULT CURRENT_DATE,
  p_reference text DEFAULT NULL,
  p_idempotency_key uuid DEFAULT NULL
)
RETURNS payments
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_bill invoices%ROWTYPE;
  v_ap text;
  v_balance numeric;
  v_name text;
  v_txn bank_transactions%ROWTYPE;
  v_payment payments%ROWTYPE;
BEGIN
  IF current_user_role() NOT IN ('CEO','ADMIN','ACCOUNTANT','CASHIER') THEN
    RAISE EXCEPTION 'Only CEO/ADMIN/ACCOUNTANT/CASHIER may pay bills';
  END IF;
  IF p_bank_account_id IS NULL THEN RAISE EXCEPTION 'Choose the bank account to pay from.'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'Amount must be greater than 0.'; END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT p.* INTO v_payment FROM payments p
      JOIN bank_transactions t ON t.id = p.bank_transaction_id
     WHERE t.bank_account_id = p_bank_account_id AND t.idempotency_key = p_idempotency_key;
    IF v_payment.id IS NOT NULL THEN RETURN v_payment; END IF;
  END IF;

  SELECT * INTO v_bill FROM invoices WHERE id = p_bill_id FOR UPDATE;
  IF v_bill.id IS NULL OR COALESCE(v_bill.type, '') <> 'payable' THEN
    RAISE EXCEPTION 'Supplier bill not found.';
  END IF;
  IF v_bill.status IN ('draft', 'cancelled') THEN
    RAISE EXCEPTION 'Bill % is % and cannot be paid.', v_bill.invoice_number, v_bill.status;
  END IF;
  v_balance := COALESCE(v_bill.total_amount, v_bill.amount, 0) - COALESCE(v_bill.paid_amount, 0);
  IF v_balance <= 0.01 THEN
    RAISE EXCEPTION 'Bill % is already fully paid.', v_bill.invoice_number;
  END IF;
  IF p_amount > v_balance + 0.01 THEN
    RAISE EXCEPTION 'Bill % only has % % left to pay.', v_bill.invoice_number, round(v_balance, 2), v_bill.currency;
  END IF;

  v_ap := find_postable_account('%accounts payable%', 'LIABILITIES', COALESCE(v_bill.currency, 'TZS'));
  IF v_ap IS NULL THEN
    RAISE EXCEPTION 'No "Accounts Payable" account exists in % — add one to the Chart of Accounts first.', COALESCE(v_bill.currency, 'TZS');
  END IF;

  v_name := COALESCE(NULLIF(v_bill.vendor, ''), v_bill.customer_name, 'supplier');
  v_txn := post_bank_transaction(
    p_bank_account_id := p_bank_account_id, p_amount := p_amount, p_direction := 'out',
    p_transaction_type := 'withdrawal', p_currency := COALESCE(v_bill.currency, 'TZS'),
    p_description := 'Supplier bill payment ' || COALESCE(v_bill.invoice_number, '') || ' - ' || v_name,
    p_reference := COALESCE(p_reference, v_bill.invoice_number),
    p_reference_type := 'invoice', p_reference_id := v_bill.id,
    p_transaction_date := COALESCE(p_payment_date, CURRENT_DATE),
    p_contra_account_code := v_ap, p_idempotency_key := COALESCE(p_idempotency_key, gen_random_uuid())
  );

  INSERT INTO payments (payment_number, direction, counterparty_type, counterparty_name,
                        bank_account_id, amount, currency, payment_date, method, reference, status,
                        bank_transaction_id, journal_entry_id, created_by)
  VALUES (next_doc_number('payment'), 'out', 'vendor', v_name,
          p_bank_account_id, p_amount, COALESCE(v_bill.currency, 'TZS'), COALESCE(p_payment_date, CURRENT_DATE),
          p_method, COALESCE(p_reference, v_bill.invoice_number), 'posted', v_txn.id, v_txn.journal_entry_id, auth.uid())
  RETURNING * INTO v_payment;

  INSERT INTO payment_allocations (payment_id, invoice_id, amount) VALUES (v_payment.id, v_bill.id, p_amount);
  PERFORM apply_invoice_payment(v_bill.id, p_amount, COALESCE(v_bill.currency, 'TZS'), p_method);

  RETURN v_payment;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.record_bill_payment(uuid, uuid, numeric, text, date, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_bill_payment(uuid, uuid, numeric, text, date, text, uuid) TO authenticated;

-- ─── Reversal: works for receipts and supplier payments ─────────────────────
CREATE OR REPLACE FUNCTION public.reverse_customer_payment(p_payment_id uuid, p_reason text DEFAULT NULL)
RETURNS payments
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_payment payments%ROWTYPE;
  v_alloc record;
  v_bank_code text;
  v_contra_code text;
  v_rev_txn bank_transactions%ROWTYPE;
BEGIN
  IF current_user_role() NOT IN ('CEO','ADMIN') THEN
    RAISE EXCEPTION 'Only CEO/ADMIN may reverse a payment';
  END IF;

  SELECT * INTO v_payment FROM payments WHERE id = p_payment_id FOR UPDATE;
  IF v_payment.id IS NULL THEN RAISE EXCEPTION 'Payment not found.'; END IF;
  IF v_payment.status = 'voided' THEN RAISE EXCEPTION 'This payment has already been reversed.'; END IF;
  IF v_payment.reconciled THEN
    RAISE EXCEPTION 'This payment is reconciled against a bank statement line — un-reconcile it first, then reverse.';
  END IF;
  IF v_payment.bank_account_id IS NULL OR v_payment.journal_entry_id IS NULL THEN
    RAISE EXCEPTION 'This payment has no linked bank transaction or journal entry to reverse.';
  END IF;

  SELECT coa_account_code INTO v_bank_code FROM bank_accounts WHERE id = v_payment.bank_account_id;
  SELECT account_code INTO v_contra_code
    FROM journal_entry_lines
   WHERE journal_entry_id = v_payment.journal_entry_id
     AND account_code IS DISTINCT FROM v_bank_code
   LIMIT 1;
  IF v_contra_code IS NULL THEN
    RAISE EXCEPTION 'Could not determine the original accounting entry for this payment.';
  END IF;

  -- Undo in the opposite direction: a receipt takes money back out of the
  -- bank, a supplier payment puts it back in.
  v_rev_txn := post_bank_transaction(
    p_bank_account_id   := v_payment.bank_account_id,
    p_amount            := v_payment.amount,
    p_direction         := CASE WHEN v_payment.direction = 'out' THEN 'in' ELSE 'out' END,
    p_transaction_type  := 'payment_reversal',
    p_currency          := v_payment.currency,
    p_description       := 'Reversal of payment ' || COALESCE(v_payment.payment_number, v_payment.id::text),
    p_reference         := v_payment.payment_number,
    p_reference_type    := 'payment',
    p_reference_id      := v_payment.id,
    p_transaction_date  := CURRENT_DATE,
    p_contra_account_code := v_contra_code,
    p_idempotency_key   := gen_random_uuid()
  );

  -- Take back only what the payment added: same-currency allocations.
  FOR v_alloc IN SELECT * FROM payment_allocations WHERE payment_id = p_payment_id LOOP
    PERFORM apply_invoice_payment(v_alloc.invoice_id, -v_alloc.amount, v_payment.currency, NULL);
  END LOOP;

  UPDATE payments
     SET status = 'voided',
         reversed_at = now(),
         reversed_by = auth.uid(),
         reversal_reason = NULLIF(btrim(p_reason), ''),
         reversal_journal_entry_id = v_rev_txn.journal_entry_id,
         reversal_bank_transaction_id = v_rev_txn.id
   WHERE id = p_payment_id
   RETURNING * INTO v_payment;

  RETURN v_payment;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.reverse_customer_payment(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reverse_customer_payment(uuid, text) TO authenticated;

INSERT INTO public.schema_migrations (version) VALUES ('155_atomic_payments.sql')
ON CONFLICT (version) DO NOTHING;

NOTIFY pgrst, 'reload schema';
