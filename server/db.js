// DB layer: better-sqlite3 connection + idempotent reversible migration runner.
// All money is stored as INTEGER cents — never floats.
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrations } from "./migrations.js";
import { seed } from "./seed.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export function openDb(dbPath = join(root, "data", "ledger.db")) {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  migrateUp(db);
  seed(db);
  return db;
}

function ensureMigrationsTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);
}

// Apply all pending migrations (or up to `to`). Idempotent: re-running is a no-op.
// Foreign keys are toggled OFF around each migration (outside the transaction,
// where the pragma is a no-op) because table-rebuild migrations drop and
// rename parent tables that child tables reference.
export function migrateUp(db, to = Infinity) {
  ensureMigrationsTable(db);
  const applied = new Set(
    db.prepare("SELECT version FROM schema_migrations").all().map((r) => r.version)
  );
  const pending = migrations
    .filter((m) => !applied.has(m.version) && m.version <= to)
    .sort((a, b) => a.version - b.version);
  for (const m of pending) {
    db.pragma("foreign_keys = OFF");
    db.transaction(() => {
      db.exec(m.up);
      db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)")
        .run(m.version, m.name, new Date().toISOString());
    })();
    db.pragma("foreign_keys = ON");
  }
  return pending.map((m) => m.version);
}

// Revert migrations with version > `to`, newest first. Idempotent at 0.
export function migrateDown(db, to = 0) {
  ensureMigrationsTable(db);
  const rows = db
    .prepare("SELECT version, name FROM schema_migrations WHERE version > ? ORDER BY version DESC")
    .all(to);
  for (const r of rows) {
    const m = migrations.find((x) => x.version === r.version);
    if (!m) throw new Error(`no migration registered for version ${r.version}`);
    db.pragma("foreign_keys = OFF");
    db.transaction(() => {
      db.exec(m.down);
      db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(r.version);
    })();
    db.pragma("foreign_keys = ON");
  }
  return rows.map((r) => r.version);
}

export function appliedMigrations(db) {
  ensureMigrationsTable(db);
  return db
    .prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version")
    .all();
}