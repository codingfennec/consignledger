// Split-rules engine tests: override precedence, deductions applied by type,
// determinism, purity (no input mutation), and a DB-backed smoke of the
// resolution order against the seeded split_rules. Pure node, no browser.
import { effectiveSplit, rulesForConsignor, resolveConsignorSplit } from "../server/split-rules.js";
import { openDb, migrateUp } from "../server/db.js";
import { seed } from "../server/seed.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let failed = false;
const check = (ok, msg) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${msg}`);
  if (!ok) failed = true;
};
const eq = (actual, expected, msg) =>
  check(actual === expected, `${msg} (got ${actual}, want ${expected})`);

const rule = (over = {}) => ({
  id: 1, category: null, base_pct: null, deduction_kind: null,
  deduction_pct: null, deduction_cents: null, priority: 0, active: 1, ...over,
});

// --- 1. Override precedence: category > consignor-base rule > base pct ---
const rules = [
  rule({ id: 10, category: "Fiction", base_pct: 65, priority: 0 }),
  rule({ id: 11, category: null, base_pct: 55, priority: 0 }),
];
let r = effectiveSplit({ basePct: 50, category: "Fiction", amountCents: 10000, rules });
eq(r.effectivePct, 65, "category override beats consignor-base rule and base pct");
eq(r.ruleSource, "category", "ruleSource identifies the category override");
eq(r.ruleId, 10, "winning rule id is reported");

r = effectiveSplit({ basePct: 50, category: "Poetry", amountCents: 10000, rules });
eq(r.effectivePct, 55, "consignor-base rule beats bare base pct");
eq(r.ruleSource, "consignor", "ruleSource identifies the consignor-base rule");

r = effectiveSplit({ basePct: 50, category: "Poetry", amountCents: 10000, rules: [rule({ id: 99, active: 0, base_pct: 90 })] });
eq(r.effectivePct, 50, "inactive rules are ignored");
eq(r.ruleSource, "none", "no applicable rule -> ruleSource none");

// Higher priority wins among same-specificity rules; tie -> lower id.
const prio = [
  rule({ id: 1, category: "Fiction", base_pct: 60, priority: 5 }),
  rule({ id: 2, category: "Fiction", base_pct: 70, priority: 3 }),
  rule({ id: 3, category: "Fiction", base_pct: 70, priority: 3 }),
];
eq(effectiveSplit({ basePct: 50, category: "Fiction", amountCents: 100, rules: prio }).ruleId, 1, "higher priority wins");
eq(effectiveSplit({ basePct: 50, category: "Fiction", amountCents: 100, rules: [rule({ id: 7, base_pct: 70 }), rule({ id: 4, base_pct: 70 })] }).ruleId, 4, "priority tie breaks by id ascending");

// Rule without base_pct inherits the consignor base pct but still carries deductions.
r = effectiveSplit({
  basePct: 50, category: "Fiction", amountCents: 10000,
  rules: [rule({ id: 20, category: "Fiction", deduction_kind: "damage", deduction_pct: 10 })],
});
eq(r.effectivePct, 50, "rule without base_pct inherits consignor base pct");
eq(r.line.deductionCents, 500, "inheritance still applies the typed deduction (10% of 5000)");

// --- 2. Deductions applied by type (damage / handling / returns) ---
for (const kind of ["damage", "handling", "returns"]) {
  const res = effectiveSplit({
    basePct: 50, category: null, amountCents: 10000,
    rules: [rule({ id: 30, deduction_kind: kind, deduction_pct: 20 })],
  });
  eq(res.line.deductionCents, 1000, `${kind} pct deduction = 20% of share 5000`);
  eq(res.line.netCents, 4000, `${kind} deduction reduces net`);
  eq(res.line.netCents + res.line.houseCents, 10000, `${kind} deduction: line foots exactly`);
}
const fixed = effectiveSplit({
  basePct: 60, category: null, amountCents: 3000,
  rules: [rule({ id: 31, deduction_kind: "handling", deduction_cents: 400 })],
});
eq(fixed.line.deductionCents, 400, "fixed-cent deduction is exact");
const capped = effectiveSplit({
  basePct: 50, category: null, amountCents: 1000,
  rules: [rule({ id: 32, deduction_kind: "damage", deduction_cents: 9000 })],
});
eq(capped.line.deductionCents, 500, "deduction is capped at the share");
eq(capped.line.netCents, 0, "net clamps to zero, never negative");

// --- 3. Determinism + purity ---
const frozen = JSON.stringify(rules);
const before = JSON.stringify({ basePct: 50, category: "Fiction", amountCents: 10000 });
const a = effectiveSplit({ basePct: 50, category: "Fiction", amountCents: 10000, rules });
const b = effectiveSplit({ basePct: 50, category: "Fiction", amountCents: 10000, rules });
check(JSON.stringify(a) === JSON.stringify(b), "same inputs produce identical output (deterministic)");
eq(JSON.stringify(rules), frozen, "resolution never mutates the rule rows");
eq(JSON.stringify({ basePct: 50, category: "Fiction", amountCents: 10000 }), before, "input object untouched");

// --- 4. DB-backed resolution against seeded rules ---
const dir = mkdtempSync(join(tmpdir(), "split-rules-"));
const db = openDb(join(dir, "test.db"));
migrateUp(db);
seed(db);
const consignor = db.prepare("SELECT id, name, base_pct FROM consignors ORDER BY id LIMIT 1").get();
const anyRule = db.prepare(
  "SELECT category FROM split_rules WHERE consignor_id = ? AND active = 1 AND category IS NOT NULL LIMIT 1"
).get(consignor.id);
if (anyRule) {
  const res = resolveConsignorSplit(db, {
    consignorId: consignor.id, basePct: consignor.base_pct,
    category: anyRule.category, amountCents: 12500,
  });
  check(res.ruleSource === "category" || res.ruleSource === "consignor" || res.ruleSource === "base",
    `seeded rules resolve for ${anyRule.category} (source ${res.ruleSource})`);
  eq(res.line.netCents + res.line.houseCents, 12500, "seeded resolution foots exactly");
}
const rows = rulesForConsignor(db, consignor.id);
check(rows.length >= 1, "rulesForConsignor returns active rules only");
check(rows.every((row) => row.active === 1), "no inactive rows leak through");
db.close();
rmSync(dir, { recursive: true, force: true });

console.log(failed ? "split-rules tests FAILED" : "split-rules tests OK");
process.exit(failed ? 1 : 0);