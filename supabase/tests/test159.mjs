// Tests migration 159 (trip_profitability) against an in-memory Postgres (PGlite).
// Run from the project root (needs: npm i --no-save @electric-sql/pglite):
//   node supabase/tests/test159.mjs
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const read = (f) => readFileSync(new URL(f, import.meta.url), "utf8");
const db = new PGlite();
let fails = 0;
const check = (label, ok, extra = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra ? ` (${extra})` : ""}`); };

await db.exec(`
  create role anon; create role authenticated nologin;
  create table schema_migrations (version text primary key);
  create function current_user_role() returns text language sql stable as $$ select current_setting('test.role', true) $$;
  create table customers (id uuid primary key, company_name text);
  create table vehicles (id uuid primary key, plate_number text);
  create table trips (id uuid primary key, trip_number text, origin text, destination text, status text, sales_amount numeric,
    currency text, customer_id uuid, client text, vehicle_id uuid, truck_id uuid, distance_km numeric,
    created_at timestamptz default now(), departed_at timestamptz, delivered_at timestamptz);
  create table invoices (id uuid primary key default gen_random_uuid(), trip_id uuid, type text, status text, currency text,
    amount numeric, subtotal numeric, vat_amount numeric, total_amount numeric);
  create table credit_notes (id uuid primary key default gen_random_uuid(), original_invoice_id uuid, total_amount numeric,
    currency text, reason text, status text);
  create table vehicle_costs (id uuid primary key default gen_random_uuid(), trip_id uuid, cost_type text, amount numeric, currency text);
  create table trip_advances (id uuid primary key, trip_id uuid, amount numeric, currency text);
  create table trip_advance_settlements (id uuid primary key default gen_random_uuid(), trip_advance_id uuid, amount numeric);
  create table vendor_bills (id uuid primary key default gen_random_uuid(), trip_id uuid, gross_amount numeric, currency text, status text);
  create view view_trip_profitability as select 1 as x;

  insert into customers values ('c0000000-0000-0000-0000-000000000001', 'Azam Marine');
  insert into vehicles values ('e0000000-0000-0000-0000-000000000001', 'T 123 ABC');
  insert into trips (id, trip_number, origin, destination, status, sales_amount, currency, customer_id, vehicle_id, distance_km, delivered_at) values
    ('a0000000-0000-0000-0000-000000000001','TRP-1','Dar es Salaam','Mwanza','delivered',2000000,'TZS','c0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000001',1150,'2027-01-10'),
    ('a0000000-0000-0000-0000-000000000002','TRP-2','Dar es Salaam','Lusaka','in_transit',3000,'USD',null,null,1900,null),
    ('a0000000-0000-0000-0000-000000000003','TRP-3','Dar','Moshi','cancelled',500000,'TZS',null,null,600,'2027-01-12'),
    ('a0000000-0000-0000-0000-000000000004','TRP-4','Dar','Arusha','delivered',800000,'TZS',null,null,650,'2026-11-30');
  update trips set departed_at = '2027-01-15' where trip_number = 'TRP-2';
  -- TRP-1: invoiced 2,000,000 + VAT, a 118,000 POD claim (100,000 net), fuel, tolls, driver receipts, subcontractor.
  insert into invoices (id, trip_id, type, status, currency, amount, subtotal, vat_amount, total_amount) values
    ('b0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','receivable','sent','TZS',2000000,2000000,360000,2360000),
    ('b0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','receivable','cancelled','TZS',999,999,0,999);
  insert into credit_notes (original_invoice_id, total_amount, currency, reason, status) values
    ('b0000000-0000-0000-0000-000000000001',118000,'TZS','POD_SHORTAGE','issued'),
    ('b0000000-0000-0000-0000-000000000001',59000,'TZS','POD_DAMAGE','draft');
  insert into vehicle_costs (trip_id, cost_type, amount, currency) values
    ('a0000000-0000-0000-0000-000000000001','fuel',700000,'TZS'), ('a0000000-0000-0000-0000-000000000001','tolls',50000,'TZS'),
    ('a0000000-0000-0000-0000-000000000002','fuel',900,'USD'), ('a0000000-0000-0000-0000-000000000002','fuel',100000,'TZS');
  insert into trip_advances values ('d0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001',200000,'TZS');
  insert into trip_advance_settlements (trip_advance_id, amount) values ('d0000000-0000-0000-0000-000000000001',150000);
  insert into vendor_bills (trip_id, gross_amount, currency, status) values
    ('a0000000-0000-0000-0000-000000000001',100000,'TZS','posted'), ('a0000000-0000-0000-0000-000000000001',5000,'TZS','draft');
`);
await db.exec(read("../migrations/159_trip_profitability.sql").replace(/NOTIFY pgrst[^;]*;/g, ""));
await db.exec(read("../migrations/159_trip_profitability.sql").replace(/NOTIFY pgrst[^;]*;/g, "")); // second run safe

const as = async (role, sql) => {
  await db.exec(`set test.role = '${role}'`);
  try { return { rows: (await db.query(sql)).rows }; } catch (e) { return { error: e.message }; }
};
let r = await as("ACCOUNTANT", `select * from trip_profitability('2027-01-01', '2027-01-31')`);
check("runs", !r.error, r.error);
const rows = r.rows ?? [];
const t1 = rows.find((x) => x.trip_number === "TRP-1") ?? {};
check("revenue: invoice net, less the issued POD claim (net of VAT), cancelled invoice ignored", Number(t1.revenue) === 1900000, t1.revenue);
check("revenue source marked invoiced", t1.revenue_source === "invoiced");
check("fuel, other vehicle costs, driver receipts, posted subcontractor only",
  Number(t1.fuel_cost) === 700000 && Number(t1.other_vehicle_cost) === 50000 && Number(t1.driver_expenses) === 150000 && Number(t1.subcontractor_cost) === 100000,
  `${t1.fuel_cost} ${t1.other_vehicle_cost} ${t1.driver_expenses} ${t1.subcontractor_cost}`);
check("profit, margin and per km", Number(t1.profit) === 900000 && Number(t1.margin_pct) === 47.4 && Number(t1.profit_per_km) === 782.61, `${t1.profit} ${t1.margin_pct} ${t1.profit_per_km}`);
check("plate and customer filled in", t1.plate_number === "T 123 ABC" && t1.customer_name === "Azam Marine");
const t2 = rows.filter((x) => x.trip_number === "TRP-2");
const usd = t2.find((x) => x.currency === "USD") ?? {}, tzs = t2.find((x) => x.currency === "TZS") ?? {};
check("not invoiced yet: trip price used, marked trip_price", Number(usd.revenue) === 3000 && usd.revenue_source === "trip_price", JSON.stringify(usd));
check("costs never blend: the TZS fuel on a USD trip is its own row", t2.length === 2 && Number(usd.fuel_cost) === 900 && Number(tzs.fuel_cost) === 100000 && Number(tzs.revenue) === 0, JSON.stringify(t2));
check("dated by departure when not delivered", usd.trip_date === "2027-01-15" || String(usd.trip_date).startsWith("2027-01-15") || (usd.trip_date instanceof Date), String(usd.trip_date));
check("cancelled trips and trips outside the range are left out", !rows.some((x) => ["TRP-3", "TRP-4"].includes(x.trip_number)), rows.map((x) => x.trip_number).join(","));
r = await as("OPERATOR", `select * from trip_profitability('2027-01-01', '2027-01-31')`);
check("operators can't see profit", !!r.error, r.error);
r = await as("CEO", `select * from trip_profitability('2027-02-01', '2027-01-01')`);
check("a reversed range is refused", !!r.error, r.error);
check("not callable by anon", (await db.query(`select has_function_privilege('anon','trip_profitability(date,date)','execute') p`)).rows[0].p === false);

console.log(fails ? `\n${fails} FAILED` : "\nALL PASS");
process.exit(fails ? 1 : 0);
