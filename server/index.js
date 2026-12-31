// Fastify entrypoint: JSON API + static SPA on one port.
import Fastify from "fastify";
import fastStatic from "@fastify/static";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "./db.js";
import { pctOf } from "../src/lib/money-core.js";
import { transitionItem, LedgerError, recentAudit } from "./ledger.js";
import { resolveConsignorSplit } from "./split-rules.js";
import { addConsignor, addIntakeItem, IntakeError, DuplicateIntakeError } from "./intake.js";
import { LIFECYCLE } from "./lifecycle.js";
import { buildStatement, assertFooted, persistStatement, statementToCSV, statementToJSON, StatementError } from "./statements.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT) || 3000;
// Tests point this at a throwaway DB so the dev ledger stays untouched.
const DB_PATH = process.env.LEDGER_DB ?? join(root, "data", "ledger.db");
const db = openDb(DB_PATH);
const app = Fastify({ logger: false });

// Lifecycle statuses that count as available stock (on shelf, incl. markdowns).
const ON_SHELF_STATUSES = new Set(["listed", "markdown"]);

const daysSince = (d) => Math.max(0, Math.floor((Date.now() - new Date(d + "T00:00:00Z").getTime()) / 86400000));

// Shared item JSON shape (camelCase, integer cents) for /api/summary + /api/items.
const toItemJson = (it) => ({
  id: it.id,
  isbn: it.isbn,
  title: it.title,
  condition: it.condition,
  status: it.status,
  askingCents: it.asking_cents,
  soldCents: it.sold_cents,
  consignor: it.consignor,
  daysOnShelf: daysSince(it.received_at),
});

// Intake errors map to contract codes: duplicates are 409 (no-op, nothing
// credited), validation failures are 400 with a clear reason.
function sendIntakeError(reply, err) {
  if (err instanceof DuplicateIntakeError) return reply.code(409).send({ error: err.message });
  if (err instanceof IntakeError) return reply.code(400).send({ error: err.message });
  throw err;
}

app.register(fastStatic, {
  root: join(root, "dist"),
  index: ["index.html"],
  preCompressed: false,
});

app.get("/api/health", async () => ({
  ok: true,
  service: "consignment-ledger",
  version: "0.1.0",
  time: new Date().toISOString(),
}));

// Payout policy lives in src/lib/money-core.js: per line, round half up.
const payoutCents = (gross, pct) => pctOf(gross, pct);

app.get("/api/summary", async () => {
  const consignors = db
    .prepare("SELECT id, name, base_pct FROM consignors ORDER BY name")
    .all();

  const items = db
    .prepare(
      `SELECT i.id, i.isbn, i.title, i.condition, i.status, i.asking_cents, i.sold_cents,
              i.received_at, i.sold_at, c.name AS consignor, c.base_pct
       FROM items i JOIN consignors c ON c.id = i.consignor_id
       ORDER BY i.received_at DESC`
    )
    .all();

  const enriched = items.map((it) => ({ ...toItemJson(it), basePct: it.base_pct }));

  const sold = enriched.filter((it) => it.status === "sold");
  const onShelf = enriched.filter((it) => ON_SHELF_STATUSES.has(it.status));

  const byConsignor = consignors.map((c) => {
    const mine = items.filter((it) => it.consignor === c.name);
    const soldMine = mine.filter((it) => it.status === "sold");
    const grossCents = soldMine.reduce((s, it) => s + it.sold_cents, 0);
    return {
      id: c.id,
      name: c.name,
      basePct: c.base_pct,
      items: mine.length,
      onShelf: mine.filter((it) => ON_SHELF_STATUSES.has(it.status)).length,
      grossCents,
      payoutCents: payoutCents(grossCents, c.base_pct),
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    totals: {
      consignors: consignors.length,
      itemsOnShelf: onShelf.length,
      itemsSold: sold.length,
      grossCents: sold.reduce((s, it) => s + it.soldCents, 0),
      payoutCents: byConsignor.reduce((s, c) => s + c.payoutCents, 0),
      avgDaysOnShelf: onShelf.length
        ? Math.round(onShelf.reduce((s, it) => s + it.daysOnShelf, 0) / onShelf.length)
        : 0,
    },
    byConsignor,
    recent: enriched.slice(0, 8),
  };
});

// --- Consignors & items: catalog reads + idempotent intake ---

// Consignor roster with item counts (money stays integer percent + cents).
app.get("/api/consignors", async () => {
  const rows = db
    .prepare(
      `SELECT c.id, c.name, c.base_pct, COUNT(i.id) AS item_count
         FROM consignors c LEFT JOIN items i ON i.consignor_id = c.id
        GROUP BY c.id ORDER BY c.name`
    )
    .all();
  return {
    consignors: rows.map((r) => ({ id: r.id, name: r.name, basePct: r.base_pct, items: r.item_count })),
  };
});

// Intake a consignor (idempotent key: name, case-insensitive). Duplicate → 409.
app.post("/api/consignors", async (req, reply) => {
  const body = req.body ?? {};
  try {
    const result = addConsignor(db, {
      name: body.name,
      contact: body.contact ?? null,
      basePct: body.basePct,
      actor: "api",
    });
    return reply.code(201).send(result);
  } catch (err) {
    return sendIntakeError(reply, err);
  }
});

// Item catalog (newest intake first). Optional ?status= lifecycle filter.
app.get("/api/items", async (req, reply) => {
  const status = typeof req.query.status === "string" && req.query.status ? req.query.status : null;
  if (status && !LIFECYCLE.includes(status)) {
    return reply.code(400).send({ error: `status must be one of ${LIFECYCLE.join("/")} (got "${status}")` });
  }
  const limit = Math.min(Math.max(Number(req.query.limit) || 25, 1), 200);
  const rows = db
    .prepare(
      `SELECT i.id, i.isbn, i.title, i.condition, i.status, i.asking_cents, i.sold_cents,
              i.received_at, c.name AS consignor
         FROM items i JOIN consignors c ON c.id = i.consignor_id
        ${status ? "WHERE i.status = ?" : ""}
        ORDER BY i.received_at DESC, i.id DESC
        LIMIT ?`
    )
    .all(...(status ? [status, limit] : [limit]));
  return { items: rows.map(toItemJson) };
});

// Intake one item (idempotent key: consignor + ISBN + condition + accession).
// Duplicate → 409, validation failure → 400; intake ledger event is zero-cent.
app.post("/api/items", async (req, reply) => {
  const body = req.body ?? {};
  try {
    const result = addIntakeItem(db, {
      consignor: body.consignor,
      isbn: body.isbn,
      title: body.title,
      category: body.category,
      condition: body.condition,
      askingCents: body.askingCents,
      accession: body.accession ?? "",
      actor: "api",
    });
    return reply.code(201).send(result);
  } catch (err) {
    return sendIntakeError(reply, err);
  }
});

// Lifecycle transition: validate + mutate item, append ledger event and
// audit row atomically. Illegal transitions → 400 with a clear reason.
app.post("/api/items/:id/transition", async (req, reply) => {
  const body = req.body ?? {};
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return reply.code(400).send({ error: "item id must be an integer" });
  try {
    const result = transitionItem(db, {
      itemId: id,
      to: body.to,
      amountCents: body.amountCents ?? null,
      askingCents: body.askingCents ?? null,
      note: body.note ?? null,
      actor: "api",
    });
    return { ok: true, ...result };
  } catch (err) {
    if (err instanceof LedgerError) return reply.code(400).send({ error: err.message });
    throw err;
  }
});

// Split-rules engine: effective split for a consignor + category (preview).
// Precedence is documented in server/split-rules.js; resolution is pure.
app.get("/api/split/resolve", async (req, reply) => {
  const consignorId = Number(req.query.consignor);
  const amountCents = Number(req.query.cents);
  if (!Number.isInteger(consignorId) || !Number.isInteger(amountCents) || amountCents < 0) {
    return reply.code(400).send({ error: "consignor must be an integer id and cents an integer >= 0" });
  }
  const consignor = db.prepare("SELECT id, base_pct FROM consignors WHERE id = ?").get(consignorId);
  if (!consignor) return reply.code(404).send({ error: `no consignor with id ${consignorId}` });
  const category = typeof req.query.category === "string" && req.query.category ? req.query.category : null;
  const resolution = resolveConsignorSplit(db, {
    consignorId,
    basePct: consignor.base_pct,
    category,
    amountCents,
  });
  return { consignor: { id: consignor.id, basePct: consignor.base_pct }, ...resolution };
});

// Recent audit trail (append-only log, newest first).
app.get("/api/audit", async (req) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 25, 1), 200);
  return { entries: recentAudit(db, limit) };
});

// --- Statements: period payout statements per consignor (derived from the
// ledger + rule set; footed exactly, reproducible — see server/statements.js) ---

function parsePeriod(query) {
  const start = typeof query.start === "string" ? query.start : "";
  const end = typeof query.end === "string" ? query.end : "";
  return { start, end };
}

// Preview (not persisted): build + foot a statement for a period.
app.get("/api/statements/preview", async (req, reply) => {
  const consignorId = Number(req.query.consignor);
  if (!Number.isInteger(consignorId)) return reply.code(400).send({ error: "consignor must be an integer id" });
  const { start, end } = parsePeriod(req.query);
  try {
    const statement = assertFooted(buildStatement(db, { consignorId, periodStart: start, periodEnd: end }));
    return { statement };
  } catch (err) {
    if (err instanceof StatementError) return reply.code(400).send({ error: err.message });
    throw err;
  }
});

// Persist a statement for a period (idempotent: re-generating replaces it).
app.post("/api/statements", async (req, reply) => {
  const body = req.body ?? {};
  const consignorId = Number(body.consignorId);
  if (!Number.isInteger(consignorId)) return reply.code(400).send({ error: "consignorId must be an integer" });
  try {
    const statement = assertFooted(buildStatement(db, {
      consignorId,
      periodStart: body.periodStart ?? "",
      periodEnd: body.periodEnd ?? "",
    }));
    const id = persistStatement(db, statement);
    return { ok: true, id, statement };
  } catch (err) {
    if (err instanceof StatementError) return reply.code(400).send({ error: err.message });
    throw err;
  }
});

// List persisted statements (newest first).
app.get("/api/statements", async () => {
  const rows = db
    .prepare(
      `SELECT s.id, s.period_start, s.period_end, s.status, s.gross_cents,
              s.deductions_cents, s.payout_cents, s.created_at, c.name AS consignor
         FROM statements s JOIN consignors c ON c.id = s.consignor_id
        ORDER BY s.id DESC`
    )
    .all();
  return { statements: rows };
});

// Fetch one persisted statement: regenerated from the ledger (source of
// truth) so it always foots, with its persistence metadata attached.
function loadStatement(id) {
  const row = db.prepare("SELECT * FROM statements WHERE id = ?").get(id);
  if (!row) return null;
  const statement = assertFooted(buildStatement(db, {
    consignorId: row.consignor_id,
    periodStart: row.period_start,
    periodEnd: row.period_end,
  }));
  return { id: row.id, status: row.status, createdAt: row.created_at, statement };
}

app.get("/api/statements/:id", async (req, reply) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return reply.code(400).send({ error: "statement id must be an integer" });
  const loaded = loadStatement(id);
  if (!loaded) return reply.code(404).send({ error: `no statement with id ${id}` });
  return loaded;
});

// Export the same statement as a CSV or JSON download (amounts agree exactly).
app.get("/api/statements/:id.csv", async (req, reply) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return reply.code(400).send({ error: "statement id must be an integer" });
  const loaded = loadStatement(id);
  if (!loaded) return reply.code(404).send({ error: `no statement with id ${id}` });
  return reply
    .type("text/csv; charset=utf-8")
    .header("content-disposition", `attachment; filename="statement-${id}.csv"`)
    .send(statementToCSV(loaded.statement));
});

app.get("/api/statements/:id.json", async (req, reply) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return reply.code(400).send({ error: "statement id must be an integer" });
  const loaded = loadStatement(id);
  if (!loaded) return reply.code(404).send({ error: `no statement with id ${id}` });
  return reply
    .type("application/json; charset=utf-8")
    .header("content-disposition", `attachment; filename="statement-${id}.json"`)
    .send(statementToJSON(loaded.statement));
});

// SPA fallback: any non-API GET serves index.html.
const indexHtml = readFileSync(join(root, "dist", "index.html"));
app.setNotFoundHandler((req, reply) => {
  if (req.url.startsWith("/api/")) {
    return reply.code(404).send({ error: "not found" });
  }
  return reply.type("text/html").send(indexHtml);
});

app.listen({ port: PORT, host: "0.0.0.0" }).then(() => {
  app.log.info(`consignment-ledger listening on 0.0.0.0:${PORT}`);
});