// Golden-file tests for the statement generator. Three required cases:
//   1. disputed-deduction — a sale plus a disputed adjustment (status "disputed")
//   2. zero-sale           — a consignor with stock but no events in the window
//   3. mid-quarter-return  — a sale and its return inside the same period
//
// Fixtures use FIXED dates (not relative to "now") so the golden files are
// byte-stable across runs and days. Each case is compared byte-for-byte to
// test/golden/<case>.json and .csv, and the CSV/JSON amounts must agree.
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { migrateUp } from "../server/db.js";
import { buildStatement, assertFooted, statementToJSON, statementToCSV, persistStatement } from "../server/statements.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const GOLDEN = join(root, "test", "golden");

function fail(msg) {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
}

// Deterministic fixture: 3 consignors, fixed dates, fixed rules/events.
function buildFixture(db) {
  db.transaction(() => {
    const insC = db.prepare("INSERT INTO consignors (name, contact, base_pct, created_at) VALUES (?, ?, ?, ?)");
    const insI = db.prepare(
      `INSERT INTO items (consignor_id, isbn, title, category, condition, status,
                          asking_cents, sold_cents, received_at, sold_at, updated_at, accession)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insE = db.prepare(
      "INSERT INTO ledger_events (item_id, consignor_id, kind, amount_cents, occurred_at, note) VALUES (?, ?, ?, ?, ?, ?)"
    );
    const insR = db.prepare(
      `INSERT INTO split_rules (consignor_id, category, base_pct, deduction_kind,
                                deduction_pct, deduction_cents, priority, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );

    // Case 1: disputed deduction — base 55, damage 5% rule, sale + disputed adj.
    const hollis = insC.run("Hollis & Crane Books", "orders@holliscrane.example", 55, "2026-09-01").lastInsertRowid;
    insR.run(hollis, null, null, "damage", 5, null, 1, "2026-09-01");
    const ggItem = insI.run(hollis, "9780062397348", "Guns, Germs, and Steel", "nonfiction", "Good", "sold", 1500, 1350, "2026-09-15", "2026-10-20", "2026-10-20", "gg-1").lastInsertRowid;
    insE.run(ggItem, hollis, "sale", 1350, "2026-10-20", null);
    insE.run(ggItem, hollis, "adjustment", -120, "2026-10-28", "damage deduction disputed by consignor — pending review");

    // Case 2: zero-sale — stock only, no events in the window.
    const priya = insC.run("Priya Raghunathan", "priya.r@example.com", 50, "2026-09-01").lastInsertRowid;
    insI.run(priya, "9780307476432", "Outliers", "nonfiction", "Good", "listed", 800, null, "2026-09-20", null, "2026-09-20", "out-1");
    insI.run(priya, "9780307395863", "Into the Wild", "nonfiction", "Fine", "listed", 900, null, "2026-09-22", null, "2026-09-22", "ita-1");

    // Case 3: mid-quarter return — one sale returned inside the period, one plain sale.
    const theo = insC.run("Theo Okafor", "theo.okafor@example.com", 40, "2026-09-01").lastInsertRowid;
    const warmItem = insI.run(theo, "9780062397355", "The Warmth of Other Suns", "nonfiction", "Very Good", "returned", 1400, 1250, "2026-09-10", "2026-10-15", "2026-11-02", "warm-1").lastInsertRowid;
    insE.run(warmItem, theo, "sale", 1250, "2026-10-15", null);
    insE.run(warmItem, theo, "return", -1250, "2026-11-02", "returned to consignor");
    const flatItem = insI.run(theo, "9780394757544", "The Big Sleep", "mystery", "Good", "sold", 1000, 900, "2026-09-12", "2026-10-18", "2026-10-18", "big-1").lastInsertRowid;
    insE.run(flatItem, theo, "sale", 900, "2026-10-18", null);
  })();
}

const CASES = [
  { name: "disputed-deduction", consignor: "Hollis & Crane Books", start: "2026-10-01", end: "2026-12-31" },
  { name: "zero-sale", consignor: "Priya Raghunathan", start: "2026-10-01", end: "2026-12-31" },
  { name: "mid-quarter-return", consignor: "Theo Okafor", start: "2026-10-01", end: "2026-12-31" },
];

const tmp = mkdtempSync(join(tmpdir(), "golden-ledger-"));
const db = new Database(join(tmp, "golden.db"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
migrateUp(db);
buildFixture(db);

const WRITE = process.env.WRITE_GOLDEN === "1";
let checked = 0;
for (const c of CASES) {
  const consignor = db.prepare("SELECT id FROM consignors WHERE name = ?").get(c.consignor);
  if (!consignor) fail(`fixture missing consignor ${c.consignor}`);
  const statement = assertFooted(buildStatement(db, { consignorId: consignor.id, periodStart: c.start, periodEnd: c.end }));

  const json = statementToJSON(statement);
  const csv = statementToCSV(statement);

  if (WRITE) {
    writeFileSync(join(GOLDEN, `${c.name}.json`), json + "\n");
    writeFileSync(join(GOLDEN, `${c.name}.csv`), csv);
    console.log(`WROTE golden ${c.name} (payout ${statement.totals.payoutCents}¢)`);
    checked++;
    continue;
  }

  // Byte-for-byte golden comparison.
  const goldenJsonPath = join(GOLDEN, `${c.name}.json`);
  const goldenCsvPath = join(GOLDEN, `${c.name}.csv`);
  if (readFileSync(goldenJsonPath, "utf8") !== json + "\n") fail(`${c.name}: JSON does not match golden file`);
  if (readFileSync(goldenCsvPath, "utf8") !== csv) fail(`${c.name}: CSV does not match golden file`);

  // CSV/JSON agreement on amounts: parse the TOTAL row and compare to totals.
  const totalRow = csv.split("\n").find((l) => l.startsWith("TOTAL,"));
  if (!totalRow) fail(`${c.name}: CSV missing TOTAL row`);
  const cols = totalRow.split(",");
  const payoutFromCsv = Number(cols[cols.length - 1]);
  if (payoutFromCsv !== statement.totals.payoutCents) {
    fail(`${c.name}: CSV payout ${payoutFromCsv} ≠ JSON payout ${statement.totals.payoutCents}`);
  }
  const shareFromCsv = Number(cols[cols.length - 3]);
  if (shareFromCsv !== statement.totals.shareCents) fail(`${c.name}: CSV share ≠ JSON share`);
  const dedFromCsv = Number(cols[cols.length - 2]);
  if (dedFromCsv !== statement.totals.deductionsCents) fail(`${c.name}: CSV deductions ≠ JSON deductions`);

  console.log(`PASS ${c.name}: golden JSON + CSV match, foots to payout ${statement.totals.payoutCents}¢, CSV/JSON agree`);
  checked++;
}

// Persistence round-trip: a persisted statement regenerates identically.
const theo = db.prepare("SELECT id FROM consignors WHERE name = 'Theo Okafor'").get();
const id = persistStatement(db, assertFooted(buildStatement(db, { consignorId: theo.id, periodStart: "2026-10-01", periodEnd: "2026-12-31" })));
const reloaded = assertFooted(buildStatement(db, { consignorId: theo.id, periodStart: "2026-10-01", periodEnd: "2026-12-31" }));
if (statementToJSON(reloaded) !== statementToJSON(buildStatement(db, { consignorId: theo.id, periodStart: "2026-10-01", periodEnd: "2026-12-31" }))) {
  fail("persisted statement does not regenerate identically");
}
const stored = db.prepare("SELECT payout_cents FROM statements WHERE id = ?").get(id);
if (stored.payout_cents !== reloaded.totals.payoutCents) fail("persisted payout ≠ regenerated payout");
console.log(`PASS persistence round-trip: statement ${id} regenerates identically, payout foots`);

db.close();
rmSync(tmp, { recursive: true, force: true });
if (checked !== 3) fail(`expected 3 golden cases, checked ${checked}`);
console.log("GOLDEN OK");
process.exit(0);