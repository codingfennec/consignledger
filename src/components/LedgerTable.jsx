import { formatCents } from "../lib/money.js";

const STATUS_LABEL = {
  received: "Received",
  graded: "Graded",
  priced: "Priced",
  listed: "Listed",
  sold: "Sold",
  returned: "Returned",
  markdown: "Markdown",
};

export default function LedgerTable({ items }) {
  if (!items.length) {
    return (
      <div className="empty-state">
        <p className="empty-title">Ledger is empty</p>
        <p>Intake a consignor and their items to begin the ledger.</p>
      </div>
    );
  }
  return (
    <div className="table-card">
      <h2 className="section-title">Ledger</h2>
      <table className="ledger">
        <thead>
          <tr>
            <th scope="col">Title</th>
            <th scope="col">Status</th>
            <th scope="col" className="num col-asking" title="Shelf asking price">Asking</th>
            <th scope="col" className="num">Sold</th>
            <th scope="col" className="num col-days" title="Days since intake">Days</th>
          </tr>
        </thead>
        <tbody>
          {items.map((it) => (
            <tr key={it.id}>
              <td className="cell-title">
                <span className="title-main">{it.title}</span>
                <span className="title-sub">
                  {it.isbn} · {it.condition} · {it.consignor}
                </span>
              </td>
              <td>
                <span className={`badge badge-${it.status}`}>{STATUS_LABEL[it.status]}</span>
              </td>
              <td className="num col-asking">{formatCents(it.askingCents)}</td>
              <td className="num">{it.soldCents != null ? formatCents(it.soldCents) : "—"}</td>
              <td className="num col-days">{it.daysOnShelf}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}