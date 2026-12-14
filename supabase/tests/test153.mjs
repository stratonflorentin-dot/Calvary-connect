import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const db = new PGlite();
const q = async (sql) => (await db.query(sql)).rows;
const status = async (id) => (await q(`select status from vehicles where id='${id}'`))[0].status;
let fails = 0;
const expect = async (label, id, want) => {
  const got = await status(id);
  const ok = got === want;
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}: ${got}${ok ? "" : ` (wanted ${want})`}`);
};

await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create table schema_migrations (version text primary key);
  create table vehicles (id uuid primary key, plate_number text, status text default 'available',
    constraint vehicles_status_check check (status in ('available','in_use','maintenance','out_of_service','active','sold','decommissioned')));
  create table trips (id uuid primary key default gen_random_uuid(), status text, truck_id uuid references vehicles(id), trailer_id uuid references vehicles(id));
  create table trip_assignments (id uuid primary key default gen_random_uuid(), trip_id uuid not null references trips(id) on delete cascade,
    driver_id uuid, truck_id uuid references vehicles(id), trailer_id uuid references vehicles(id));
  insert into vehicles (id, plate_number, status) values
    ('00000000-0000-0000-0000-000000000001','TRUCK A','available'),
    ('00000000-0000-0000-0000-000000000002','TRUCK B','available'),
    ('00000000-0000-0000-0000-000000000003','TRAILER','active'),
    ('00000000-0000-0000-0000-000000000004','WORKSHOP','maintenance'),
    ('00000000-0000-0000-0000-000000000005','EXTRA','available'),
    ('00000000-0000-0000-0000-000000000006','STALE','in_use');
  -- a trip already on the road before the migration runs
  insert into trips (id, status, truck_id) values ('10000000-0000-0000-0000-000000000009','IN_TRANSIT','00000000-0000-0000-0000-000000000002');
`);

await db.exec(readFileSync(process.argv[2], "utf8").replace(/NOTIFY pgrst[^;]*;/, ""));
const A = "00000000-0000-0000-0000-000000000001", B = "00000000-0000-0000-0000-000000000002",
  T = "00000000-0000-0000-0000-000000000003", W = "00000000-0000-0000-0000-000000000004",
  X = "00000000-0000-0000-0000-000000000005", S = "00000000-0000-0000-0000-000000000006";

console.log("-- backfill");
await expect("truck already on the road (status IN_TRANSIT, upper case)", B, "in_use");
await expect("truck marked in_use by hand but on no trip", S, "available");
await expect("free truck stays available", A, "available");

console.log("-- one trip, start to finish");
await db.exec(`insert into trips (id, status, truck_id, trailer_id) values ('10000000-0000-0000-0000-000000000001','pending','${A}','${T}')`);
await expect("pending trip: truck still available", A, "available");
await db.exec(`update trips set status='loading' where id='10000000-0000-0000-0000-000000000001'`);
await expect("loading: truck in use", A, "in_use");
await expect("loading: trailer in use", T, "in_use");
await db.exec(`update trips set status='in_transit' where id='10000000-0000-0000-0000-000000000001'`);
await expect("in transit: truck in use", A, "in_use");
await db.exec(`update trips set status='delivered' where id='10000000-0000-0000-0000-000000000001'`);
await expect("delivered: truck available", A, "available");
await expect("delivered: trailer available", T, "available");

console.log("-- truck on two trips");
await db.exec(`insert into trips (id, status, truck_id) values ('10000000-0000-0000-0000-000000000002','in_transit','${A}'), ('10000000-0000-0000-0000-000000000003','loading','${A}')`);
await db.exec(`update trips set status='delivered' where id='10000000-0000-0000-0000-000000000002'`);
await expect("one of two trips ends: still in use", A, "in_use");
await db.exec(`update trips set status='cancelled' where id='10000000-0000-0000-0000-000000000003'`);
await expect("other trip cancelled: available", A, "available");

console.log("-- swapping trucks mid-trip");
await db.exec(`insert into trips (id, status, truck_id) values ('10000000-0000-0000-0000-000000000004','in_transit','${A}')`);
await db.exec(`update trips set truck_id='${X}' where id='10000000-0000-0000-0000-000000000004'`);
await expect("old truck freed", A, "available");
await expect("new truck in use", X, "in_use");
await db.exec(`delete from trips where id='10000000-0000-0000-0000-000000000004'`);
await expect("trip deleted: truck freed", X, "available");

console.log("-- workshop always wins");
await db.exec(`insert into trips (id, status, truck_id) values ('10000000-0000-0000-0000-000000000005','in_transit','${W}')`);
await expect("truck in maintenance stays in maintenance", W, "maintenance");
await db.exec(`update trips set status='delivered' where id='10000000-0000-0000-0000-000000000005'`);
await expect("and after the trip", W, "maintenance");

console.log("-- multi-truck trip (trip_assignments)");
await db.exec(`insert into trips (id, status, truck_id) values ('10000000-0000-0000-0000-000000000006','pending','${A}')`);
await db.exec(`insert into trip_assignments (trip_id, truck_id) values ('10000000-0000-0000-0000-000000000006','${X}')`);
await expect("extra truck on pending trip: available", X, "available");
await db.exec(`update trips set status='in_transit' where id='10000000-0000-0000-0000-000000000006'`);
await expect("trip starts: extra truck in use", X, "in_use");
await db.exec(`delete from trip_assignments where trip_id='10000000-0000-0000-0000-000000000006'`);
await expect("extra truck removed from trip: available", X, "available");
await db.exec(`insert into trip_assignments (trip_id, truck_id) values ('10000000-0000-0000-0000-000000000006','${X}')`);
await expect("added to a running trip: in use", X, "in_use");
await db.exec(`delete from trips where id='10000000-0000-0000-0000-000000000006'`);
await expect("whole trip deleted (cascade): extra truck available", X, "available");

console.log("-- runs twice without error");
await db.exec(readFileSync(process.argv[2], "utf8").replace(/NOTIFY pgrst[^;]*;/, ""));
await expect("still correct after re-run", B, "in_use");

console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
process.exit(fails ? 1 : 0);
