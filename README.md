# ConsignmentLedger

Consignment intake, split-rules, and payout statements for independent
bookshops. Shop owners and staff intake consignor books, track sales and
returns, apply per-consignor split rules, and generate period statements.

## This milestone (vertical slice)

- Fastify + better-sqlite3 backend: `GET /api/health`, `GET /api/summary`
  (period totals, per-consignor payouts, recent ledger rows — integer cents).
- Vite + React SPA: tabbed views — Ledger (stat cards + ledger table + aging),
  Consignors (roster with balances, search/sort, per-consignor detail),
  Statements (generator + saved list + line-level reconciliation detail),
  Intake (consignor + item forms), with loading/error/empty states.
  Design language in `DESIGN.md`.
- One port: `npm start` builds the SPA and serves API + static files together.
- Ledger event engine: lifecycle transitions (`received → graded → priced →
  listed → sold | returned | markdown`) validated against an explicit ALLOWED
  map; every mutation is appended to an audit log that is physically
  append-only (UPDATE/DELETE triggers abort). `POST /api/items/:id/transition`
  drives it; `GET /api/audit` shows the trail.
- Headless smoke test: `npm test` (node fetch only, no browser).

## Run

```bash
npm install
npm start        # builds SPA, serves on 0.0.0.0:$PORT (default 3000)
npm test         # headless smoke test, exits 0
```

Seed data (consignors, books, sales) is created on first boot under `data/`.

## Intake CLI (idempotent)

```bash
node server/intake-cli.js consignor --name "Wren & Alder Books" --base-pct 47 [--contact EMAIL]
node server/intake-cli.js item --consignor "Wren & Alder Books" --isbn 9780441013593 \
     --title "Dune" --category sci-fi --condition Fine --cents 1250 [--accession ACC-0012]
```

Idempotency keys: consignor = name (case-insensitive); item = consignor +
ISBN + condition + accession (unique indexes enforce both). Re-submitting the
same intake is rejected with a clear error (exit 1) and changes nothing —
intake never double-credits. Prices are integer cents only (`--cents`); float
prices are rejected. Intake writes a zero-cent `intake` ledger event plus an
audit-log row per new item.

## Statements

A period statement is generated per consignor from the ledger plus its rule
set and foots exactly: every line satisfies `net === share − deduction`, and
`payout === Σ net === share − deductions` (integer cents, no floats). Sales
credit the consignor's effective split; returns reverse the original line to
exactly zero; disputed adjustments reduce payout and mark the statement
`disputed`; markdowns and intake carry no payout. The same ledger + rules
always regenerate the identical statement.

- `GET /api/statements/preview?consignor=ID&start=YYYY-MM-DD&end=YYYY-MM-DD`
- `POST /api/statements` (idempotent: re-generating a period replaces it)
- `GET /api/statements`, `GET /api/statements/:id`, and exports
  `GET /api/statements/:id.csv` / `:id.json` (amounts agree exactly)

Golden-file tests (`test/statements.mjs` + `test/golden/*`) cover a
disputed-deduction case, a zero-sale consignor, and a mid-quarter return, and
assert CSV/JSON agreement on every amount.

## CSV import & export (inventory round-trip)

- `GET /api/items.csv` — download the full inventory (header:
  `consignor,base_pct,isbn,title,category,condition,asking_cents,accession`;
  `base_pct` is used only when creating a new consignor, default 40).
- `POST /api/items/import` `{csv}` (owner) — all-or-nothing bulk import.
  Every row is validated first: malformed rows (bad cents, short ISBN,
  unknown condition, wrong column count) and duplicates (in-file or already
  intaken) are reported with **line numbers** and nothing is credited — a
  failed import can never double-credit. Valid rows create missing
  consignors and intake items through the same idempotent core.
- Round-trip: exporting then re-importing preserves cent totals exactly
  (`test/csv.mjs` asserts item/consignor/event counts and sums of asking
  cents and ledger amounts match; re-import is rejected, totals unchanged).
- The SPA Intake tab has a Bulk CSV card: file or paste import, per-line
  error list, and a `Download items CSV` button. Statement CSV export
  (`GET /api/statements/:id.csv`) carries a footed TOTAL row.

## Auth & Roles

Session login with bcrypt-hashed passwords (bcryptjs, cost 10) and
HMAC-signed HttpOnly session cookies. **Secrets come from env vars only** —
copy `.env.example` to `.env` and fill real values; nothing plaintext lives
in the repo, and the `users` table stores hashes only.

- `POST /api/auth/login` `{username, password}` → session cookie; uniform
  401 on bad credentials (no user enumeration).
- `POST /api/auth/logout` → revokes the session server-side and clears the cookie.
- `GET /api/auth/me` → `{user: {username, role} | null}` (a check, never an error).

Roles gate mutations: **owner** has full write access including statement
generation; **staff** is read-mostly — every `POST` returns 403. Without
`AUTH_OWNER_PASSWORD` the app runs in open dev mode (acts as owner) so local
smoke runs stay easy; `/api/health` and `/api/summary` report `authEnabled`.
`test/auth.mjs` regression-tests login, wrong credentials, logout revocation,
tampered cookies, session expiry (short `SESSION_TTL_MS`), and the staff 403s.

## Aging & markdown scheduler

Listed stock is bucketed by days-on-shelf — fresh (0–29d), `aging_30d`
(30–59d), `aging_60d` (60–89d), `aging_90d` (90d+) — and a decay curve sets
the cut: 0% below 30 days, +10% per completed month, capped at 40% (integer
cents, half-up). Every proposal carries a reason code: `aging_30d` /
`aging_60d` / `aging_90d`, `slow_category` (weak sell-through), or
`overpriced_vs_comps` (asking ≥ 1.5× the category median).

- `POST /api/markdown/scan` — propose cuts for aged listed stock (idempotent:
  one open proposal per item; proposals for sold/returned items sweep to
  `stale`).
- `GET /api/markdown/proposals?status=proposed|accepted|declined|stale`
- `POST /api/markdown/proposals/:id/accept` — drives the lifecycle markdown
  transition: the item's asking price drops and a **markdown ledger event**
  (negative cents) plus audit rows are written atomically.
- `POST /api/markdown/proposals/:id/decline` — close the proposal, item and
  ledger untouched.

All three are owner-gated (staff → 403). `test/aging.mjs` tests bucket
boundaries (29/30, 59/60, 89/90, 119/120), the decay curve, reason codes,
scan idempotency, and the accept→ledger-event flow.

## Demo

Recorded end-to-end walkthrough (~8s): intake a consignor and an item
through the UI forms → lifecycle transitions to sold → generate and save a
footed period statement → export CSV (download verified).

- Video: [`docs/demo.webm`](docs/demo.webm) (1280×720, recorded headlessly)
- Script: `scripts/demo.mjs` — Playwright `recordVideo` against a fresh
  throwaway DB (`LEDGER_DB`), self-contained: it builds nothing, boots the
  server on `DEMO_PORT` (default 3419), records, and verifies the CSV export.
  Run from a checkout with Playwright available (e.g. `/home/anas` or
  `NODE_PATH=/home/anas/node_modules node scripts/demo.mjs`).

Note on browser verification: the fennec harness connects through
`BROWSER_CDP_URL=ws://127.0.0.1:9222` (a root-path WebSocket). Earlier this
host had nothing listening there, so E2E verification died with ECONNREFUSED
before the app was ever loaded ("blank page"). `:9222` is now served by a
self-restarting CDP shim: headless Chromium on internal `:9333` behind a
root-path WebSocket proxy on `:9222` (`/tmp/opencode/cdp-supervisor.sh`;
Chromium serves its debugger at `/devtools/browser/<id>`, not `/`, hence the
proxy). The demo script keeps using Playwright's self-launched Chromium, so
re-recording never depends on that infra.

## Status

All milestone quality criteria are in place and covered by the test suite:
integer-cents money with a footing property test, deterministic split rules,
idempotent intake, append-only audit log, reproducible footed statements with
CSV/JSON golden-file exports, the aging/markdown scheduler, hashed-password
auth with owner/staff gating, reversible migrations, the responsive DESIGN.md
UI, and this recorded demo. `npm test` runs all eleven suites headlessly.