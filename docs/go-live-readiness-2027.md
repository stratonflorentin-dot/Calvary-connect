# Go-live readiness for January 2027

Written 19 December 2026 from a review of the code in this repository. I could
not see the live database, so anything marked **check** has to be confirmed
there (the queries are in `supabase/diagnostics/`).

## 1. Fixed in this round

| Area | Problem | Fix |
| --- | --- | --- |
| Sign-in | Two sign-in functions took a user id and an email from the browser without checking them. Anyone could attach their own login to any profile, the CEO's included, by naming its email. A third returned the whole profile, salary included, to anyone who typed an email. | The server now reads who the caller is from their session token. Only an unused invitation can be claimed, and only with a confirmed email. The invitation check answers yes or no and nothing more. |
| User management | HR could edit CEO and admin accounts. Changing such an account's email and setting it back to "invited" gave HR a way to take it over. Managers could also clear the "last login" field. | HR can't change CEO or admin accounts. A used account's email can't be changed from this screen. Nobody can change their own role. Login fields are set by sign-in only. |
| Insurance | Any signed-in user, a driver included, could read, create, change and delete insurance policies. | Only the roles that see the Insurance and Compliance pages can use these endpoints. |
| Insurance | The policy page loaded its claims from an endpoint that didn't exist, so the claims list was always empty. | Added `/api/insurance/[id]/claims`. |
| Maintenance | Anyone, even without signing in, could run the preventive-maintenance scan, and so could a plain link visit (GET). It also ran with no database rights on the server. | Now needs a CEO, admin, operator or mechanic, or the `CRON_SECRET`. Runs with server rights. POST only. |
| Contracts | Anyone could call the contract generator, which starts a headless browser for PDFs. It also logged every customer's contract details. | Sales roles only. The logging is removed. |
| Quotations | A customer could accept a quotation after its "valid until" date. A double click could create two shipments. | An expired quote can't be accepted, and only the first accept counts. |
| Delivery to invoice | Verifying a POD wrote to two invoice columns no migration creates (`invoice_date`, `vat_rate`). The automatic invoice could fail, and the customer name was never set. | It now writes the same columns as the Customer Invoices page, plus the customer name and shipment link. |

Shared building blocks added: `src/lib/api-auth.ts`, a sign-in and role
check for API routes, and `src/lib/auth-headers.ts`, which adds the
browser's token to its calls.

## 2. Check in the live database before January

1. **Run `supabase/diagnostics/security_check.sql`.** Each row it returns is
   one of these:
   - a table with no access rules;
   - a rule that lets anyone change data;
   - a table the public can read;
   - an owner-rights function anyone may call;
   - a user whose role the app doesn't know.

   Migration 000 gave the public full access to about 30 tables. Later
   migrations remove those rules, but this query is what confirms the live
   database matches.
2. **Run `supabase/diagnostics/supplier_bills_check.sql`.** It lists bills
   not yet in the books, and payments or bank movements with no journal
   entry.
3. **Confirm migrations 001 to 156 are all applied.** Use
   `select * from schema_migrations order by 1 desc limit 20;`.
4. **Supabase Auth settings:**
   - Turn on "Confirm email".
   - Turn off open sign-ups if only invited staff should register.
   - Set the Site URL to the production domain.
5. **Vercel environment.**
   - Set `CRON_SECRET` if a scheduled job is meant to run the maintenance
     scan or the GPS sync.
   - Check that `SUPABASE_SERVICE_ROLE_KEY` exists only on the server and
     never as `NEXT_PUBLIC_…`.
6. **Opening balances.** Before 1 January, post one opening journal entry
   per account:
   - bank and mobile money balances;
   - unpaid customer invoices (receivables);
   - unpaid supplier bills (payables);
   - petty cash.

   Then check that the Trial Balance balances.
7. **Chart of accounts.** Account 2001 is a duplicate of 2101 (Payables).
   Make sure nothing posts to 2001, then deactivate it.
8. **Document numbers.** Once migration 157 is run, new invoices are numbered
   from one series (`INV-00001`…). To start 2027 at a round number, set
   `document_sequences.next_number` for `invoice` before the first January
   invoice.

## 3. Still to do (ranked by risk)

### High
- ~~Customer invoices saved from the browser~~ and ~~POD verification in
  separate steps~~: **done in migration 157.**
  - `create_customer_invoice` numbers invoices from the `invoice` series,
    works out VAT and WHT, and enforces the credit limit in the database.
  - `verify_pod` verifies the POD, raises and posts the invoice, and marks
    the trip delivered. All of it happens, or none of it does.
  - The pages fall back to the old way until 157 is run.
- **Trip revenue and VAT.** The automatic invoice treats the trip amount as
  excluding VAT and adds 18% (0% for transit). Confirm with the accountant
  whether sales staff enter trip prices with or without VAT.
- ~~No automated tests in CI~~: **done.** CI had failed on every push. Its
  test step passed a Jest flag that Vitest rejects, and the security scan
  had no permission to upload. It now runs:
  - the unit tests;
  - all the finance database tests (`supabase/tests`);
  - a block on critical advisories in production dependencies.

### Medium
- **Session checks are hand-written in each API route.** There are about 10
  of them (`requireFleetReportAccess`, `requireAgentAccess`,
  `authenticateAiRequest`, `requireStatutoryAccess`, and others). Move them
  onto `requireStaff` one by one, so a deactivated user is refused
  everywhere the same way.
- **Signing out deactivated users.** Removing a user bans their login, but a
  session that is already open keeps working until its token expires
  (1 hour by default). Shorten the token lifetime, or check `status` in
  middleware.
- ~~Rate limiting on the public quotation pages~~: **done.**
  - Quotation view, accept and reject are rate-limited.
  - A token that isn't valid gets "not found".
  - The customer no longer receives the staff's `internal_notes`.
- **Audit trail.** Supplier bills, payments, petty cash and user changes are
  logged. Trips, fuel requests and maintenance status changes are not
  consistently logged. Add logging to those.
- **Backups.** The Supabase free tier keeps no point-in-time backups.
  Either upgrade, or schedule a nightly `pg_dump` to storage you control.
  Then do one test restore.

### Features worth building next
1. ~~Month-end close~~: **done.**
   - Day-End Closings already locked a month.
   - Migration 158 adds a checklist shown before Close. It covers draft
     entries, unsent invoices, bills not in the books, deliveries with no
     invoice, payments, bank and petty cash not in the books, and the trial
     balance.
   - Still to add: bank reconciliation status per account.
2. ~~Trip profitability~~: **done.** Finance Reports → Trip Profitability
   (migration 159).
   - Per trip and currency: revenue without VAT, less POD claims, minus
     fuel, other vehicle costs, driver receipts and subcontractor bills.
   - Trips not invoiced yet use the trip price and are marked.
   - The 061 view read revenue from an empty table and blended currencies;
     it is now marked as superseded.
   - Still to add: a vehicle and route summary built on the same function,
     and splitting fuel bought on a driver advance from fuel logged as a
     vehicle cost (both count today, so one trip can count fuel twice).
3. **TRA EFD/VFD integration** for customer invoices, so a fiscal receipt is
   issued when an invoice is sent, not added later.
4. **Driver mobile flow, offline first.** Start the trip, log fuel, then
   capture the POD with photo and signature, all while the signal is poor.
   The signature pad is fixed; queuing uploads offline is the next step.
5. **Scheduled jobs.** These should run with the `CRON_SECRET`, not when
   someone presses a button:
   - ~~the daily preventive-maintenance scan~~: **done**, at 06:00 in
     `.github/workflows/daily-jobs.yml`;
   - ~~insurance and licence expiry reminders~~ and ~~overdue-invoice
     reminders~~: **done**, same workflow, through
     `/api/workflow/daily-reminders`.
   - Found on the way: `notifications.module` is NOT NULL, and the two
     "Run reminders" buttons and the "Payroll Paid" notice left it out, so
     those notifications were probably never saved. All three now set it.
6. **Customer portal.** Customers already have tracking codes and public
   quotation links. Add their statement of account and invoice copies there.
7. **Budgets against actuals.** Compare each month with the 2027 budget for
   each account and each vehicle.

## 4. A suggested January routine

- **Daily:**
  - Post bank and mobile money movements.
  - Verify the previous day's PODs; each one creates its invoice.
  - Top up petty cash.
- **Weekly:**
  - Pay supplier bills from Vendor Bills.
  - Review the aging report.
  - Review the fuel anomalies.
- **Monthly:**
  - Reconcile each bank account.
  - Run the Trial Balance, P&L and Balance Sheet.
  - Run payroll.
  - Lock the month, once month-end close exists.
