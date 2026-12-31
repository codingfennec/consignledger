import { useCallback, useEffect, useState } from "react";
import { previewStatement, saveStatement, fetchStatements, fetchStatement } from "../api.js";
import { formatCents } from "../lib/money.js";
import StatementLines from "./StatementLines.jsx";

// Default the period to the current calendar quarter (stable, deterministic).
function currentQuarter() {
  const now = new Date();
  const y = now.getFullYear();
  const q = Math.floor(now.getMonth() / 3);
  const lastDay = new Date(y, q * 3 + 3, 0).getDate();
  return {
    start: `${y}-${String(q * 3 + 1).padStart(2, "0")}-01`,
    end: `${y}-${String(q * 3 + 3).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`,
  };
}

// Statements view: generate a footed period statement (preview → save), browse
// persisted statements, and open one with line-level reconciliation + exports.
export default function StatementsView({ consignors, canWrite = true }) {
  const quarter = currentQuarter();
  const [consignorId, setConsignorId] = useState(consignors[0]?.id ?? "");
  const [start, setStart] = useState(quarter.start);
  const [end, setEnd] = useState(quarter.end);
  const [statement, setStatement] = useState(null);
  const [savedId, setSavedId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const [savedList, setSavedList] = useState([]);
  const [listLoading, setListLoading] = useState(true);
  const [detail, setDetail] = useState(null);
  const [detailId, setDetailId] = useState(null);

  const reloadList = useCallback(() => {
    return fetchStatements()
      .then((data) => setSavedList(data.statements))
      .catch((err) => setError(err.message || "Could not load saved statements"));
  }, []);

  useEffect(() => {
    reloadList().finally(() => setListLoading(false));
  }, [reloadList]);

  async function generate() {
    if (!consignorId) return;
    setBusy(true);
    setError(null);
    setSavedId(null);
    try {
      const { statement } = await previewStatement({ consignorId, start, end });
      setStatement(statement);
    } catch (err) {
      setError(err.message || "Could not build the statement");
      setStatement(null);
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!statement) return;
    setBusy(true);
    setError(null);
    try {
      const { id } = await saveStatement({
        consignorId: statement.consignor.id,
        periodStart: statement.period.start,
        periodEnd: statement.period.end,
      });
      setSavedId(id);
      await reloadList();
    } catch (err) {
      setError(err.message || "Could not save the statement");
    } finally {
      setBusy(false);
    }
  }

  async function openDetail(id) {
    setBusy(true);
    setError(null);
    try {
      setDetail(await fetchStatement(id));
      setDetailId(id);
    } catch (err) {
      setError(err.message || "Could not open the statement");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="table-card statements" aria-label="Statements">
      <h2 className="section-title">Statements</h2>
      <div className="stmt-form">
        <label className="field">
          <span className="field-label">Consignor</span>
          <select value={consignorId} onChange={(e) => setConsignorId(e.target.value)}>
            {consignors.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">Period start</span>
          <input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">Period end</span>
          <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
        </label>
        <button type="button" className="btn btn-primary" onClick={generate} disabled={busy || !consignorId}>
          {busy ? "Building…" : "Generate"}
        </button>
        {!canWrite && (
          <p className="stmt-readonly" title="Statement generation is an owner action">
            Read-only role: staff can preview statements, but only the owner can save them.
          </p>
        )}
      </div>

      {error && <p className="error-detail" role="alert">{error}</p>}

      {statement && (
        <>
          <div className="stmt-meta">
            <span className={`badge badge-${statement.status}`}>{statement.status}</span>
            <span className="stmt-period">{statement.period.start} → {statement.period.end}</span>
            <span className="stmt-name">{statement.consignor.name} · base {statement.consignor.basePct}%</span>
          </div>
          <StatementLines statement={statement} />
          <div className="stmt-actions">
            <button type="button" className="btn" onClick={save} disabled={busy || !!savedId || !canWrite}
                    title={canWrite ? "Persist the footed statement" : "Owner role required to save statements"}>
              {savedId ? `Saved #${savedId}` : canWrite ? "Save statement" : "Save (owner only)"}
            </button>
            {savedId && (
              <span className="stmt-links">
                <a className="btn" href={`/api/statements/${savedId}.csv`}>CSV</a>
                <a className="btn" href={`/api/statements/${savedId}.json`}>JSON</a>
              </span>
            )}
          </div>
        </>
      )}

      <h2 className="section-title saved-title">Saved statements</h2>
      {listLoading ? (
        <div className="empty-state"><p>Loading saved statements…</p></div>
      ) : savedList.length === 0 ? (
        <div className="empty-state">
          <p className="empty-title">Nothing saved yet</p>
          <p>Generate a period statement above, then save it to persist the footed payout.</p>
        </div>
      ) : (
        <table className="ledger saved-table">
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Consignor</th>
              <th scope="col" className="col-period">Period</th>
              <th scope="col">Status</th>
              <th scope="col" className="num col-gross">Gross</th>
              <th scope="col" className="num">Payout</th>
              <th scope="col"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {savedList.map((s) => (
              <tr key={s.id} className={s.id === detailId ? "row-selected" : undefined}>
                <td className="num">{s.id}</td>
                <td className="cell-title"><span className="title-main">{s.consignor}</span></td>
                <td className="col-period stmt-period">{s.period_start} → {s.period_end}</td>
                <td><span className={`badge badge-${s.status}`}>{s.status}</span></td>
                <td className="num col-gross">{formatCents(s.gross_cents)}</td>
                <td className="num">{formatCents(s.payout_cents)}</td>
                <td className="num">
                  <button type="button" className="btn btn-small" onClick={() => openDetail(s.id)} disabled={busy}>
                    Open
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {detail && (
        <div className="stmt-detail" aria-label={`Statement ${detail.id} detail`}>
          <div className="stmt-meta">
            <span className={`badge badge-${detail.status}`}>{detail.status}</span>
            <span className="stmt-period">#{detail.id} · {detail.statement.period.start} → {detail.statement.period.end}</span>
            <span className="stmt-name">{detail.statement.consignor.name} · base {detail.statement.consignor.basePct}%</span>
            <span className="stmt-links">
              <a className="btn btn-small" href={`/api/statements/${detail.id}.csv`}>CSV</a>
              <a className="btn btn-small" href={`/api/statements/${detail.id}.json`}>JSON</a>
            </span>
          </div>
          <StatementLines statement={detail.statement} />
        </div>
      )}
    </section>
  );
}