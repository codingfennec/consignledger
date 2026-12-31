// Aging & markdown scheduler — pure logic, no DB. Items are bucketed by
// days-on-shelf, a decay curve sets the cut, and every proposal carries a
// reason code (aging_30d / aging_60d / aging_90d, slow_category,
// overpriced_vs_comps). Money stays INTEGER cents: the cut uses the
// half-up pctOf from money-core, so proposed = asking - cut is exact.
//
// Decay curve (piecewise, capped): 0% below 30 days (no proposal), then
// +10% per completed 30-day month, capped at 40%:
//   0–29 → 0%, 30–59 → 10%, 60–89 → 20%, 90–119 → 30%, 120+ → 40%.
// Buckets are half-open [min, max] so boundary days (30, 60, 90, 120) land
// in the older bucket. Buckets label the age (and feed reason codes); the
// decay curve sets the cut and keeps climbing past the 90d bucket to 40%.

import { pctOf } from "../src/lib/money-core.js";

export const BUCKETS = [
  { key: "fresh", minDays: 0, maxDays: 29 },
  { key: "aging_30d", minDays: 30, maxDays: 59 },
  { key: "aging_60d", minDays: 60, maxDays: 89 },
  { key: "aging_90d", minDays: 90, maxDays: Infinity },
];

export const REASON_CODES = ["aging_30d", "aging_60d", "aging_90d", "slow_category", "overpriced_vs_comps"];

// Category signals that feed reason codes (computed from the item pool).
// sellThrough = sold / count; slow = enough stock but weak movement.
export const SLOW_MIN_ITEMS = 3;
export const SLOW_SELL_THROUGH_PCT = 40; // below 40% sold → slow category

/** Whole days between a YYYY-MM-DD received date and `now` (UTC), >= 0. */
export function daysOnShelf(receivedAt, now = new Date()) {
  const start = new Date(`${String(receivedAt).slice(0, 10)}T00:00:00Z`).getTime();
  return Math.max(0, Math.floor((now.getTime() - start) / 86400000));
}

export function bucketFor(days) {
  const d = Math.max(0, Math.floor(days));
  return BUCKETS.find((b) => d >= b.minDays && d <= b.maxDays) ?? BUCKETS.at(-1);
}

/** Decay-curve cut percentage for `days`: 0 below 30, +10 per month, cap 40. */
export function decayPct(days) {
  const d = Math.max(0, Math.floor(days));
  if (d < 30) return 0;
  return Math.min(40, Math.floor(d / 30) * 10);
}

/** Integer-cents cut for an asking price at a given age (half-up). */
export function cutCents(askingCents, days) {
  return pctOf(askingCents, decayPct(days));
}

/**
 * All reason codes that apply to an item. `categoryStats` is
 * { count, sold, medianAskingCents } for the item's category. Precedence
 * for the PRIMARY code: overpriced_vs_comps > bucket aging code >
 * slow_category (all matched codes travel in `reasons`).
 */
export function collectReasons({ bucket, askingCents, categoryStats }) {
  const reasons = [];
  const { count, sold, medianAskingCents } = categoryStats ?? {};
  if (Number.isSafeInteger(medianAskingCents) && medianAskingCents > 0 && 2 * askingCents >= 3 * medianAskingCents) {
    reasons.push("overpriced_vs_comps");
  }
  if (bucket.key.startsWith("aging_")) reasons.push(bucket.key);
  if ((count ?? 0) >= SLOW_MIN_ITEMS && sold * 100 < SLOW_SELL_THROUGH_PCT * count) {
    reasons.push("slow_category");
  }
  const primary =
    reasons.includes("overpriced_vs_comps") ? "overpriced_vs_comps"
    : reasons.find((r) => r.startsWith("aging_")) ?? reasons[0] ?? null;
  return { reasons, primary };
}

/**
 * Build one markdown proposal for a listed item, or null when no cut is
 * warranted (fresh stock, or the cut would be zero cents).
 * Input item: { id, consignorId, askingCents, category, receivedAt, days }.
 * Returns { itemId, consignorId, reasonCode, reasons, bucket, daysOnShelf,
 *           askingCents, proposedCents, cutPct }.
 */
export function buildProposal(item, categoryStats, now = new Date()) {
  const days = item.days ?? daysOnShelf(item.receivedAt, now);
  const bucket = bucketFor(days);
  const cut = cutCents(item.askingCents, days);
  if (cut <= 0 || cut >= item.askingCents) return null;
  const { reasons, primary } = collectReasons({ bucket, askingCents: item.askingCents, categoryStats });
  return {
    itemId: item.id,
    consignorId: item.consignorId,
    reasonCode: primary,
    reasons,
    bucket: bucket.key,
    daysOnShelf: days,
    askingCents: item.askingCents,
    proposedCents: item.askingCents - cut,
    cutPct: decayPct(days),
  };
}

/**
 * Per-category stats from an item pool. `item` rows need { category, status }
 * and, for comps, asking_cents. Sold counts only sold+returned (returned
 * items left the shelf without a sale, but they did transact once).
 */
export function categoryStatsFor(items) {
  const byCategory = new Map();
  for (const it of items) {
    if (!byCategory.has(it.category)) byCategory.set(it.category, []);
    byCategory.get(it.category).push(it);
  }
  const stats = {};
  for (const [category, rows] of byCategory) {
    const sold = rows.filter((r) => r.status === "sold" || r.status === "returned").length;
    const askings = rows.map((r) => r.asking_cents).sort((a, b) => a - b);
    const mid = Math.floor(askings.length / 2);
    const medianAskingCents = askings.length
      ? (askings.length % 2 ? askings[mid] : Math.floor((askings[mid - 1] + askings[mid]) / 2))
      : null;
    stats[category] = { count: rows.length, sold, medianAskingCents };
  }
  return stats;
}