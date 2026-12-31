// Auth: bcrypt-hashed passwords, HMAC-signed session cookies, env-only secrets.
//
// Configuration comes exclusively from environment variables — no plaintext
// secrets live in the repo. With AUTH_OWNER_PASSWORD unset the app runs in
// "open" dev mode (every request acts as owner) so local smoke runs stay easy;
// with it set, login is required and roles gate mutations:
//
//   SESSION_SECRET        HMAC key for session cookies (random per-process
//                         fallback with a warning if unset while auth is on)
//   AUTH_OWNER_USERNAME   default "owner"
//   AUTH_OWNER_PASSWORD   enables auth when set (bcrypt-hashed at startup)
//   AUTH_STAFF_USERNAME   default "staff"
//   AUTH_STAFF_PASSWORD   optional second account
//   SESSION_TTL_MS        session lifetime, default 8 hours
//
// Roles: owner = full write access incl. statement generation; staff =
// read-mostly (blocked from every mutation, statement generation included).
import crypto from "node:crypto";
import bcrypt from "bcryptjs";

const BCRYPT_ROUNDS = 10;
const COOKIE_NAME = "cl_session";

export const hashPassword = (password) => bcrypt.hashSync(password, BCRYPT_ROUNDS);
export const verifyPassword = (password, hash) => bcrypt.compareSync(password, hash);

export function loadAuthConfig(env = process.env) {
  const enabled = Boolean(env.AUTH_OWNER_PASSWORD);
  const ttlMs = Number(env.SESSION_TTL_MS) > 0 ? Number(env.SESSION_TTL_MS) : 8 * 3600 * 1000;
  let secret = env.SESSION_SECRET ?? "";
  if (enabled && !secret) {
    secret = crypto.randomBytes(32).toString("hex");
    console.warn("[auth] SESSION_SECRET unset — using a random per-process secret; sessions die on restart");
  }
  return {
    enabled,
    secret,
    ttlMs,
    owner: { username: env.AUTH_OWNER_USERNAME || "owner", password: env.AUTH_OWNER_PASSWORD ?? null },
    staff: { username: env.AUTH_STAFF_USERNAME || "staff", password: env.AUTH_STAFF_PASSWORD ?? null },
  };
}

// Upsert both accounts at startup so env changes take effect immediately.
// Only bcrypt hashes ever reach the database.
export function ensureAuthUsers(db, config) {
  if (!config.enabled) return;
  const now = new Date().toISOString();
  const upsert = db.prepare(
    `INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(username) DO UPDATE SET password_hash = excluded.password_hash`
  );
  for (const [role, account] of [["owner", config.owner], ["staff", config.staff]]) {
    if (!account.password) continue;
    upsert.run(account.username, hashPassword(account.password), role, now);
  }
}

// --- Session cookies: base64url(payload).hmac(payload), verified + exp-checked.

const sign = (data, secret) => crypto.createHmac("sha256", secret).update(data).digest("base64url");

function parseCookies(header) {
  const out = {};
  for (const part of (header ?? "").split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return out;
}

export function issueSessionCookie(user, config) {
  const payload = Buffer.from(
    JSON.stringify({ u: user.username, r: user.role, exp: Date.now() + config.ttlMs })
  ).toString("base64url");
  const value = `${payload}.${sign(payload, config.secret)}`;
  const maxAge = Math.max(1, Math.floor(config.ttlMs / 1000));
  return `${COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

export const clearSessionCookie = `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;

// Logout revocation: stateless HMAC cookies stay valid until expiry unless
// listed here. In-memory, per-process — entries are purged as they expire.
const revoked = new Map(); // cookie value → expiry ms

export function revokeSessionCookie(req, config) {
  const value = parseCookies(req.headers.cookie)[COOKIE_NAME];
  if (!value) return;
  const now = Date.now();
  for (const [v, exp] of revoked) if (exp < now) revoked.delete(v);
  revoked.set(value, now + config.ttlMs);
}

// Verify signature + expiry (and logout revocation); returns { username, role } or null.
export function readSessionUser(req, config) {
  const value = parseCookies(req.headers.cookie)[COOKIE_NAME];
  if (!value || revoked.has(value)) return null;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return null;
  const payload = value.slice(0, dot);
  const signature = value.slice(dot + 1);
  const expected = Buffer.from(sign(payload, config.secret));
  const got = Buffer.from(signature);
  if (got.length !== expected.length || !crypto.timingSafeEqual(got, expected)) return null;
  let session;
  try { session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); } catch { return null; }
  if (!session || typeof session.exp !== "number" || session.exp < Date.now()) return null;
  return { username: session.u, role: session.r };
}

// --- Role gate -------------------------------------------------------------

// PreHandler for owner-only mutations: 401 when signed out, 403 for staff.
// Must be async: Fastify sync hooks require a done() callback and hang if one
// is not called; async hooks that resolve to undefined continue the chain.
export function makeRequireOwner(config) {
  return async function requireOwner(req, reply) {
    if (!config.enabled) return; // open dev mode acts as owner
    const user = readSessionUser(req, config);
    if (!user) return reply.code(401).send({ error: "sign in required" });
    if (user.role !== "owner") return reply.code(403).send({ error: "owner role required for this action" });
  };
}

// Who acted (for audit actor fields): session username, or "dev" in open mode.
export const actorOf = (req, config) =>
  (config.enabled ? readSessionUser(req, config)?.username : "dev") ?? "api";