// Intake tests: idempotent consignor + item intake, duplicate rejection,
// no double-credit, validation, and end-to-end CLI behavior. Pure node + spawn.
import Database from "better-sqlite3";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.js";
import { addConsignor, addIntakeItem, IntakeError, DuplicateIntakeError } from "../server/intake.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "ledger-intake-"));
const dbPath = join(dir, "test.db");
const db = openDb(dbPath); // migrate + seed

let failed = false;
const check = (ok, msg) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${msg}`);
  if (!ok) failed = true;
};
const count = (table) => db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n;
const throws = (fn, type) => {
  try { fn(); return null; } catch (e) { return e instanceof type ? e : `wrong error type: ${e}`; }
};

// --- 1. consignor: create, then duplicate rejection is a state no-op ---
const c0 = { consignors: count("consignors"), audit: count("audit_log") };
const made = addConsignor(db, { name: "Wren & Alder Books", basePct: 47, contact: "desk@wrenalder.example" });
check(made.created && count("consignors") === c0.consignors + 1, "consignor created");
check(count("audit_log") === c0.audit + 1, "consignor intake written to audit log");

const dupErr = throws(() => addConsignor(db, { name: "Wren & Alder Books", basePct: 47 }), DuplicateIntakeError);
check(dupErr instanceof DuplicateIntakeError && /already exists/.test(dupErr.message), "duplicate consignor rejected with clear error");
check(count("consignors") === c0.consignors + 1 && count("audit_log") === c0.audit + 1, "duplicate consignor re-run is a no-op");

const caseErr = throws(() => addConsignor(db, { name: "wren & alder books", basePct: 47 }), DuplicateIntakeError);
check(caseErr instanceof DuplicateIntakeError, "consignor name match is case-insensitive");

// --- 2. item intake: item + zero-cent ledger event + audit row ---
const base = {
  consignor: "Wren & Alder Books", isbn: "978-0441-01359-3", title: "Dune",
  category: "sci-fi", condition: "Fine", askingCents: 1250, accession: "ACC-0001",
};
const i0 = { items: count("items"), events: count("ledger_events"), audit: count("audit_log") };
const item = addIntakeItem(db, base);
check(item.created && count("items") === i0.items + 1, "item intaken (ISBN hyphens normalized)");
check(item.isbn === "9780441013593", "ISBN normalized to 13 digits");
const row = db.prepare("SELECT status, asking_cents, accession FROM items WHERE id = ?").get(item.itemId);
check(row.status === "received" && row.asking_cents === 1250 && row.accession === "ACC-0001", "item stored at lifecycle 'received', integer cents, accession kept");
const evt = db.prepare("SELECT kind, amount_cents FROM ledger_events WHERE item_id = ?").get(item.itemId);
check(evt.kind === "intake" && evt.amount_cents === 0, "intake ledger event is zero-cent (no credit at intake)");
check(count("audit_log") === i0.audit + 1, "item intake written to audit log");

// --- 3. duplicate item: rejected, nothing changed, never double-credited ---
const dupItem = throws(() => addIntakeItem(db, base), DuplicateIntakeError);
check(dupItem instanceof DuplicateIntakeError && /already intaken/.test(dupItem.message), "duplicate item rejected with clear error");
check(count("items") === i0.items + 1 && count("ledger_events") === i0.events + 1 && count("audit_log") === i0.audit + 1,
  "duplicate item re-run is a no-op: no extra item/event/audit, no double-credit");

// --- 4. same ISBN + condition, different accession = second physical copy ---
const second = addIntakeItem(db, { ...base, accession: "ACC-0002" });
check(second.created && count("items") === i0.items + 2, "same ISBN+condition with a new accession intakes a second copy");

// --- 5. validation errors ---
check(throws(() => addIntakeItem(db, { ...base, consignor: "Nobody" }), IntakeError) instanceof IntakeError, "unknown consignor rejected");
check(throws(() => addIntakeItem(db, { ...base, accession: "ACC-0003", condition: "Mint" }), IntakeError) instanceof IntakeError, "invalid condition rejected");
check(throws(() => addIntakeItem(db, { ...base, accession: "ACC-0004", askingCents: -5 }), IntakeError) instanceof IntakeError, "negative cents rejected");
check(throws(() => addIntakeItem(db, { ...base, accession: "ACC-0005", askingCents: 12.5 }), IntakeError) instanceof IntakeError, "float cents rejected (integer cents only)");
check(throws(() => addIntakeItem(db, { ...base, accession: "ACC-0006", isbn: "123" }), IntakeError) instanceof IntakeError, "bad ISBN rejected");
check(throws(() => addConsignor(db, { name: "", basePct: 50 }), IntakeError) instanceof IntakeError, "empty consignor name rejected");

// --- 6. end-to-end CLI: spawn, re-run is a rejected no-op ---
const runCli = (args) => new Promise((resolve) => {
  const child = spawn(process.execPath, [join(root, "server", "intake-cli.js"), ...args], {
    cwd: root, env: { ...process.env, DB_PATH: dbPath }, stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "", err = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  child.on("close", (code) => resolve({ code, out, err }));
});

const cliC = { consignors: count("consignors") };
const r1 = await runCli(["consignor", "--name", "Foxglove & Fern", "--base-pct", "52", "--json"]);
check(r1.code === 0 && JSON.parse(r1.out).created === true, "CLI creates consignor (exit 0, JSON out)");
const r2 = await runCli(["item", "--consignor", "Foxglove & Fern", "--isbn", "9780441478125",
  "--title", "The Left Hand of Darkness", "--category", "sci-fi", "--condition", "Very Good", "--cents", "975", "--accession", "ACC-100"]);
check(r2.code === 0 && /item intaken/.test(r2.out), "CLI intakes item (exit 0)");
const before = { items: count("items"), events: count("ledger_events"), audit: count("audit_log") };
const r3 = await runCli(["item", "--consignor", "Foxglove & Fern", "--isbn", "9780441478125",
  "--title", "The Left Hand of Darkness", "--category", "sci-fi", "--condition", "Very Good", "--cents", "975", "--accession", "ACC-100"]);
check(r3.code === 1 && /duplicate rejected/.test(r3.err), "CLI re-run rejects duplicate (exit 1, clear error)");
check(count("items") === before.items && count("ledger_events") === before.events && count("audit_log") === before.audit,
  "CLI duplicate re-run changes nothing (no double-credit)");
const r4 = await runCli(["consignor", "--name", "foxglove & fern", "--base-pct", "52"]);
check(r4.code === 1 && /duplicate rejected/.test(r4.err), "CLI duplicate consignor rejected (case-insensitive)");
check(count("consignors") === cliC.consignors + 1, "CLI duplicate consignor is a no-op");
const r5 = await runCli(["item", "--consignor", "Foxglove & Fern", "--isbn", "9780441478125",
  "--title", "The Left Hand of Darkness", "--category", "sci-fi", "--condition", "Very Good", "--cents", "12.50"]);
check(r5.code === 2 && /integer cents/.test(r5.err), "CLI rejects float cents with usage error (exit 2)");

db.close();
rmSync(dir, { recursive: true, force: true });
if (failed) { console.error("INTAKE TEST FAILED"); process.exit(1); }
console.log("INTAKE OK");