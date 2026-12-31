# ConsignmentLedger — Design Language

ConsignmentLedger serves independent bookshops: owners and staff who intake
consignor books, track sales, apply split rules, and issue payout statements.
The interface must feel like a well-kept shop ledger — precise, bookish, and
calm — not like a fintech dashboard.

## 1. Palette

Warm paper-and-ink neutrals with exactly one accent.

| Token | Value | Use |
| --- | --- | --- |
| `--paper` | `#f6f1e7` | Page background (warm off-white) |
| `--card` | `#fdfaf3` | Cards, table surfaces |
| `--rule` | `#e3d9c6` | Hairline borders, table rules |
| `--ink` | `#26201a` | Primary text |
| `--ink-soft` | `#6e6252` | Secondary text, labels |
| `--accent` | `#9a3c22` | Ledger red — the single accent (links, primary buttons, active states) |
| `--accent-deep` | `#7c2d18` | Accent hover/pressed |
| `--accent-wash` | `rgba(154, 60, 34, 0.08)` | Accent tints (selected rows, badges) |

Status tones are muted, never neon: sold `#3e6b4f`, on-shelf `#8a6d2f`,
returned/markdown `#8f3b21`. Money is always right-aligned with tabular
figures; credit/debit deltas use the sold/on-shelf tones only.

## 2. Typography

- **Display / headings / stat figures:** `Fraunces` (variable, `opsz` axis
  auto). Weight 600–700 for headings; 500 for large numerals. Slight
  letter-spacing tightening on display sizes.
- **UI / body / tables:** `Inter` (variable). 400 body, 500–600 labels and
  emphasis. `font-variant-numeric: tabular-nums` on every table cell and
  stat figure.
- Scale: 13px micro-labels (uppercase, 0.08em tracking) → 14px body →
  16px section titles → 22px card titles → 30–34px hero stats.
- Line height 1.5 body, 1.2 headings. No italic display text.

## 3. Layout archetype: the ledger table

The primary surface is a ruled ledger table:

- Hairline `--rule` horizontal rules between rows; no vertical rules.
- Header row: micro-label style, `--ink-soft`, bottom rule slightly heavier.
- Money columns right-aligned, tabular figures, fixed widths.
- Text columns left-aligned with generous 12–16px cell padding.
- Row hover: `--accent-wash`; selected/active row keeps the wash persistently.
- Alternating row tint is forbidden — rules alone separate rows.
- Tables live on `--card` surfaces with a 1px `--rule` border and a soft
  shadow (`0 1px 2px rgba(38,32,26,0.05), 0 8px 24px rgba(38,32,26,0.06)`).

Secondary surfaces: stat cards (same card treatment, micro-label + Fraunces
figure + one-line context), and a compact consignor roster list.

## 4. Components

- **Buttons:** 40px height (44px touch target on mobile), 8px radius,
  1px border. Primary: `--accent` fill, paper text. Ghost: transparent,
  `--rule` border, `--ink` text. Focus: 2px `--accent` ring at 40% alpha.
- **Inputs / selects:** `--card` fill, 1px `--rule` border, 8px radius,
  40px height, `--ink` text, placeholder `--ink-soft`. Focus ring as above.
  No browser-default styling anywhere.
- **Badges (item status):** pill, 11px micro-label, muted status tone on a
  wash of the same hue. Sold / On shelf / Returned / Markdown.
- **Tooltips:** `title` attributes on stat cards and truncated cells; no
  custom tooltip library in this slice.
- **States:** every async surface has loading (skeleton rows), empty
  ("Ledger is empty — intake a consignor to begin"), and error (rule-bordered
  banner with retry) treatments. Skeletons use `--rule` at 50% alpha.

## 5. Responsive rules

- ≥1024px: two-column layout — stat cards row, then ledger table and
  consignor roster side by side.
- 640–1023px: single column, tables keep all columns.
- <640px: stat cards 2-up grid; ledger table hides ISBN and condition
  columns (kept in a details line under the title); consignor roster hides
  base-% column. Page never scrolls horizontally.
- All interactive controls ≥40px tall; nav/toolbar items spaced ≥8px apart.

## 6. Tone & microcopy

Precise and bookish. Labels name real shop concepts: "Consignor", "Base
split", "On shelf", "Gross sales", "Payout due". Never "foo/bar/test".
Money is stated in dollars with cents (`$12.50`); the API and database
store integer cents only — the UI formats, the data never floats.
Footer note: "All amounts are integer cents; payouts are rounded per line."

## 7. Stack conventions

- Fastify + better-sqlite3 (SQLite file under `data/`, gitignored).
- Vite + React SPA served as static files by Fastify on one port.
- Fonts bundled via `@fontsource-variable/*` — no external font CDNs.
- All API responses are JSON with `*Cents` integer fields.

## 8. Statements panel

The statement generator reuses the ledger-table archetype: ruled rows with
tabular numerals, a footed TOTAL row set in the accent wash, and outcome-tone
badges (sale green, return ledger-red, adjustment accent). Controls are the
shared styled system — consignor `<select>` + two `<input type="date">` + a
primary button in one aligned row (stacked <768px). Secondary Share/Deductions
columns hide <640px so the page never scrolls horizontally. Empty periods show
the empty state ("No movements this period"), never a blank table.

## 9. Session & roles

Auth surfaces stay in the ledger's voice. The masthead carries a compact
session bar: a role badge (`owner` in sold green, `staff` in on-shelf gold,
`dev mode` in ink-soft) plus a small Sign out button (full 44px touch target
on mobile). Signed out, a centered sign-in card replaces the dashboard —
same styled inputs, one primary button, and a one-line note ("Owner generates
statements; staff reads the ledger."). Bad credentials surface inline in
`error-detail`, never as a browser alert. In read-mostly roles the statement
Save button is visibly disabled with a tooltip and a quiet note explaining the
owner requirement — the UI mirrors the server's 403s, so nothing looks broken
when it is deliberately gated. Open dev mode acts as owner everywhere (API and
UI), so local runs stay fully interactive.

## 10. Aging & markdown panel

The scheduler keeps the ledger-table archetype: one ruled row per proposal —
item title + consignor/category subline, a reason-code pill (aging tones in
the markdown accent, `slow_category` in on-shelf gold, `overpriced_vs_comps`
in returned red, with all matched codes in the tooltip), days-on-shelf in
tabular numerals, asking → proposed price, and Accept/Decline as compact
styled buttons. The scan button reports its result inline ("Scanned N items ·
M new proposals · K swept stale"). <640px hides Days and Asking columns and
lets reason pills wrap, so the page never scrolls horizontally. Empty state:
"No open markdowns" with a scan hint.

## 11. View navigation

The masthead carries a tab bar — Ledger, Consignors, Statements, Intake.
Tabs are styled ghost buttons (40px, 44px on mobile); the active tab keeps
the accent wash with an accent border, never a heavy fill. <640px the tabs
wrap and stretch evenly. Each view is a single ledger-card surface; the
Consignors view adds a toolbar row (title + search), sortable micro-label
headers, and an accent-wash selected row that expands into that consignor's
items. Intake forms use the shared styled controls in a two-column grid
(single column <640px) with inline success (sold-green wash) and error
(returned-red wash) notices — duplicates surface the server's 409 wording
verbatim, so the idempotency contract is visible in the UI.