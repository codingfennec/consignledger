// Contract tests: drive a running server with curl over the REST surface —
// happy paths, validation errors, idempotent intake, and a full end-to-end
// flow (intake → transitions → footed statement). Headless, no browser.
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 4519;
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = mkdtempSync(join(tmpdir(), "contract-ledger-"));
const DB_PATH = join(tmp, "contract.db");

const child = spawn(process.execPath, [join(root, "server", "index.js")], {
  cwd: root,
  env: {
    ...process.env,
    PORT: String(PORT),
    LEDGER_DB: DB_PATH,
    // Auth is env-driven; tests supply their own secrets (never from the repo).
    SESSION_SECRET: "contract-test-secret",
    AUTH_OWNER_USERNAME: "owner",
    AUTH_OWNER_PASSWORD: "owner-pw",
    AUTH_STAFF_USERNAME: "staff",
    AUTH_STAFF_PASSWORD: "staff-pw",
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

// curl one request → { status, json, text, setCookie }
async function req(method, path, body, cookie) {
  const args = ["-s", "-D", "-", "-w", "\n%{http_code}", "-X", method];
  if (body !== undefined) args.push("-H", "content-type: application/json", "--data", JSON.stringify(body));
  if (cookie) args.push("-H", `cookie: ${cookie}`);
  args.push(`${BASE}${path}`);
  const { stdout } = await run("curl", args);
  // Response = headers + blank line + body + status line; keep body for parsing.
  const bodyStart = stdout.indexOf("\r\n\r\n") + 4;
  const idx = stdout.lastIndexOf("\n");
  const status = Number(stdout.slice(idx + 1));
  const text = stdout.slice(bodyStart, idx).trim();
  const headers = stdout.slice(0, stdout.indexOf("\r\n\r\n"));
  const setCookie = (headers.match(/^set-cookie:\s*([^;]+);/im) ?? [])[1] ?? null;
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON body (e.g. CSV) */ }
  return { status, json, text, setCookie };
}

function expect(res, status, label) {
  if (res.status !== status) fail(`${label} → ${res.status}, want ${status}: ${res.text.slice(0, 200)}`);
  console.log(`PASS ${label} → ${status}`);
}

try {
  // Wait for health.
  const deadline = Date.now() + 8000;
  let up = false;
  while (Date.now() < deadline) {
    try { if ((await req("GET", "/api/health")).status === 200) { up = true; break; } } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  if (!up) fail("server never became healthy");

  // Mutations are owner-gated: sign in first and carry the session cookie.
  const login = await req("POST", "/api/auth/login", { username: "owner", password: "owner-pw" });
  expect(login, 200, "POST /api/auth/login owner → 200");
  if (login.json?.user?.role !== "owner" || !login.setCookie) fail("login did not return owner session");
  const owner = login.setCookie;
  expect(await req("GET", "/api/auth/me", undefined, owner), 200, "GET /api/auth/me owner → 200");
  expect(await req("POST", "/api/statements", { consignorId: 1 }, undefined), 401, "POST /api/statements anonymous → 401");

  // --- Happy paths -------------------------------------------------------
  const roster = await req("GET", "/api/consignors");
  expect(roster, 200, "GET /api/consignors");
  if (!Array.isArray(roster.json?.consignors) || roster.json.consignors.length === 0) fail("consignor list empty");
  for (const c of roster.json.consignors) {
    if (!Number.isInteger(c.basePct) || !Number.isInteger(c.items)) fail(`consignor fields not integers: ${JSON.stringify(c)}`);
  }

  const items = await req("GET", "/api/items");
  expect(items, 200, "GET /api/items");
  if (!Array.isArray(items.json?.items) || items.json.items.length === 0) fail("item list empty");
  for (const it of items.json.items) {
    if (!Number.isInteger(it.askingCents) || !Number.isInteger(it.daysOnShelf)) fail(`item cents not integer: ${JSON.stringify(it)}`);
  }

  const listed = await req("GET", "/api/items?status=listed");
  expect(listed, 200, "GET /api/items?status=listed");
  if (listed.json.items.some((it) => it.status !== "listed")) fail("status filter leaked other statuses");

  const summary = await req("GET", "/api/summary");
  expect(summary, 200, "GET /api/summary");
  for (const key of ["consignors", "itemsOnShelf", "itemsSold", "grossCents", "payoutCents"]) {
    if (!Number.isInteger(summary.json.totals?.[key])) fail(`summary.totals.${key} not integer`);
  }

  const stmtList = await req("GET", "/api/statements");
  expect(stmtList, 200, "GET /api/statements");
  if (!Array.isArray(stmtList.json?.statements)) fail("statements list shape wrong");

  // --- Validation errors -------------------------------------------------
  expect(await req("GET", "/api/items?status=bogus"), 400, "GET /api/items?status=bogus → 400");
  expect(await req("POST", "/api/consignors", {}, owner), 400, "POST /api/consignors missing name → 400");
  expect(await req("POST", "/api/consignors", { name: "Bad Pct", basePct: 150 }, owner), 400, "POST /api/consignors basePct=150 → 400");
  expect(await req("GET", "/api/nope"), 404, "GET /api/nope → 404 JSON");

  // Duplicate consignor → 409 (idempotent no-op, nothing credited).
  const existing = roster.json.consignors[0].name;
  expect(await req("POST", "/api/consignors", { name: existing, basePct: 50 }, owner), 409, `POST duplicate consignor "${existing}" → 409`);

  // --- End-to-end flow: intake → lifecycle → footed statement ------------
  const consignor = await req("POST", "/api/consignors", { name: "Fern & Fold Books", basePct: 50 }, owner);
  expect(consignor, 201, "POST /api/consignors happy path → 201");
  const cid = consignor.json?.consignorId;
  if (!Number.isInteger(cid)) fail("consignorId missing");

  const intakeBody = {
    consignor: "Fern & Fold Books",
    isbn: "978-1-2345-6701-2",
    title: "The Contract Handbook",
    category: "manuals",
    condition: "Very Good",
    askingCents: 2500,
    accession: "FF-001",
  };
  const intake = await req("POST", "/api/items", intakeBody, owner);
  expect(intake, 201, "POST /api/items happy path → 201");
  const itemId = intake.json?.itemId;
  if (!Number.isInteger(itemId)) fail("itemId missing");

  // Idempotency: re-submitting the same key → 409, never double-credits.
  expect(await req("POST", "/api/items", intakeBody, owner), 409, "POST duplicate item key → 409");
  const recount = await req("GET", "/api/items?limit=200");
  const dupes = recount.json.items.filter((it) => it.isbn === "9781234567012").length;
  if (dupes !== 1) fail(`duplicate intake credited ${dupes} items, want 1`);

  // Item validation errors.
  expect(await req("POST", "/api/items", { ...intakeBody, accession: "FF-002", isbn: "123" }, owner), 400, "POST item bad isbn → 400");
  expect(await req("POST", "/api/items", { ...intakeBody, accession: "FF-003", consignor: "Nobody" }, owner), 400, "POST item unknown consignor → 400");

  // Lifecycle: received → graded → priced → listed → sold (2000c).
  for (const [to, extra] of [["graded", {}], ["priced", {}], ["listed", {}], ["sold", { amountCents: 2000 }]]) {
    const r = await req("POST", `/api/items/${itemId}/transition`, { to, ...extra }, owner);
    expect(r, 200, `transition → ${to}`);
  }
  expect(await req("POST", `/api/items/${itemId}/transition`, { to: "graded" }, owner), 400, "illegal transition sold → graded → 400");

  // Generate a period statement for today; it must foot exactly.
  const today = new Date().toISOString().slice(0, 10);
  const generated = await req("POST", "/api/statements", { consignorId: cid, periodStart: today, periodEnd: today }, owner);
  expect(generated, 200, "POST /api/statements generate → 200");
  const st = generated.json?.statement;
  if (!st) fail("generated statement missing");
  const t = st.totals;
  if (st.lines.length !== 1 || t.payoutCents !== 1000 || t.grossCents !== 2000) {
    fail(`statement not as expected (50% of 2000c = 1000c): ${JSON.stringify(t)}`);
  }
  for (const l of st.lines) {
    if (l.netCents !== l.shareCents - l.deductionCents) fail(`line does not foot: ${JSON.stringify(l)}`);
  }

  // Persisted statement round-trip + exports agree on amounts.
  const sid = generated.json.id;
  const fetched = await req("GET", `/api/statements/${sid}`);
  expect(fetched, 200, `GET /api/statements/${sid}`);
  if (fetched.json.statement.totals.payoutCents !== t.payoutCents) fail("refetched statement disagrees");
  expect(await req("GET", `/api/statements/${sid}.csv`), 200, "GET statement CSV export");
  const jsonExport = await req("GET", `/api/statements/${sid}.json`);
  expect(jsonExport, 200, "GET statement JSON export");
  if (jsonExport.json.totals.payoutCents !== t.payoutCents) fail("JSON export disagrees with statement");

  // Statement validation errors.
  expect(await req("GET", "/api/statements/preview"), 400, "GET statements/preview without consignor → 400");
  expect(await req("POST", "/api/statements", { consignorId: "abc" }, owner), 400, "POST statements bad consignorId → 400");
  expect(await req("GET", "/api/statements/999999"), 404, "GET missing statement → 404");

  // --- Inventory CSV export + import (round-trip surface) ------------------
  const itemsCsv = await req("GET", "/api/items.csv");
  expect(itemsCsv, 200, "GET /api/items.csv");
  if (!itemsCsv.text.startsWith("consignor,base_pct,isbn,title")) fail("items.csv missing expected header");

  // Malformed rows → 400 with line numbers; nothing is credited.
  const csvHeader = "consignor,base_pct,isbn,title,category,condition,asking_cents,accession";
  const badCsv = await req("POST", "/api/items/import", { csv: `${csvHeader}\nNobody,50,123,X,manuals,Fine,1.5,` }, owner);
  expect(badCsv, 400, "POST /api/items/import malformed → 400");
  if (!badCsv.json?.errors?.some((e) => e.line === 2)) fail("import errors missing line numbers");
  const recount2 = await req("GET", "/api/items?limit=200");
  if (recount2.json.items.some((it) => it.isbn === "123")) fail("malformed import credited a row");

  // Valid import → 201; re-import of the same rows → 400 duplicates, no double-credit.
  const goodCsv = `${csvHeader}\nFern & Fold Books,50,9781234567029,The CSV Companion,manuals,Good,1500,FF-CSV`;
  const imported = await req("POST", "/api/items/import", { csv: goodCsv }, owner);
  expect(imported, 201, "POST /api/items/import valid → 201");
  if (imported.json?.itemsCreated !== 1) fail(`import created ${imported.json?.itemsCreated} items, want 1`);
  expect(await req("POST", "/api/items/import", { csv: goodCsv }, owner), 400, "POST re-import duplicate rows → 400");
  const afterDup = await req("GET", "/api/items?limit=200");
  if (afterDup.json.items.filter((it) => it.isbn === "9781234567029").length !== 1) fail("duplicate import double-credited");

  // Staff is read-mostly: import is owner-gated.
  const staff = await req("POST", "/api/auth/login", { username: "staff", password: "staff-pw" });
  expect(await req("POST", "/api/items/import", { csv: goodCsv }, staff.setCookie), 403, "POST /api/items/import staff → 403");

  // Exported CSV carries the imported row (round-trip: export → re-import is a no-op).
  const csvBack = await req("GET", "/api/items.csv");
  if (!csvBack.text.includes("9781234567029")) fail("items.csv export missing imported row");

  child.kill("SIGTERM");
  rmSync(tmp, { recursive: true, force: true });
  console.log("CONTRACT OK");
  process.exit(0);
} catch (err) {
  fail(String(err));
}