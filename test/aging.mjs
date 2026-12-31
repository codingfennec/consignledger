// Aging & markdown scheduler tests: bucket boundaries, decay curve, reason
// codes (aging_30d/60d/90d, slow_category, overpriced_vs_comps), scan
// idempotency, stale sweep, and accepting a proposal writing a markdown
// ledger event. Pure node + better-sqlite3, no browser.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../server/db.js";
import { addConsignor, addIntakeItem } from "../server/intake.js";
import { transitionItem } from "../server/ledger.js";
import { BUCKETS, bucketFor, decayPct, cutCents, buildProposal, categoryStatsFor, collectReasons, daysOnShelf } from "../server/aging.js";
import { scanForProposals, listProposals, acceptProposal, declineProposal, ProposalError } from "../server/aging-store.js";

const dir = mkdtempSync(join(tmpdir(), "aging-sched-"));
const db = openDb(join(dir, "test.db")); // migrate + seed

let failed = false;
const check = (ok, msg) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${msg}`);
  if (!ok) failed = true;
};
const throws = (fn) => { try { fn(); return null; } catch (e) { return e; } };
const DAY = 86400000;
const daysAgo = (n) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10);

// --- 1. bucket boundaries (half-open buckets: 30/60/90 land in the older bucket) ---
check(bucketFor(0).key === "fresh" && bucketFor(29).key === "fresh", "0 and 29 days are 'fresh'");
check(bucketFor(30).key === "aging_30d" && bucketFor(59).key === "aging_30d", "30–59 days bucket as aging_30d");
check(bucketFor(60).key === "aging_60d" && bucketFor(89).key === "aging_60d", "60–89 days bucket as aging_60d");
check(bucketFor(90).key === "aging_90d" && bucketFor(365).key === "aging_90d", "90+ days bucket as aging_90d");
check(BUCKETS.every((b, i) => i === 0 || b.minDays === BUCKETS[i - 1].maxDays + 1), "buckets are contiguous, no gaps");

// --- 2. decay curve: 0% below 30d, +10% per month, capped at 40% ---
check(decayPct(29) === 0 && decayPct(30) === 10 && decayPct(59) === 10, "decay 0% at 29d, 10% at 30–59d");
check(decayPct(60) === 20 && decayPct(89) === 20 && decayPct(90) === 30, "decay 20% at 60–89d, 30% at 90d");
check(decayPct(119) === 30 && decayPct(120) === 40 && decayPct(400) === 40, "decay 30% at 119d, 40% cap at 120d+");
check(cutCents(1000, 30) === 100 && 1000 - cutCents(1000, 30) === 900, "cut is integer cents (half-up): 10% of 1000c = 100c");
check(cutCents(999, 60) === 200, "half-up rounding on odd cents (20% of 999c = 200c)");
check(daysOnShelf(daysAgo(35)) === 35 && daysOnShelf(daysAgo(0)) === 0, "daysOnShelf counts whole UTC days");

// --- 3. buildProposal: null for fresh stock, cut never raises the price ---
const fresh = buildProposal({ id: 1, consignorId: 1, askingCents: 1200, category: "fiction", receivedAt: daysAgo(10) });
check(fresh === null, "fresh stock (10d) gets no proposal");
const zeroCut = buildProposal({ id: 1, consignorId: 1, askingCents: 0, category: "fiction", receivedAt: daysAgo(95) });
check(zeroCut === null, "zero asking price gets no proposal");
const old = buildProposal({ id: 2, consignorId: 1, askingCents: 1000, category: "fiction", receivedAt: daysAgo(95) });
check(old && old.bucket === "aging_90d" && old.proposedCents === 700 && old.cutPct === 30, "95d item: aging_90d bucket, 30% cut to 700c");

// --- 4. reason codes: aging, slow_category, overpriced_vs_comps ---
const stats = categoryStatsFor([
  { category: "poetry", status: "listed", asking_cents: 500 },
  { category: "poetry", status: "listed", asking_cents: 500 },
  { category: "poetry", status: "listed", asking_cents: 500 },
  { category: "poetry", status: "listed", asking_cents: 800 },
  { category: "fiction", status: "sold", asking_cents: 900 },
  { category: "fiction", status: "sold", asking_cents: 1000 },
  { category: "fiction", status: "listed", asking_cents: 1100 },
]);
check(stats.poetry.medianAskingCents === 500 && stats.fiction.medianAskingCents === 1000, "median comps per category");
check(stats.fiction.count === 3 && stats.fiction.sold === 2, "category sell-through counts");
const over = collectReasons({ bucket: bucketFor(95), askingCents: 800, categoryStats: stats.poetry });
check(over.primary === "overpriced_vs_comps" && over.reasons.includes("aging_90d"), "800c vs 500c comps: overpriced_vs_comps is primary");
const slow = collectReasons({ bucket: bucketFor(65), askingCents: 500, categoryStats: { count: 4, sold: 1, medianAskingCents: 500 } });
check(slow.reasons.includes("slow_category") && slow.primary === "aging_60d", "25% sell-through marks slow_category (aging stays primary)");
const plain = collectReasons({ bucket: bucketFor(35), askingCents: 600, categoryStats: { count: 2, sold: 1, medianAskingCents: 600 } });
check(plain.reasons.join(",") === "aging_30d", "normal 35d item carries just its aging code");

// --- 5. DB flow: scan → proposals with reason codes → accept writes a markdown event ---
addConsignor(db, { name: "Wren & Alder Books", basePct: 50 });
const intake = (title, isbn, category, asking, days, acc) => {
  const r = addIntakeItem(db, { consignor: "Wren & Alder Books", isbn, title, category, condition: "Good", askingCents: asking, accession: acc });
  for (const to of ["graded", "priced", "listed"]) transitionItem(db, { itemId: r.itemId, to, actor: "test" });
  db.prepare("UPDATE items SET received_at = ? WHERE id = ?").run(daysAgo(days), r.itemId); // backdate for age
  return r.itemId;
};
const old35 = intake("The Waves", "9780060940522", "poetry", 1000, 35, "WA-0001");
const old65 = intake("Darkness Visible", "9780679761441", "poetry", 1200, 65, "WA-0002");
const old95 = intake("Selected Poems", "9780394720852", "poetry", 1500, 95, "WA-0003");

const scan1 = scanForProposals(db, { actor: "test" });
check(scan1.created >= 3, "scan proposes markdowns for aged listed stock");
const open = listProposals(db, { status: "proposed" });
const byItem = new Map(open.map((p) => [p.itemId, p]));
check(byItem.get(old35)?.bucket === "aging_30d" && byItem.get(old65)?.bucket === "aging_60d" && byItem.get(old95)?.bucket === "aging_90d",
  "proposals land in the right aging bucket per item age");
check([35, 65, 95].every((d, i) => byItem.get([old35, old65, old95][i]).daysOnShelf === d), "proposals carry exact days-on-shelf");
check(open.every((p) => p.reasonCode && p.reasons.includes(p.reasonCode)), "every proposal carries reason codes");
check(byItem.get(old35).proposedCents === 900 && byItem.get(old65).proposedCents === 960 && byItem.get(old95).proposedCents === 1050,
  "proposed prices follow the decay curve (integer cents)");

// Idempotent scan: no duplicate open proposals.
const scan2 = scanForProposals(db, { actor: "test" });
check(scan2.created === 0 && listProposals(db, { status: "proposed" }).length === open.length,
  "re-scanning creates no duplicate open proposals");

// --- 6. accept: markdown ledger event + item price cut + proposal closed ---
const itemRow = () => db.prepare("SELECT status, asking_cents FROM items WHERE id = ?").get(old95);
const mdEvents = () => db.prepare("SELECT kind, amount_cents, note FROM ledger_events WHERE item_id = ? AND kind = 'markdown' ORDER BY id").all(old95);
const auditsBefore = db.prepare("SELECT COUNT(*) n FROM audit_log").get().n;
const acc = acceptProposal(db, byItem.get(old95).id, { actor: "test-owner" });
check(itemRow().status === "markdown" && itemRow().asking_cents === 1050, "accepted proposal cuts the item's asking price");
const ev = mdEvents().at(-1);
check(ev.kind === "markdown" && ev.amount_cents === -450 && /Selected Poems|proposal #/.test(ev.note) && ev.note.includes("aging_90d"),
  "accepting writes a markdown ledger event (−450c) whose note carries the reason code");
check(db.prepare("SELECT status FROM markdown_proposals WHERE id = ?").get(acc.proposalId).status === "accepted", "proposal is closed as accepted");
check(db.prepare("SELECT COUNT(*) n FROM audit_log").get().n === auditsBefore + 2, "accept writes audit rows (transition + proposal decision)");

// Re-accepting is rejected (proposal already decided).
check(throws(() => acceptProposal(db, acc.proposalId, { actor: "test" })) instanceof ProposalError, "re-accepting a decided proposal is rejected");

// --- 7. decline: proposal closed, item and ledger untouched ---
const beforeDecline = { status: itemRow(old65).status, events: db.prepare("SELECT COUNT(*) n FROM ledger_events WHERE item_id = ?").get(old65).n };
declineProposal(db, byItem.get(old65).id, { actor: "test-owner" });
check(itemRow(old65).status === beforeDecline.status
  && db.prepare("SELECT COUNT(*) n FROM ledger_events WHERE item_id = ?").get(old65).n === beforeDecline.events,
  "declining leaves the item and ledger untouched");
check(db.prepare("SELECT status FROM markdown_proposals WHERE id = ?").get(byItem.get(old65).id).status === "declined", "proposal is closed as declined");

// --- 8. stale sweep: open proposal for a sold item goes stale on next scan ---
transitionItem(db, { itemId: old35, to: "sold", amountCents: 850, actor: "test" });
const scan3 = scanForProposals(db, { actor: "test" });
check(scan3.stale >= 1 && db.prepare("SELECT status FROM markdown_proposals WHERE item_id = ?").get(old35).status === "stale",
  "proposal for a sold item is swept to 'stale' on the next scan");
check(throws(() => acceptProposal(db, byItem.get(old35).id, { actor: "test" })) instanceof ProposalError,
  "accepting a stale proposal is rejected");

db.close();
rmSync(dir, { recursive: true, force: true });
if (failed) { console.error("AGING TEST FAILED"); process.exit(1); }
console.log("AGING OK");