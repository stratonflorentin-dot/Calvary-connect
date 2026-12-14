# Database migration tests

Each script loads a migration into an in-memory Postgres (PGlite) with small
stand-in tables, then checks the behaviour. Nothing touches Supabase.

```
npm i --no-save @electric-sql/pglite
node supabase/tests/test153.mjs supabase/migrations/153_*.sql
node supabase/tests/test154.mjs supabase/migrations/154_*.sql
node supabase/tests/test155.mjs supabase/migrations/130_fix_post_bank_transaction_stale_journal_entry_id.sql supabase/migrations/155_atomic_payments.sql
```

test155 covers customer receipts, supplier bill payments and reversals
(migration 155): all-or-nothing posting, no over-payment, double-click
safety, missing Receivable/Payable accounts, and role checks.
