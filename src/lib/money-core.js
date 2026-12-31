// money-core.js — pure split math for ConsignmentLedger. Integer cents only;
// no float arithmetic anywhere in this module (all formulas are integer + /2
// style with exact-divisibility guarantees, see ROUNDING POLICY below).
//
// ROUNDING POLICY (explicit, per goal quality criteria)
// ------------------------------------------------------
// 1. Every stored/computed amount is an INTEGER cent (Number.isSafeInteger).
// 2. Percentage-of-base: round HALF UP.
//      share = floor((2 * base * pct + 100) / 200)
//    Equivalent to base*pct/100 rounded to nearest cent, ties away from zero.
//    The complementary house share is base - share, so a split always foots
//    exactly: consignorCents + houseCents === baseCents.
// 3. Deductions: percent deductions use the same half-up rule on the line's
//    consignor share; fixed-cent deductions are exact. Deductions are capped
//    at the share they apply to, and the resulting net is clamped to >= 0.
// 4. Statement totals are ALWAYS derived by summing already-rounded lines
//    (round-per-line, then sum). We never round the sum of unrounded values,
//    so sum(lines.netCents) === statement.payoutCents holds exactly.
// 5. Deterministic rule precedence (see resolveRule): category-specific
//    overrides beat base rules; higher priority wins; ties break by rule id
//    ascending. Given the same inputs, the same rule always wins.

/** Integer-cents guard: throws on non-safe-integer or negative amounts. */
export function assertCents(value, name = "cents") {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${name} must be a non-negative safe integer, got ${value}`);
  }
  return value;
}

/** Integer-cents guard for percentages (0..100). */
export function assertPct(value, name = "pct") {
  if (!Number.isSafeInteger(value) || value < 0 || value > 100) {
    throw new TypeError(`${name} must be an integer 0..100, got ${value}`);
  }
  return value;
}

/** Percentage of a base, rounded half up. Integer arithmetic only. */
export function pctOf(baseCents, pct) {
  assertCents(baseCents, "baseCents");
  assertPct(pct, "pct");
  return Math.floor((2 * baseCents * pct + 100) / 200);
}

/**
 * Split a base amount into consignor share and house share.
 * The two parts always sum back to the base exactly (policy #2).
 */
export function splitPayout(baseCents, pct) {
  const consignorCents = pctOf(baseCents, pct);
  return { consignorCents, houseCents: assertCents(baseCents) - consignorCents };
}

/**
 * Deduction spec: { kind, pct } (percent of the share) or { kind, cents }.
 * Returns the integer deduction amount, capped at `shareCents`.
 */
export function applyDeduction(shareCents, deduction) {
  assertCents(shareCents, "shareCents");
  if (!deduction) return 0;
  const { kind, pct, cents } = deduction;
  if (!DEDUCTION_KINDS.includes(kind)) {
    throw new TypeError(`unknown deduction kind: ${kind}`);
  }
  let amount;
  if (cents !== undefined && cents !== null) amount = assertCents(cents, "deduction cents");
  else if (pct !== undefined && pct !== null) amount = pctOf(shareCents, assertPct(pct, "deduction pct"));
  else return 0;
  return Math.min(amount, shareCents);
}

export const DEDUCTION_KINDS = ["damage", "handling", "returns"];

/**
 * Resolve the winning split rule for a line. Precedence (policy #5):
 *   category-specific > base (category === null) > priority desc > id asc.
 * Rules must carry: { id, category, base_pct, deduction_kind,
 * deduction_pct, deduction_cents, active }. Inactive rules are ignored.
 */
export function resolveRule(rules, category) {
  const applicable = rules.filter(
    (r) => r.active !== 0 && (r.category === null || r.category === category)
  );
  if (applicable.length === 0) return null;
  const specificity = (r) => (r.category === null ? 0 : 1);
  return [...applicable].sort(
    (a, b) =>
      specificity(b) - specificity(a) ||
      (b.priority ?? 0) - (a.priority ?? 0) ||
      a.id - b.id
  )[0];
}

/** Deduction spec carried by a resolved rule row (null if none). */
export function ruleDeduction(rule) {
  if (!rule) return null;
  // A typed deduction requires a kind; without one there is no deduction.
  if (!DEDUCTION_KINDS.includes(rule.deduction_kind)) return null;
  if (rule.deduction_cents !== null && rule.deduction_cents !== undefined) {
    return { kind: rule.deduction_kind, cents: rule.deduction_cents };
  }
  if (rule.deduction_pct !== null && rule.deduction_pct !== undefined) {
    return { kind: rule.deduction_kind, pct: rule.deduction_pct };
  }
  return null;
}

/**
 * Compute one statement line from a gross amount + consignor base pct + rules.
 * Returns { amountCents, consignorCents, deductionCents, netCents, houseCents }.
 * netCents = share - deduction (clamped >= 0); houseCents = amount - netCents,
 * so amountCents === netCents + houseCents always (policy #2/#3).
 */
export function computeLine(amountCents, basePct, rules, category) {
  assertCents(amountCents, "amountCents");
  assertPct(basePct, "basePct");
  const rule = resolveRule(rules, category);
  const pct = rule && rule.base_pct !== null && rule.base_pct !== undefined
    ? assertPct(rule.base_pct, "rule.base_pct")
    : basePct;
  const { consignorCents, houseCents } = splitPayout(amountCents, pct);
  const deductionCents = applyDeduction(consignorCents, ruleDeduction(rule));
  const netCents = Math.max(0, consignorCents - deductionCents);
  return {
    amountCents,
    consignorCents,
    deductionCents,
    netCents,
    houseCents: amountCents - netCents, // house absorbs any deduction clawback
  };
}

/** Sum already-rounded lines into statement totals (policy #4). */
export function sumLines(lines) {
  let grossCents = 0;
  let deductionCents = 0;
  let netCents = 0;
  for (const line of lines) {
    assertCents(line.amountCents, "line.amountCents");
    assertCents(line.deductionCents, "line.deductionCents");
    assertCents(line.netCents, "line.netCents");
    grossCents += line.amountCents;
    deductionCents += line.deductionCents;
    netCents += line.netCents;
  }
  return { grossCents, deductionCents, netCents, lineCount: lines.length };
}

/** Statement totals: gross, deductions, payout — payout === sum(line.netCents). */
export function computeStatement(lines) {
  const totals = sumLines(lines);
  return {
    grossCents: totals.grossCents,
    deductionsCents: totals.deductionCents,
    payoutCents: totals.netCents,
    lineCount: totals.lineCount,
  };
}