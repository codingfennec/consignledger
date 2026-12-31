// CLI: node server/migrate.js up|down|status   (DB_PATH env overrides location)
import { migrateUp, migrateDown, appliedMigrations } from "./db.js";
import { openDb } from "./db.js";
import { join } from "node:path";

const cmd = process.argv[2] || "status";
const dbPath = process.env.DB_PATH || join(process.cwd(), "data", "ledger.db");

if (cmd === "status") {
  const db = openDb(dbPath);
  console.table(appliedMigrations(db));
  process.exit(0);
}

// up/down operate without auto-seed so migrations stay isolated.
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
mkdirSync(dirname(dbPath), { recursive: true });
const db = new Database(dbPath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

if (cmd === "up") {
  const applied = migrateUp(db);
  console.log(applied.length ? `applied: ${applied.join(", ")}` : "already up to date");
} else if (cmd === "down") {
  const reverted = migrateDown(db, Number(process.env.TO) || 0);
  console.log(reverted.length ? `reverted: ${reverted.join(", ")}` : "nothing to revert");
} else {
  console.error(`unknown command: ${cmd} (use up|down|status)`);
  process.exit(1);
}