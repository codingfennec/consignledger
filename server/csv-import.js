// csv-import.js — inventory CSV import + export with row-level validation.
//
// Format (header row 1, data rows from line 2):
//   consignor,base_pct,isbn,title,category,condition,asking_cents,accession
// `base_pct` is only consulted when the consignor is new (default 40);
// `accession` may be empty. asking_cents is INTEGER cents — never floats.
//
// Import is all-or-nothing: every row is validated first, and any malformed
// row (bad cents, short ISBN, unknown condition, wrong column count) or
// duplicate key (within the file, or already intaken) aborts the whole import
// with per-row errors carrying line numbers. Nothing is credited on failure,
// so a failed import can never double-credit a consignor.

import { parseCSV, toCSV } from "./csv.js";
import { addConsignor, addIntakeItem, CONDITIONS } from "./intake.js";

export class CsvImportError extends Error {
  constructor(message, errors = []) {
    super(message);
    this.name = "CsvImportError";
    this.errors = errors; // [{ line, message }] — line numbers for the UI
  }
}

export const ITEMS_CSV_HEADER = ["consignor", "base_pct", "isbn", "title", "category", "condition", "asking_cents", "accession"];
const REQUIRED_COLUMNS = ["consignor", "isbn", "title", "category", "condition", "asking_cents"];
const DEFAULT_BASE_PCT = 40;
const MAX_ROWS = 5000;
const MAX_BYTES = 2 * 1024 * 1024;

const normIsbn = (raw) => String(raw ?? "").replace(/[-\s]/g, "");

/**
 * Parse + validate an inventory CSV without touching the DB. Returns
 * { rows, errors } where rows are normalized records and errors carry the
 * physical line number of each offending row. Exported for tests/tooling.
 */
export function parseItemsCsv(text, db = null) {
  if (Buffer.byteLength(text, "utf8") > MAX_BYTES) {
    throw new CsvImportError(`CSV too large (max ${MAX_BYTES} bytes)`);
  }
  const records = parseCSV(text);
  if (records.length === 0) throw new CsvImportError("CSV is empty — a header row is required", [{ line: 1, message: "file has no rows" }]);

  const headers = records[0].cells.map((h) => h.trim().toLowerCase());
  const missing = REQUIRED_COLUMNS.filter((c) => !headers.includes(c));
  if (missing.length) {
    throw new CsvImportError(`missing required column(s): ${missing.join(", ")}`, [
      { line: 1, message: `header is missing ${missing.join(", ")} (expected: ${ITEMS_CSV_HEADER.join(",")})` },
    ]);
  }
  if (records.length - 1 > MAX_ROWS) {
    throw new CsvImportError(`too many rows (max ${MAX_ROWS})`);
  }

  const idx = Object.fromEntries(ITEMS_CSV_HEADER.map((h) => [h, headers.indexOf(h)]));
  const get = (cells, name) => (idx[name] >= 0 ? String(cells[idx[name]] ?? "").trim() : "");

  const rows = [];
  const errors = [];
  const seen = new Map(); // idempotency key → first line it appeared on
  for (const rec of records.slice(1)) {
    const { cells, line } = rec;
    if (cells.length === 1 && cells[0].trim() === "") continue; // tolerate blank lines
    if (cells.length !== headers.length) {
      errors.push({ line, message: `expected ${headers.length} columns, got ${cells.length}` });
      continue;
    }
    const rowErrors = [];
    const consignor = get(cells, "consignor");
    if (!consignor) rowErrors.push("consignor is required");

    const isbn = normIsbn(get(cells, "isbn"));
    if (!/^\d{13}$/.test(isbn)) rowErrors.push(`isbn must be 13 digits (got "${get(cells, "isbn")}")`);

    const title = get(cells, "title");
    if (!title) rowErrors.push("title is required");
    const category = get(cells, "category").toLowerCase();
    if (!category) rowErrors.push("category is required");

    const condition = get(cells, "condition");
    if (!CONDITIONS.includes(condition)) rowErrors.push(`condition must be one of ${CONDITIONS.join("/")} (got "${condition}")`);

    const askingRaw = get(cells, "asking_cents");
    const askingCents = Number(askingRaw);
    if (!Number.isInteger(askingCents) || askingCents < 0) {
      rowErrors.push(`asking_cents must be non-negative integer cents (got "${askingRaw}")`);
    }

    const basePctRaw = get(cells, "base_pct");
    let basePct = DEFAULT_BASE_PCT;
    if (basePctRaw !== "") {
      basePct = Number(basePctRaw);
      if (!Number.isInteger(basePct) || basePct < 0 || basePct > 100) {
        rowErrors.push(`base_pct must be an integer 0..100 (got "${basePctRaw}")`);
      }
    }

    const accession = get(cells, "accession");
    const key = `${consignor.toLowerCase()}|${isbn}|${condition}|${accession}`;
    if (seen.has(key)) {
      rowErrors.push(`duplicate of the row at line ${seen.get(key)} (key: consignor+isbn+condition+accession)`);
    } else if (db) {
      const cid = db.prepare("SELECT id FROM consignors WHERE name = ? COLLATE NOCASE").get(consignor);
      if (cid) {
        const dup = db.prepare(
          "SELECT id FROM items WHERE consignor_id = ? AND isbn = ? AND condition = ? AND accession = ?"
        ).get(cid.id, isbn, condition, accession);
        if (dup) rowErrors.push(`already intaken (item id ${dup.id}) — import is a no-op for this row`);
      }
    }
    if (rowErrors.length) {
      for (const message of rowErrors) errors.push({ line, message });
      continue;
    }
    seen.set(key, line);
    rows.push({ consignor, basePct, isbn, title, category, condition, askingCents, accession });
  }
  return { rows, errors };
}

/**
 * Import an inventory CSV atomically. On any malformed or duplicate row,
 * throws CsvImportError with per-line errors and writes nothing. Otherwise
 * creates missing consignors (with their base_pct) and intakes every item
 * through the normal idempotent intake core (zero-cent ledger events +
 * audit rows), all in one transaction.
 */
export function importItemsCsv(db, text, { actor = "csv-import" } = {}) {
  const { rows, errors } = parseItemsCsv(text, db);
  if (errors.length) {
    throw new CsvImportError(`${errors.length} malformed row(s) — nothing was imported`, errors);
  }
  let consignorsCreated = 0;
  let itemsCreated = 0;
  db.transaction(() => {
    for (const r of rows) {
      const existing = db.prepare("SELECT id FROM consignors WHERE name = ? COLLATE NOCASE").get(r.consignor);
      if (!existing) {
        addConsignor(db, { name: r.consignor, basePct: r.basePct, actor });
        consignorsCreated++;
      }
      addIntakeItem(db, {
        consignor: r.consignor, isbn: r.isbn, title: r.title, category: r.category,
        condition: r.condition, askingCents: r.askingCents, accession: r.accession, actor,
      });
      itemsCreated++;
    }
  })();
  return { consignorsCreated, itemsCreated, rows: rows.length };
}

/** Export the full inventory as CSV (same header import accepts — round-trip). */
export function itemsToCSV(db) {
  const rows = db
    .prepare(
      `SELECT c.name, c.base_pct, i.isbn, i.title, i.category, i.condition, i.asking_cents, i.accession
         FROM items i JOIN consignors c ON c.id = i.consignor_id
        ORDER BY i.id`
    )
    .all();
  return toCSV([ITEMS_CSV_HEADER, ...rows.map((r) => [r.name, r.base_pct, r.isbn, r.title, r.category, r.condition, r.asking_cents, r.accession])]);
}