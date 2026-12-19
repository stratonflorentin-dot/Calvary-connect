// Tests migration 157 against an in-memory Postgres (PGlite).
// Run from the project root (needs: npm i --no-save @electric-sql/pglite):
//   node supabase/tests/test157.mjs
// Uses the same base schema as test156 (read from that file), then loads
// 155, 156, send_invoice() from 106, and 157.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const read = (f) => readFileSync(new URL(f, import.meta.url), "utf8");
const strip = (s) => s.replace(/NOTIFY pgrst[^;]*;/g, "");
const db = new PGlite();
let fails = 0;
const check = (label, ok, extra = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra ? ` (${extra})` : ""}`); };

// Base schema: the first exec block of test156.
const t156 = read("./test156.mjs");
const base = t156.slice(t156.indexOf("await db.exec(`") + 15, t156.indexOf("`);", t156.indexOf("await db.exec(`")));
await db.exec(base);
await db.exec(`
  alter table invoices add column client_name text, add column subtotal numeric, add column vat_applicable boolean, add column vat_amount numeric,
    add column wht_applicable boolean, add column wht_amount numeric, add column total_payable numeric, add column issue_date date,
    add column description text, add column payment_terms text, add column quotation_id uuid, add column created_by uuid,
    add column trip_id uuid, add column pod_id uuid, add column shipment_id uuid, add column auto_generated boolean, add column generated_after_pod boolean,
    add column sent_at timestamptz, add column sent_by uuid, add column updated_at timestamptz;
  create unique index on invoices (invoice_number);
  alter table journal_entries add column invoice_id uuid;
  alter table journal_entry_lines add column line_order int;
  insert into accounts (code, name, category, currency, type) values
    ('1104','Receivables','ASSETS','TZS','debit'), ('2106','VAT payable','LIABILITIES','TZS','credit'),
    ('1104-USD','Receivables USD','ASSETS','USD','debit'), ('4002-USD','Revenue USD','REVENUE','USD','credit');
  insert into document_sequences values ('invoice','INV-',1,5);
  create table customers (id uuid primary key, company_name text, credit_limit numeric, credit_limit_currency text);
  insert into customers values ('c0000000-0000-0000-0000-000000000001','Bakhresa Group',1000000,'TZS'),
                               ('c0000000-0000-0000-0000-000000000002','Azam Marine',null,null);
  create table trips (id uuid primary key, trip_number text, origin text, destination text, status text, sales_amount numeric,
    currency text, trip_type text, customer_id uuid, client text, shipment_id uuid, pod_status text);
  insert into trips values
    ('a0000000-0000-0000-0000-000000000001','TRP-001','Dar es Salaam','Mwanza','in_transit',2000000,'TZS','local','c0000000-0000-0000-0000-000000000002',null,null,null),
    ('a0000000-0000-0000-0000-000000000002','TRP-002','Dar es Salaam','Lusaka','in_transit',3000,'USD','transit',null,'Copper Co',null,null),
    ('a0000000-0000-0000-0000-000000000003','TRP-003','Dar es Salaam','Moshi','in_transit',null,'TZS','local',null,'Walk-in',null,null);
  create table proof_of_delivery (id uuid primary key, trip_id uuid, pod_number text unique, verified boolean default false,
    verified_by uuid, verified_at timestamptz, status text default 'pending');
  insert into proof_of_delivery (id, trip_id, pod_number) values
    ('d0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','POD-1'),
    ('d0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000002','POD-2'),
    ('d0000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000003','POD-3');
`);
await db.exec(strip(read("../migrations/155_atomic_payments.sql")));
await db.exec(strip(read("../migrations/156_supplier_bills_petty_cash_cashier_posting.sql")));
const m106 = read("../migrations/106_native_currency_invoice_posting.sql");
const sendStart = m106.indexOf("CREATE OR REPLACE FUNCTION public.send_invoice");
await db.exec(m106.slice(sendStart, m106.indexOf("$$;", sendStart) + 3));
const m157 = strip(read("../migrations/157_customer_invoice_and_pod_verify.sql"));
await db.exec(m157);
await db.exec(m157); // second run must be safe

const as = async (role, sql, params = []) => {
  await db.exec(`set test.role = '${role}'; set test.uid = '00000000-0000-0000-0000-0000000000aa';`);
  try { await db.exec("begin"); const r = await db.query(sql, params); await db.exec("commit"); return { rows: r.rows }; }
  catch (e) { await db.exec("rollback"); return { error: e.message }; }
};
const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const count = async (sql, p = []) => Number((await one(`select count(*) c from ${sql}`, p)).c);
const ledger = async (code) => Number((await one(`select coalesce(sum(l.debit_amount - l.credit_amount),0) n from journal_entry_lines l join journal_entries j on j.id=l.journal_entry_id where j.is_posted and l.account_code=$1`, [code])).n);
const BAKH = "c0000000-0000-0000-0000-000000000001";
const ci = (args) => `select * from create_customer_invoice(${args})`;

// ── 1. create_customer_invoice ──
let r = await as("ACCOUNTANT", ci(`'Bakhresa Group', 500000, 'tzs', current_date + 30, $1, true, false`), [BAKH]);
check("accountant raises an invoice", !r.error, r.error);
let inv = r.rows?.[0] ?? {};
check("numbered from the invoice series", inv.invoice_number === "INV-00001", inv.invoice_number);
check("VAT 18% worked out in the database", Number(inv.vat_amount) === 90000 && Number(inv.total_amount) === 590000, `${inv.vat_amount} / ${inv.total_amount}`);
check("currency normalised, draft, receivable", inv.currency === "TZS" && inv.status === "draft" && inv.type === "receivable");
check("not in the books until sent", inv.journal_entry_id === null);

r = await as("ACCOUNTANT", ci(`'Azam Marine', 2000000, 'TZS', current_date + 30, null, true, true, null, null, null, null, current_date, false, true`));
inv = r.rows?.[0] ?? {};
check("WHT 5% above 1,000,000", Number(inv.wht_amount) === 100000 && Number(inv.total_payable) === 2260000, `${inv.wht_amount} / ${inv.total_payable}`);
check("p_send posts it in the same step", inv.status === "sent" && !!inv.journal_entry_id, r.error ?? inv.status);
check("receivable and revenue in the books", (await ledger("1104")) === 2360000 && (await ledger("4002")) === -2000000, `${await ledger("1104")} / ${await ledger("4002")}`);

// Credit limit: Bakhresa has 1,000,000 limit; the first invoice is a draft (not open), so send it first.
await as("ACCOUNTANT", `select send_invoice((select id from invoices where invoice_number='INV-00001'))`);
r = await as("ACCOUNTANT", ci(`'Bakhresa Group', 400000, 'TZS', current_date + 30, $1`), [BAKH]);
check("over the credit limit is refused", !!r.error && /CREDIT_LIMIT/.test(r.error), r.error);
r = await as("ACCOUNTANT", ci(`'Bakhresa Group', 400000, 'TZS', current_date + 30, $1, true, false, null, null, null, null, current_date, true`), [BAKH]);
check("…unless an accountant overrides", !r.error, r.error);
r = await as("ACCOUNTANT", ci(`'Bakhresa Group', 1, 'USD', current_date + 30, $1`), [BAKH]);
check("limit in another currency is not compared", !r.error, r.error);

r = await as("ACCOUNTANT", ci(`'X', 100, 'TZS', current_date + 30, null, true, false, 'INV-00001'`));
check("a typed number that's taken is refused", !!r.error && /already used/.test(r.error), r.error);
r = await as("ACCOUNTANT", ci(`'X', 0, 'TZS', current_date + 30`));
check("zero amount refused", !!r.error, r.error);
r = await as("ACCOUNTANT", ci(`'X', 100, 'TZS', current_date - 1`));
check("due date before invoice date refused", !!r.error, r.error);
r = await as("SALESMAN", ci(`'X', 100, 'TZS', current_date + 30`));
check("other roles refused", !!r.error && /cannot raise/.test(r.error), r.error);
check("refused invoices leave no rows behind", (await count(`invoices where customer_name = 'X'`)) === 0);

// ── 2. verify_pod ──
const before = await count("invoices");
r = await as("ACCOUNTANT", `select verify_pod('d0000000-0000-0000-0000-000000000001') v`);
let v = r.rows?.[0]?.v ?? {};
check("accountant verifies: invoice created and posted", !r.error && v.invoice_created && v.invoice_posted, r.error ?? JSON.stringify(v));
inv = await one(`select * from invoices where id = $1`, [v.invoice_id ?? null]) ?? {};
check("invoice from the trip: 2,000,000 + VAT, customer name from the customer", Number(inv.total_amount) === 2360000 && inv.customer_name === "Azam Marine" && inv.trip_id === "a0000000-0000-0000-0000-000000000001", `${inv.total_amount} ${inv.customer_name}`);
const pod = await one(`select * from proof_of_delivery where id = 'd0000000-0000-0000-0000-000000000001'`);
check("POD verified by the user's id (not their role)", pod.status === "verified" && pod.verified && pod.verified_by === "00000000-0000-0000-0000-0000000000aa");
const trip = await one(`select status, pod_status from trips where id = 'a0000000-0000-0000-0000-000000000001'`);
check("trip delivered", trip.status === "delivered" && trip.pod_status === "verified");

r = await as("ACCOUNTANT", `select verify_pod('d0000000-0000-0000-0000-000000000001') v`);
check("verifying again bills nothing new", !r.error && r.rows[0].v.invoice_created === false && (await count("invoices")) === before + 1, r.error);

r = await as("OPERATOR", `select verify_pod('d0000000-0000-0000-0000-000000000002') v`);
v = r.rows?.[0]?.v ?? {};
inv = await one(`select * from invoices where id = $1`, [v.invoice_id ?? null]) ?? {};
check("operator verifies: invoice left as a draft for an accountant", !r.error && v.invoice_created && !v.invoice_posted && inv.status === "draft" && /accountant/.test(v.note ?? ""), r.error ?? JSON.stringify(v));
check("transit trip: no VAT, USD, client name from the trip", Number(inv.vat_amount) === 0 && inv.currency === "USD" && inv.customer_name === "Copper Co");
r = await as("ACCOUNTANT", `select verify_pod('d0000000-0000-0000-0000-000000000002') v`);
check("an accountant verifying later sends that draft", !r.error && r.rows[0].v.invoice_posted === true && (await one(`select status from invoices where id=$1`, [inv.id])).status === "sent", r.error);

r = await as("OPERATOR", `select verify_pod('d0000000-0000-0000-0000-000000000003') v`);
check("trip with no price: POD verified, no invoice, a note says why", !r.error && !r.rows[0].v.invoice_id && /no price/.test(r.rows[0].v.note), r.error);

// Rollback: break posting (period closed) and check nothing is half-done.
await db.exec(`insert into trips values ('a0000000-0000-0000-0000-000000000009','TRP-009','A','B','in_transit',100000,'EUR','local',null,'Euro Co',null,null);
  insert into proof_of_delivery (id, trip_id, pod_number) values ('d0000000-0000-0000-0000-000000000009','a0000000-0000-0000-0000-000000000009','POD-9');`);
r = await as("ACCOUNTANT", `select verify_pod('d0000000-0000-0000-0000-000000000009') v`);
check("posting fails (no EUR accounts): the whole step is refused", !!r.error, r.error);
check("…and nothing is half-done: POD pending, no invoice, trip not delivered",
  (await one(`select status from proof_of_delivery where id='d0000000-0000-0000-0000-000000000009'`)).status === "pending" &&
  (await count(`invoices where trip_id='a0000000-0000-0000-0000-000000000009'`)) === 0 &&
  (await one(`select status from trips where id='a0000000-0000-0000-0000-000000000009'`)).status === "in_transit");

r = await as("DRIVER", `select verify_pod('d0000000-0000-0000-0000-000000000003') v`);
check("drivers can't verify", !!r.error, r.error);
await db.exec(`update proof_of_delivery set status='rejected' where id='d0000000-0000-0000-0000-000000000003'`);
r = await as("ACCOUNTANT", `select verify_pod('d0000000-0000-0000-0000-000000000003') v`);
check("a rejected POD can't be verified", !!r.error && /rejected/.test(r.error), r.error);
check("not callable by anon", (await one(`select has_function_privilege('anon','verify_pod(uuid)','execute') p`)).p === false);
check("all posted entries balance", Number((await one(`select coalesce(sum(debit_amount - credit_amount),0) n from journal_entry_lines l join journal_entries j on j.id=l.journal_entry_id where j.is_posted`)).n) === 0);

// ── 3. period_close_checklist (migration 158) ──
await db.exec(strip(read("../migrations/158_period_close_checklist.sql")));
const ym = await one(`select extract(year from current_date)::int y, extract(month from current_date)::int m`);
await db.exec(`insert into journal_entries (entry_number, entry_date, date, status, is_posted) values ('JE-DRAFT', current_date, current_date, 'draft', false);
  insert into invoices (invoice_number, customer_name, total_amount, status, type, issue_date) values ('BILL-X', 'Puma', 1000, 'pending', 'payable', current_date);
  insert into proof_of_delivery (id, trip_id, pod_number, status, verified, verified_at) values (gen_random_uuid(), gen_random_uuid(), 'POD-ORPHAN', 'verified', true, now());`);
r = await as("ACCOUNTANT", `select period_close_checklist($1, $2) c`, [ym.y, ym.m]);
const items = Object.fromEntries((r.rows?.[0]?.c?.items ?? []).map((i) => [i.key, Number(i.count)]));
check("checklist runs", !r.error && Object.keys(items).length === 8, r.error ?? JSON.stringify(items));
check("counts the draft journal entry", items.draft_journals === 1, JSON.stringify(items));
check("counts the two draft customer invoices raised above", items.draft_invoices === 2, String(items.draft_invoices));
check("counts supplier bills not in the books (BILL-OLD and BILL-X)", items.unbooked_bills === 2, String(items.unbooked_bills));
check("counts the verified delivery with no invoice", items.uninvoiced_pods === 1, String(items.uninvoiced_pods));
check("books balance", items.trial_balance === 0, String(items.trial_balance));
r = await as("CASHIER", `select period_close_checklist($1, $2) c`, [ym.y, ym.m]);
check("cashier can't run it", !!r.error, r.error);

console.log(fails ? `\n${fails} FAILED` : "\nALL PASS");
process.exit(fails ? 1 : 0);
