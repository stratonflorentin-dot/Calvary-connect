# Database migration tests

Each script loads a migration into an in-memory Postgres (PGlite) with small
stand-in tables, then checks the behaviour. Nothing touches Supabase.

```
npm i --no-save @electric-sql/pglite
node supabase/tests/test153.mjs supabase/migrations/153_*.sql
node supabase/tests/test154.mjs supabase/migrations/154_*.sql
node supabase/tests/test155.mjs supabase/migrations/130_fix_post_bank_transaction_stale_journal_entry_id.sql supabase/migrations/155_atomic_payments.sql
node supabase/tests/test156.mjs supabase/migrations/155_atomic_payments.sql supabase/migrations/156_supplier_bills_petty_cash_cashier_posting.sql
```

test155 covers customer receipts, supplier bill payments and reversals
(migration 155): all-or-nothing posting, no over-payment, double-click
safety, missing Receivable/Payable accounts, and role checks.

test156 covers migration 156: cashiers posting through trusted functions,
supplier bills recorded in the books (expense / Accounts Payable 2101),
paying and recording older bills, bills made from expenses (no double
counting), and one-step petty cash with the right running balance.

test157 covers migration 157: create_customer_invoice (numbering, VAT and WHT,
credit limit, send in the same step) and verify_pod (one invoice per
delivery, operators leave a draft, a failed posting undoes the whole step).
It also covers the month-end checklist (migration 158). It reads its base
schema from test156 and needs migrations 106, 155, 156, 157 and 158:

    node supabase/tests/test157.mjs

All of these run on every push in `.github/workflows/ci.yml` (job "Finance database tests").

test159 covers migration 159, trip_profitability(): revenue from invoices
without VAT, less issued POD claims (or the trip price while not invoiced),
costs by source, one row per currency so amounts never blend, and the
CEO/ADMIN/ACCOUNTANT-only access. It needs only migration 159:

    node supabase/tests/test159.mjs
