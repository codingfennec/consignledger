// Money-core tests: unit tests for split math / deductions / rule precedence,
// plus a property test asserting sum(lines) == total across randomized inputs.
// Pure node, no browser. Exits 0 on success, 1 on any failure.
import {
  assertCents, pctOf, splitPayout, applyDeduction, resolveRule, ruleDeduction,
  computeLine, sumLines, computeStatement, DEDUCTION_KINDS,
} from "../src/lib/money-core.js";

let failed = false;
const check = (ok, msg) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${msg}`);
  if (!ok) failed = true;
};
const eq = (actual, expected, msg) => check(actual === expected, `${msg} (got ${actual}, want ${expected})`);

// Deterministic PRNG so property failures are reproducible.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261231);
const randInt = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

// --- 1. pctOf: half-up rounding, integer-only ---
eq(pctOf(199, 50), 100, "pctOf rounds .5 up (199 * 50% -> 100)");
eq(pctOf(101, 50), 51, "pctOf rounds .5 up (101 * 50% -> 51)");
eq(pctOf(100, 50), 50, "pctOf exact half stays exact (100 * 50% -> 50)");
eq(pctOf(0, 100), 0, "pctOf zero base is zero");
eq(pctOf(12345, 100), 12345, "pctOf 100% returns base");
eq(pctOf(12345, 0), 0, "pctOf 0% returns zero");
eq(pctOf(333, 33), 110, "pctOf 333 * 33% -> 110 (109.89 rounds up)");
check(Number.isSafeInteger(pctOf(987654321, 37)), "pctOf result is a safe integer");

// --- 2. splitPayout always foots exactly ---
for (const [base, pct] of [[1000, 40], [999, 70], [1, 1], [0, 50], [1234567, 63]]) {
  const { consignorCents, houseCents } = splitPayout(base, pct);
  eq(consignorCents + houseCents, base, `split foots for base=${base} pct=${pct}`);
}

// --- 3. applyDeduction: typed, capped, exact ---
eq(applyDeduction(1000, { kind: "damage", pct: 10 }), 100, "percent deduction: 1000 * 10% -> 100");
eq(applyDeduction(199, { kind: "handling", pct: 50 }), 100, "percent deduction rounds half up (199 * 50% -> 100)");
eq(applyDeduction(1000, { kind: "returns", cents: 250 }), 250, "fixed deduction exact (250)");
eq(applyDeduction(100, { kind: "damage", cents: 500 }), 100, "deduction capped at share (500 -> 100)");
eq(applyDeduction(500, null), 0, "no deduction -> 0");
let threw = false;
try { applyDeduction(100, { kind: "mystery", pct: 10 }); } catch { threw = true; }
check(threw, "unknown deduction kind throws");
check(DEDUCTION_KINDS.join(",") === "damage,handling,returns", "deduction kinds are damage/handling/returns");

// --- 4. resolveRule: deterministic precedence ---
const rules = [
  { id: 1, category: null, base_pct: 50, deduction_kind: null, deduction_pct: null, deduction_cents: null, priority: 0, active: 1 },
  { id: 2, category: "Fiction", base_pct: 60, deduction_kind: "damage", deduction_pct: 5, deduction_cents: null, priority: 0, active: 1 },
  { id: 3, category: null, base_pct: 55, deduction_kind: null, deduction_pct: null, deduction_cents: null, priority: 9, active: 1 },
  { id: 4, category: "Fiction", base_pct: 40, deduction_kind: null, deduction_pct: null, deduction_cents: null, priority: 1, active: 0 }, // inactive
  { id: 5, category: "Poetry", base_pct: 65, deduction_kind: "returns", deduction_pct: null, deduction_cents: 300, priority: 0, active: 1 },
];
const fiction = resolveRule(rules, "Fiction");
eq(fiction.id, 2, "category override beats base rule");
eq(resolveRule(rules, "Nonfiction").id, 3, "higher priority base rule wins over priority 0");
eq(resolveRule(rules, "Poetry").id, 5, "fixed-cent typed deduction rule resolves");
eq(resolveRule(rules, "Fiction").base_pct, 60, "resolved rule carries its base_pct");
const eqDeep = (actual, expected, msg) =>
  check(JSON.stringify(actual) === JSON.stringify(expected), `${msg} (got ${JSON.stringify(actual)})`);
eqDeep(ruleDeduction(fiction), { kind: "damage", pct: 5 }, "ruleDeduction reads pct spec");
eqDeep(ruleDeduction(resolveRule(rules, "Poetry")), { kind: "returns", cents: 300 }, "ruleDeduction reads fixed spec");
eq(resolveRule([], "Fiction"), null, "no rules -> null");

// --- 5. computeLine foots per line ---
const line = computeLine(1000, 50, rules, "Fiction");
eq(line.amountCents, 1000, "line amount preserved");
eq(line.consignorCents, 600, "category override pct applied (60%)");
eq(line.deductionCents, 30, "damage deduction 5% of 600 -> 30");
eq(line.netCents, 570, "net = share - deduction");
eq(line.netCents + line.houseCents, 1000, "line foots: net + house === amount");

const clamped = computeLine(100, 50, [{ id: 9, category: null, base_pct: 100, deduction_kind: "damage", deduction_pct: 100, deduction_cents: null, priority: 0, active: 1 }], "Any");
eq(clamped.netCents, 0, "deduction equal to share clamps net to 0");
eq(clamped.houseCents, 100, "house keeps full amount when net clamps to 0");

// --- 6. sumLines / computeStatement ---
const stmt = computeStatement([line, computeLine(2500, 50, rules, "Nonfiction")]);
eq(stmt.grossCents, 3500, "statement gross sums");
eq(stmt.deductionsCents, 30, "statement deductions sum");
// line2: Nonfiction resolves base rule id 3 (55% -> 1375, no deduction) → net 1375.
eq(stmt.payoutCents, 570 + 1375, "statement payout === sum(line.netCents)");
eq(sumLines([]).netCents, 0, "empty statement foots to zero");

// --- 7. PROPERTY TEST: randomized inputs, sum(lines) == total ---
let propFailed = false;
const ITERATIONS = 2000;
for (let i = 0; i < ITERATIONS; i++) {
  const nLines = randInt(1, 12);
  const lines = [];
  for (let j = 0; j < nLines; j++) {
    const amount = randInt(0, 500000); // up to $5,000.00
    const basePct = randInt(0, 100);
    const category = rand() < 0.5 ? "Fiction" : "Nonfiction";
    const useRule = rand() < 0.6;
    const lineRules = useRule ? [{
      id: randInt(1, 99),
      category: rand() < 0.5 ? category : null,
      base_pct: randInt(0, 100),
      deduction_kind: DEDUCTION_KINDS[randInt(0, 2)],
      deduction_pct: rand() < 0.5 ? randInt(0, 30) : null,
      deduction_cents: rand() < 0.5 ? randInt(0, 2000) : null,
      priority: randInt(0, 5),
      active: 1,
    }] : [];
    const l = computeLine(amount, basePct, lineRules, category);
    // Invariants on every line.
    if (!Number.isSafeInteger(l.netCents) || !Number.isSafeInteger(l.deductionCents) ||
        !Number.isSafeInteger(l.houseCents) || l.netCents < 0 ||
        l.netCents + l.houseCents !== amount || l.deductionCents > l.consignorCents) {
      propFailed = true;
      console.error(`PROPERTY FAIL at iter ${i} line ${j}:`, JSON.stringify({ amount, basePct, l }));
      break;
    }
    lines.push(l);
  }
  if (propFailed) break;
  const totals = sumLines(lines);
  const statement = computeStatement(lines);
  if (statement.payoutCents !== totals.netCents ||
      statement.grossCents !== totals.grossCents ||
      statement.deductionsCents !== totals.deductionCents) {
    propFailed = true;
    console.error(`PROPERTY FAIL at iter ${i}: statement totals != sum(lines)`, JSON.stringify({ statement, totals }));
    break;
  }
  if (statement.lineCount !== nLines) { propFailed = true; break; }
}
check(!propFailed, `property test: sum(lines) === total over ${ITERATIONS} randomized statements`);

// --- 8. guards reject floats / negatives ---
let guardThrew = false;
try { assertCents(10.5); } catch { guardThrew = true; }
check(guardThrew, "assertCents rejects float cents");
guardThrew = false;
try { pctOf(100, 33.3); } catch { guardThrew = true; }
check(guardThrew, "pctOf rejects float pct");
guardThrew = false;
try { pctOf(-1, 50); } catch { guardThrew = true; }
check(guardThrew, "pctOf rejects negative base");

if (failed || propFailed) { console.error("MONEY TEST FAILED"); process.exit(1); }
console.log("MONEY OK");