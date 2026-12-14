// Offline check of the Company AI's fuel_summary look-up, using made-up fuel
// records in a small in-memory stand-in for Supabase. No network, no keys.
// Run from the project folder:  node tests/ai/fuel-summary.test.cjs
const fs = require("fs"), os = require("os"), path = require("path");
const root = path.resolve(__dirname, "../..");
const ts = require(path.join(root, "node_modules/typescript"));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fuel-test-"));
const build = (rel, out, fix = (x) => x) => {
  const src = fs.readFileSync(path.join(root, rel), "utf8").replace("import 'server-only';", "");
  fs.writeFileSync(path.join(tmp, out), fix(ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText));
};
build("src/lib/workflow/state-machines.ts", "state-machines.js");
build("src/lib/ai-tools.ts", "ai-tools.js", (x) => x.replace('require("@/lib/workflow/state-machines")', 'require("./state-machines.js")'));
const { runAiTool } = require(path.join(tmp, "ai-tools.js"));
const d = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const DATA = {
  vehicles: [{ id: "v1", plate_number: "T 101 ABC" }, { id: "v2", plate_number: "T 202 XYZ" }, { id: "v3", plate_number: "T 303 KLM" }],
  user_profiles: [],
  fuel_logs: [
    // v1: 2 fills, 400km/100L and 360km/100L => 3.8 km/L
    { vehicle_id: "v1", fuel_date: d(20), litres: 100, cost_per_litre: 3000, total_cost: 300000, odometer_before: 1000, odometer_after: 1400 },
    { vehicle_id: "v1", fuel_date: d(10), litres: 100, cost_per_litre: 3000, total_cost: 300000, odometer_before: 1400, odometer_after: 1760 },
    // v2: 2 fills, 200km/100L, 220km/100L => 2.1 km/L (thirsty)
    { vehicle_id: "v2", fuel_date: d(15), litres: 100, cost_per_litre: 3100, total_cost: 310000, odometer_before: 5000, odometer_after: 5200 },
    { vehicle_id: "v2", fuel_date: d(5), litres: 100, cost_per_litre: 3100, total_cost: 999999, odometer_before: 5200, odometer_after: 5420 },
    // v3: no odometer, total_cost blank
    { vehicle_id: "v3", fuel_date: d(3), litres: 50, cost_per_litre: 3000, total_cost: null },
    // outside the 30-day window
    { vehicle_id: "v1", fuel_date: d(60), litres: 500, cost_per_litre: 3000, total_cost: 1500000, odometer_before: 0, odometer_after: 1000 },
  ],
  fuel_anomalies: [{ id: "a1", vehicle_id: "v2", status: "open", severity: "high", anomaly_type: "efficiency_outlier", description: "Low km/L", created_at: d(5) },
                   { id: "a2", vehicle_id: "v1", status: "dismissed", severity: "low", anomaly_type: "price_outlier", description: "x", created_at: d(5) }],
  fuel_requests: [{ id: "r1", vehicle_id: "v1", status: "pending", amount: 250000 }, { id: "r2", status: "approved", amount: 1 }],
};
const fakeDb = () => ({ from(t) { let rows = [...(DATA[t] || [])]; const q = {
  select() { return q; }, order(c, o) { rows.sort((a, b) => String(a[c] ?? "").localeCompare(String(b[c] ?? "")) * (o && o.ascending === false ? -1 : 1)); return q; },
  eq(c, v) { rows = rows.filter((r) => r[c] === v); return q; }, gte(c, v) { rows = rows.filter((r) => String(r[c]) >= v); return q; },
  in(c, vs) { rows = rows.filter((r) => vs.includes(r[c])); return q; }, ilike() { return q; }, limit(n) { rows = rows.slice(0, n); return q; },
  then(res) { return Promise.resolve({ data: rows, error: null }).then(res); } }; return q; } });
let fails = 0; const check = (l, ok, x = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${l}${x ? ` (${x})` : ""}`); };
(async () => {
  const ctx = { db: fakeDb(), role: "CEO", userId: "me", pages: [], actions: [] };
  const r = await runAiTool(ctx, "fuel_summary", {});
  const f = r.fleet ?? r.result?.fleet; const res = r.fleet ? r : r.result;
    check("only last 30 days counted", res.fleet.fills === 5 && res.fleet.litres === 450);
  check("fleet cost uses total_cost, falls back to litres x price", res.fleet.cost_tzs === 300000 * 2 + 310000 + 999999 + 150000, res.fleet.cost_tzs);
  check("fleet km/L = 1180 km / 400 L = 3.0", res.fleet.km_per_litre === 3, res.fleet.km_per_litre);
  const v1 = res.vehicles.find((v) => v.plate === "T 101 ABC"), v2 = res.vehicles.find((v) => v.plate === "T 202 XYZ");
  check("T 101 ABC km/L 3.8", v1.km_per_litre === 3.8, v1.km_per_litre);
  check("T 202 XYZ flagged as using much more fuel per km", (res.uses_much_more_fuel_per_km || []).some((x) => x.plate === "T 202 XYZ"));
  check("T 101 ABC not flagged", !(res.uses_much_more_fuel_per_km || []).some((x) => x.plate === "T 101 ABC"));
  check("only open alerts counted", res.open_fuel_alerts.count === 1 && res.open_fuel_alerts.high === 1);
  check("pending requests", res.pending_fuel_requests.count === 1 && res.pending_fuel_requests.amount_tzs === 250000);
  check("record gaps found", res.record_gaps.no_odometer === 1 && res.record_gaps.cost_not_litres_x_price === 1, JSON.stringify(res.record_gaps));
  const one = await runAiTool(ctx, "fuel_summary", { vehicle: "t202xyz" });
  const o = one.fleet ? one : one.result;
  check("plate filter ignores spaces/case", o.fleet.trucks === 1 && o.vehicles[0].plate === "T 202 XYZ" && o.pending_fuel_requests.count === 0);
  DATA.fuel_logs = [];
  const none = await runAiTool(ctx, "fuel_summary", {}); const n = none.fleet ? none : none.result;
  check("no logs -> explicit 'do not estimate' note", /No fuel logs/.test(n.note || ""), n.note);
  console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
  process.exitCode = fails ? 1 : 0;
})();
