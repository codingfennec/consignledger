// Headless smoke test: boots the server, checks API + SPA over plain node fetch.
// No browser dependency. Exits 0 on success, 1 on any failure.
import { spawn } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 4517;
const BASE = `http://127.0.0.1:${PORT}`;

const child = spawn(process.execPath, [join(root, "server", "index.js")], {
  cwd: root,
  env: { ...process.env, PORT: String(PORT) },
  stdio: ["ignore", "pipe", "pipe"],
});

let stderr = "";
child.stderr.on("data", (d) => (stderr += d.toString()));

function fail(msg) {
  console.error(`FAIL: ${msg}`);
  if (stderr) console.error(stderr.trim());
  child.kill("SIGTERM");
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
  console.log("SMOKE OK");
  process.exit(0);
} catch (err) {
  fail(String(err));
}