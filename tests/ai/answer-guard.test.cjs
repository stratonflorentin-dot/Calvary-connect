// Offline check of src/lib/ai-answer-guard.ts. Run: node tests/ai/answer-guard.test.cjs
const fs = require("fs"), os = require("os"), path = require("path");
const root = path.resolve(__dirname, "../..");
const ts = require(path.join(root, "node_modules/typescript"));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "guard-test-"));
fs.writeFileSync(path.join(tmp, "g.js"), ts.transpileModule(fs.readFileSync(path.join(root, "src/lib/ai-answer-guard.ts"), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText);
const { guardAnswer } = require(path.join(tmp, "g.js"));
let fails = 0; const check = (l, ok, x = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${l}${x ? ` (${x})` : ""}`); };
(async () => {
  const run = async (text, allow = true) => {
    const actions = [];
    const out = await guardAnswer(text, async (a) => { if (allow) actions.push(a); }, () => actions.length);
    return { out, actions };
  };
  let r = await run('Approve FR-0012.\n\n> I\'ve added a button below to approve the fuel request.\n\n```json\n{\n  "type": "workflow",\n  "kind": "fuel_request",\n  "id": "r1",\n  "label": "Approve fuel request FR-0012",\n  "to_state": "approved"\n}\n```');
  check("JSON written as text becomes a real button", r.actions.length === 1 && r.actions[0].id === "r1");
  check("...the JSON is removed from the answer", !/to_state|```/.test(r.out), r.out);
  check("...and the true button sentence stays", /added a button below/.test(r.out));
  r = await run('Here is the summary.\nI\'ve added a button below to approve FR-0012.\nThanks.');
  check("claim with no button is removed", !/button/i.test(r.out) && /summary/.test(r.out) && /Thanks/.test(r.out), r.out);
  r = await run('Done. {"type":"workflow","kind":"fuel_request","id":"r1","to_state":"approved","label":"x"} A button is available below.', false);
  check("refused proposal: JSON and claim both removed", !/to_state|button/i.test(r.out), r.out);
  r = await run('Fleet used 450 L at 3.0 km/L. Cost TZS 2,059,999.');
  check("normal answer untouched", r.out === 'Fleet used 450 L at 3.0 km/L. Cost TZS 2,059,999.');
  r = await run('```json\n{"plate":"T 101 ABC","litres":200}\n```');
  check("ordinary JSON data is left alone", /T 101 ABC/.test(r.out) && r.actions.length === 0);
  console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED"); process.exitCode = fails ? 1 : 0;
})();
