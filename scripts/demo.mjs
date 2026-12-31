// ConsignmentLedger — end-to-end demo recording (docs/demo.webm).
//
// Drives the real SPA in headless Chromium (Playwright, recordVideo) through
// the core flow: intake a consignor + item (UI forms) → drive the item to
// sold via the lifecycle API → generate a period statement (UI) → save →
// export CSV (download verified). Runs against a fresh throwaway DB
// (LEDGER_DB), so it is repeatable and never touches repo data.
//
// Requires Playwright + Chromium. Run from /home/anas (where
// node_modules/playwright lives) or with NODE_PATH=/home/anas/node_modules:
//
//   node scripts/demo.mjs            # records docs/demo.webm
//   DEMO_PORT=3419 node scripts/demo.mjs
//
// CDP :9222 (a pre-existing debug browser) is NOT required: Playwright
// launches its own headless Chromium, which is the documented fallback for
// the blocked CDP endpoint.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, copyFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.DEMO_PORT) || 3419;
const BASE = `http://127.0.0.1:${PORT}`;
const DB = process.env.DEMO_DB ?? "/tmp/opencode/consignledger-demo.db";
const OUT = join(root, "docs", "demo.webm");

// Playwright may live in /home/anas/node_modules; fall back to it if the
// local resolution fails.
let chromium;
try {
  ({ chromium } = await import("playwright"));
} catch {
  ({ chromium } = await import("/home/anas/node_modules/playwright/index.mjs"));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch {}
    await sleep(250);
  }
  throw new Error("server never became healthy");
}

// --- start server on a fresh DB -------------------------------------------
let browser;
rmSync(DB, { force: true });
for (const suffix of ["-wal", "-shm"]) rmSync(DB + suffix, { force: true });
const server = spawn("node", [join(root, "server", "index.js")], {
  cwd: root,
  env: { ...process.env, PORT: String(PORT), LEDGER_DB: DB },
  stdio: "ignore",
});
try {
  await waitForServer();

  // --- record -------------------------------------------------------------
  const videoDir = "/tmp/opencode/consignledger-demo-video";
  mkdirSync(videoDir, { recursive: true });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    recordVideo: { dir: videoDir, size: { width: 1280, height: 720 } },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);

  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForSelector(".ledger tbody tr");
  await sleep(1200);

  // Intake tab: consignor + item forms.
  await page.getByRole("button", { name: "Intake" }).click();
  await page.fill('input[placeholder="e.g. Marisol Ortega"]', "Demo Poetry Society");
  await page.fill('input[placeholder="email or phone"]', "demo@poetrysociety.example");
  await page.fill('input[type="number"]', "55");
  await page.getByRole("button", { name: "Intake consignor" }).click();
  await page.waitForSelector(".notice-ok", { timeout: 10000 });
  await sleep(800);

  const itemConsignor = page.locator('select').filter({ has: page.locator('option:text("Demo Poetry Society")') }).first();
  await itemConsignor.selectOption({ label: "Demo Poetry Society" });
  await page.fill('input[placeholder="978…"]', "9781912445019");
  await page.fill('input[placeholder="Book title"]', "The Fern Almanac");
  await page.selectOption('select >> nth=1', { label: "poetry" });
  await page.fill('input[placeholder="12.50"]', "18.00");
  await page.fill('input[placeholder="shop accession no."]', "DEMO-0001");
  await page.getByRole("button", { name: "Intake item" }).click();
  await page.waitForSelector(".notice-ok", { timeout: 10000 });
  await sleep(900);

  // Drive the demo item through the lifecycle to sold via the API (the UI
  // ledger view shows the resulting events).
  const itemId = await page.evaluate(async (base) => {
    const res = await fetch(`${base}/api/items?limit=500`);
    const items = (await res.json()).items ?? [];
    const item = items.find((i) => i.isbn === "9781912445019" && i.title === "The Fern Almanac");
    if (!item) throw new Error("demo item not found");
    for (const to of ["graded", "priced", "listed", "sold"]) {
      const body = to === "sold" ? { to, amountCents: 1450 } : { to };
      const r = await fetch(`${base}/api/items/${item.id}/transition`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error(`transition to ${to} failed: ${r.status}`);
    }
    return item.id;
  }, BASE);
  void itemId;
  await sleep(600);

  // Statements tab: generate for the demo consignor, save, export CSV.
  await page.getByRole("button", { name: "Statements" }).click();
  await page.waitForSelector(".stmt-form select");
  const stmtConsignor = page.locator(".stmt-form select");
  await stmtConsignor.selectOption({ label: "Demo Poetry Society" });
  await page.getByRole("button", { name: "Generate" }).click();
  await page.waitForSelector(".stmt-meta", { timeout: 10000 });
  await page.waitForSelector(".stmt-lines tbody tr, .table-card table tbody tr");
  await sleep(900);
  await page.getByRole("button", { name: /Save statement/ }).click();
  await page.waitForSelector('a[href$=".csv"]', { timeout: 10000 });
  await sleep(700);

  const download = page.waitForEvent("download");
  await page.click('a[href$=".csv"]');
  const dl = await download;
  const path = await dl.path();
  if (!path || !existsSync(path)) throw new Error("CSV download failed");

  await sleep(1000);
  await context.close();
  const videoPath = await page.video().path();
  mkdirSync(dirname(OUT), { recursive: true });
  copyFileSync(videoPath, OUT);
  console.log(`Demo recorded → ${OUT} (CSV export verified: ${dl.suggestedFilename()})`);
} finally {
  server.kill("SIGTERM");
  await browser?.close?.().catch(() => {});
}