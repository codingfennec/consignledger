// DB layer: better-sqlite3 connection, schema, and idempotent seed data.
// All money is stored as INTEGER cents — never floats.
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export function openDb(dbPath = join(root, "data", "ledger.db")) {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  migrate(db);
  seed(db);
  return db;
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS consignors (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      base_pct INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY,
      consignor_id INTEGER NOT NULL REFERENCES consignors(id),
      isbn TEXT NOT NULL,
      title TEXT NOT NULL,
      condition TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('on_shelf','sold','returned','markdown')),
      asking_cents INTEGER NOT NULL,
      sold_cents INTEGER,
      received_at TEXT NOT NULL,
      sold_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_items_consignor ON items(consignor_id);
    CREATE INDEX IF NOT EXISTS idx_items_status ON items(status);
  `);
}

const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

function seed(db) {
  const count = db.prepare("SELECT COUNT(*) AS n FROM items").get().n;
  if (count > 0) return;

  const consignors = [
    ["Marisol Vega", 50, daysAgo(120)],
    ["Hollis & Crane Books", 55, daysAgo(95)],
    ["Theo Okafor", 40, daysAgo(70)],
    ["Rivka Feld", 50, daysAgo(55)],
  ];
  const items = [
    // [consignor name, isbn, title, condition, status, asking, sold, received, sold_at]
    ["Marisol Vega", "9780441013593", "Dune", "Fine", "sold", 900, 850, daysAgo(12), daysAgo(3)],
    ["Marisol Vega", "9780441478125", "The Left Hand of Darkness", "Very Good", "on_shelf", 700, null, daysAgo(41), null],
    ["Hollis & Crane Books", "9780451526533", "1984", "Good", "sold", 600, 550, daysAgo(25), daysAgo(8)],
    ["Hollis & Crane Books", "9780141441147", "Jane Eyre", "Good", "on_shelf", 480, null, daysAgo(34), null],
    ["Theo Okafor", "9780141439556", "Pride and Prejudice", "Fair", "on_shelf", 450, null, daysAgo(63), null],
    ["Theo Okafor", "9780486284736", "Frankenstein", "Very Good", "on_shelf", 500, null, daysAgo(19), null],
    ["Rivka Feld", "9780547928227", "The Hobbit", "Fine", "sold", 900, 800, daysAgo(30), daysAgo(2)],
  ];

  const insConsignor = db.prepare(
    "INSERT INTO consignors (name, base_pct, created_at) VALUES (?, ?, ?)"
  );
  const insItem = db.prepare(
    `INSERT INTO items (consignor_id, isbn, title, condition, status, asking_cents, sold_cents, received_at, sold_at)
     VALUES (@consignorId, @isbn, @title, @condition, @status, @askingCents, @soldCents, @receivedAt, @soldAt)`
  );

  const run = db.transaction(() => {
    const ids = new Map();
    for (const [name, pct, createdAt] of consignors) {
      ids.set(name, insConsignor.run(name, pct, createdAt).lastInsertRowid);
    }
    for (const [name, isbn, title, condition, status, asking, sold, received, soldAt] of items) {
      insItem.run({
        consignorId: ids.get(name), isbn, title, condition, status,
        askingCents: asking, soldCents: sold, receivedAt: received, soldAt,
      });
    }
  });
  run();
}