// Auth regression tests: login/logout, session expiry, role gating, and
// "no plaintext secrets" guarantees. Boots throwaway servers on plain node
// fetch. Headless, no browser. Exits 0 on success, 1 on failure.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(join(tmpdir(), "auth-ledger-"));
const PORT = 4521;
const SHORT_PORT = 4522;
const BASE = `http://127.0.0.1:${PORT}`;
const SHORT_BASE = `http://127.0.0.1:${SHORT_PORT}`;
const DB_PATH = join(tmp, "auth.db");
const SHORT_DB = join(tmp, "auth-short.db");

const authEnv = {
  SESSION_SECRET: "auth-test-secret",
  AUTH_OWNER_USERNAME: "owner",
  AUTH_OWNER_PASSWORD: "owner-pw-42",
  AUTH_STAFF_USERNAME: "staff",
  AUTH_STAFF_PASSWORD: "staff-pw-7",
};

const servers = [];
function boot(port, dbPath, extraEnv = {}) {
  const child = spawn(process.execPath, [join(root, "server", "index.js")], {
    cwd: root,
    env: { ...process.env, PORT: String(port), LEDGER_DB: dbPath, ...authEnv, ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr.on("data", () => {});
  servers.push(child);
  return child;
}

function fail(msg) {
  console.error(`FAIL: ${msg}`);
  for (const c of servers) c.kill("SIGTERM");
  rmSync(tmp, { recursive: true, force: true });
  process.exit(1);
}

async function waitUp(base) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try { if ((await fetch(`${base}/api/health`)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  fail("server never became healthy");
}

// fetch wrapper that carries an optional session cookie string.
async function req(base, method, path, body, cookie) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (cookie) headers.cookie = cookie;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, json, setCookie };
}

function expect(res, status, label) {
  if (res.status !== status) fail(`${label} → ${res.status}, want ${status}: ${JSON.stringify(res.json ?? res.status)}`);
  console.log(`PASS ${label} → ${status}`);
}

const today = new Date().toISOString().slice(0, 10);
boot(PORT, DB_PATH);
boot(SHORT_PORT, SHORT_DB, { SESSION_TTL_MS: "250" });
await waitUp(BASE);
await waitUp(SHORT_BASE);

try {
  // --- Unauthenticated access is refused -----------------------------------
  expect(await req(BASE, "POST", "/api/statements", { consignorId: 1, periodStart: today, periodEnd: today }), 401,
    "anonymous POST /api/statements → 401");
  expect(await req(BASE, "POST", "/api/items", { consignor: "x", isbn: "9781234567012", title: "T", category: "fiction", condition: "Good", askingCents: 500 }), 401,
    "anonymous POST /api/items → 401");
  expect(await req(BASE, "GET", "/api/auth/me"), 200, "anonymous GET /api/auth/me → 200");
  if ((await req(BASE, "GET", "/api/auth/me")).json?.user !== null) fail("anonymous me should report user null");

  // --- Bad credentials are refused (uniform 401, no enumeration) ------------
  expect(await req(BASE, "POST", "/api/auth/login", { username: "owner", password: "wrong" }), 401, "login wrong password → 401");
  expect(await req(BASE, "POST", "/api/auth/login", { username: "ghost", password: "owner-pw-42" }), 401, "login unknown user → 401");

  // --- Owner login: session, role, statement generation --------------------
  const owner = await req(BASE, "POST", "/api/auth/login", { username: "owner", password: "owner-pw-42" });
  expect(owner, 200, "owner login → 200");
  if (owner.json?.user?.role !== "owner" || !owner.setCookie) fail("owner login missing role or cookie");
  const ownerCookie = owner.setCookie;
  expect(await req(BASE, "GET", "/api/auth/me", undefined, ownerCookie), 200, "owner /api/auth/me → 200");

  const generated = await req(BASE, "POST", "/api/statements", { consignorId: 1, periodStart: today, periodEnd: today }, ownerCookie);
  expect(generated, 200, "owner POST /api/statements → 200");
  const t = generated.json?.statement?.totals;
  if (!t || t.payoutCents !== t.shareCents - t.deductionsCents) fail("owner-generated statement does not foot");

  // --- Staff: read-mostly — reads OK, every mutation blocked ----------------
  const staff = await req(BASE, "POST", "/api/auth/login", { username: "staff", password: "staff-pw-7" });
  expect(staff, 200, "staff login → 200");
  if (staff.json?.user?.role !== "staff") fail("staff login missing staff role");
  const staffCookie = staff.setCookie;
  expect(await req(BASE, "GET", "/api/statements/preview?consignor=1&start=" + today + "&end=" + today, undefined, staffCookie), 200, "staff reads statement preview → 200");
  expect(await req(BASE, "POST", "/api/statements", { consignorId: 1, periodStart: today, periodEnd: today }, staffCookie), 403, "staff POST /api/statements → 403");
  expect(await req(BASE, "POST", "/api/consignors", { name: "Staff Shop", basePct: 50 }, staffCookie), 403, "staff POST /api/consignors → 403");
  expect(await req(BASE, "POST", "/api/items/1/transition", { to: "graded" }, staffCookie), 403, "staff POST transition → 403");

  // --- Tampered session cookie is rejected ----------------------------------
  const tampered = ownerCookie.replace(/^[^.]+\./, "e30."); // forged payload, bad signature
  expect(await req(BASE, "POST", "/api/statements", { consignorId: 1, periodStart: today, periodEnd: today }, tampered), 401, "tampered cookie → 401");

  // --- Logout kills the session ---------------------------------------------
  expect(await req(BASE, "POST", "/api/auth/logout", undefined, ownerCookie), 200, "logout → 200");
  const afterLogout = await req(BASE, "GET", "/api/auth/me", undefined, ownerCookie);
  expect(afterLogout, 200, "after logout /api/auth/me → 200");
  if (afterLogout.json?.user !== null) fail("revoked session still reports a user");
  expect(await req(BASE, "POST", "/api/statements", { consignorId: 1, periodStart: today, periodEnd: today }, ownerCookie), 401, "after logout POST statement → 401");

  // --- Session expiry (250ms TTL server): valid now, dead shortly -----------
  const short = await req(SHORT_BASE, "POST", "/api/auth/login", { username: "owner", password: "owner-pw-42" });
  expect(short, 200, "short-TTL login → 200");
  expect(await req(SHORT_BASE, "GET", "/api/auth/me", undefined, short.setCookie), 200, "short-TTL me before expiry → 200");
  await new Promise((r) => setTimeout(r, 500));
  const expired = await req(SHORT_BASE, "GET", "/api/auth/me", undefined, short.setCookie);
  expect(expired, 200, "expired session /api/auth/me → 200");
  if (expired.json?.user !== null) fail("expired session still reports a user");

  // --- No plaintext secrets: bcrypt hashes only, never the password ---------
  const db = new Database(DB_PATH, { readonly: true });
  const users = db.prepare("SELECT username, password_hash, role FROM users").all();
  db.close();
  if (users.length !== 2) fail(`expected 2 seeded users, got ${users.length}`);
  for (const u of users) {
    if (!/^\$2[aby]\$/.test(u.password_hash)) fail(`password not bcrypt-hashed: ${u.username}`);
    if (u.password_hash.includes("owner-pw-42") || u.password_hash.includes("staff-pw-7")) fail("plaintext password in users table");
  }
  console.log(`PASS users table holds bcrypt hashes only (${users.map((u) => u.role).join(", ")})`);

  for (const c of servers) c.kill("SIGTERM");
  rmSync(tmp, { recursive: true, force: true });
  console.log("AUTH OK");
  process.exit(0);
} catch (err) {
  fail(String(err));
}