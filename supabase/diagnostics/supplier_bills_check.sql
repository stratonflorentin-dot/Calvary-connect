-- Read-only check. Changes nothing. Works before or after migrations 155/156
-- (columns those add are read through to_jsonb, so a missing one is just empty).
-- Paste into the Supabase SQL Editor and run each query.

-- 1. Supplier bills whose cost is not in the books yet.
--    Fix each one from Finance → Vendor Bills → "Record in books".
SELECT i.invoice_number, COALESCE(NULLIF(to_jsonb(i)->>'vendor', ''), i.customer_name) AS supplier,
       i.currency, COALESCE((to_jsonb(i)->>'total_amount')::numeric, (to_jsonb(i)->>'amount')::numeric) AS total,
       COALESCE((to_jsonb(i)->>'paid_amount')::numeric, 0) AS paid,
       i.status, i.created_at::date AS created
  FROM invoices i
 WHERE i.type = 'payable'
   AND COALESCE(i.status, '') <> 'cancelled'
   AND NOT EXISTS (
     SELECT 1 FROM journal_entries j
      WHERE j.reference_type = 'SUPPLIER_BILL' AND j.reference_id = i.id
        AND (j.status = 'posted' OR j.is_posted))
 ORDER BY i.created_at;

-- 2. Supplier bills that an old database trigger (migrations 050–103) may
--    have posted as a customer sale (Accounts Receivable / Revenue).
--    Any rows here need a reversing journal from an accountant.
SELECT i.invoice_number, COALESCE(NULLIF(to_jsonb(i)->>'vendor', ''), i.customer_name) AS supplier, j.entry_number,
       l.account_code, a.name AS account, l.debit_amount, l.credit_amount
  FROM invoices i
  JOIN journal_entries j ON j.reference_id = i.id
  JOIN journal_entry_lines l ON l.journal_entry_id = j.id
  LEFT JOIN accounts a ON a.code = l.account_code
 WHERE i.type = 'payable'
   AND (a.category ILIKE 'REVENUE%' OR a.category ILIKE '%INCOME%')
 ORDER BY i.invoice_number;

-- 3. Payments recorded with no entry in the books
--    (older code sometimes posted bank movements without a journal).
SELECT p.payment_number, p.direction, p.counterparty_name, p.amount, p.currency, p.payment_date, p.status
  FROM payments p
 WHERE p.journal_entry_id IS NULL
   AND COALESCE(p.status, '') <> 'reversed'
 ORDER BY p.payment_date;

-- 4. Bank movements with no entry in the books, by type.
SELECT transaction_type, reference_type, currency, count(*) AS movements, sum(amount) AS total
  FROM bank_transactions
 WHERE journal_entry_id IS NULL
 GROUP BY 1, 2, 3
 ORDER BY movements DESC;
