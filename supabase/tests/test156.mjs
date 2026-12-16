// Tests migration 156 against an in-memory Postgres (PGlite).
// Run from the project root (needs: npm i --no-save @electric-sql/pglite):
//   node supabase/tests/test156.mjs supabase/migrations/155_atomic_payments.sql supabase/migrations/156_supplier_bills_petty_cash_cashier_posting.sql
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
const [mig155, mig156] = process.argv.slice(2);
const db = new PGlite();
let fails = 0;
const check = (label, ok, extra = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra ? ` (${extra})` : ""}`); };

await db.exec(`
  create role anon; create role authenticated nologin;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true),'')::uuid $$;
  create table schema_migrations (version text primary key);
  create function current_user_role() returns text language sql stable as $$ select current_setting('test.role', true) $$;
  create function is_period_open(d date) returns boolean language sql stable as $$ select d >= date '2026-01-01' $$;
  create sequence je_seq;
  create function generate_entry_number() returns text language sql as $$ select 'JE-' || nextval('je_seq') $$;
  create table accounts (code text primary key, name text, category text, currency text, is_postable bool default true, is_active bool default true,
    type text, current_balance numeric default 0, updated_at timestamptz);
  insert into accounts (code, name, category, currency, type) values
    ('1102','Bank CRDB','ASSETS','TZS','debit'), ('1103','Bank USD','ASSETS','USD','debit'),
    ('1110','Petty Cash','ASSETS','TZS','debit'), ('1120','M-Pesa','ASSETS','TZS','debit'),
    ('2001','Accounts Payable (old)','LIABILITIES','TZS','credit'),
    ('2101','Accounts Payable','LIABILITIES','TZS','credit'), ('2101-USD','Accounts Payable USD','LIABILITIES','USD','credit'),
    ('5101','Fuel','COST_OF_SALES','TZS','debit'), ('5101-USD','Fuel USD','COST_OF_SALES','USD','debit'),
    ('6101','Office supplies','OPERATING_EXPENSES','TZS','debit'), ('4002','Revenue','REVENUE','TZS','credit');
  insert into accounts (code, name, category, currency, type, is_postable) values ('5100','Cost of sales (header)','COST_OF_SALES','TZS','debit',false);
  create table exchange_rates (from_currency text, to_currency text, rate numeric, effective_date date);
  create table bank_accounts (id uuid primary key, name text, currency text, coa_account_code text, current_balance numeric default 0, updated_at timestamptz);
  insert into bank_accounts values ('10000000-0000-0000-0000-000000000001','CRDB TZS','TZS','1102',1000000,now()),
                                   ('10000000-0000-0000-0000-000000000002','CRDB USD','USD','1103',5000,now()),
                                   ('10000000-0000-0000-0000-000000000003','M-Pesa','TZS','1120',200000,now());
  create table journal_entries (id uuid primary key default gen_random_uuid(), entry_number text, entry_date date, date date, description text, reference text,
    is_posted bool default false, status text, created_by uuid, reference_type text, reference_id uuid, currency text,
    total_debit numeric, total_credit numeric, posted_at timestamptz, posted_by uuid, created_at timestamptz default clock_timestamp(), updated_at timestamptz);
  create table journal_entry_lines (id uuid primary key default gen_random_uuid(), journal_entry_id uuid, account_code text, debit_amount numeric, credit_amount numeric, description text, currency text);
  create table bank_transactions (id uuid primary key default gen_random_uuid(), bank_account_id uuid, transaction_date date, description text, reference text,
    transaction_type text, amount numeric, currency text, debit numeric, credit numeric, reference_type text, reference_id uuid, idempotency_key uuid,
    created_by uuid, journal_entry_id uuid);
  create table document_sequences (doc_type text primary key, prefix text, next_number bigint, padding int);
  insert into document_sequences values ('payment','PAY-',1,5), ('vendor_bill','VB-',1,5), ('petty_cash','PC-',1,5);
  create function next_doc_number(p_type text) returns text language plpgsql as $$ declare v_prefix text; v_num bigint; v_pad int; begin
    update document_sequences set next_number = next_number + 1 where doc_type = p_type returning prefix, next_number - 1, padding into v_prefix, v_num, v_pad;
    if v_prefix is null then raise exception 'Unknown document type: %', p_type; end if;
    return v_prefix || lpad(v_num::text, v_pad, '0'); end $$;
  create table invoices (id uuid primary key default gen_random_uuid(), invoice_number text, customer_id uuid, customer_name text, currency text default 'TZS',
    total_amount numeric, amount numeric, status text, type text default 'receivable', journal_entry_id uuid, due_date date, created_at timestamptz default now());
  create table payments (id uuid primary key default gen_random_uuid(), payment_number text unique, direction text not null check (direction in ('in','out')),
    counterparty_type text, counterparty_id uuid, counterparty_name text, bank_account_id uuid, amount numeric not null check (amount > 0),
    currency text not null default 'TZS', payment_date date, method text, reference text, notes text, status text default 'draft', journal_entry_id uuid,
    created_by uuid, created_at timestamptz default now(), updated_at timestamptz default now(), bank_transaction_id uuid, reconciled bool not null default false,
    reversed_at timestamptz, reversed_by uuid, reversal_reason text, reversal_journal_entry_id uuid, reversal_bank_transaction_id uuid);
  create table payment_allocations (payment_id uuid references payments(id) on delete cascade, invoice_id uuid references invoices(id), amount numeric not null check (amount > 0), primary key (payment_id, invoice_id));
  create table expenses (id uuid primary key default gen_random_uuid(), description text, amount numeric, category text, date date, status text, currency text, journal_entry_id uuid);
  create table petty_cash_settings (id boolean primary key default true, account_code text not null);
  insert into petty_cash_settings values (true, '1110');
  create table petty_cash_transactions (id uuid primary key default gen_random_uuid(), transaction_number text not null unique, transaction_date date not null,
    type text not null check (type in ('debit','credit')), amount numeric not null check (amount > 0), description text not null, contra_account_code text,
    reference text, running_balance numeric not null, journal_entry_id uuid, funded_from_account_id uuid, bank_transaction_id uuid, created_by uuid,
    created_at timestamptz not null default clock_timestamp());
  -- An old bill created before 156: not in the books, its journal_entry_id overwritten by an old payment.
  insert into invoices (id, invoice_number, customer_name, currency, total_amount, status, type, journal_entry_id) values
    ('b0000000-0000-0000-0000-000000000001','BILL-OLD','Puma Energy','TZS',400000,'pending','payable','e0000000-0000-0000-0000-0000000000ee');
  insert into expenses (id, description, amount, category, date, status, currency, journal_entry_id) values
    ('ee000000-0000-0000-0000-000000000001','Tyres from Kibo','300000','maintenance','2026-12-01','approved','TZS',null),
    ('ee000000-0000-0000-0000-000000000002','Paid via petty cash','20000','other','2026-12-01','paid','TZS','e0000000-0000-0000-0000-0000000000ff');
`);
const strip = (s) => s.replace(/NOTIFY pgrst[^;]*;/g, "");
await db.exec(strip(readFileSync(mig155, "utf8")));
await db.exec(strip(readFileSync(mig156, "utf8")));
await db.exec(strip(readFileSync(mig156, "utf8"))); // second run must be safe

const TZS = "10000000-0000-0000-0000-000000000001", USD = "10000000-0000-0000-0000-000000000002", MPESA = "10000000-0000-0000-0000-000000000003";
const OLD = "b0000000-0000-0000-0000-000000000001";
const as = async (role, sql, params = []) => {
  await db.exec(`set test.role = '${role}'; set test.uid = '00000000-0000-0000-0000-0000000000aa';`);
  try { await db.exec("begin"); const r = await db.query(sql, params); await db.exec("commit"); return { rows: r.rows }; }
  catch (e) { await db.exec("rollback"); return { error: e.message }; }
};
const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const ledger = async (code) => Number((await one(`select coalesce(sum(l.debit_amount - l.credit_amount),0) n from journal_entry_lines l join journal_entries j on j.id=l.journal_entry_id where j.is_posted and l.account_code=$1`, [code])).n);
const bank = async (id) => Number((await one(`select current_balance b from bank_accounts where id=$1`, [id])).b);
const count = async (t) => Number((await one(`select count(*) c from ${t}`)).c);
const bill = async (id) => await one(`select status, paid_amount::float p, journal_entry_id, expense_account_code from invoices where id=$1`, [id]);

// ── 1. Cashier posting ──
let r = await as("CASHIER", `select * from post_bank_transaction($1, 50000, 'out', 'withdrawal', 'TZS', 'Cashier test', null, null, null, current_date, '6101', gen_random_uuid())`, [TZS]);
check("cashier can post a bank payment that reaches the books", !r.error && !!r.rows[0].journal_entry_id, r.error);
check("…and the entry is posted", (await one(`select is_posted from journal_entries where id=$1`, [r.rows?.[0]?.journal_entry_id ?? null]))?.is_posted === true);
r = await as("CASHIER", `select post_journal_entry_core(gen_random_uuid())`);
check("posting core not callable from the browser (no grant to authenticated)", (await one(`select has_function_privilege('authenticated','post_journal_entry_core(uuid)','execute') p`)).p === false);
r = await as("CASHIER", `select post_journal_entry((select id from journal_entries limit 1))`);
check("cashier still cannot post a journal entry directly", !!r.error && /cannot post/.test(r.error), r.error);
r = await as("DRIVER", `select * from post_bank_transaction($1, 10, 'out', 'withdrawal', 'TZS', 'x', null, null, null, current_date, '6101', gen_random_uuid())`, [TZS]);
check("other roles still refused", !!r.error, r.error);
check("AP lookup prefers 2101 over 2001", (await one(`select payable_account_for('TZS') c`)).c === "2101" && (await one(`select payable_account_for('USD') c`)).c === "2101-USD");

// ── 2. Supplier bills ──
const ap0 = await ledger("2101");
r = await as("ACCOUNTANT", `select * from create_supplier_bill('Kibo Tyres', 300000, 'TZS', current_date + 30, '5101', null, 'Tyres', 'maintenance', current_date, null)`);
const b1 = r.rows?.[0];
check("supplier bill created and numbered", !!b1 && b1.invoice_number === "VB-00001" && b1.type === "payable" && b1.status === "pending", r.error);
check("bill is in the books: Dr 5101 / Cr AP 2101", (await ledger("5101")) === 300000 && (await ledger("2101")) - ap0 === -300000);
check("bill's entry found by reference", (await one(`select supplier_bill_entry($1) e`, [b1.id])).e === b1.journal_entry_id);
r = await as("ACCOUNTANT", `select post_supplier_bill($1, '6101')`, [b1.id]);
check("recording again does nothing (no double cost)", !r.error && (await ledger("5101")) === 300000 && (await ledger("6101")) === 50000, r.error);

r = await as("ACCOUNTANT", `select * from create_supplier_bill('X', 100, 'TZS', null, '5100')`);
check("header account refused", !!r.error && /active account/.test(r.error), r.error);
r = await as("ACCOUNTANT", `select * from create_supplier_bill('X', 100, 'TZS', null, '4002')`);
check("revenue account refused", !!r.error && /not an expense/.test(r.error), r.error);
r = await as("ACCOUNTANT", `select * from create_supplier_bill('X', 100, 'USD', null, '5101')`);
check("currency mismatch refused", !!r.error && /choose a USD account/.test(r.error), r.error);
r = await as("ACCOUNTANT", `select * from create_supplier_bill('X', 100, 'TZS', null, null)`);
check("expense account required", !!r.error && /expense account/.test(r.error), r.error);
r = await as("CASHIER", `select * from create_supplier_bill('X', 100, 'TZS', null, '5101')`);
check("cashier cannot create bills", !!r.error, r.error);
const billsBefore = await count("invoices");
r = await as("ACCOUNTANT", `select * from create_supplier_bill('Kibo Tyres', 300000, 'TZS', null, '5101', 'VB-00001')`);
check("duplicate bill number refused, nothing saved", !!r.error && (await count("invoices")) === billsBefore, r.error);

// Pay half, then the rest.
const bank0 = await bank(TZS);
r = await as("CASHIER", `select * from record_bill_payment($1, $2, 100000, 'bank_transfer', current_date, null, 'aaaaaaaa-0000-0000-0000-000000000001')`, [b1.id, TZS]);
check("cashier pays part of a recorded bill", !r.error && (await bill(b1.id)).status === "partial" && (await bill(b1.id)).p === 100000, r.error);
check("payment clears AP and bank", (await ledger("2101")) - ap0 === -200000 && (await bank(TZS)) === bank0 - 100000);
check("bill keeps its own entry id (not the payment's)", (await bill(b1.id)).journal_entry_id === b1.journal_entry_id);
r = await as("CASHIER", `select * from record_bill_payment($1, $2, 100000, 'bank_transfer', current_date, null, 'aaaaaaaa-0000-0000-0000-000000000001')`, [b1.id, TZS]);
check("retry with the same key pays nothing more", !r.error && (await bill(b1.id)).p === 100000 && (await bank(TZS)) === bank0 - 100000, r.error);
r = await as("CASHIER", `select * from record_bill_payment($1, $2, 250000, 'bank_transfer')`, [b1.id, TZS]);
check("over-payment refused", !!r.error && /left to pay/.test(r.error), r.error);
r = await as("CASHIER", `select * from record_bill_payment($1, $2, 200000, 'bank_transfer')`, [b1.id, TZS]);
check("rest paid: bill paid, AP back to zero", !r.error && (await bill(b1.id)).status === "paid" && (await ledger("2101")) - ap0 === 0, r.error);

// Old bill not in the books.
r = await as("CASHIER", `select * from record_bill_payment($1, $2, 400000, 'cash', current_date, null, null, '5101')`, [OLD, TZS]);
check("cashier cannot put an old bill into the books", !!r.error && /not in the books/.test(r.error), r.error);
check("…and nothing was paid", (await bill(OLD)).p === null || (await bill(OLD)).p === 0);
r = await as("ACCOUNTANT", `select * from record_bill_payment($1, $2, 400000, 'cash')`, [OLD, TZS]);
check("old bill needs an expense account before paying", !!r.error && /Choose the expense account/.test(r.error), r.error);
const fuel0 = await ledger("5101");
r = await as("ACCOUNTANT", `select * from record_bill_payment($1, $2, 400000, 'cash', current_date, null, null, '5101')`, [OLD, TZS]);
check("old bill recorded then paid in one step", !r.error && (await bill(OLD)).status === "paid" && (await ledger("5101")) - fuel0 === 400000 && (await ledger("2101")) - ap0 === 0, r.error);
check("old bill's stale entry id replaced by its real one", (await bill(OLD)).journal_entry_id === (await one(`select supplier_bill_entry($1) e`, [OLD])).e);

// USD bill uses USD accounts.
r = await as("ACCOUNTANT", `select * from create_supplier_bill('Dubai Parts', 1200, 'USD', null, '5101-USD')`);
check("USD bill posts to 2101-USD", !r.error && (await ledger("2101-USD")) === -1200, r.error);
r = await as("ACCOUNTANT", `select * from record_bill_payment($1, $2, 1200, 'bank_transfer')`, [r.rows?.[0]?.id, USD]);
check("USD bill paid from USD bank", !r.error && (await ledger("2101-USD")) === 0 && (await bank(USD)) === 3800, r.error);

// Bill from an expense.
const EXP = "ee000000-0000-0000-0000-000000000001", EXP_PC = "ee000000-0000-0000-0000-000000000002";
r = await as("ACCOUNTANT", `select * from create_supplier_bill('Kibo', 300000, 'TZS', null, '5101', null, 'Tyres', null, current_date, $1)`, [EXP]);
const b2 = r.rows?.[0];
check("bill created from an expense", !r.error && b2.source_expense_id === EXP, r.error);
r = await as("ACCOUNTANT", `select * from create_supplier_bill('Kibo', 300000, 'TZS', null, '5101', null, 'Tyres', null, current_date, $1)`, [EXP]);
check("second bill for the same expense refused", !!r.error && /already has a supplier bill/.test(r.error), r.error);
r = await as("ACCOUNTANT", `select * from create_supplier_bill('Petty', 20000, 'TZS', null, '6101', null, null, null, current_date, $1)`, [EXP_PC]);
check("expense already in the books cannot become a bill", !!r.error && /count the cost twice/.test(r.error), r.error);
r = await as("ACCOUNTANT", `select * from record_bill_payment($1, $2, 300000, 'bank_transfer')`, [b2.id, TZS]);
check("paying the bill marks the expense paid", !r.error && (await one(`select status from expenses where id=$1`, [EXP])).status === "paid", r.error);
const payId = r.rows?.[0]?.id;
r = await as("ADMIN", `select * from reverse_customer_payment($1, 'wrong bank')`, [payId]);
check("reversing that payment reopens bill and expense", !r.error && (await bill(b2.id)).status === "pending" && (await one(`select status from expenses where id=$1`, [EXP])).status === "approved", r.error);

// ── 3. Petty cash ──
r = await as("CASHIER", `select * from record_petty_cash('debit', 1000, current_date, 'Water', null, '6101')`);
check("cash payout refused when the box is empty", !!r.error && /Not enough cash/.test(r.error), r.error);
const bank1 = await bank(TZS);
r = await as("CASHIER", `select * from record_petty_cash('credit', 100000, current_date, 'Top-up', null, null, 'cash', null, $1, 'bbbbbbbb-0000-0000-0000-000000000001')`, [TZS]);
check("cashier tops up the box from the bank", !r.error && Number(r.rows[0].running_balance) === 100000 && (await bank(TZS)) === bank1 - 100000 && (await ledger("1110")) === 100000, r.error);
r = await as("CASHIER", `select * from record_petty_cash('credit', 100000, current_date, 'Top-up', null, null, 'cash', null, $1, 'bbbbbbbb-0000-0000-0000-000000000001')`, [TZS]);
check("double-submitted top-up counted once", !r.error && (await count("petty_cash_transactions")) === 1 && (await bank(TZS)) === bank1 - 100000, r.error);
const office0 = await ledger("6101");
r = await as("CASHIER", `select * from record_petty_cash('debit', 30000, current_date - 5, 'Stationery (back-dated)', 'R-9', '6101')`);
const pc = r.rows?.[0];
check("cash payout: balance from the latest entry, even back-dated", !r.error && Number(pc.running_balance) === 70000, r.error);
check("…posted Dr 6101 / Cr petty cash", (await ledger("6101")) - office0 === 30000 && (await ledger("1110")) === 70000);
const e = await one(`select status, journal_entry_id, petty_cash_transaction_id from expenses where petty_cash_transaction_id=$1`, [pc?.id ?? null]);
check("…and saved as a paid expense linked to its entry", !!e && e.status === "paid" && e.journal_entry_id === pc.journal_entry_id);
r = await as("CASHIER", `select * from record_petty_cash('debit', 10000, current_date, 'Next', null, '6101')`);
check("next payout builds on that balance", !r.error && Number(r.rows[0].running_balance) === 60000 && Number((await one(`select petty_cash_balance() b`)).b) === 60000, r.error);
r = await as("CASHIER", `select * from record_petty_cash('debit', 60001, current_date, 'Too much', null, '6101')`);
check("payout over the balance refused", !!r.error && /Not enough cash/.test(r.error), r.error);
const mp0 = await bank(MPESA);
r = await as("CASHIER", `select * from record_petty_cash('debit', 15000, current_date, 'Airtime', null, '6101', 'mobile_money', $1)`, [MPESA]);
check("mobile money payout leaves the box alone", !r.error && Number(r.rows[0].running_balance) === 60000 && (await bank(MPESA)) === mp0 - 15000, r.error);
r = await as("CASHIER", `select * from record_petty_cash('debit', 100, current_date + 1, 'Future', null, '6101')`);
check("future date refused", !!r.error && /future/.test(r.error), r.error);
r = await as("CASHIER", `select * from record_petty_cash('debit', 100, current_date, 'Rev', null, '4002')`);
check("non-expense account refused", !!r.error && /not an expense/.test(r.error), r.error);
r = await as("DRIVER", `select * from record_petty_cash('debit', 100, current_date, 'x', null, '6101')`);
check("other roles refused", !!r.error, r.error);
r = await as("CASHIER", `select * from record_petty_cash('credit', 100, current_date, 'x')`);
check("top-up needs a funding bank account", !!r.error && /funded/.test(r.error), r.error);

// Ledger as a whole still balances.
check("all posted entries balance", Number((await one(`select coalesce(sum(debit_amount - credit_amount),0) n from journal_entry_lines l join journal_entries j on j.id=l.journal_entry_id where j.is_posted`)).n) === 0);

console.log(fails ? `\n${fails} FAILED` : "\nALL PASS");
process.exit(fails ? 1 : 0);
