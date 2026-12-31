# Changelog

- run #79: Aging & markdown scheduler — `server/aging.js` buckets listed stock by days-on-shelf (fresh / aging_30d / aging_60d / aging_90d, contiguous half-open buckets) and applies a decay curve (0% below 30d, +10% per month, capped at 40%); proposals carry reason codes (`aging_30d`/`aging_60d`/`aging_90d`, `slow_category`, `overpriced_vs_comps`); migration v7 `markdown_proposals` with a partial unique index (one open proposal per item → idempotent scans, stale sweep); accepting a proposal drives the lifecycle markdown transition and writes a markdown ledger event + audit rows; endpoints `POST /api/markdown/scan`, `GET /api/markdown/proposals`, `POST /api/markdown/proposals/:id/accept|decline` (owner-gated); SPA Aging panel (scan → accept/decline, reason badges); `test/aging.mjs` covers bucket boundaries, decay curve, reason codes, idempotency, stale sweep, and the accept→ledger-event flow; dev-mode UI now grants writes (matching the API's open dev mode)
- run #78: Session auth — bcrypt-hashed passwords (bcryptjs) + HMAC session cookies, secrets from env vars only (`.env.example`); migration v6 `users` table (owner/staff roles); owner-only mutations (statement generation gated, staff read-mostly → 403); logout revocation + session expiry regression tests (`test/auth.mjs`); SPA sign-in card, role badges, read-only statement note; open dev mode when auth env unset
- run #76: Statement generator — `server/statements.js` reconciles ledger events + split rules into footed period statements (sale/return/adjustment lines, markdown/intake excluded); exact footing identities (`payout === Σ net === share − deductions`); CSV + JSON exports that agree on amounts; idempotent persistence into statements/statement_lines; endpoints `/api/statements/preview`, `POST /api/statements`, `/api/statements`, `/api/statements/:id[.csv|.json]`; SPA Statements panel (generate/save/export); golden-file tests for disputed-deduction, zero-sale, mid-quarter-return (`test/golden/*`); fixed a seed rule with a null-kind deduction that crashed resolution
- run #75: Split-rules engine — `server/split-rules.js` resolves effective splits (base % → category override → priority desc → id asc) with typed deductions (damage/handling/returns), documented precedence, pure resolution; GET /api/split/resolve preview endpoint; test/split-rules.mjs (precedence, deductions by type, determinism, purity, DB-backed)
- run #70: full schema (7 tables) + reversible idempotent migrations + rich seed with edge cases
- run #69: DESIGN.md + runnable vertical slice
- run #70: Schema + reversible migrations + seed data
- run #71: Money core — pure split math (`src/lib/money-core.js`), typed deductions, documented half-up rounding policy, unit + property tests; server payout uses the shared policy
- run #71: Money core: split math, deductions, rounding
- run #72: Idempotent intake CLI — consignor + item intake keyed by name / ISBN+condition+accession; migration v4; duplicate rejection tests + CLI end-to-end
- run #72: Intake CLI with idempotency
- run #73: Ledger event engine — lifecycle transitions (received → graded → priced → listed → sold | returned | markdown) with illegal-transition validation; append-only audit_log (DB triggers); migration v5 rebuilds items with the lifecycle vocabulary; POST /api/items/:id/transition + GET /api/audit; test/ledger.mjs
- run #74: Ledger event engine + append-only audit log
- run #75: Split-rules engine
- run #76: Statement generator + golden files
- run #77: REST API + contract tests — GET/POST /api/consignors, GET/POST /api/items (idempotent intake: duplicate → 409, validation → 400); SPA loads summary + consignors + items in parallel; test/contract.mjs curl-based contract suite (happy paths, validation errors, full e2e: intake → lifecycle → footed statement)
- run #77: REST API + contract tests
- run #78: Auth, hashed passwords, roles
