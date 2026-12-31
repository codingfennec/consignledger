import { useMemo, useState } from "react";
import { formatCents, formatPct } from "../lib/money.js";

const STATUS_LABEL = {
  received: "Received", graded: "Graded", priced: "Priced", listed: "Listed",
  sold: "Sold", returned: "Returned", markdown: "Markdown",
};

// Consignor roster with balances: base split, stock counts, gross sales and
// payout due. Searchable + sortable; a row expands into that consignor's items.
export default function ConsignorsView({ rows, items }) {
  const [query, setQuery] = useState("");
  const [sortKey, setSortKey] = useState("payoutCents");
  const [sortDir, setSortDir] = useState(-1);
  const [selectedId, setSelectedId] = useState(null);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q ? rows.filter((c) => c.name.toLowerCase().includes(q)) : rows;
    return [...filtered].sort((a, b) => {
      const av = a[sortKey], bv = b[sortKey];
      const cmp = typeof av === "string" ? av.localeCompare(bv) : av - bv;
      return cmp * sortDir;
    });
  }, [rows, query, sortKey, sortDir]);

  function toggleSort(key) {
    if (key === sortKey) setSortDir(-sortDir);
    else { setSortKey(key); setSortDir(key === "name" ? 1 : -1); }
  }

  const arrow = (key) => (sortKey === key ? (sortDir === 1 ? " ▲" : " ▼") : "");
  const selected = rows.find((c) => c.id === selectedId) ?? null;
  const selectedItems = selected ? items.filter((it) => it.consignor === selected.name) : [];

  if (!rows.length) {
    return (
      <div className="empty-state">
        <p className="empty-title">No consignors yet</p>
        <p>Intake a consignor on the Intake tab to begin the ledger.</p>
      </div>
    );
  }

  return (
    <section className="table-card" aria-label="Consignors">
      <div className="toolbar">
        <h2 className="section-title">Consignors</h2>
        <label className="field search-field">
          <span className="sr-only">Search consignors</span>
          <input type="search" placeholder="Search by name…" value={query}
                 onChange={(e) => setQuery(e.target.value)} />
        </label>
      </div>
      {visible.length === 0 ? (
        <div className="empty-state">
          <p className="empty-title">No matches</p>
          <p>No consignor name contains “{query.trim()}”.</p>
        </div>
      ) : (
        <table className="ledger consignor-table">
          <thead>
            <tr>
              <th scope="col"><button type="button" className="th-sort" onClick={() => toggleSort("name")}>Name{arrow("name")}</button></th>
              <th scope="col" className="col-pct" title="Base split: consignor's share of each sale"><button type="button" className="th-sort" onClick={() => toggleSort("basePct")}>Base split{arrow("basePct")}</button></th>
              <th scope="col" className="num"><button type="button" className="th-sort" onClick={() => toggleSort("items")}>Items{arrow("items")}</button></th>
              <th scope="col" className="num col-shelf" title="Listed or markdown stock on the shelf"><button type="button" className="th-sort" onClick={() => toggleSort("onShelf")}>On shelf{arrow("onShelf")}</button></th>
              <th scope="col" className="num col-gross" title="Gross sales credited to the consignor's items"><button type="button" className="th-sort" onClick={() => toggleSort("grossCents")}>Gross sales{arrow("grossCents")}</button></th>
              <th scope="col" className="num" title="Payout due: earnings after base split, rounded per line"><button type="button" className="th-sort" onClick={() => toggleSort("payoutCents")}>Payout due{arrow("payoutCents")}</button></th>
            </tr>
          </thead>
          <tbody>
            {visible.map((c) => (
              <tr key={c.id} className={c.id === selectedId ? "row-selected" : undefined}
                  onClick={() => setSelectedId(c.id === selectedId ? null : c.id)}
                  title="Click to see this consignor's items">
                <td className="cell-title"><span className="title-main">{c.name}</span></td>
                <td className="col-pct">{formatPct(c.basePct)}</td>
                <td className="num">{c.items}</td>
                <td className="num col-shelf">{c.onShelf}</td>
                <td className="num col-gross">{formatCents(c.grossCents)}</td>
                <td className="num">{formatCents(c.payoutCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {selected && (
        <div className="consignor-detail" aria-label={`Items for ${selected.name}`}>
          <h3 className="detail-title">
            {selected.name} — {selected.items} item{selected.items === 1 ? "" : "s"}, {formatCents(selected.payoutCents)} payout due
          </h3>
          {selectedItems.length === 0 ? (
            <p className="aging-note">No items intaken for this consignor yet.</p>
          ) : (
            <table className="ledger">
              <thead>
                <tr>
                  <th scope="col">Title</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="num col-asking">Asking</th>
                  <th scope="col" className="num">Sold</th>
                </tr>
              </thead>
              <tbody>
                {selectedItems.map((it) => (
                  <tr key={it.id}>
                    <td className="cell-title">
                      <span className="title-main">{it.title}</span>
                      <span className="title-sub">{it.isbn} · {it.condition}</span>
                    </td>
                    <td><span className={`badge badge-${it.status}`}>{STATUS_LABEL[it.status]}</span></td>
                    <td className="num col-asking">{formatCents(it.askingCents)}</td>
                    <td className="num">{it.soldCents != null ? formatCents(it.soldCents) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </section>
  );
}