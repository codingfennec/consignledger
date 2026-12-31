// split-rules.js — the split-rules engine: resolve the EFFECTIVE split for an
// item (consignor base %, category overrides, typed deductions).
//
// RESOLUTION ORDER (deterministic; same inputs always yield the same result):
//   1. Start from the consignor's base percentage (consignors.base_pct).
//   2. Category override: an ACTIVE split_rules row whose category matches the
//      item's category beats any consignor-base row and the base pct itself.
//      A consignor-base row (category IS NULL) beats the bare base pct.
//   3. Among equally specific rules: higher priority wins; ties break by
//      rule id ascending (stable, deterministic).
//   4. Effective pct = winning rule's base_pct, or the consignor base pct
//      when the rule carries none (base_pct IS NULL).
//   5. Typed deduction (damage | handling | returns) carried by the winning
//      rule is applied to the consignor's share: percent deductions round
//      half-up (money-core policy #2), fixed-cent deductions are exact, the
//      deduction is capped at the share, and the net is clamped to >= 0.
//   6. The house absorbs the deduction clawback, so every line foots exactly:
//      amountCents === netCents + houseCents (money-core policy #2/#3).
//
// All functions here are PURE over their inputs except rulesForConsignor,
// which is the only DB read; resolution itself never mutates the rule rows.
import { computeLine, ruleDeduction, resolveRule, assertCents, assertPct } from "../src/lib/money-core.js";

/**
 * Resolve the effective split for one amount.
 * @param {object} input
 * @param {number} input.basePct      consignor base percentage (0..100)
 * @param {string|null} input.category item category, or null for no category
 * @param {number} input.amountCents  integer cents (sale gross)
 * @param {Array<object>} input.rules active-or-not rule rows for THIS consignor
 *   (rows carry id, category, base_pct, deduction_kind, deduction_pct,
 *    deduction_cents, priority, active). Rows are never mutated.
 * @returns {{ basePct, effectivePct, ruleId, ruleSource, deduction, line }}
 *   ruleSource: "category" | "consignor" | "base" | "none" — where the
 *   effective pct came from, so callers can explain a payout.
 */
export function effectiveSplit({ basePct, category, amountCents, rules = [] }) {
  assertPct(basePct, "basePct");
  assertCents(amountCents, "amountCents");
  const rule = resolveRule(rules, category ?? null);
  const ruleHasPct = rule && rule.base_pct !== null && rule.base_pct !== undefined;
  const effectivePct = ruleHasPct ? assertPct(rule.base_pct, "rule.base_pct") : basePct;
  const ruleSource = rule
    ? rule.category !== null && rule.category === category
      ? "category"
      : ruleHasPct
        ? "consignor"
        : "base"
    : "none";
  const deduction = ruleDeduction(rule);
  const line = computeLine(amountCents, basePct, rules, category ?? null);
  return { basePct, effectivePct, ruleId: rule ? rule.id : null, ruleSource, deduction, line };
}

/** Load the active split_rules for a consignor, deterministic order (priority desc, id asc). */
export function rulesForConsignor(db, consignorId) {
  const id = assertCents(consignorId, "consignorId") | 0;
  return db
    .prepare(
      `SELECT id, category, base_pct, deduction_kind, deduction_pct, deduction_cents,
              priority, active
       FROM split_rules
       WHERE consignor_id = ? AND active = 1
       ORDER BY priority DESC, id ASC`
    )
    .all(id);
}

/** Resolve a consignor + item category against the DB rules for that consignor. */
export function resolveConsignorSplit(db, { consignorId, basePct, category, amountCents }) {
  return effectiveSplit({ basePct, category, amountCents, rules: rulesForConsignor(db, consignorId) });
}