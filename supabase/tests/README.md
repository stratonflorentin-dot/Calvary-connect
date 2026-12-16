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
