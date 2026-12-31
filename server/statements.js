// statements.js — period statement generator: reconcile ledger events plus
// the split-rule set into a footed payout statement per consignor.
//
// SEMANTICS (golden files in test/golden lock this exact shape):
//   Window: ledger_events whose occurred_at date falls in [periodStart,
//   periodEnd] inclusive, for the consignor, ordered by event id.
//   - sale       → line: amount +A, share = pctOf(A, effectivePct), typed
//                  deduction D applied to the share, net = share − D (clamped).
//   - return     → line: full reversal — amount −A, share −S, deduction −D,
//                  net = −(S − D). Recomputed identically from the same rules,
//                  so a returned sale nets to exactly zero.
//   - adjustment → line: disputed deduction — amount −X, share 0, deduction
//                  +X, net = −X. A statement carrying adjustments is marked
//                  "disputed" (pending review).
//   - markdown   → excluded: a price cut is not a money movement.
//   - intake     → excluded: zero-cent intake events carry no payout.
//
// FOOTING (exact, integer cents; no floats anywhere):
//   per line: netCents === shareCents − deductionCents
//   totals:   payoutCents === Σ netCents === shareCents − deductionsCents
//   assertFooted throws if any identity breaks, so an unfooted statement can
//   never be emitted, persisted, or exported.
//
// Reproducibility: the statement is a pure function of (ledger events in the
// window, the consignor's rule set, base pct). No timestamps, no RNG — the
// same ledger + rules always regenerate the identical statement.

import { rulesForConsignor, resolveConsignorSplit } from "./split-rules.js";
import { assertCents } from "../src/lib/money-core.js";

export class StatementError extends Error {}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function checkPeriod(periodStart, periodEnd) {
  if (!DATE_RE.test(periodStart) || !DATE_RE.test(periodEnd)) {
    throw new StatementError("period dates must be YYYY-MM-DD");
  }
  if (periodStart > periodEnd) {
    throw new StatementError(`period start ${periodStart} must not be after end ${periodEnd}`);
  }
}

/**
 * Build the statement for one consignor over a period. Pure over its inputs:
 * reads events + rules, never mutates. Returns the statement object (no id,
 * no generatedAt — those belong to persistence/transport, not the math).
 */
export function buildStatement(db, { consignorId, periodStart, periodEnd }) {
  checkPeriod(periodStart, periodEnd);
  const consignor = db
    .prepare("SELECT id, name, base_pct FROM consignors WHERE id = ?")
    .get(assertCents(consignorId, "consignorId"));
  if (!consignor) throw new StatementError(`no consignor with id ${consignorId}`);

  const rules = rulesForConsignor(db, consignor.id);
  const events = db
    .prepare(
      `SELECT e.id, e.item_id, e.kind, e.amount_cents, e.occurred_at,
              i.title, i.isbn, i.category
         FROM ledger_events e
         JOIN items i ON i.id = e.item_id
        WHERE e.consignor_id = ?
          AND substr(e.occurred_at, 1, 10) BETWEEN ? AND ?
        ORDER BY e.id ASC`
    )
    .all(consignor.id, periodStart, periodEnd);

  const lines = [];
  let disputed = false;
  for (const ev of events) {
    if (ev.kind === "intake" || ev.kind === "markdown") continue; // no payout effect
    const label = `${ev.title} (${ev.isbn})`;
    if (ev.kind === "sale") {
      const { line } = resolveConsignorSplit(db, {
        consignorId: consignor.id,
        basePct: consignor.base_pct,
        category: ev.category,
        amountCents: ev.amount_cents,
      });
      lines.push({
        kind: "sale", eventId: ev.id, itemId: ev.item_id, label,
        amountCents: line.amountCents,
        shareCents: line.consignorCents,
        deductionCents: line.deductionCents,
        netCents: line.netCents,
      });
    } else if (ev.kind === "return") {
      const gross = Math.abs(ev.amount_cents); // returns are stored negative
      const { line } = resolveConsignorSplit(db, {
        consignorId: consignor.id,
        basePct: consignor.base_pct,
        category: ev.category,
        amountCents: gross,
      });
      lines.push({
        kind: "return", eventId: ev.id, itemId: ev.item_id, label,
        amountCents: -gross,
        shareCents: -line.consignorCents,
        deductionCents: -line.deductionCents,
        netCents: -line.netCents, // exact reversal of the original sale line
      });
    } else if (ev.kind === "adjustment") {
      const x = Math.abs(ev.amount_cents);
      disputed = true;
      lines.push({
        kind: "adjustment", eventId: ev.id, itemId: ev.item_id, label,
        amountCents: -x, shareCents: 0, deductionCents: x, netCents: -x,
      });
    } else {
      throw new StatementError(`unknown ledger event kind "${ev.kind}"`);
    }
  }

  let grossCents = 0;
  let returnsCents = 0;
  let shareCents = 0;
  let deductionsCents = 0;
  let payoutCents = 0;
  for (const l of lines) {
    if (l.kind === "sale") grossCents += l.amountCents;
    if (l.kind === "return") returnsCents += -l.amountCents;
    shareCents += l.shareCents;
    deductionsCents += l.deductionCents;
    payoutCents += l.netCents;
  }

  return {
    consignor: { id: consignor.id, name: consignor.name, basePct: consignor.base_pct },
    period: { start: periodStart, end: periodEnd },
    status: disputed ? "disputed" : "draft",
    lines,
    totals: { grossCents, returnsCents, shareCents, deductionsCents, payoutCents, lineCount: lines.length },
  };
}

/** Footing identities — throws if the statement does not foot exactly. */
export function assertFooted(statement) {
  const { lines, totals } = statement;
  let net = 0;
  let share = 0;
  let deductions = 0;
  for (const l of lines) {
    for (const k of ["amountCents", "shareCents", "deductionCents", "netCents"]) {
      if (!Number.isSafeInteger(l[k])) {
        throw new StatementError(`line ${l.eventId}.${k} is not an integer cent: ${l[k]}`);
      }
    }
    if (l.netCents !== l.shareCents - l.deductionCents) {
      throw new StatementError(`line ${l.eventId} does not foot: net ${l.netCents} ≠ share ${l.shareCents} − deduction ${l.deductionCents}`);
    }
    net += l.netCents;
    share += l.shareCents;
    deductions += l.deductionCents;
  }
  if (totals.payoutCents !== net) {
    throw new StatementError(`payout ${totals.payoutCents} ≠ Σ lines.netCents ${net}`);
  }
  if (totals.payoutCents !== share - deductions) {
    throw new StatementError(`payout ${totals.payoutCents} ≠ share ${share} − deductions ${deductions}`);
  }
  return statement;
}

/** Canonical JSON transport form (stable key order, 2-space indent). */
export function statementToJSON(statement) {
  return JSON.stringify(statement, null, 2);
}

function csvCell(value) {
  const s = String(value);
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** CSV transport form: metadata rows, one row per line, a footed TOTAL row. */
export function statementToCSV(statement) {
  const { consignor, period, status, lines, totals } = statement;
  const rows = [
    ["consignor", consignor.name],
    ["base_pct", consignor.basePct],
    ["period_start", period.start],
    ["period_end", period.end],
    ["status", status],
    ["kind", "event_id", "item_id", "label", "amount_cents", "share_cents", "deduction_cents", "net_cents"],
    ...lines.map((l) => [l.kind, l.eventId, l.itemId, l.label, l.amountCents, l.shareCents, l.deductionCents, l.netCents]),
    // TOTAL row carries the signed column sums, so every column foots by
    // plain summation: amount Σ = gross − returns − adjustments, and the
    // net column is payoutCents (=== shareCents − deductionsCents).
    ["TOTAL", "", "", `${totals.lineCount} lines`,
      lines.reduce((s, l) => s + l.amountCents, 0),
      totals.shareCents, totals.deductionsCents, totals.payoutCents],
  ];
  return rows.map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
}

/**
 * Persist (idempotently) into statements + statement_lines for the period.
 * Re-generating the same period replaces the previous statement — the ledger
 * is the source of truth, the statement is a derived, footed snapshot.
 * Returns the statement id.
 */
export function persistStatement(db, statement) {
  assertFooted(statement);
  const now = new Date().toISOString();
  return db.transaction(() => {
    const existing = db
      .prepare("SELECT id FROM statements WHERE consignor_id = ? AND period_start = ? AND period_end = ?")
      .get(statement.consignor.id, statement.period.start, statement.period.end);
    if (existing) {
      db.prepare("DELETE FROM statement_lines WHERE statement_id = ?").run(existing.id);
      db.prepare("DELETE FROM statements WHERE id = ?").run(existing.id);
    }
    const t = statement.totals;
    const id = db
      .prepare(
        `INSERT INTO statements (consignor_id, period_start, period_end, status,
                                 gross_cents, deductions_cents, payout_cents, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(statement.consignor.id, statement.period.start, statement.period.end,
            statement.status, t.grossCents, t.deductionsCents, t.payoutCents, now).lastInsertRowid;
    const insLine = db.prepare(
      `INSERT INTO statement_lines (statement_id, item_id, event_id, kind,
                                    amount_cents, deduction_cents, net_cents)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const l of statement.lines) {
      insLine.run(id, l.itemId, l.eventId, l.kind, l.amountCents, l.deductionCents, l.netCents);
    }
    return id;
  })();
}