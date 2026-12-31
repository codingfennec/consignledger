import { formatCents, formatPct } from "../lib/money.js";

export default function ConsignorRoster({ rows }) {
  if (!rows.length) return null;
  return (
    <div className="table-card">
      <h2 className="section-title">Consignors</h2>
      <table className="ledger">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col" className="col-pct" title="Base split: consignor's share of each sale">Base split</th>
            <th scope="col" className="num">Items</th>
            <th scope="col" className="num" title="Earnings after base split, rounded per line">Payout due</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.name}>
              <td className="cell-title">{c.name}</td>
              <td className="col-pct">{formatPct(c.basePct)}</td>
              <td className="num">{c.items}</td>
              <td className="num">{formatCents(c.payoutCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}