// Ledger event engine: lifecycle transitions with validation, append-only
// audit rows, and ledger events for every money movement.
//
// Rules:
//   - A transition is legal only if lifecycle.js allows it (received → graded
//     → priced → listed → sold | returned | markdown; markdown re-lists;
//     sold → returned; returned is terminal). Anything else throws
//     IllegalTransitionError and writes nothing.
//   - Every mutation writes exactly one audit_log row (append-only: the DB
//     triggers from migration v5 abort UPDATE/DELETE on audit_log).
//   - Money movements also write a ledger_events row: sale (+cents),
//     return (-cents), markdown (price cut, ≤ 0). Non-money transitions
//     (graded/priced/listed) touch status only — no ledger event, no money.
//   - Money is INTEGER cents everywhere; floats are rejected.

import { LIFECYCLE, canTransition, allowedFrom } from "./lifecycle.js";

export class LedgerError extends Error {}
export class IllegalTransitionError extends LedgerError {
  constructor(message) {
    super(message);
    this.name = "IllegalTransitionError";
  }
}

const cents = (v, name) => {
  if (!Number.isInteger(v)) throw new LedgerError(`${name} must be an integer cents value (got ${v})`);
  return v;
};

// Move one item to a new lifecycle status. Atomic: status update + ledger
// event + audit row all commit or none do. Returns { from, to, eventId, auditId }.
export function transitionItem(db, { itemId, to, actor = "cli", amountCents = null, askingCents = null, note = null, at = new Date().toISOString() }) {
  if (!LIFECYCLE.includes(to)) {
    throw new LedgerError(`unknown target status "${to}" (lifecycle: ${LIFECYCLE.join(", ")})`);
  }
  const item = db.prepare("SELECT id, consignor_id, status, asking_cents FROM items WHERE id = ?").get(itemId);
  if (!item) throw new LedgerError(`item ${itemId} not found`);
  const from = item.status;
  if (!canTransition(from, to)) {
    const allowed = allowedFrom(from);
    throw new IllegalTransitionError(
      `illegal transition ${from} → ${to}${allowed.length ? ` (allowed from ${from}: ${allowed.join(", ")})` : ` (${from} is terminal)`}`
    );
  }

  // Per-target validation and the ledger event this transition emits.
  let event = null;
  let itemPatch = null;
  if (to === "sold") {
    const amt = cents(amountCents, "sold amount");
    if (amt < 0) throw new LedgerError("sold amount must be non-negative cents");
    event = { kind: "sale", amountCents: amt };
    itemPatch = "sold_cents, sold_at";
  } else if (to === "returned") {
    const amt = cents(amountCents, "returned amount");
    if (amt < 0) throw new LedgerError("returned amount must be non-negative cents");
    event = { kind: "return", amountCents: -amt }; // reverses the sale credit
  } else if (to === "markdown") {
    const next = cents(askingCents, "markdown asking price");
    if (next < 0 || next > item.asking_cents) {
      throw new LedgerError(`markdown asking must be 0..${item.asking_cents} cents (got ${next})`);
    }
    event = { kind: "markdown", amountCents: next - item.asking_cents }; // ≤ 0 price cut
    itemPatch = "asking_cents";
  }

  return db.transaction(() => {
    if (to === "sold") {
      db.prepare("UPDATE items SET status = ?, sold_cents = ?, sold_at = ?, updated_at = ? WHERE id = ?")
        .run(to, event.amountCents, at, at, itemId);
    } else if (to === "markdown") {
      db.prepare("UPDATE items SET status = ?, asking_cents = ?, updated_at = ? WHERE id = ?")
        .run(to, askingCents, at, itemId);
    } else {
      db.prepare("UPDATE items SET status = ?, updated_at = ? WHERE id = ?").run(to, at, itemId);
    }

    let eventId = null;
    if (event) {
      eventId = db
        .prepare(
          `INSERT INTO ledger_events (item_id, consignor_id, kind, amount_cents, occurred_at, note)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(itemId, item.consignor_id, event.kind, event.amountCents, at, note).lastInsertRowid;
    }
    const auditId = db
      .prepare(
        `INSERT INTO audit_log (actor, action, entity, entity_id, amount_cents, at, note)
         VALUES (?, ?, 'item', ?, ?, ?, ?)`
      )
      .run(actor, `transition.${to}`, itemId, event ? event.amountCents : null, at,
            note ?? `${from} → ${to}`).lastInsertRowid;
    return { from, to, eventId, auditId };
  })();
}

// Read-only helpers.
export function recentAudit(db, limit = 20) {
  return db
    .prepare("SELECT id, actor, action, entity, entity_id, amount_cents, at, note FROM audit_log ORDER BY id DESC LIMIT ?")
    .all(limit);
}