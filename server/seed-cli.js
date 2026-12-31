// CLI: node server/seed.js — opens the DB (migrate + idempotent seed) and reports counts.
import { openDb } from "./db.js";

const db = openDb(process.env.DB_PATH);
const counts = {
  consignors: db.prepare("SELECT COUNT(*) n FROM consignors").get().n,
  items: db.prepare("SELECT COUNT(*) n FROM items").get().n,
  ledger_events: db.prepare("SELECT COUNT(*) n FROM ledger_events").get().n,
  split_rules: db.prepare("SELECT COUNT(*) n FROM split_rules").get().n,
  statements: db.prepare("SELECT COUNT(*) n FROM statements").get().n,
  audit_log: db.prepare("SELECT COUNT(*) n FROM audit_log").get().n,
};
console.log(JSON.stringify(counts));