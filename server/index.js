// Fastify entrypoint: JSON API + static SPA on one port.
import Fastify from "fastify";
import fastStatic from "@fastify/static";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "./db.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT) || 3000;

const db = openDb();
const app = Fastify({ logger: false });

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

// Payout policy for this slice: per line, round half up to the nearest cent.
// (The full goal formalizes this as an explicit rounding policy + property test.)
const payoutCents = (gross, pct) => Math.round((gross * pct) / 100);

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

  const today = Date.now();
  const daysSince = (d) => Math.max(0, Math.floor((today - new Date(d + "T00:00:00Z").getTime()) / 86400000));

  const enriched = items.map((it) => ({
    id: it.id,
    isbn: it.isbn,
    title: it.title,
    condition: it.condition,
    status: it.status,
    askingCents: it.asking_cents,
    soldCents: it.sold_cents,
    consignor: it.consignor,
    basePct: it.base_pct,
    daysOnShelf: daysSince(it.received_at),
  }));

  const sold = enriched.filter((it) => it.status === "sold");
  const onShelf = enriched.filter((it) => it.status === "on_shelf");

  const byConsignor = consignors.map((c) => {
    const mine = items.filter((it) => it.consignor === c.name);
    const soldMine = mine.filter((it) => it.status === "sold");
    const grossCents = soldMine.reduce((s, it) => s + it.sold_cents, 0);
    return {
      name: c.name,
      basePct: c.base_pct,
      items: mine.length,
      onShelf: mine.filter((it) => it.status === "on_shelf").length,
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