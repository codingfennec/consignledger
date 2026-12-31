# ConsignmentLedger — workspace guide

Consignment intake, split-rules, and payout statements for independent
bookshops. Vertical slice: Fastify + better-sqlite3 API, Vite + React SPA,
one port, integer-cents money everywhere.

## Stack

- **Backend:** Fastify 5 + better-sqlite3 (WAL, file at `data/ledger.db`, gitignored).
  Tables: `consignors`, `items`, `ledger_events`, `split_rules`, `statements`,
  `statement_lines`, `audit_log` (+ `schema_migrations`). All money INTEGER cents.
- **Frontend:** Vite 7 + React 19, fonts bundled via `@fontsource-variable/*`.
- **Serving:** `npm start` builds the SPA (`vite build` → `dist/`) and Fastify
  serves `dist/` + `/api/*` on `0.0.0.0:$PORT` (default 3000). `allowedHosts: true`.
- **Tests:** `npm test` runs schema/money/intake/ledger/split-rules/statements/
  aging + `test/contract.mjs` (curl-based REST contract tests against a live
  server) + `test/smoke.mjs` — pure node, zero browser.

## Folder map

```
server/migrations.js  ordered reversible migrations (up/down), INTEGER cents;
                      v5 rebuilds items with lifecycle status vocabulary +
                      append-only audit_log triggers
server/db.js          openDb + idempotent migrateUp/migrateDown runner (FKs
                      toggled off around each migration for table rebuilds)
server/auth.js        bcrypt password hashing + HMAC session cookies + owner/staff
                      role gate (async preHandler); secrets env-only (.env.example);
                      open dev mode (acts as owner) when AUTH_OWNER_PASSWORD unset
server/seed.js        idempotent seed: 8 consignors, ~200 items, edge cases
server/migrate.js     CLI: migrate up|down|status
server/seed-cli.js    CLI: seed + report counts
server/intake.js      idempotent intake core: consignor + item keys, duplicate errors
server/intake-cli.js  CLI: consignor/item intake (--cents integer), duplicate → exit 1
server/csv.js         quote-aware CSV parser (physical line numbers per record)
                      + RFC-4180 serializer (csvCell/toCSV); shared by
                      statements export and inventory import/export
server/csv-import.js  inventory CSV import/export: parseItemsCsv (all rows
                      validated, errors carry line numbers), importItemsCsv
                      (all-or-nothing, creates missing consignors, routes rows
                      through the idempotent intake core), itemsToCSV export
                      (same header import accepts → exact round-trip)
server/lifecycle.js   pure state machine: received→graded→priced→listed→
                      sold|returned|markdown (markdown re-lists, sold→returned,
                      returned terminal); ALLOWED map + canTransition
server/ledger.js      transition engine: validates transitions, atomic status
                      update + ledger event + audit row; IllegalTransitionError
server/split-rules.js split-rules engine: effectiveSplit (pure) resolves base %
                      → category override → priority desc → id asc; typed
                      deductions (damage/handling/returns) capped at share;
                      rulesForConsignor + resolveConsignorSplit read the DB
server/statements.js   period statement generator: reconcile ledger events +
                      rules into footed lines (sale/return/adjustment; markdown
                      + intake excluded); footing identities; CSV/JSON export;
                      idempotent persistence into statements/statement_lines
server/aging.js        pure aging scheduler: days-on-shelf buckets (fresh /
                      aging_30d / aging_60d / aging_90d, contiguous half-open),
                      decay curve (0% <30d, +10%/month, cap 40%), reason codes
                      (aging_*, slow_category, overpriced_vs_comps), category
                      comps (median asking) + sell-through stats
server/aging-store.js  proposal persistence: scan (idempotent via partial
                      unique index, stale sweep), accept (drives the lifecycle
                      markdown transition → markdown ledger event + audit rows),
                      decline (no ledger effect)
server/index.js       Fastify: /api/health, /api/summary, GET+POST
                      /api/consignors, GET+POST /api/items (idempotent intake:
                      duplicate → 409, validation → 400), GET /api/items.csv +
                      POST /api/items/import (owner; 400 with per-line errors),
                      POST /api/items/:id/transition, GET /api/audit, GET
                      /api/split/resolve, statement routes (preview/POST/list/
                      :id/:id.csv/:id.json), markdown routes (scan/proposals/
                      accept/decline), static SPA
src/main.jsx          entry; imports Fraunces/Inter variable fonts
src/App.jsx           layout + loading/error/empty/data states; loads
                      /api/summary + /api/consignors + /api/items in parallel
src/api.js            fetch wrappers: summary, consignors, items (limitable),
                      statement preview/save/list/detail, intake writes,
                      CSV import (importItemsCsv → err.rowErrors) + items.csv
                      download URL, auth
src/lib/money-core.js pure split math: pctOf/splitPayout/applyDeduction/
                      resolveRule/computeLine/sumLines — integer cents only,
                      half-up rounding policy documented in the module header
src/components/       ConsignorsView (roster + balances + detail),
                      StatementsView + StatementLines (generator, saved list,
                      line-level reconciliation), IntakeView (consignor + item
                      forms), StatCards, LedgerTable, AgingPanel; tabbed nav
                      in App.jsx (Ledger / Consignors / Statements / Intake)
src/lib/money.js      cents → display formatting + dollarsToCents (integer
                      string parsing, never floats)
src/styles.css        design system tokens per DESIGN.md
test/schema.mjs       migration idempotency, schema shape, cent types, seed edges
test/money.mjs        money-core unit tests + property test (sum(lines)==total)
test/intake.mjs       intake idempotency: duplicate rejection, no double-credit, CLI e2e
test/ledger.mjs       lifecycle matrix, illegal-transition rejection (atomic
                      no-op), audit rows per mutation, append-only triggers
test/split-rules.mjs  engine tests: override precedence, deductions by type,
                      determinism, purity, DB-backed resolution vs seed
test/statements.mjs   golden-file tests (disputed-deduction, zero-sale,
                      mid-quarter-return) + footing + CSV/JSON agreement
test/aging.mjs        bucket boundaries (29/30, 59/60, 89/90, 119/120), decay
                      curve, reason codes, scan idempotency + stale sweep,
                      accept → markdown ledger event, decline → no ledger effect
test/auth.mjs         auth regression: login/logout, wrong credentials, tampered
                      cookie, session expiry (short SESSION_TTL_MS), staff 403 on
                      mutations, bcrypt-hash-only storage
test/golden/          byte-stable golden JSON + CSV per case (fixed dates)
test/contract.mjs     curl-based REST contract tests vs a live server: happy
                      paths, validation errors (400), duplicates (409), and a
                      full e2e flow (intake → lifecycle → footed statement)
test/smoke.mjs        headless boot + endpoint assertions
scripts/demo.mjs      end-to-end demo recorder (Playwright recordVideo →
                      docs/demo.webm); boots the server on DEMO_PORT with a
                      fresh throwaway LEDGER_DB; verifies the CSV export
docs/demo.webm        recorded ~8s demo asset (intake → statement → export)
DESIGN.md             art direction: palette, type, ledger-table archetype, tone
```

## Conventions

- **Money:** INTEGER cents in DB and API (`*Cents` fields). UI formats to
  `$12.50`. Never floats. Payout policy: per line, round half up.
- **Intake:** idempotency keys enforced by unique indexes (migration v4):
  consignor name (case-insensitive) and consignor + ISBN + condition +
  accession. Duplicates are rejected with a clear error (CLI exit 1) and never
  double-credit; intake ledger events are zero-cent.
- **CSV:** inventory CSV header is `consignor,base_pct,isbn,title,category,
  condition,asking_cents,accession` (asking_cents = integer cents, base_pct
  only used when creating a new consignor, default 40). Import is
  all-or-nothing: every row is validated first and malformed rows / duplicates
  are reported with physical line numbers (`{errors:[{line,message}]}`, HTTP
  400); nothing is credited on failure. Export (`GET /api/items.csv`) uses the
  same header so export → re-import round-trips exactly (test/csv.mjs asserts
  cent totals); re-import is rejected, never double-credited. `server/csv.js`
  is the shared parser/serializer (also used by statement CSV export).
- **Lifecycle:** item status is `received → graded → priced → listed →
  sold | returned | markdown` (migration v5). Only transitions in
  `server/lifecycle.js` ALLOWED are legal; markdown re-lists, sold→returned
  is a refund, returned is terminal. `transitionItem` is atomic: status +
  ledger event (sale +cents / return −cents / markdown price cut) + one
  audit_log row. audit_log is append-only — DB triggers abort UPDATE/DELETE.
- **Split rules:** precedence is category override > consignor-base rule > base pct; then priority desc, then id asc. Typed deductions (damage/handling/returns) apply to the consignor share, capped at it, net clamped to 0. `server/split-rules.js` documents the order; resolution is pure.
- **Auth:** bcrypt hashes only in `users` (migration v6); HMAC-signed HttpOnly session cookies with `SESSION_SECRET` — env vars only, never in the repo (`.env.example`). Owner = all writes incl. statement generation; staff = read-mostly (403 on every POST). Logout revokes server-side; expired/tampered cookies are rejected. Open dev mode (acts as owner) when `AUTH_OWNER_PASSWORD` is unset, reported via `authEnabled` on `/api/health` + `/api/summary`; the SPA grants writes in dev mode too (matching the API). Gotcha: Fastify **sync** preHandlers must call `done()` or the request hangs — the role gate is async.
- **Statements:** a period statement is derived from the ledger + rule set and must foot exactly — per line `net === share − deduction`, and `payout === Σ net === share − deductions` (integer cents). Sales credit the effective split; returns reverse the line to zero; disputed adjustments reduce payout and mark the statement `disputed`; markdown/intake carry no payout. `assertFooted` guards every export/persist. CSV and JSON exports agree on amounts; golden files in `test/golden/` lock the shape (fixed dates → byte-stable).
- **Aging & markdowns:** listed stock is bucketed by days-on-shelf (fresh 0–29d, `aging_30d` 30–59, `aging_60d` 60–89, `aging_90d` 90+ — contiguous half-open buckets; boundary days land in the older bucket). Decay curve: 0% below 30d, +10% per completed month, capped at 40% (integer cents, half-up via `pctOf`). Proposals carry reason codes (`aging_*`; `slow_category` when a category has ≥3 items and <40% sold; `overpriced_vs_comps` when asking ≥ 1.5× the category median; primary precedence overpriced > aging > slow). A partial unique index allows one open proposal per item, so scans are idempotent; proposals for items that left `listed` sweep to `stale`. Accepting drives `transitionItem` → markdown (atomic ledger event + audit rows); declining touches nothing. All markdown routes are owner-gated.
- **Design:** follow `DESIGN.md` — warm paper/ink neutrals, single ledger-red
  accent (`#9a3c22`), Fraunces display + Inter text, ruled ledger tables with
  tabular numerals. No raw browser defaults on any control.
- **Responsive:** desktop ≥1024px two-panel grid; <640px hides secondary table
  columns; page never scrolls horizontally.
- **Browser E2E:** the fennec harness verifies the staged app through
  `BROWSER_CDP_URL=ws://127.0.0.1:9222` (root-path WebSocket). If nothing
  listens there, verification dies with ECONNREFUSED before the app loads
  (reported as "blank page"). Host shim: self-restarting headless Chromium on
  internal `:9333` behind a root-path WS proxy on `:9222`
  (`/tmp/opencode/cdp-supervisor.sh`). In-repo tests stay browser-free
  (`npm test`); manual browser checks run Playwright from `/home/anas` at
  1280px and 390px.
- **Seed data:** real book titles/ISBNs and shop-like consignor names only.
- **Commits:** small increments; build + smoke before finishing a step.