// csv.js — minimal, dependency-free CSV parsing/serialization.
// Quote-aware parser: handles embedded commas/newlines, escaped quotes (""),
// CRLF and LF line endings. Every record carries the physical line it starts
// on so import errors can point at the exact row. Money never flows through
// here — cells are strings; conversion/validation lives in csv-import.js.

/** Quote a cell for CSV output (RFC-4180 style: quote only when needed). */
export function csvCell(value) {
  const s = String(value);
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** Serialize rows (array of arrays) to CSV text with a trailing newline. */
export function toCSV(rows) {
  return rows.map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
}

/**
 * Parse CSV text into records. Each record is { cells: string[], line } where
 * `line` is the 1-based physical line the record starts on (the header row is
 * line 1). Quoted fields may span multiple lines; a newline inside quotes does
 * not end the record.
 */
export function parseCSV(text) {
  const records = [];
  let cells = [];
  let field = "";
  let inQuotes = false;
  let line = 1;
  let lineStart = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === "\n") line++;
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      cells.push(field);
      field = "";
    } else if (ch === "\r") {
      // CR only matters as part of CRLF; the LF below ends the record.
    } else if (ch === "\n") {
      cells.push(field);
      field = "";
      records.push({ cells, line: lineStart });
      cells = [];
      line++;
      lineStart = line;
    } else {
      field += ch;
    }
  }
  if (field !== "" || cells.length > 0) {
    cells.push(field);
    records.push({ cells, line: lineStart });
  }
  return records;
}