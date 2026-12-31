# Changelog

- run #70: full schema (7 tables) + reversible idempotent migrations + rich seed with edge cases
- run #69: DESIGN.md + runnable vertical slice
- run #70: Schema + reversible migrations + seed data
- run #71: Money core — pure split math (`src/lib/money-core.js`), typed deductions, documented half-up rounding policy, unit + property tests; server payout uses the shared policy
- run #71: Money core: split math, deductions, rounding
- run #72: Idempotent intake CLI — consignor + item intake keyed by name / ISBN+condition+accession; migration v4; duplicate rejection tests + CLI end-to-end
- run #72: Intake CLI with idempotency
- run #73: Ledger event engine — lifecycle transitions (received → graded → priced → listed → sold | returned | markdown) with illegal-transition validation; append-only audit_log (DB triggers); migration v5 rebuilds items with the lifecycle vocabulary; POST /api/items/:id/transition + GET /api/audit; test/ledger.mjs
