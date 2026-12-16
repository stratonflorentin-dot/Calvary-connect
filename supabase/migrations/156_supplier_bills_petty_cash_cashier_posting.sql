-- 156: Supplier bills go into the books, petty cash becomes one step, and
-- cashiers can do the money jobs they were given.
--
-- 1. Cashiers could not post anything that reached the books.
--    post_journal_entry() only lets CEO/ADMIN/ACCOUNTANT post, and every
--    money function (post_bank_transaction, petty cash, payments) goes
--    through it. So a CASHIER was refused even inside functions that had
--    already checked a cashier may use them: petty cash payments and
--    top-ups, cash request payouts, recording payments.
--    Fix: the checks and posting move into post_journal_entry_core(), which
--    only database functions can call (not the browser). post_journal_entry()
--    keeps its role check for direct posting from the app, then calls the
--    core. post_bank_transaction() (which checks its own roles) now calls
--    the core. Nothing else changes in either function.
--
-- 2. Supplier bills (invoices with type = 'payable') were never recorded in
--    the books when created: no "expense / Accounts Payable" entry. Paying
--    one took it out of Accounts Payable anyway, pushing that account below
--    zero, and the cost never reached the ledger's Profit & Loss.
--    Fix: create_supplier_bill() saves the bill and records the cost in one
--    step; post_supplier_bill() records an older bill. Paying a bill records
--    it first if needed (the payer chooses the expense account).
--    A bill counts as recorded when the books hold its own entry
--    (reference_type 'SUPPLIER_BILL'). Its journal_entry_id field is not
--    trusted for this: older payment code overwrote it with the payment's.
--
-- 3. Accounts Payable is now always 2101 (or 2101-USD etc.), the live
--    account. Looking it up by name could pick 2001, a dead duplicate.
--
-- 4. Expenses turned into bills: the bill now carries source_expense_id,
--    and the expense is marked paid when the bill is fully paid (and goes
--    back to approved if that payment is reversed). An expense already in
--    the books (petty cash, payroll: expenses.journal_entry_id set) cannot
--    become a bill, so it is never counted twice.
--
-- 5. Petty cash was 3-4 separate browser steps (journal, petty cash record,
--    expense row) with the cash box balance worked out in the browser from
--    what it had loaded, so two entries at once or a back-dated entry gave
--    a wrong balance, and a double-click posted twice. record_petty_cash()
--    does it all in one step, under a lock, from the latest balance in the
--    database, with a key per submission.
--
-- Run after 155. Safe to run more than once.

-- ─── 1. Posting core ────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.post_journal_entry_core(p_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_entry journal_entries;
  v_debits numeric;
  v_credits numeric;
  v_mismatch record;
  v_header record;
BEGIN
  SELECT * INTO v_entry FROM journal_entries WHERE id = p_id FOR UPDATE;
  IF v_entry.id IS NULL THEN RAISE EXCEPTION 'Journal entry not found'; END IF;
  IF v_entry.status = 'posted' OR v_entry.is_posted THEN
    RAISE EXCEPTION 'Journal entry is already posted';
  END IF;
  IF NOT is_period_open(COALESCE(v_entry.entry_date, v_entry.date, CURRENT_DATE)) THEN
    RAISE EXCEPTION 'Fiscal period is closed';
  END IF;
  SELECT COALESCE(SUM(debit_amount),0), COALESCE(SUM(credit_amount),0)
    INTO v_debits, v_credits
    FROM journal_entry_lines WHERE journal_entry_id = p_id;
  IF v_debits = 0 AND v_credits = 0 THEN
    RAISE EXCEPTION 'Journal entry has no lines';
  END IF;
  IF v_debits <> v_credits THEN
    RAISE EXCEPTION 'Journal is not balanced: debits % <> credits %', v_debits, v_credits;
  END IF;

  SELECT l.account_code, a.name INTO v_header
    FROM journal_entry_lines l
    JOIN accounts a ON a.code = l.account_code
   WHERE l.journal_entry_id = p_id
     AND a.is_postable = false
   LIMIT 1;
  IF v_header.account_code IS NOT NULL THEN
    RAISE EXCEPTION 'Account % (%) is a header account and cannot be posted to directly — pick a specific account under it',
      v_header.account_code, v_header.name;
  END IF;

  SELECT l.account_code, COALESCE(l.currency, v_entry.currency) AS line_currency, a.currency AS account_currency
    INTO v_mismatch
    FROM journal_entry_lines l
    JOIN accounts a ON a.code = l.account_code
   WHERE l.journal_entry_id = p_id
     AND a.currency IS DISTINCT FROM COALESCE(l.currency, v_entry.currency)
   LIMIT 1;
  IF v_mismatch.account_code IS NOT NULL THEN
    RAISE EXCEPTION 'Account % is % but this entry is % — post to a %-denominated account instead',
      v_mismatch.account_code, v_mismatch.account_currency, v_mismatch.line_currency, v_mismatch.line_currency;
  END IF;

  UPDATE journal_entries
     SET status = 'posted', is_posted = true,
         total_debit = v_debits, total_credit = v_credits,
         posted_at = now(), posted_by = auth.uid(), updated_at = now()
   WHERE id = p_id;

  UPDATE accounts a
     SET current_balance = COALESCE(a.current_balance, 0) +
           CASE WHEN a.type = 'debit'
                THEN l.d - l.c
                ELSE l.c - l.d
           END,
         updated_at = now()
    FROM (
      SELECT account_code, SUM(debit_amount) AS d, SUM(credit_amount) AS c
        FROM journal_entry_lines
       WHERE journal_entry_id = p_id
       GROUP BY account_code
    ) l
   WHERE a.code = l.account_code;
END;
$$;
-- Only database functions may call the core directly.
REVOKE EXECUTE ON FUNCTION public.post_journal_entry_core(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.post_journal_entry(p_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF current_user_role() NOT IN ('CEO','ADMIN','ACCOUNTANT') THEN
    RAISE EXCEPTION 'Your role cannot post journal entries';
  END IF;
  PERFORM post_journal_entry_core(p_id);
END;
$$;
GRANT EXECUTE ON FUNCTION public.post_journal_entry(uuid) TO authenticated;

-- post_bank_transaction (as in 133), calling the core instead.
CREATE OR REPLACE FUNCTION public.post_bank_transaction(p_bank_account_id uuid, p_amount numeric, p_direction text, p_transaction_type text, p_currency text, p_description text, p_reference text DEFAULT NULL::text, p_reference_type text DEFAULT NULL::text, p_reference_id uuid DEFAULT NULL::uuid, p_transaction_date date DEFAULT CURRENT_DATE, p_contra_account_code text DEFAULT NULL::text, p_idempotency_key uuid DEFAULT NULL::uuid)
 RETURNS bank_transactions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_account bank_accounts%ROWTYPE;
  v_rate numeric;
  v_converted numeric;
  v_delta numeric;
  v_txn bank_transactions%ROWTYPE;
  v_entry_id uuid;
BEGIN
  IF current_user_role() NOT IN ('CEO','ADMIN','ACCOUNTANT','CASHIER') THEN
    RAISE EXCEPTION 'Only CEO/ADMIN/ACCOUNTANT/CASHIER may post bank transactions';
  END IF;

  IF p_direction NOT IN ('in','out') THEN
    RAISE EXCEPTION 'p_direction must be ''in'' or ''out''';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'p_amount must be a positive number';
  END IF;

  SELECT * INTO v_account FROM bank_accounts WHERE id = p_bank_account_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bank account % not found', p_bank_account_id;
  END IF;

  IF p_currency = v_account.currency THEN
    v_converted := p_amount;
  ELSE
    SELECT rate INTO v_rate
      FROM exchange_rates
     WHERE from_currency = p_currency AND to_currency = v_account.currency
     ORDER BY effective_date DESC
     LIMIT 1;
    IF v_rate IS NULL THEN
      RAISE EXCEPTION 'No exchange rate found for % -> %', p_currency, v_account.currency;
    END IF;
    v_converted := p_amount * v_rate;
  END IF;

  v_delta := CASE WHEN p_direction = 'in' THEN v_converted ELSE -v_converted END;

  IF p_idempotency_key IS NOT NULL AND EXISTS (
    SELECT 1 FROM bank_transactions
     WHERE bank_account_id = p_bank_account_id AND idempotency_key = p_idempotency_key
  ) THEN
    RAISE EXCEPTION 'DUPLICATE_TRANSACTION: this payment was already posted';
  END IF;

  INSERT INTO bank_transactions (
    bank_account_id, transaction_date, description, reference,
    transaction_type, amount, currency, debit, credit,
    reference_type, reference_id, idempotency_key, created_by
  ) VALUES (
    p_bank_account_id, p_transaction_date, p_description, p_reference,
    p_transaction_type, v_converted, v_account.currency,
    CASE WHEN p_direction = 'out' THEN v_converted ELSE 0 END,
    CASE WHEN p_direction = 'in' THEN v_converted ELSE 0 END,
    p_reference_type, p_reference_id, p_idempotency_key, auth.uid()
  )
  RETURNING * INTO v_txn;

  UPDATE bank_accounts
     SET current_balance = COALESCE(current_balance, 0) + v_delta,
         updated_at = now()
   WHERE id = p_bank_account_id;

  IF v_account.coa_account_code IS NOT NULL AND p_contra_account_code IS NOT NULL THEN
    INSERT INTO journal_entries (entry_number, entry_date, description, reference, is_posted, status, created_by, reference_type, reference_id, currency)
    VALUES (generate_entry_number(), p_transaction_date, p_description, p_reference, false, 'draft', auth.uid(), p_reference_type, p_reference_id, v_account.currency)
    RETURNING id INTO v_entry_id;

    INSERT INTO journal_entry_lines (journal_entry_id, account_code, debit_amount, credit_amount, description, currency)
    VALUES
      (v_entry_id, CASE WHEN p_direction = 'out' THEN p_contra_account_code ELSE v_account.coa_account_code END, v_converted, 0, p_description, v_account.currency),
      (v_entry_id, CASE WHEN p_direction = 'out' THEN v_account.coa_account_code ELSE p_contra_account_code END, 0, v_converted, p_description, v_account.currency);

    PERFORM post_journal_entry_core(v_entry_id);
    UPDATE bank_transactions SET journal_entry_id = v_entry_id WHERE id = v_txn.id;
    v_txn.journal_entry_id := v_entry_id;
  END IF;

  RETURN v_txn;
END;
$function$;
GRANT EXECUTE ON FUNCTION public.post_bank_transaction(uuid, numeric, text, text, text, text, text, text, uuid, date, text, uuid) TO authenticated;

-- ─── 3. Accounts Payable for a currency ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.payable_account_for(p_currency text)
RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_cur text := upper(COALESCE(p_currency, 'TZS'));
  v_code text := '2101' || CASE WHEN upper(COALESCE(p_currency, 'TZS')) = 'TZS' THEN '' ELSE '-' || upper(p_currency) END;
BEGIN
  IF EXISTS (SELECT 1 FROM accounts WHERE code = v_code AND is_postable AND is_active
                AND upper(COALESCE(currency, 'TZS')) = v_cur) THEN
    RETURN v_code;
  END IF;
  RETURN find_postable_account('%accounts payable%', 'LIABILITIES', v_cur);
END;
$$;
GRANT EXECUTE ON FUNCTION public.payable_account_for(text) TO authenticated;

-- ─── 2/4. Supplier bills ────────────────────────────────────────────────────
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS expense_account_code text;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS source_expense_id uuid;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS subtotal numeric;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS issue_date date;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS category text;
CREATE INDEX IF NOT EXISTS idx_invoices_source_expense ON invoices(source_expense_id) WHERE source_expense_id IS NOT NULL;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS journal_entry_id uuid;

-- The bill's own "cost / Accounts Payable" entry, if it has one.
CREATE OR REPLACE FUNCTION public.supplier_bill_entry(p_bill_id uuid)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT id FROM journal_entries
   WHERE reference_type = 'SUPPLIER_BILL' AND reference_id = p_bill_id
     AND (status = 'posted' OR is_posted)
   ORDER BY created_at LIMIT 1
$$;
GRANT EXECUTE ON FUNCTION public.supplier_bill_entry(uuid) TO authenticated;

-- Which supplier bills are already in the books (for the bills list).
CREATE OR REPLACE FUNCTION public.supplier_bills_in_books(p_bill_ids uuid[])
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT DISTINCT reference_id FROM journal_entries
   WHERE reference_type = 'SUPPLIER_BILL' AND reference_id = ANY(p_bill_ids)
     AND (status = 'posted' OR is_posted)
$$;
GRANT EXECUTE ON FUNCTION public.supplier_bills_in_books(uuid[]) TO authenticated;

-- Records a supplier bill in the books: Dr expense (or asset) / Cr Accounts Payable.
CREATE OR REPLACE FUNCTION public.post_supplier_bill(p_bill_id uuid, p_expense_account_code text DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_bill invoices%ROWTYPE;
  v_existing uuid;
  v_code text;
  v_acct accounts%ROWTYPE;
  v_ap text;
  v_amount numeric;
  v_cur text;
  v_date date;
  v_entry uuid;
  v_name text;
BEGIN
  SELECT * INTO v_bill FROM invoices WHERE id = p_bill_id FOR UPDATE;
  IF v_bill.id IS NULL OR COALESCE(v_bill.type, '') <> 'payable' THEN
    RAISE EXCEPTION 'Supplier bill not found.';
  END IF;

  v_existing := supplier_bill_entry(p_bill_id);
  IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;

  IF current_user_role() NOT IN ('CEO','ADMIN','ACCOUNTANT') THEN
    RAISE EXCEPTION 'Bill % is not in the books yet. An accountant, admin or CEO must record it (choose its expense account) before it can be paid.', v_bill.invoice_number;
  END IF;
  IF v_bill.status = 'cancelled' THEN
    RAISE EXCEPTION 'Bill % is cancelled.', v_bill.invoice_number;
  END IF;

  v_cur := upper(COALESCE(v_bill.currency, 'TZS'));
  v_code := COALESCE(NULLIF(btrim(COALESCE(p_expense_account_code, '')), ''), v_bill.expense_account_code);
  IF v_code IS NULL THEN
    RAISE EXCEPTION 'Choose the expense account for bill % before it goes into the books.', v_bill.invoice_number;
  END IF;
  SELECT * INTO v_acct FROM accounts WHERE code = v_code;
  IF v_acct.code IS NULL OR NOT COALESCE(v_acct.is_active, true) OR NOT v_acct.is_postable THEN
    RAISE EXCEPTION 'Account % is not an active account that can be posted to.', v_code;
  END IF;
  IF v_acct.category NOT IN ('COST_OF_SALES', 'OPERATING_EXPENSES', 'OTHER_EXPENSES', 'ASSETS') THEN
    RAISE EXCEPTION 'Account % (%) is not an expense or asset account.', v_code, v_acct.name;
  END IF;
  IF upper(COALESCE(v_acct.currency, 'TZS')) <> v_cur THEN
    RAISE EXCEPTION 'Account % is in % but the bill is in % — choose a % account.', v_code, v_acct.currency, v_cur, v_cur;
  END IF;
  v_ap := payable_account_for(v_cur);
  IF v_ap IS NULL THEN
    RAISE EXCEPTION 'No "Accounts Payable" account exists in % — add one to the Chart of Accounts first.', v_cur;
  END IF;

  v_amount := COALESCE(v_bill.total_amount, v_bill.amount, 0);
  IF v_amount <= 0 THEN
    RAISE EXCEPTION 'Bill % has no amount.', v_bill.invoice_number;
  END IF;

  -- The bill's own date, unless that period is already closed (an older
  -- bill recorded late): then today.
  v_date := COALESCE(v_bill.issue_date, v_bill.created_at::date, CURRENT_DATE);
  IF NOT is_period_open(v_date) THEN v_date := CURRENT_DATE; END IF;
  v_name := COALESCE(NULLIF(v_bill.vendor, ''), v_bill.customer_name, 'supplier');

  INSERT INTO journal_entries (entry_number, entry_date, date, description, reference_type, reference_id,
                               currency, status, is_posted, created_by, created_at, updated_at)
  VALUES (generate_entry_number(), v_date, v_date,
          'Supplier bill ' || COALESCE(v_bill.invoice_number, '') || ' — ' || v_name,
          'SUPPLIER_BILL', v_bill.id, v_cur, 'draft', false, auth.uid(), now(), now())
  RETURNING id INTO v_entry;

  INSERT INTO journal_entry_lines (journal_entry_id, account_code, debit_amount, credit_amount, description, currency)
  VALUES (v_entry, v_code, v_amount, 0, COALESCE(v_bill.description, 'Supplier bill ' || COALESCE(v_bill.invoice_number, '')), v_cur),
         (v_entry, v_ap, 0, v_amount, 'Payable — ' || v_name, v_cur);

  PERFORM post_journal_entry_core(v_entry);

  UPDATE invoices SET expense_account_code = v_code, journal_entry_id = v_entry WHERE id = v_bill.id;
  RETURN v_entry;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.post_supplier_bill(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_supplier_bill(uuid, text) TO authenticated;

-- Saves a supplier bill and records it in the books, in one step.
CREATE OR REPLACE FUNCTION public.create_supplier_bill(
  p_vendor text,
  p_amount numeric,
  p_currency text,
  p_due_date date,
  p_expense_account_code text,
  p_bill_number text DEFAULT NULL,
  p_description text DEFAULT NULL,
  p_category text DEFAULT NULL,
  p_issue_date date DEFAULT CURRENT_DATE,
  p_source_expense_id uuid DEFAULT NULL
)
RETURNS invoices
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_exp expenses%ROWTYPE;
  v_bill invoices%ROWTYPE;
  v_number text;
BEGIN
  IF current_user_role() NOT IN ('CEO','ADMIN','ACCOUNTANT') THEN
    RAISE EXCEPTION 'Only CEO/ADMIN/ACCOUNTANT may create supplier bills';
  END IF;
  IF NULLIF(btrim(COALESCE(p_vendor, '')), '') IS NULL THEN RAISE EXCEPTION 'The supplier is required.'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'Amount must be greater than 0.'; END IF;
  IF NULLIF(btrim(COALESCE(p_expense_account_code, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Choose the expense account this bill is for.';
  END IF;

  IF p_source_expense_id IS NOT NULL THEN
    SELECT * INTO v_exp FROM expenses WHERE id = p_source_expense_id FOR UPDATE;
    IF v_exp.id IS NULL THEN RAISE EXCEPTION 'Expense not found.'; END IF;
    IF v_exp.journal_entry_id IS NOT NULL THEN
      RAISE EXCEPTION 'This expense is already in the books (paid through petty cash or payroll). A bill for it would count the cost twice.';
    END IF;
    IF EXISTS (SELECT 1 FROM invoices WHERE source_expense_id = p_source_expense_id AND COALESCE(status, '') <> 'cancelled') THEN
      RAISE EXCEPTION 'This expense already has a supplier bill.';
    END IF;
  END IF;

  v_number := COALESCE(NULLIF(btrim(COALESCE(p_bill_number, '')), ''), next_doc_number('vendor_bill'));
  IF EXISTS (SELECT 1 FROM invoices WHERE invoice_number = v_number) THEN
    RAISE EXCEPTION 'Bill number % is already used.', v_number;
  END IF;

  INSERT INTO invoices (customer_name, vendor, invoice_number, amount, subtotal, total_amount, paid_amount, currency,
                        due_date, issue_date, description, category, status, type, expense_account_code, source_expense_id)
  VALUES (btrim(p_vendor), btrim(p_vendor), v_number, p_amount, p_amount, p_amount, 0, upper(COALESCE(p_currency, 'TZS')),
          p_due_date, COALESCE(p_issue_date, CURRENT_DATE), NULLIF(btrim(COALESCE(p_description, '')), ''),
          NULLIF(btrim(COALESCE(p_category, '')), ''), 'pending', 'payable', p_expense_account_code, p_source_expense_id)
  RETURNING * INTO v_bill;

  PERFORM post_supplier_bill(v_bill.id, p_expense_account_code);

  SELECT * INTO v_bill FROM invoices WHERE id = v_bill.id;
  RETURN v_bill;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.create_supplier_bill(text, numeric, text, date, text, text, text, text, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_supplier_bill(text, numeric, text, date, text, text, text, text, date, uuid) TO authenticated;

-- Balance updates (from 155) now also keep a bill's source expense in step.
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

  IF v_inv.source_expense_id IS NOT NULL THEN
    IF v_inv.status = 'paid' THEN
      UPDATE expenses SET status = 'paid' WHERE id = v_inv.source_expense_id;
    ELSE
      UPDATE expenses SET status = 'approved' WHERE id = v_inv.source_expense_id AND status = 'paid';
    END IF;
  END IF;
  RETURN v_inv;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.apply_invoice_payment(uuid, numeric, text, text) FROM PUBLIC, anon, authenticated;

-- Paying a bill: records it in the books first if needed, then pays it
-- against the same Accounts Payable account. Replaces 155's version (one
-- extra argument: the expense account for a bill not yet in the books).
DROP FUNCTION IF EXISTS public.record_bill_payment(uuid, uuid, numeric, text, date, text, uuid);
CREATE OR REPLACE FUNCTION public.record_bill_payment(
  p_bill_id uuid,
  p_bank_account_id uuid,
  p_amount numeric,
  p_method text,
  p_payment_date date DEFAULT CURRENT_DATE,
  p_reference text DEFAULT NULL,
  p_idempotency_key uuid DEFAULT NULL,
  p_expense_account_code text DEFAULT NULL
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

  -- A retry of a payment that already went through returns that payment.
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

  -- In the books first, so the payment clears a real payable.
  PERFORM post_supplier_bill(v_bill.id, p_expense_account_code);

  v_ap := payable_account_for(COALESCE(v_bill.currency, 'TZS'));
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
REVOKE EXECUTE ON FUNCTION public.record_bill_payment(uuid, uuid, numeric, text, date, text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_bill_payment(uuid, uuid, numeric, text, date, text, uuid, text) TO authenticated;

-- ─── 5. Petty cash in one step ──────────────────────────────────────────────
ALTER TABLE petty_cash_transactions ADD COLUMN IF NOT EXISTS idempotency_key uuid;
ALTER TABLE petty_cash_transactions ADD COLUMN IF NOT EXISTS payment_method text NOT NULL DEFAULT 'cash';
ALTER TABLE petty_cash_transactions ADD COLUMN IF NOT EXISTS mobile_money_account_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS idx_petty_cash_idempotency ON petty_cash_transactions(idempotency_key) WHERE idempotency_key IS NOT NULL;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS account_code text;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS payment_method text;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS client_reference text;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS petty_cash_transaction_id uuid;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS created_by uuid;

-- The cash box balance: the most recently recorded entry's running balance
-- (not the latest-dated one: a back-dated entry is still the newest).
CREATE OR REPLACE FUNCTION public.petty_cash_balance()
RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT COALESCE((SELECT running_balance FROM petty_cash_transactions
                    ORDER BY created_at DESC, transaction_number DESC LIMIT 1), 0)
$$;
GRANT EXECUTE ON FUNCTION public.petty_cash_balance() TO authenticated;

CREATE OR REPLACE FUNCTION public.record_petty_cash(
  p_type text,                                -- 'debit' = paid out, 'credit' = top-up
  p_amount numeric,
  p_date date,
  p_description text,
  p_reference text DEFAULT NULL,
  p_expense_account_code text DEFAULT NULL,   -- debit: what it was for
  p_payment_method text DEFAULT 'cash',       -- debit: 'cash' or 'mobile_money'
  p_mobile_money_account_id uuid DEFAULT NULL,
  p_funding_account_id uuid DEFAULT NULL,     -- credit: the bank account it came from
  p_idempotency_key uuid DEFAULT NULL
)
RETURNS petty_cash_transactions
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_row petty_cash_transactions%ROWTYPE;
  v_box accounts%ROWTYPE;
  v_exp accounts%ROWTYPE;
  v_cur text;
  v_balance numeric;
  v_new numeric;
  v_number text;
  v_entry uuid;
  v_txn bank_transactions%ROWTYPE;
  v_method text := COALESCE(NULLIF(p_payment_method, ''), 'cash');
  v_desc text := btrim(COALESCE(p_description, ''));
  v_ref text := NULLIF(btrim(COALESCE(p_reference, '')), '');
  v_date date := COALESCE(p_date, CURRENT_DATE);
BEGIN
  IF current_user_role() NOT IN ('CEO','ADMIN','ACCOUNTANT','CASHIER') THEN
    RAISE EXCEPTION 'Only CEO/ADMIN/ACCOUNTANT/CASHIER may record petty cash';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_row FROM petty_cash_transactions WHERE idempotency_key = p_idempotency_key;
    IF v_row.id IS NOT NULL THEN RETURN v_row; END IF;
  END IF;

  IF p_type IS NULL OR p_type NOT IN ('debit', 'credit') THEN RAISE EXCEPTION 'Type must be debit (paid out) or credit (top-up).'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'Enter a valid amount.'; END IF;
  IF v_desc = '' THEN RAISE EXCEPTION 'Description is required.'; END IF;
  IF v_date > CURRENT_DATE THEN RAISE EXCEPTION 'The date cannot be in the future.'; END IF;

  -- One petty cash entry at a time, so each balance builds on the last.
  PERFORM pg_advisory_xact_lock(hashtext('petty_cash_ledger'));

  -- Re-check after waiting for the lock: a double-click may just have finished.
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_row FROM petty_cash_transactions WHERE idempotency_key = p_idempotency_key;
    IF v_row.id IS NOT NULL THEN RETURN v_row; END IF;
  END IF;

  SELECT a.* INTO v_box FROM petty_cash_settings s JOIN accounts a ON a.code = s.account_code WHERE s.id;
  IF v_box.code IS NULL THEN
    RAISE EXCEPTION 'No Petty Cash account is linked. Link one on the Petty Cash page first.';
  END IF;
  v_cur := upper(COALESCE(v_box.currency, 'TZS'));
  v_balance := petty_cash_balance();

  IF p_type = 'debit' THEN
    IF p_expense_account_code IS NULL THEN RAISE EXCEPTION 'Choose which expense account this belongs to.'; END IF;
    SELECT * INTO v_exp FROM accounts WHERE code = p_expense_account_code;
    IF v_exp.code IS NULL OR NOT COALESCE(v_exp.is_active, true) OR NOT v_exp.is_postable THEN
      RAISE EXCEPTION 'Account % is not an active account that can be posted to.', p_expense_account_code;
    END IF;
    IF v_exp.category NOT IN ('COST_OF_SALES', 'OPERATING_EXPENSES', 'OTHER_EXPENSES', 'ASSETS') THEN
      RAISE EXCEPTION 'Account % (%) is not an expense or asset account.', v_exp.code, v_exp.name;
    END IF;
    IF upper(COALESCE(v_exp.currency, 'TZS')) <> v_cur THEN
      RAISE EXCEPTION 'Account % is in % but petty cash is in %.', v_exp.code, v_exp.currency, v_cur;
    END IF;
    IF v_method NOT IN ('cash', 'mobile_money') THEN RAISE EXCEPTION 'Payment method must be cash or mobile money.'; END IF;
    IF v_method = 'mobile_money' AND p_mobile_money_account_id IS NULL THEN
      RAISE EXCEPTION 'Choose which mobile money account paid this.';
    END IF;
    IF v_method = 'cash' AND p_amount > v_balance + 0.005 THEN
      RAISE EXCEPTION 'Not enough cash in the box: the balance is % %.', round(v_balance, 2), v_cur;
    END IF;
  ELSIF p_funding_account_id IS NULL THEN
    RAISE EXCEPTION 'Choose which bank account funded this top-up.';
  END IF;

  v_number := next_doc_number('petty_cash');

  IF p_type = 'debit' AND v_method = 'cash' THEN
    -- Dr expense / Cr Petty Cash.
    INSERT INTO journal_entries (entry_number, entry_date, date, description, reference_type, currency,
                                 status, is_posted, created_by, created_at, updated_at)
    VALUES (generate_entry_number(), v_date, v_date, 'Petty cash ' || v_number || ': ' || v_desc, 'petty_cash',
            v_cur, 'draft', false, auth.uid(), now(), now())
    RETURNING id INTO v_entry;
    INSERT INTO journal_entry_lines (journal_entry_id, account_code, debit_amount, credit_amount, description, currency)
    VALUES (v_entry, v_exp.code, p_amount, 0, v_desc, v_cur),
           (v_entry, v_box.code, 0, p_amount, v_desc, v_cur);
    PERFORM post_journal_entry_core(v_entry);
    v_new := v_balance - p_amount;
  ELSIF p_type = 'debit' THEN
    -- Paid from a mobile money account: Dr expense / Cr that account. The box is untouched.
    v_txn := post_bank_transaction(
      p_bank_account_id := p_mobile_money_account_id, p_amount := p_amount, p_direction := 'out',
      p_transaction_type := 'petty_cash_mobile_payment', p_currency := v_cur,
      p_description := 'Petty cash (mobile money) ' || v_number || ': ' || v_desc,
      p_reference := v_ref, p_reference_type := 'petty_cash',
      p_transaction_date := v_date, p_contra_account_code := v_exp.code,
      p_idempotency_key := COALESCE(p_idempotency_key, gen_random_uuid()));
    v_entry := v_txn.journal_entry_id;
    v_new := v_balance;
  ELSE
    -- Top-up: Dr Petty Cash / Cr bank.
    v_txn := post_bank_transaction(
      p_bank_account_id := p_funding_account_id, p_amount := p_amount, p_direction := 'out',
      p_transaction_type := 'petty_cash_replenishment', p_currency := v_cur,
      p_description := 'Petty cash top-up ' || v_number || ': ' || v_desc,
      p_reference := v_ref, p_reference_type := 'petty_cash',
      p_transaction_date := v_date, p_contra_account_code := v_box.code,
      p_idempotency_key := COALESCE(p_idempotency_key, gen_random_uuid()));
    v_entry := v_txn.journal_entry_id;
    v_new := v_balance + p_amount;
  END IF;

  INSERT INTO petty_cash_transactions (transaction_number, transaction_date, type, amount, description, contra_account_code,
                                       reference, running_balance, journal_entry_id, funded_from_account_id, bank_transaction_id,
                                       payment_method, mobile_money_account_id, created_by, idempotency_key)
  VALUES (v_number, v_date, p_type, p_amount, v_desc, CASE WHEN p_type = 'debit' THEN v_exp.code END,
          v_ref, v_new, v_entry,
          CASE WHEN p_type = 'credit' THEN p_funding_account_id END, v_txn.id,
          CASE WHEN p_type = 'debit' THEN v_method ELSE 'cash' END,
          CASE WHEN p_type = 'debit' AND v_method = 'mobile_money' THEN p_mobile_money_account_id END,
          auth.uid(), p_idempotency_key)
  RETURNING * INTO v_row;

  -- Money already paid out is also an (already paid) expense, linked to its
  -- entry in the books so nothing can bill it a second time.
  IF p_type = 'debit' THEN
    INSERT INTO expenses (description, amount, category, account_code, date, status, currency, payment_method,
                          client_reference, journal_entry_id, petty_cash_transaction_id, created_by)
    VALUES (v_desc, p_amount, 'other', v_exp.code, v_date, 'paid', v_cur, v_method,
            v_ref, v_entry, v_row.id, auth.uid());
  END IF;

  RETURN v_row;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.record_petty_cash(text, numeric, date, text, text, text, text, uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_petty_cash(text, numeric, date, text, text, text, text, uuid, uuid, uuid) TO authenticated;

INSERT INTO public.schema_migrations (version) VALUES ('156_supplier_bills_petty_cash_cashier_posting.sql')
ON CONFLICT (version) DO NOTHING;

NOTIFY pgrst, 'reload schema';
