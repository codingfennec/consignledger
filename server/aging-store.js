// Aging scheduler persistence: scan listed stock into reason-coded
// markdown proposals, then accept/decline them. Accepting drives the
// lifecycle markdown transition (ledger event + audit row, atomic), so the
// proposal table only records the decision. All amounts INTEGER cents.
//
// Idempotency: a partial unique index allows at most one OPEN ('proposed')
// row per item, so re-scanning never duplicates an open proposal. Open
// proposals whose item left the 'listed' status go stale on the next scan.

import { transitionItem, LedgerError } from "./ledger.js";
import { buildProposal, categoryStatsFor } from "./aging.js";

export class ProposalError extends Error {
  constructor(message, { notFound = false } = {}) {
    super(message);
    this.name = "ProposalError";
    this.notFound = notFound;
  }
}

export function scanForProposals(db, { actor = "cli", at = new Date().toISOString() } = {}) {
  const items = db
    .prepare(
      `SELECT i.id, i.consignor_id, i.category, i.status, i.asking_cents, i.received_at,
              i.title, c.name AS consignor
         FROM items i JOIN consignors c ON c.id = i.consignor_id
        ORDER BY i.id`
    )
    .all();

  // Stale sweep: open proposals for items that are no longer listed.
  const stale = db
    .prepare(
      `UPDATE markdown_proposals SET status = 'stale', decided_at = ?, decided_by = ?
        WHERE status = 'proposed'
          AND item_id IN (SELECT id FROM items WHERE status != 'listed')`
    )
    .run(at, actor).changes;

  const stats = categoryStatsFor(items);
  const openItemIds = new Set(
    db.prepare("SELECT item_id FROM markdown_proposals WHERE status = 'proposed'").all()
      .map((r) => r.item_id)
  );

  const ins = db.prepare(
    `INSERT INTO markdown_proposals
       (item_id, consignor_id, reason_code, reasons, bucket, days_on_shelf,
        asking_cents, proposed_cents, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?)`
  );

  let created = 0;
  db.transaction(() => {
    for (const it of items) {
      if (it.status !== "listed" || openItemIds.has(it.id)) continue;
      const proposal = buildProposal({
        id: it.id,
        consignorId: it.consignor_id,
        askingCents: it.asking_cents,
        category: it.category,
        receivedAt: it.received_at,
      });
      if (!proposal) continue;
      ins.run(
        proposal.itemId, proposal.consignorId, proposal.reasonCode,
        JSON.stringify(proposal.reasons), proposal.bucket, proposal.daysOnShelf,
        proposal.askingCents, proposal.proposedCents, at
      );
      created += 1;
    }
  })();

  return { created, stale, scanned: items.length };
}

export function listProposals(db, { status = null, limit = 100 } = {}) {
  const rows = db
    .prepare(
      `SELECT p.id, p.item_id, p.reason_code, p.reasons, p.bucket, p.days_on_shelf,
              p.asking_cents, p.proposed_cents, p.status, p.created_at, p.decided_at, p.decided_by,
              i.title, i.isbn, i.category, i.status AS item_status, c.name AS consignor
         FROM markdown_proposals p
         JOIN items i ON i.id = p.item_id
         JOIN consignors c ON c.id = p.consignor_id
        ${status ? "WHERE p.status = ?" : ""}
        ORDER BY p.days_on_shelf DESC, p.id ASC
        LIMIT ?`
    )
    .all(...(status ? [status, limit] : [limit]));
  return rows.map((r) => ({
    id: r.id,
    itemId: r.item_id,
    reasonCode: r.reason_code,
    reasons: JSON.parse(r.reasons),
    bucket: r.bucket,
    daysOnShelf: r.days_on_shelf,
    askingCents: r.asking_cents,
    proposedCents: r.proposed_cents,
    status: r.status,
    createdAt: r.created_at,
    decidedAt: r.decided_at,
    decidedBy: r.decided_by,
    item: { id: r.item_id, title: r.title, isbn: r.isbn, category: r.category, status: r.item_status, consignor: r.consignor },
  }));
}

function openProposal(db, id) {
  const row = db.prepare("SELECT * FROM markdown_proposals WHERE id = ?").get(id);
  if (!row) throw new ProposalError(`no proposal with id ${id}`, { notFound: true });
  if (row.status !== "proposed") {
    throw new ProposalError(`proposal ${id} is already ${row.status} (only 'proposed' can be decided)`);
  }
  return row;
}

// Accept: drive the lifecycle markdown transition (validates listed → markdown,
// writes the ledger event + audit row atomically), then close the proposal.
export function acceptProposal(db, id, { actor = "cli", at = new Date().toISOString() } = {}) {
  const proposal = openProposal(db, id);
  const transition = transitionItem(db, {
    itemId: proposal.item_id,
    to: "markdown",
    askingCents: proposal.proposed_cents,
    note: `markdown proposal #${id}: ${proposal.reason_code} (${proposal.bucket}, ${proposal.days_on_shelf}d on shelf)`,
    actor,
    at,
  });
  db.prepare(
    "UPDATE markdown_proposals SET status = 'accepted', decided_at = ?, decided_by = ? WHERE id = ?"
  ).run(at, actor, id);
  db.prepare(
    `INSERT INTO audit_log (actor, action, entity, entity_id, amount_cents, at, note)
     VALUES (?, 'proposal.accepted', 'proposal', ?, ?, ?, ?)`
  ).run(actor, id, proposal.asking_cents - proposal.proposed_cents, at,
        `accepted proposal #${id} for item ${proposal.item_id} (${proposal.reason_code})`);
  return { ...transition, proposalId: id, itemId: proposal.item_id, reasonCode: proposal.reason_code };
}

// Decline: close the proposal without touching the item or the ledger.
export function declineProposal(db, id, { actor = "cli", at = new Date().toISOString() } = {}) {
  const proposal = openProposal(db, id);
  db.prepare(
    "UPDATE markdown_proposals SET status = 'declined', decided_at = ?, decided_by = ? WHERE id = ?"
  ).run(at, actor, id);
  db.prepare(
    `INSERT INTO audit_log (actor, action, entity, entity_id, amount_cents, at, note)
     VALUES (?, 'proposal.declined', 'proposal', ?, NULL, ?, ?)`
  ).run(actor, id, at, `declined proposal #${id} for item ${proposal.item_id}`);
  return { proposalId: id, itemId: proposal.item_id, status: "declined" };
}

export { LedgerError };