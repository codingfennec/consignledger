// CSV round-trip tests: parser correctness, malformed-row rejection with
// line numbers, export → re-import preserving cent totals exactly, and
// idempotent re-import (duplicates reported, nothing double-credited).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../server/db.js";
import { parseCSV, toCSV } from "../server/csv.js";
import { parseItemsCsv, importItemsCsv, itemsToCSV, CsvImportError } from "../server/csv-import.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "ledger-csv-"));
const dbA = openDb(join(dir, "a.db"));
const dbB = openDb(join(dir, "b.db"));
// Seed data stays (audit_log is append-only by trigger); clear mutable tables.
for (const db of [dbA, dbB]) {
  db.pragma("foreign_keys = OFF");
  db.exec("DELETE FROM ledger_events; DELETE FROM statement_lines; DELETE FROM statements; DELETE FROM split_rules; DELETE FROM items; DELETE FROM consignors;");
  db.pragma("foreign_keys = ON");
}

let failed = false;
const check = (ok, msg) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${msg}`);
  if (!ok) failed = true;
};
const throws = (fn) => {
  try { fn(); return null; } catch (e) { return e; }
};

// --- 1. parser: quotes, embedded commas/newlines, CRLF, line numbers ------
const parsed = parseCSV('name,note\r\n"Dune, vol. I","says ""hi""\nreally"\r\nplain,x\r\n');
check(parsed.length === 3, "parser: header + 2 data records (quoted multi-line body kept intact)");
check(parsed[1].cells[0] === "Dune, vol. I" && parsed[1].cells[1] === 'says "hi"\nreally', "parser: quoted field with escaped quotes + newline");
check(parsed[1].line === 2 && parsed[2].line === 4, "parser: physical line numbers tracked across CRLF and quoted newlines");
check(toCSV([["a,b", 'c"d']]) === '"a,b","c""d"\n', "serializer: quotes only where needed");

// --- 2. malformed rows are rejected with line numbers ---------------------
const badCsv = [
  "consignor,base_pct,isbn,title,category,condition,asking_cents,accession",
  "Marisol Ortega,55,9780441013593,Dune,sci-fi,Fine,1250,ACC-1", // ok
  "Marisol Ortega,55,978044101359,Dune,sci-fi,Fine,12.50,ACC-2", // short isbn + float cents
  "Wren & Alder,60,9780140449134,The Trial,classics,Mint,900,",  // bad condition
  "Too Few,50,9780000000000",                                     // short row
].join("\n");
const err = throws(() => importItemsCsv(dbA, badCsv));
check(err instanceof CsvImportError && err.errors.length === 4, "import: all malformed rows reported");
check(err.errors.some((e) => e.line === 3 && /13 digits/.test(e.message)) &&
      err.errors.some((e) => e.line === 3 && /integer cents/.test(e.message)), "malformed row 3: isbn + cents errors with line number");
check(err.errors.some((e) => e.line === 4 && /condition/.test(e.message)), "malformed row 4: bad condition with line number");
check(err.errors.some((e) => e.line === 5 && /columns/.test(e.message)), "malformed row 5: column count with line number");
check(dbA.prepare("SELECT COUNT(*) n FROM items").get().n === 0 &&
      dbA.prepare("SELECT COUNT(*) n FROM consignors").get().n === 0, "import: malformed file is a no-op — nothing credited");

// --- 3. round-trip: export → re-import preserves cent totals exactly ------
const goodCsv = toCSV([
  ["consignor", "base_pct", "isbn", "title", "category", "condition", "asking_cents", "accession"],
  ["Marisol Ortega", 55, "9780441013593", "Dune", "sci-fi", "Fine", 1250, "ACC-1"],
  ["Wren & Alder Books", 60, "9780140449134", "The Trial", "classics", "Very Good", 900, ""],
  ["Marisol Ortega", 55, "9780261103283", "The Hobbit", "children", "Good", 725, "ACC-3"],
]);
const res = importItemsCsv(dbA, goodCsv);
check(res.consignorsCreated === 2 && res.itemsCreated === 3, "import: creates missing consignors + items");

const exported = itemsToCSV(dbA);
const back = importItemsCsv(dbB, exported);
const sumAsking = (db) => db.prepare("SELECT COALESCE(SUM(asking_cents),0) s FROM items").get().s;
const sumLedger = (db) => db.prepare("SELECT COALESCE(SUM(amount_cents),0) s FROM ledger_events").get().s;
const counts = (db) => [
  db.prepare("SELECT COUNT(*) n FROM items").get().n,
  db.prepare("SELECT COUNT(*) n FROM consignors").get().n,
  db.prepare("SELECT COUNT(*) n FROM ledger_events").get().n,
];
check(back.consignorsCreated === 2 && back.itemsCreated === 3, "round-trip: re-import recreates 2 consignors + 3 items");
check(sumAsking(dbA) === sumAsking(dbB) && sumAsking(dbB) === 2875, "round-trip: asking cents identical exactly (2875)");
check(sumLedger(dbA) === sumLedger(dbB) && sumLedger(dbB) === 0, "round-trip: ledger totals identical exactly (intake is zero-cent)");
check(counts(dbA).join(",") === counts(dbB).join(","), "round-trip: item/consignor/event counts identical");

// Exported CSV must reparse cleanly (no DB context → pure shape check).
const reparsed = parseItemsCsv(exported);
check(reparsed.errors.length === 0 && reparsed.rows.length === 3, "round-trip: exported CSV reparses cleanly with zero errors");

// --- 4. re-import the same CSV: duplicates reported, totals unchanged -----
const dupErr = throws(() => importItemsCsv(dbB, exported));
check(dupErr instanceof CsvImportError && dupErr.errors.length === 3 && dupErr.errors.every((e) => /already intaken|duplicate/.test(e.message)),
  "re-import: every duplicate row reported with a line number");
check(sumAsking(dbB) === 2875 && counts(dbB).join(",") === "3,2,3", "re-import: no double-credit — totals and counts unchanged");

// Intra-file duplicates are caught during parse, before touching the DB.
const goodLines = goodCsv.trimEnd().split("\n");
const dupText = [goodLines[0], ...goodLines.slice(1), ...goodLines.slice(1)].join("\n") + "\n";
const intra = parseItemsCsv(dupText);
check(intra.errors.length === 3 && intra.errors.every((e) => /duplicate of the row at line/.test(e.message)),
  "intra-file duplicates reported with the line of the first occurrence");
check(intra.rows.length === 3, "intra-file duplicates: valid rows still parsed, flagged only once");

// --- 5. header validation --------------------------------------------------
const noHeader = throws(() => importItemsCsv(dbA, "Marisol,55,9780441013593,Dune,sci-fi,Fine,1250,ACC-1"));
check(noHeader instanceof CsvImportError && /missing required column/.test(noHeader.message), "import: headerless CSV rejected with a clear error");

console.log(failed ? "csv tests FAILED" : "csv tests OK");
if (failed) { rmSync(dir, { recursive: true, force: true }); process.exit(1); }
rmSync(dir, { recursive: true, force: true });