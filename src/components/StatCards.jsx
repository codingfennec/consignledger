import { formatCents } from "../lib/money.js";

function StatCard({ label, value, note, title }) {
  return (
    <div className="stat-card" title={title}>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      <span className="stat-note">{note}</span>
    </div>
  );
}

export default function StatCards({ totals }) {
  return (
    <section className="stat-grid" aria-label="Period summary">
      <StatCard
        label="On shelf"
        value={totals.itemsOnShelf}
        note={`avg ${totals.avgDaysOnShelf} days on shelf`}
        title="Books currently on the shop floor, awaiting sale or return"
      />
      <StatCard
        label="Sold this period"
        value={totals.itemsSold}
        note={`${totals.consignors} consignors on ledger`}
        title="Units sold and awaiting statement generation"
      />
      <StatCard
        label="Gross sales"
        value={formatCents(totals.grossCents)}
        note="shelf price, before split"
        title="Sum of sale prices for all sold items"
      />
      <StatCard
        label="Payout due"
        value={formatCents(totals.payoutCents)}
        note="after base splits, per line"
        title="Consignor earnings after each consignor's base split percentage"
      />
    </section>
  );
}