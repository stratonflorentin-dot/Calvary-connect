import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const db = new PGlite();
let fails = 0;
const check = (label, ok, extra = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra ? ` (${extra})` : ""}`); };

await db.exec(`
  create role anon; create role authenticated nologin; create role service_role;
  create table schema_migrations (version text primary key);
  create function current_user_role() returns text language sql stable as $$ select current_setting('test.role', true) $$;
  create function auth_uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true),'')::uuid $$;
  create table cash_requests (id int primary key, requester_id uuid, amount numeric, currency text default 'TZS', purpose text,
    status text, disbursed_by uuid, disbursed_at timestamptz);
  insert into cash_requests values
    (1,'00000000-0000-0000-0000-0000000000aa',50000,'TZS','Fuel top-up','approved',null,null),
    (2,'00000000-0000-0000-0000-0000000000aa',80000,'TZS','Border fees','pending',null,null),
    (3,'00000000-0000-0000-0000-0000000000aa',20000,'TZS','Tyre repair','approved',null,null),
    (4,'00000000-0000-0000-0000-0000000000aa',10000,'TZS','Parking','approved',null,null);
  alter table cash_requests enable row level security;
  -- existing policies from migration 121 (auth.uid() swapped for a test function)
  create policy cash_requests_select on cash_requests for select using (requester_id = auth_uid() or current_user_role() in ('CEO','ADMIN','ACCOUNTANT','OPERATOR'));
  create policy cash_requests_update_owner_draft on cash_requests for update using (requester_id = auth_uid() and status = 'draft') with check (requester_id = auth_uid() and status in ('draft','pending'));
  create policy cash_requests_update_privileged on cash_requests for update using (current_user_role() in ('CEO','ADMIN','ACCOUNTANT','OPERATOR')) with check (current_user_role() in ('CEO','ADMIN','ACCOUNTANT','OPERATOR'));
  grant select, update on cash_requests to authenticated;
`);
await db.exec(readFileSync(process.argv[2], "utf8").replace(/NOTIFY pgrst[^;]*;/, ""));

const as = async (role, sql) => {
  await db.exec(`reset role; set test.role = '${role}'; set test.uid = ''; set role authenticated;`);
  try { const r = await db.query(sql); return { rows: r.rows, n: r.affectedRows }; }
  catch (e) { return { error: e.message }; }
  finally { await db.exec("reset role"); }
};
const status = async (id) => (await db.query(`select status, amount from cash_requests where id=${id}`)).rows[0];

let r = await as("CASHIER", "select id from cash_requests");
check("cashier can see all requests", r.rows?.length === 4, `saw ${r.rows?.length}`);

r = await as("CASHIER", "update cash_requests set status='disbursed', disbursed_at=now() where id=1");
check("cashier pays out an approved request", r.n === 1 && (await status(1)).status === "disbursed");

r = await as("CASHIER", "update cash_requests set status='approved' where id=2");
check("cashier cannot approve a pending request", r.n === 0 && (await status(2)).status === "pending");

r = await as("CASHIER", "update cash_requests set status='rejected' where id=3");
check("cashier cannot reject", (r.n === 0 || r.error) && (await status(3)).status === "approved", r.error ?? `rows ${r.n}`);

r = await as("CASHIER", "update cash_requests set status='disbursed', amount=900000 where id=3");
check("cashier cannot change the amount while paying out", !!r.error && Number((await status(3)).amount) === 20000, r.error);

r = await as("CASHIER", "update cash_requests set status='retired' where id=1");
check("cashier cannot retire", (r.n === 0 || r.error) && (await status(1)).status === "disbursed");

r = await as("ACCOUNTANT", "update cash_requests set status='disbursed', amount=12000 where id=4");
check("accountant unaffected (can still edit + pay out)", r.n === 1 && (await status(4)).status === "disbursed", r.error);

r = await as("DRIVER", "select id from cash_requests");
check("driver still sees none of others' requests", r.rows?.length === 0);

await db.exec(readFileSync(process.argv[2], "utf8").replace(/NOTIFY pgrst[^;]*;/, ""));
check("migration runs twice", true);
console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
process.exit(fails ? 1 : 0);
