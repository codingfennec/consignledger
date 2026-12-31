// Intake core: consignor + item intake with idempotency keys.
// Idempotency key = consignor + ISBN + condition + accession (unique indexes
// enforce it at the DB level); re-submitting the same key is rejected with a
// clear error and never double-credits. Money is INTEGER cents only.

export class IntakeError extends Error {}
export class DuplicateIntakeError extends IntakeError {
  constructor(message) {
    super(message);
    this.name = "DuplicateIntakeError";
  }
}

// Mirrors the items.condition CHECK constraint in migration v1.
export const CONDITIONS = ["Fine", "Very Good", "Good", "Fair"];

const normIsbn = (raw) => String(raw ?? "").replace(/[-\s]/g, "");

export function addConsignor(db, { name, contact = null, basePct, actor = "cli" }) {
  const clean = String(name ?? "").trim();
  if (!clean) throw new IntakeError("consignor name is required");
  if (!Number.isInteger(basePct) || basePct < 0 || basePct > 100) {
    throw new IntakeError(`base-pct must be an integer 0..100 (got ${basePct})`);
  }
  const dup = db
    .prepare("SELECT id FROM consignors WHERE name = ? COLLATE NOCASE")
    .get(clean);
  if (dup) {
    throw new DuplicateIntakeError(
      `consignor "${clean}" already exists (id ${dup.id}) — intake is a no-op, nothing was credited`
    );
  }
  const now = new Date().toISOString();
  return db.transaction(() => {
    const info = db
      .prepare("INSERT INTO consignors (name, contact, base_pct, created_at) VALUES (?, ?, ?, ?)")
      .run(clean, contact, basePct, now);
    const id = info.lastInsertRowid;
    db.prepare(
      "INSERT INTO audit_log (actor, action, entity, entity_id, at, note) VALUES (?, 'intake.consignor', 'consignor', ?, ?, ?)"
    ).run(actor, id, now, `base_pct=${basePct}`);
    return { created: true, consignorId: id, name: clean, basePct };
  })();
}

// Intake one physical copy. Key: (consignor, isbn, condition, accession).
// Writes an item at lifecycle status 'received' + a zero-cent 'intake'
// ledger event + audit row. Lifecycle transitions advance it from there.
export function addIntakeItem(db, { consignor, isbn, title, category, condition, askingCents, accession = "", actor = "cli" }) {
  const who = String(consignor ?? "").trim();
  if (!who) throw new IntakeError("consignor is required (name of an existing consignor)");
  const cid = db.prepare("SELECT id FROM consignors WHERE name = ? COLLATE NOCASE").get(who);
  if (!cid) throw new IntakeError(`unknown consignor "${who}" — add the consignor first`);

  const isbn13 = normIsbn(isbn);
  if (!/^\d{13}$/.test(isbn13)) throw new IntakeError(`isbn must be 13 digits (got "${isbn}")`);
  if (!CONDITIONS.includes(condition)) {
    throw new IntakeError(`condition must be one of ${CONDITIONS.join("/")} (got "${condition}")`);
  }
  const cleanTitle = String(title ?? "").trim();
  if (!cleanTitle) throw new IntakeError("title is required");
  const cleanCategory = String(category ?? "").trim().toLowerCase();
  if (!cleanCategory) throw new IntakeError("category is required");
  if (!Number.isInteger(askingCents) || askingCents < 0) {
    throw new IntakeError(`asking price must be non-negative integer cents (got ${askingCents})`);
  }
  const acc = String(accession ?? "").trim();

  const dup = db
    .prepare("SELECT id FROM items WHERE consignor_id = ? AND isbn = ? AND condition = ? AND accession = ?")
    .get(cid.id, isbn13, condition, acc);
  if (dup) {
    throw new DuplicateIntakeError(
      `item already intaken (key: ${who} / ${isbn13} / ${condition} / accession "${acc || "—"}", item id ${dup.id}) — intake is a no-op, nothing was credited`
    );
  }

  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  return db.transaction(() => {
    const itemId = db
      .prepare(
        `INSERT INTO items (consignor_id, isbn, title, category, condition, status,
                            asking_cents, sold_cents, accession, received_at, sold_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'received', ?, NULL, ?, ?, NULL, ?)`
      )
      .run(cid.id, isbn13, cleanTitle, cleanCategory, condition, askingCents, acc, today, now).lastInsertRowid;
    // Intake moves no money: amount 0 keeps the ledger honest (no double-credit).
    db.prepare(
      `INSERT INTO ledger_events (item_id, consignor_id, kind, amount_cents, occurred_at, note)
       VALUES (?, ?, 'intake', 0, ?, ?)`
    ).run(itemId, cid.id, now, acc ? `intake accession ${acc}` : "intake");
    db.prepare(
      "INSERT INTO audit_log (actor, action, entity, entity_id, amount_cents, at, note) VALUES (?, 'intake.item', 'item', ?, 0, ?, ?)"
    ).run(actor, itemId, now, `${isbn13} ${condition} asking=${askingCents}c accession=${acc || "—"}`);
    return { created: true, itemId, consignorId: cid.id, isbn: isbn13, condition, accession: acc, askingCents };
  })();
}