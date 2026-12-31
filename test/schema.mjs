// Schema test: migration idempotency + reversibility, table shape,
// INTEGER cents columns, and seed edge cases. Pure node + better-sqlite3.
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, migrateUp, migrateDown, appliedMigrations } from "../server/db.js";
import { seed } from "../server/seed.js";

const dir = mkdtempSync(join(tmpdir(), "ledger-schema-"));
const dbPath = join(dir, "test.db");
let failed = false;
const check = (ok, msg) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${msg}`);
  if (!ok) failed = true;
};

const db = openDb(dbPath); // migrate + seed

// --- 1. migrate up runs twice cleanly (idempotent) ---
const second = migrateUp(db);
check(second.length === 0, "migrateUp is idempotent (second run applies nothing)");
const versions = appliedMigrations(db).map((m) => m.version);
check(versions.join(",") === "1,2,3,4,5,6,7", `all migrations applied: [${versions.join(",")}]`);

// --- 2. schema shape: every required table exists ---
const tables = db
  .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
  .all().map((r) => r.name);
for (const t of ["consignors", "items", "ledger_events", "split_rules", "statements", "statement_lines", "audit_log", "users", "schema_migrations"]) {
  check(tables.includes(t), `table ${t} exists`);
}

// --- 3. money columns are INTEGER (never floats) ---
const moneyCols = [
  ["items", "asking_cents"], ["items", "sold_cents"],
  ["ledger_events", "amount_cents"],
  ["audit_log", "amount_cents"],
  ["split_rules", "deduction_cents"],
  ["statements", "gross_cents"], ["statements", "deductions_cents"], ["statements", "payout_cents"],
  ["statement_lines", "amount_cents"], ["statement_lines", "deduction_cents"], ["statement_lines", "net_cents"],
];
for (const [table, col] of moneyCols) {
  const info = db.prepare(`PRAGMA table_info(${table})`).all().find((c) => c.name === col);
  check(info && info.type === "INTEGER", `${table}.${col} is INTEGER`);
}

// --- 4. idempotent intake unique indexes exist (v4: isbn+condition+accession) ---
const idx = db
  .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='uq_items_intake'")
  .get();
check(!!idx, "unique intake index uq_items_intake exists");
const idxCols = db.prepare("PRAGMA index_info(uq_items_intake)").all().map((c) => c.name);
check(idxCols.join(",") === "consignor_id,isbn,condition,accession",
  `intake key is consignor+isbn+condition+accession: [${idxCols.join(",")}]`);
const accCol = db.prepare("PRAGMA table_info(items)").all().find((c) => c.name === "accession");
check(!!accCol && accCol.notnull === 1, "items.accession exists (NOT NULL DEFAULT '')");
const nameIdx = db
  .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='uq_consignors_name'")
  .get();
check(!!nameIdx, "unique consignor name index uq_consignors_name exists");

// --- 4b. lifecycle vocabulary (v5) + append-only audit triggers ---
const itemsSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='items'").get().sql;
check(itemsSql.includes("'received','graded','priced','listed','sold','returned','markdown'"),
  "items.status enforces the lifecycle vocabulary");
const triggers = db.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all().map((r) => r.name);
check(triggers.includes("audit_log_no_update") && triggers.includes("audit_log_no_delete"),
  "audit_log has append-only UPDATE/DELETE triggers");

// --- 4c. auth users table (v6): role vocabulary, unique username ----------
const usersSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get().sql;
check(usersSql.includes("'owner','staff'"), "users.role enforces the owner/staff vocabulary");
const userIdx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='uq_users_username'").get();
check(!!userIdx, "unique username index uq_users_username exists");

// --- 5. seed populated: counts + edge cases ---
const nConsignors = db.prepare("SELECT COUNT(*) n FROM consignors").get().n;
const nItems = db.prepare("SELECT COUNT(*) n FROM items").get().n;
check(nConsignors >= 8, `seed has >= 8 consignors (got ${nConsignors})`);
check(nItems >= 190, `seed has ~200 items (got ${nItems})`);

const zeroSale = db.prepare(`
  SELECT c.name FROM consignors c
  WHERE EXISTS (SELECT 1 FROM items i WHERE i.consignor_id = c.id)
    AND NOT EXISTS (SELECT 1 FROM ledger_events e WHERE e.consignor_id = c.id AND e.kind = 'sale')
`).all();
check(zeroSale.length >= 1, `zero-sale consignor seeded: ${zeroSale.map((r) => r.name).join(", ") || "none"}`);

const dispute = db.prepare(
  "SELECT note FROM ledger_events WHERE kind = 'adjustment' AND note LIKE '%disputed%'"
).get();
check(!!dispute, "disputed deduction event seeded");

const midQuarterReturn = db.prepare(`
  SELECT i.id FROM items i
  JOIN ledger_events s ON s.item_id = i.id AND s.kind = 'sale'
  JOIN ledger_events r ON r.item_id = i.id AND r.kind = 'return'
  WHERE i.status = 'returned'
`).get();
check(!!midQuarterReturn, "mid-quarter return seeded (sale + return events)");

const rules = db.prepare("SELECT COUNT(*) n FROM split_rules").get().n;
const overrides = db.prepare("SELECT COUNT(*) n FROM split_rules WHERE category IS NOT NULL").get().n;
const typedDeds = db.prepare("SELECT COUNT(*) n FROM split_rules WHERE deduction_kind IS NOT NULL").get().n;
check(rules >= 5 && overrides >= 1 && typedDeds >= 1, `split rules seeded (${rules} rules, ${overrides} overrides, ${typedDeds} typed deductions)`);

// All seeded money values are integers.
const bad = db.prepare(`
  SELECT COUNT(*) n FROM items
  WHERE typeof(asking_cents) <> 'integer'
     OR (sold_cents IS NOT NULL AND typeof(sold_cents) <> 'integer')
`).get().n;
check(bad === 0, "all item money values are integer-typed");

// --- 6. data preservation across a no-op migration cycle ---
const marker = db.prepare("INSERT INTO audit_log (actor, action, entity, at) VALUES ('test', 'marker', 'none', ?)").run(new Date().toISOString());
migrateUp(db); // no-op
check(db.prepare("SELECT COUNT(*) n FROM audit_log WHERE id = ?").get(marker.lastInsertRowid).n === 1, "data survives re-run of migrateUp");

// --- 7. reversibility: down to 0, up again, re-seed reproduces counts ---
const before = {
  consignors: nConsignors, items: nItems,
  events: db.prepare("SELECT COUNT(*) n FROM ledger_events").get().n,
};
migrateDown(db, 0);
check(appliedMigrations(db).length === 0, "migrateDown reverts everything");
const leftover = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('consignors','items','ledger_events','split_rules','statements','statement_lines','audit_log','users')").all();
check(leftover.length === 0, "all app tables dropped by migrateDown");
migrateUp(db);
seed(db);
const after = {
  consignors: db.prepare("SELECT COUNT(*) n FROM consignors").get().n,
  items: db.prepare("SELECT COUNT(*) n FROM items").get().n,
  events: db.prepare("SELECT COUNT(*) n FROM ledger_events").get().n,
};
check(after.consignors === before.consignors && after.items === before.items && after.events === before.events,
  "round-trip down→up→seed reproduces identical data");

db.close();
rmSync(dir, { recursive: true, force: true });
if (failed) { console.error("SCHEMA TEST FAILED"); process.exit(1); }
console.log("SCHEMA OK");