import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
const [mig130, mig155] = process.argv.slice(2);
const db = new PGlite();
let fails = 0;
const check = (label, ok, extra = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra ? ` (${extra})` : ""}`); };

await db.exec(`
  create role anon; create role authenticated nologin;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true),'')::uuid $$;
  create table schema_migrations (version text primary key);
  create function current_user_role() returns text language sql stable as $$ select current_setting('test.role', true) $$;
  create table accounts (code text primary key, name text, category text, currency text, is_postable bool default true, is_active bool default true);
  insert into accounts values ('1200','Accounts Receivable TZS','ASSETS','TZS',true,true),('1201','Accounts Receivable USD','ASSETS','USD',true,true),
    ('2001','Accounts Payable','LIABILITIES','TZS',true,true),('1102','Bank CRDB','ASSETS','TZS',true,true),('1103','Bank USD','ASSETS','USD',true,true);
  create table exchange_rates (from_currency text, to_currency text, rate numeric, effective_date date);
  create table bank_accounts (id uuid primary key, name text, currency text, coa_account_code text, current_balance numeric default 0, updated_at timestamptz);
  insert into bank_accounts values ('10000000-0000-0000-0000-000000000001','CRDB TZS','TZS','1102',1000000,now()),
                                   ('10000000-0000-0000-0000-000000000002','CRDB USD','USD','1103',5000,now());
  create table journal_entries (id uuid primary key default gen_random_uuid(), entry_date date, description text, is_posted bool, status text, created_by uuid, reference_type text, reference_id uuid, currency text);
  create table journal_entry_lines (id uuid primary key default gen_random_uuid(), journal_entry_id uuid, account_code text, debit_amount numeric, credit_amount numeric, description text, currency text);
  create function post_journal_entry(p uuid) returns void language plpgsql as $$ begin
    if (select sum(debit_amount)-sum(credit_amount) from journal_entry_lines where journal_entry_id=p) <> 0 then raise exception 'unbalanced'; end if;
    update journal_entries set is_posted=true, status='posted' where id=p; end $$;
  create table bank_transactions (id uuid primary key default gen_random_uuid(), bank_account_id uuid, transaction_date date, description text, reference text,
    transaction_type text, amount numeric, currency text, debit numeric, credit numeric, reference_type text, reference_id uuid, idempotency_key uuid,
    created_by uuid, journal_entry_id uuid);
  create table document_sequences (doc_type text primary key, prefix text, next_number bigint, padding int);
  insert into document_sequences values ('payment','PAY-',1,5);
  create function next_doc_number(p_type text) returns text language plpgsql as $$ declare v_prefix text; v_num bigint; v_pad int; begin
    update document_sequences set next_number = next_number + 1 where doc_type = p_type returning prefix, next_number - 1, padding into v_prefix, v_num, v_pad;
    return v_prefix || lpad(v_num::text, v_pad, '0'); end $$;
  create table customers (id uuid primary key, company_name text);
  insert into customers values ('c0000000-0000-0000-0000-000000000001','Copper Co'),('c0000000-0000-0000-0000-000000000002','Agro Ltd');
  create table invoices (id uuid primary key, invoice_number text, customer_id uuid, customer_name text, currency text default 'TZS', total_amount numeric,
    amount numeric, status text, type text default 'receivable', journal_entry_id uuid, due_date date);
  create table payments (id uuid primary key default gen_random_uuid(), payment_number text unique, direction text not null check (direction in ('in','out')),
    counterparty_type text check (counterparty_type in ('customer','vendor','employee','other')), counterparty_id uuid, counterparty_name text,
    bank_account_id uuid, amount numeric not null check (amount > 0), currency text not null default 'TZS', payment_date date, method text, reference text,
    notes text, status text default 'draft', journal_entry_id uuid, created_by uuid, created_at timestamptz default now(), updated_at timestamptz default now(),
    bank_transaction_id uuid, reconciled bool not null default false, reversed_at timestamptz, reversed_by uuid, reversal_reason text,
    reversal_journal_entry_id uuid, reversal_bank_transaction_id uuid);
  create table payment_allocations (payment_id uuid references payments(id) on delete cascade, invoice_id uuid references invoices(id), amount numeric not null check (amount > 0), primary key (payment_id, invoice_id));
  insert into invoices (id, invoice_number, customer_id, customer_name, currency, total_amount, status, type, journal_entry_id) values
    ('a0000000-0000-0000-0000-000000000001','INV-1','c0000000-0000-0000-0000-000000000001','Copper Co','TZS',300000,'sent','receivable',null),
    ('a0000000-0000-0000-0000-000000000002','INV-2','c0000000-0000-0000-0000-000000000001','Copper Co','TZS',200000,'sent','receivable',null),
    ('a0000000-0000-0000-0000-000000000003','INV-3','c0000000-0000-0000-0000-000000000002','Agro Ltd','TZS',100000,'sent','receivable',null),
    ('a0000000-0000-0000-0000-000000000004','INV-4','c0000000-0000-0000-0000-000000000001','Copper Co','USD',2000,'sent','receivable',null),
    ('b0000000-0000-0000-0000-000000000001','BILL-1',null,'Puma Energy','TZS',400000,'pending','payable','e0000000-0000-0000-0000-0000000000ee'),
    ('b0000000-0000-0000-0000-000000000002','BILL-2',null,'Nairobi Parts','KES',90000,'pending','payable',null),
    ('a0000000-0000-0000-0000-000000000005','INV-5','c0000000-0000-0000-0000-000000000001','Copper Co','TZS',50000,'draft','receivable',null);
`);
const body130 = readFileSync(mig130, "utf8");
await db.exec(body130.slice(body130.indexOf("CREATE OR REPLACE FUNCTION public.post_bank_transaction"), body130.indexOf("NOTIFY pgrst")));
await db.exec(readFileSync(mig155, "utf8").replace(/NOTIFY pgrst[^;]*;/, ""));
// second run must be safe
await db.exec(readFileSync(mig155, "utf8").replace(/NOTIFY pgrst[^;]*;/, "").replace(/INSERT INTO public.schema_migrations[^;]*;/, ""));

const TZS = "10000000-0000-0000-0000-000000000001", USD = "10000000-0000-0000-0000-000000000002";
const COPPER = "c0000000-0000-0000-0000-000000000001", AGRO = "c0000000-0000-0000-0000-000000000002";
const inv = (n) => `a0000000-0000-0000-0000-00000000000${n}`;
const as = async (role, sql, params = []) => {
  await db.exec(`set test.role = '${role}'; set test.uid = '00000000-0000-0000-0000-0000000000aa';`);
  try { await db.exec("begin"); const r = await db.query(sql, params); await db.exec("commit"); return { rows: r.rows }; }
  catch (e) { await db.exec("rollback"); return { error: e.message }; }
};
const one = async (sql) => (await db.query(sql)).rows[0];
const bal = async (id) => Number((await one(`select current_balance b from bank_accounts where id='${id}'`)).b);
const invRow = async (id) => await one(`select status, paid_amount::float p, paid_at is not null as has_paid_at from invoices where id='${id}'`);
const txns = async () => Number((await one("select count(*) c from bank_transactions")).c);
const pay = (role, cust, amount, cur, allocs, key = null, bank = TZS) => as(role,
  `select * from record_customer_payment($1,$2,$3,$4,$5,current_date,'bank_transfer',null,$6::jsonb,$7)`,
  [cust, "Copper Co", bank, amount, cur, JSON.stringify(allocs), key]);

// 1 full payment
let r = await pay("ACCOUNTANT", COPPER, 300000, "TZS", [{ invoice_id: inv(1), amount: 300000 }]);
let p1 = r.rows?.[0];
check("customer payment recorded in one step", !!p1 && p1.status === "posted" && p1.direction === "in" && !!p1.journal_entry_id, r.error);
check("invoice marked paid with paid date", (await invRow(inv(1))).status === "paid" && (await invRow(inv(1))).has_paid_at);
check("bank balance went up", (await bal(TZS)) === 1300000);
const jl = await one(`select count(*) c, sum(debit_amount)::float d, sum(credit_amount)::float cr from journal_entry_lines where journal_entry_id='${p1?.journal_entry_id}'`);
check("balanced journal: bank debit, receivable credit", Number(jl.c) === 2 && jl.d === 300000 && jl.cr === 300000);

// 2 partial
r = await pay("CASHIER", COPPER, 50000, "TZS", [{ invoice_id: inv(2), amount: 50000 }]);
check("partial payment -> partial", !r.error && (await invRow(inv(2))).status === "partial" && (await invRow(inv(2))).p === 50000, r.error);

// 3 over-pay an invoice: nothing moves
let before = [await bal(TZS), await txns()];
r = await pay("ACCOUNTANT", COPPER, 500000, "TZS", [{ invoice_id: inv(2), amount: 500000 }]);
check("cannot pay an invoice more than it owes", !!r.error && /only has/.test(r.error), r.error);
check("...and no money moved", (await bal(TZS)) === before[0] && (await txns()) === before[1]);

// 4 idempotent retry
const key = "dddddddd-0000-0000-0000-000000000001";
r = await pay("ACCOUNTANT", COPPER, 20000, "TZS", [{ invoice_id: inv(2), amount: 20000 }], key);
const again = await pay("ACCOUNTANT", COPPER, 20000, "TZS", [{ invoice_id: inv(2), amount: 20000 }], key);
check("double-click / retry returns the same payment", !r.error && again.rows?.[0]?.id === r.rows?.[0]?.id, again.error);
check("...and posts the money once", (await invRow(inv(2))).p === 70000 && (await bal(TZS)) === 1370000);

// 5 another customer's invoice
before = [await bal(TZS), await txns()];
r = await pay("ACCOUNTANT", COPPER, 100000, "TZS", [{ invoice_id: inv(3), amount: 100000 }]);
check("cannot apply a payment to another customer's invoice", !!r.error && /different customer/.test(r.error) && (await bal(TZS)) === before[0] && (await txns()) === before[1], r.error);

// 6 draft invoice
r = await pay("ACCOUNTANT", COPPER, 50000, "TZS", [{ invoice_id: inv(5), amount: 50000 }]);
check("cannot pay a draft invoice", !!r.error && /draft/.test(r.error), r.error);

// 7 allocations above payment
r = await pay("ACCOUNTANT", COPPER, 10000, "TZS", [{ invoice_id: inv(2), amount: 20000 }]);
check("cannot allocate more than the payment", !!r.error && /Allocated more/.test(r.error), r.error);

// 8 cross-currency allocation recorded, invoice untouched
r = await pay("ACCOUNTANT", COPPER, 100000, "TZS", [{ invoice_id: inv(4), amount: 100000 }]);
const pX = r.rows?.[0];
check("cross-currency allocation kept for manual settlement", !r.error && (await invRow(inv(4))).p === 0 && (await invRow(inv(4))).status === "sent", r.error);

// 9 no AR account in currency
await db.exec("insert into exchange_rates values ('EUR','TZS',2900,current_date)");
before = [await bal(TZS), await txns()];
r = await pay("ACCOUNTANT", COPPER, 100, "EUR", []);
check("missing Receivable account blocks, nothing moves", !!r.error && /Accounts Receivable/.test(r.error) && (await bal(TZS)) === before[0] && (await txns()) === before[1], r.error);

// 10 role
r = await pay("DRIVER", COPPER, 1000, "TZS", []);
check("a driver cannot record payments", !!r.error && /Only/.test(r.error));

// 11 supplier bill
const BILL = "b0000000-0000-0000-0000-000000000001";
const payBill = (role, amount, key = null, bill = BILL) => as(role,
  `select * from record_bill_payment($1,$2,$3,'bank_transfer',current_date,null,$4)`, [bill, TZS, amount, key]);
before = [await bal(TZS)];
r = await payBill("ACCOUNTANT", 150000);
const b1 = r.rows?.[0];
check("supplier payment recorded as a payment (direction out)", !!b1 && b1.direction === "out" && b1.counterparty_type === "vendor" && b1.counterparty_name === "Puma Energy", r.error);
check("bill partial, bank balance down", (await invRow(BILL)).status === "partial" && (await bal(TZS)) === before[0] - 150000);
check("bill keeps its own accrual journal link", (await one(`select journal_entry_id::text j from invoices where id='${BILL}'`)).j === "e0000000-0000-0000-0000-0000000000ee");
const bjl = await one(`select string_agg(account_code||':'||debit_amount::int||'/'||credit_amount::int, ',' order by debit_amount desc) s from journal_entry_lines where journal_entry_id='${b1?.journal_entry_id}'`);
check("journal: payable debited, bank credited", bjl.s === "2001:150000/0,1102:0/150000", bjl.s);
before = [await bal(TZS), await txns()];
r = await payBill("ACCOUNTANT", 300000);
check("cannot overpay a bill, nothing moves", !!r.error && /only has/.test(r.error) && (await bal(TZS)) === before[0] && (await txns()) === before[1], r.error);
r = await payBill("CASHIER", 250000);
check("paying the rest marks the bill paid", !r.error && (await invRow(BILL)).status === "paid", r.error);
r = await payBill("ACCOUNTANT", 1);
check("a paid bill cannot be paid again", !!r.error && /fully paid/.test(r.error));
before = [await bal(TZS), await txns()];
await db.exec("insert into exchange_rates values ('KES','TZS',20,current_date)");
r = await payBill("ACCOUNTANT", 1000, null, "b0000000-0000-0000-0000-000000000002");
check("missing Payable account in bill currency blocks, nothing moves", !!r.error && /Accounts Payable/.test(r.error) && (await bal(TZS)) === before[0] && (await txns()) === before[1], r.error);
r = await payBill("ACCOUNTANT", 1000, null, inv(2));
check("record_bill_payment refuses a customer invoice", !!r.error && /not found/.test(r.error));

// 12 reversals
before = [await bal(TZS)];
r = await as("CEO", `select * from reverse_customer_payment($1,'test')`, [p1.id]);
check("reversing a receipt takes the money back out", !r.error && (await bal(TZS)) === before[0] - 300000, r.error);
check("...and reopens the invoice", (await invRow(inv(1))).status === "unpaid" && (await invRow(inv(1))).p === 0 && !(await invRow(inv(1))).has_paid_at);
before = [await bal(TZS)];
r = await as("CEO", `select * from reverse_customer_payment($1,'wrong bill')`, [b1.id]);
check("reversing a supplier payment puts the money back in", !r.error && (await bal(TZS)) === before[0] + 150000, r.error);
check("...and the bill goes back to partial", (await invRow(BILL)).status === "partial" && (await invRow(BILL)).p === 250000);
r = await as("CEO", `select * from reverse_customer_payment($1,'x')`, [pX.id]);
check("reversing a cross-currency payment leaves the other-currency invoice alone", !r.error && (await invRow(inv(4))).p === 0 && (await invRow(inv(4))).status === "sent", r.error);
r = await as("ACCOUNTANT", `select * from reverse_customer_payment($1,'x')`, [b1.id]);
check("only CEO/ADMIN can reverse", !!r.error && /Only CEO/.test(r.error));

console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
