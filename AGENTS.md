# ConsignmentLedger — workspace guide

Consignment intake, split-rules, and payout statements for independent
bookshops. Vertical slice: Fastify + better-sqlite3 API, Vite + React SPA,
one port, integer-cents money everywhere.

## Stack

- **Backend:** Fastify 5 + better-sqlite3 (WAL, file at `data/ledger.db`, gitignored).
- **Frontend:** Vite 7 + React 19, fonts bundled via `@fontsource-variable/*`.
- **Serving:** `npm start` builds the SPA (`vite build` → `dist/`) and Fastify
  serves `dist/` + `/api/*` on `0.0.0.0:$PORT` (default 3000). `allowedHosts: true`.
- **Tests:** `npm test` runs `test/smoke.mjs` — pure node fetch, zero browser.

## Folder map

```
server/db.js       schema (consignors, items) + idempotent seed, integer cents
server/index.js    Fastify: /api/health, /api/summary, static SPA + fallback
src/main.jsx       entry; imports Fraunces/Inter variable fonts
src/App.jsx        layout + loading/error/empty/data states
src/api.js         fetch wrapper for /api/summary
src/lib/money.js   cents → display formatting (UI formats, data never floats)
src/components/    StatCards, LedgerTable, ConsignorRoster
src/styles.css     design system tokens per DESIGN.md
test/smoke.mjs     headless boot + endpoint assertions
DESIGN.md          art direction: palette, type, ledger-table archetype, tone
```

## Conventions

- **Money:** INTEGER cents in DB and API (`*Cents` fields). UI formats to
  `$12.50`. Never floats. Payout policy: per line, round half up.
- **Design:** follow `DESIGN.md` — warm paper/ink neutrals, single ledger-red
  accent (`#9a3c22`), Fraunces display + Inter text, ruled ledger tables with
  tabular numerals. No raw browser defaults on any control.
- **Responsive:** desktop ≥1024px two-panel grid; <640px hides secondary table
  columns; page never scrolls horizontally.
- **Seed data:** real book titles/ISBNs and shop-like consignor names only.
- **Commits:** small increments; build + smoke before finishing a step.