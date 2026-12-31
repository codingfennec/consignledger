// Ledger engine tests: every lifecycle transition type, illegal-transition
// rejection (atomic no-op), audit rows for every mutation, append-only
// enforcement, and money validation. Pure node + better-sqlite3, no browser.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../server/db.js";
import { addConsignor, addIntakeItem } from "../server/intake.js";
import { LIFECYCLE, ALLOWED, canTransition, TERMINAL } from "../server/lifecycle.js";
import { transitionItem, LedgerError, IllegalTransitionError, recentAudit } from "../server/ledger.js";

const dir = mkdtempSync(join(tmpdir(), "ledger-engine-"));
const db = openDb(join(dir, "test.db")); // migrate + seed

let failed = false;
const check = (ok, msg) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${msg}`);
  if (!ok) failed = true;
};
const count = (t) => db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;
const throws = (fn) => { try { fn(); return null; } catch (e) { return e; } };

// --- 1. pure state machine: the full transition matrix ---
let matrixOk = true;
for (const from of LIFECYCLE) {
  for (const to of LIFECYCLE) {
    if (canTransition(from, to) !== ALLOWED[from].includes(to)) matrixOk = false;
  }
}
check(matrixOk, "canTransition matches the declared ALLOWED map for all pairs");
check(TERMINAL.join(",") === "returned", "returned is terminal");
check(canTransition("listed", "sold") && canTransition("listed", "returned") && canTransition("listed", "markdown"),
  "listed branches to sold | returned | markdown");
check(!canTransition("received", "sold") && !canTransition("sold", "graded") && !canTransition("returned", "listed"),
  "short-circuits and back-edges are illegal");

// --- 2. fixture: consignor + intaken item at 'received' ---
addConsignor(db, { name: "Swallow & Vane Books", basePct: 50 });
const item = addIntakeItem(db, {
  consignor: "Swallow & Vane Books", isbn: "9780441569571", title: "Neuromancer",
  category: "sci-fi", condition: "Very Good", askingCents: 1500, accession: "SV-0001",
});
const status = () => db.prepare("SELECT status, asking_cents, sold_cents FROM items WHERE id = ?").get(item.itemId);
const events = () => db.prepare("SELECT kind, amount_cents FROM ledger_events WHERE item_id = ? ORDER BY id").all(item.itemId);
const audits = () => count("audit_log");

// --- 3. happy path: received → graded → priced → listed → sold ---
const a0 = audits();
const r = (to, extra = {}) => transitionItem(db, { itemId: item.itemId, to, actor: "test", ...extra });
r("graded"); r("priced"); r("listed");
check(status().status === "listed", "chain received→graded→priced→listed advances status");
check(audits() === a0 + 3, "every non-money transition writes an audit row (3 rows)");
const sale = r("sold", { amountCents: 1350, note: "shelf sale, cash" });
check(status().status === "sold" && status().sold_cents === 1350, "sold sets status + integer sold_cents");
check(audits() === a0 + 4, "sold transition writes an audit row");
const lastEvent = events().at(-1);
check(lastEvent.kind === "sale" && lastEvent.amount_cents === 1350, "sale ledger event is +cents");
const lastAudit = recentAudit(db, 1)[0];
check(lastAudit.action === "transition.sold" && lastAudit.amount_cents === 1350 && lastAudit.entity_id === item.itemId,
  "audit row records action, amount, entity for the mutation");

// --- 4. sold → returned (mid-life return reverses the credit) ---
const ret = r("returned", { amountCents: 1350, note: "buyer returned, refund issued" });
check(status().status === "returned", "sold → returned is legal");
const retEvent = events().at(-1);
check(retEvent.kind === "return" && retEvent.amount_cents === -1350, "return ledger event is negative cents");
check(audits() === a0 + 5, "return transition writes an audit row");
check(throws(() => r("listed")) instanceof IllegalTransitionError, "returned is terminal: no further transitions");

// --- 5. markdown path: listed → markdown (price cut) → listed → sold ---
addIntakeItem(db, {
  consignor: "Swallow & Vane Books", isbn: "9780441478125", title: "The Left Hand of Darkness",
  category: "sci-fi", condition: "Fine", askingCents: 1000, accession: "SV-0002",
});
const item2 = db.prepare("SELECT id FROM items WHERE accession = 'SV-0002'").get().id;
const status2 = () => db.prepare("SELECT status, asking_cents FROM items WHERE id = ?").get(item2);
const r2 = (to, extra = {}) => transitionItem(db, { itemId: item2, to, actor: "test", ...extra });
for (const to of ["graded", "priced", "listed"]) r2(to);
r2("markdown", { askingCents: 750, note: "aging bucket 90d, 25% cut" });
check(status2().asking_cents === 750 && status2().status === "markdown", "markdown sets new asking price + status");
const mdEvent = db.prepare("SELECT kind, amount_cents FROM ledger_events WHERE item_id = ? ORDER BY id DESC LIMIT 1").get(item2);
check(mdEvent.kind === "markdown" && mdEvent.amount_cents === -250, "markdown ledger event is the negative price cut");
r2("listed");
r2("sold", { amountCents: 800 });
check(status2().status === "sold", "markdown can re-list and then sell");

// --- 6. illegal transitions: rejected, atomic no-op ---
addIntakeItem(db, {
  consignor: "Swallow & Vane Books", isbn: "9780553380958", title: "Snow Crash",
  category: "sci-fi", condition: "Good", askingCents: 900, accession: "SV-0003",
});
const item3 = db.prepare("SELECT id FROM items WHERE accession = 'SV-0003'").get().id;
for (const to of ["graded", "priced", "listed"]) transitionItem(db, { itemId: item3, to, actor: "test" });
const before = { audit: audits(), events: count("ledger_events"), status: db.prepare("SELECT status FROM items WHERE id = ?").get(item3).status };
const illegal = [
  ["listed → graded (back-edge)", { itemId: item3, to: "graded" }],
  ["listed → priced (back-edge)", { itemId: item3, to: "priced" }],
  ["unknown status", { itemId: item3, to: "mint" }],
  ["returned → sold (terminal)", { itemId: item.itemId, to: "sold", amountCents: 500 }],
];
for (const [label, args] of illegal) {
  const err = throws(() => transitionItem(db, args));
  check(err instanceof LedgerError, `illegal transition rejected: ${label} (${err?.name})`);
}
check(audits() === before.audit && count("ledger_events") === before.events
  && db.prepare("SELECT status FROM items WHERE id = ?").get(item3).status === before.status,
  "every rejected transition is an atomic no-op (no audit/event/status change)");
check(before.status === "listed", "fixture item is listed before illegal attempts");

// --- 7. money validation: floats, negatives, missing amounts ---
check(throws(() => transitionItem(db, { itemId: item3, to: "sold" })) instanceof LedgerError, "sold without amount rejected");
check(throws(() => transitionItem(db, { itemId: item3, to: "sold", amountCents: 10.5 })) instanceof LedgerError, "float cents rejected");
check(throws(() => transitionItem(db, { itemId: item3, to: "sold", amountCents: -100 })) instanceof LedgerError, "negative sold amount rejected");
check(throws(() => transitionItem(db, { itemId: item3, to: "markdown", askingCents: 1000 })) instanceof LedgerError, "markdown cannot raise the asking price");
check(db.prepare("SELECT status FROM items WHERE id = ?").get(item3).status === "listed", "validation failures leave status untouched");
transitionItem(db, { itemId: item3, to: "sold", amountCents: 900 });

// --- 8. audit_log is append-only: UPDATE and DELETE abort ---
const upd = throws(() => db.prepare("UPDATE audit_log SET note = 'tampered' WHERE id = ?").run(1));
check(upd && /append-only/.test(upd.message), "audit UPDATE is rejected by trigger");
const del = throws(() => db.prepare("DELETE FROM audit_log WHERE id = ?").run(1));
check(del && /append-only/.test(del.message), "audit DELETE is rejected by trigger");

db.close();
rmSync(dir, { recursive: true, force: true });
if (failed) { console.error("LEDGER TEST FAILED"); process.exit(1); }
console.log("LEDGER OK");