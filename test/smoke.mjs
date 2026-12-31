// Headless smoke test: boots the server against a throwaway DB, checks API +
// SPA over plain node fetch. No browser dependency. Exits 0 on success, 1 on failure.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 4517;
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = mkdtempSync(join(tmpdir(), "smoke-ledger-"));
const DB_PATH = join(tmp, "smoke.db");

const child = spawn(process.execPath, [join(root, "server", "index.js")], {
  cwd: root,
  env: {
    ...process.env,
    PORT: String(PORT),
    LEDGER_DB: DB_PATH,
    SESSION_SECRET: "smoke-test-secret",
    AUTH_OWNER_USERNAME: "owner",
    AUTH_OWNER_PASSWORD: "owner-pw",
  },
  stdio: ["ignore", "pipe", "pipe"],
});

let stderr = "";
child.stderr.on("data", (d) => (stderr += d.toString()));

function fail(msg) {
  console.error(`FAIL: ${msg}`);
  if (stderr) console.error(stderr.trim());
  child.kill("SIGTERM");
  rmSync(tmp, { recursive: true, force: true });
  process.exit(1);
}

async function waitForHealth(timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return res;
    } catch { /* server not up yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  return null;
}

try {
  const health = await waitForHealth();
  if (!health) fail("server never became healthy");

  const healthBody = await health.json();
  if (healthBody.ok !== true || healthBody.service !== "consignment-ledger") {
    fail(`/api/health payload unexpected: ${JSON.stringify(healthBody)}`);
  }
  console.log("PASS /api/health → 200 JSON { ok: true }");

  const summary = await fetch(`${BASE}/api/summary`);
  if (summary.status !== 200) fail(`/api/summary returned ${summary.status}`);
  const data = await summary.json();
  const t = data.totals;
  for (const key of ["consignors", "itemsOnShelf", "itemsSold", "grossCents", "payoutCents"]) {
    if (!Number.isInteger(t[key])) fail(`summary.totals.${key} is not an integer: ${t[key]}`);
  }
  if (!Array.isArray(data.recent) || data.recent.length === 0) fail("summary.recent is empty");
  console.log(`PASS /api/summary → integers, ${data.recent.length} ledger rows`);

  // Mutations are owner-gated: sign in and carry the session cookie.
  const login = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "owner", password: "owner-pw" }),
  });
  if (login.status !== 200) fail(`login returned ${login.status}`);
  const cookie = (login.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  if (!cookie) fail("login did not set a session cookie");
  console.log("PASS POST /api/auth/login → session cookie");

  // Lifecycle transition API: a listed item sells (201-free 200 JSON), an
  // illegal transition is rejected with 400, and the audit trail records both.
  const reader = new Database(DB_PATH, { readonly: true });
  const listedId = reader.prepare("SELECT id FROM items WHERE status = 'listed' LIMIT 1").get().id;
  reader.close();
  const sold = await fetch(`${BASE}/api/items/${listedId}/transition`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ to: "sold", amountCents: 750, note: "smoke sale" }),
  });
  if (sold.status !== 200) fail(`transition sold returned ${sold.status}`);
  const soldBody = await sold.json();
  if (!soldBody.ok || soldBody.from !== "listed" || soldBody.to !== "sold" || !soldBody.eventId || !soldBody.auditId) {
    fail(`transition response unexpected: ${JSON.stringify(soldBody)}`);
  }
  console.log("PASS POST /api/items/:id/transition listed → sold");
  const bad = await fetch(`${BASE}/api/items/${listedId}/transition`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ to: "graded" }),
  });
  const badBody = await bad.json();
  if (bad.status !== 400 || !/illegal transition/i.test(badBody.error ?? "")) {
    fail(`illegal transition not rejected: ${bad.status} ${JSON.stringify(badBody)}`);
  }
  console.log("PASS illegal transition → 400 with reason");
  const audit = await fetch(`${BASE}/api/audit?limit=50`);
  const auditBody = await audit.json();
  const row = auditBody.entries.find((e) => e.action === "transition.sold" && e.entity_id === listedId);
  if (!row || row.amount_cents !== 750) fail("audit trail missing the sale transition row");
  console.log("PASS /api/audit → append-only trail records the mutation");

  const page = await fetch(`${BASE}/`);
  if (page.status !== 200) fail(`SPA returned ${page.status}`);
  const html = await page.text();
  if (!html.includes('id="root"') || !html.includes("ConsignmentLedger")) {
    fail("SPA HTML missing root mount or title");
  }
  console.log("PASS SPA served on same port");

  const deep = await fetch(`${BASE}/some/spa/route`);
  if (deep.status !== 200 || !(await deep.text()).includes('id="root"')) {
    fail("SPA fallback route did not serve index.html");
  }
  console.log("PASS SPA fallback route");

  child.kill("SIGTERM");
  rmSync(tmp, { recursive: true, force: true });
  console.log("SMOKE OK");
  process.exit(0);
} catch (err) {
  fail(String(err));
}