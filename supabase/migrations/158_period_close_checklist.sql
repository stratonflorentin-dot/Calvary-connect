-- 158: Checklist before closing a month.
--
-- close_fiscal_period() locks a month, but nothing showed what was still
-- unfinished inside it. Once the month is locked, entries dated in it are
-- refused, so a bill or a payment left behind could only go into a later
-- month, or the month had to be reopened. This returns, for one month, how
-- many items are still open in each place, and the page shows them before
-- the Close button. It only reads.

CREATE OR REPLACE FUNCTION public.period_close_checklist(p_year int, p_month int)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_from date;
  v_to date;
  v_items jsonb := '[]'::jsonb;
  v_n bigint;
  v_unbalanced jsonb;
BEGIN
  IF current_user_role() NOT IN ('CEO', 'ADMIN', 'ACCOUNTANT') THEN
    RAISE EXCEPTION 'Your role cannot view the period close checklist';
  END IF;
  IF p_month NOT BETWEEN 1 AND 12 THEN RAISE EXCEPTION 'Month must be 1 to 12'; END IF;
  v_from := make_date(p_year, p_month, 1);
  v_to := (v_from + interval '1 month')::date; -- exclusive

  -- 1. Journal entries dated in the month and never posted.
  SELECT count(*) INTO v_n FROM journal_entries
   WHERE COALESCE(entry_date, date) >= v_from AND COALESCE(entry_date, date) < v_to
     AND NOT COALESCE(is_posted, false) AND COALESCE(status, 'draft') NOT IN ('posted', 'reversed', 'void', 'cancelled');
  v_items := v_items || jsonb_build_object('key', 'draft_journals', 'label', 'Journal entries not posted',
    'count', v_n, 'href', '/finance/accounting/journal-entries');

  -- 2. Customer invoices dated in the month still in draft (not in the books).
  SELECT count(*) INTO v_n FROM invoices
   WHERE COALESCE(type, 'receivable') <> 'payable'
     AND COALESCE(issue_date, created_at::date) >= v_from AND COALESCE(issue_date, created_at::date) < v_to
     AND status IN ('draft', 'pending') AND journal_entry_id IS NULL;
  v_items := v_items || jsonb_build_object('key', 'draft_invoices', 'label', 'Customer invoices not sent',
    'count', v_n, 'href', '/finance/invoicing/customer-invoices');

  -- 3. Supplier bills dated in the month that aren't in the books.
  SELECT count(*) INTO v_n FROM invoices i
   WHERE i.type = 'payable'
     AND COALESCE(i.issue_date, i.created_at::date) >= v_from AND COALESCE(i.issue_date, i.created_at::date) < v_to
     AND COALESCE(i.status, '') NOT IN ('cancelled', 'void')
     AND NOT EXISTS (SELECT 1 FROM journal_entries j
                      WHERE j.reference_type = 'SUPPLIER_BILL' AND j.reference_id = i.id
                        AND (j.status = 'posted' OR j.is_posted));
  v_items := v_items || jsonb_build_object('key', 'unbooked_bills', 'label', 'Supplier bills not in the books',
    'count', v_n, 'href', '/finance/invoicing/vendor-bills');

  -- 4. Verified deliveries in the month with no invoice.
  SELECT count(*) INTO v_n FROM proof_of_delivery p
   WHERE p.status = 'verified' AND p.verified_at >= v_from AND p.verified_at < v_to
     AND NOT EXISTS (SELECT 1 FROM invoices i
                      WHERE (i.pod_id = p.id OR i.trip_id = p.trip_id) AND COALESCE(i.status, '') <> 'cancelled');
  v_items := v_items || jsonb_build_object('key', 'uninvoiced_pods', 'label', 'Verified deliveries with no invoice',
    'count', v_n, 'href', '/operations/pod');

  -- 5. Payments in the month that never reached the books.
  SELECT count(*) INTO v_n FROM payments
   WHERE payment_date >= v_from AND payment_date < v_to
     AND journal_entry_id IS NULL AND reversed_at IS NULL AND COALESCE(status, '') NOT IN ('draft', 'cancelled', 'void');
  v_items := v_items || jsonb_build_object('key', 'unposted_payments', 'label', 'Payments not in the books',
    'count', v_n, 'href', '/finance/transactions/payments');

  -- 6. Bank and mobile money movements in the month with no journal entry.
  SELECT count(*) INTO v_n FROM bank_transactions
   WHERE transaction_date >= v_from AND transaction_date < v_to AND journal_entry_id IS NULL;
  v_items := v_items || jsonb_build_object('key', 'unposted_bank', 'label', 'Bank movements not in the books',
    'count', v_n, 'href', '/finance/banking');

  -- 7. Petty cash in the month with no journal entry.
  SELECT count(*) INTO v_n FROM petty_cash_transactions
   WHERE transaction_date >= v_from AND transaction_date < v_to AND journal_entry_id IS NULL;
  v_items := v_items || jsonb_build_object('key', 'unposted_petty_cash', 'label', 'Petty cash entries not in the books',
    'count', v_n, 'href', '/finance/petty-cash');

  -- 8. The books up to the end of the month must balance in each currency.
  SELECT COALESCE(jsonb_agg(jsonb_build_object('currency', ccy, 'difference', diff) ORDER BY ccy), '[]'::jsonb)
    INTO v_unbalanced
    FROM (SELECT COALESCE(l.currency, j.currency, 'TZS') AS ccy,
                 round(sum(COALESCE(l.debit_amount, 0) - COALESCE(l.credit_amount, 0)), 2) AS diff
            FROM journal_entry_lines l JOIN journal_entries j ON j.id = l.journal_entry_id
           WHERE (j.is_posted OR j.status = 'posted') AND COALESCE(j.entry_date, j.date) < v_to
           GROUP BY 1) t
   WHERE diff <> 0;
  v_items := v_items || jsonb_build_object('key', 'trial_balance', 'label', 'Trial balance out of balance',
    'count', jsonb_array_length(v_unbalanced), 'detail', v_unbalanced, 'href', '/finance/accounting/trial-balance');

  RETURN jsonb_build_object(
    'year', p_year, 'month', p_month,
    'open_items', (SELECT COALESCE(sum((x->>'count')::bigint), 0) FROM jsonb_array_elements(v_items) x),
    'items', v_items
  );
END;
$$;
REVOKE EXECUTE ON FUNCTION public.period_close_checklist(int, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.period_close_checklist(int, int) TO authenticated;

INSERT INTO public.schema_migrations (version) VALUES ('158_period_close_checklist.sql')
ON CONFLICT (version) DO NOTHING;

NOTIFY pgrst, 'reload schema';
