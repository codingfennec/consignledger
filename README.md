# ConsignmentLedger

Consignment intake, split-rules, and payout statements for independent
bookshops. Shop owners and staff intake consignor books, track sales and
returns, apply per-consignor split rules, and generate period statements.

## This milestone (vertical slice)

- Fastify + better-sqlite3 backend: `GET /api/health`, `GET /api/summary`
  (period totals, per-consignor payouts, recent ledger rows — integer cents).
- Vite + React SPA: summary stat cards, ledger table, consignor roster,
  with loading/error/empty states. Design language in `DESIGN.md`.
- One port: `npm start` builds the SPA and serves API + static files together.
- Headless smoke test: `npm test` (node fetch only, no browser).

## Run

```bash
npm install
npm start        # builds SPA, serves on 0.0.0.0:$PORT (default 3000)
npm test         # headless smoke test, exits 0
```

Seed data (consignors, books, sales) is created on first boot under `data/`.

## Next milestones

Split-rules engine with category overrides and typed deductions, idempotent
intake, append-only audit log, aging/markdown scheduler, auth + roles, CSV/JSON
statement exports with golden-file tests, reversible migrations, and a
recorded demo.