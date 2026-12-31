import { useState } from "react";
import { previewStatement, saveStatement, fetchStatements } from "../api.js";
import { formatCents } from "../lib/money.js";

const KIND_LABEL = { sale: "Sale", return: "Return", adjustment: "Adjustment" };

// Default the period to the current calendar quarter (stable, deterministic).
function currentQuarter() {
  const now = new Date();
  const y = now.getFullYear();
  const q = Math.floor(now.getMonth() / 3);
  const startMonth = q * 3 + 1;
  const endMonth = q * 3 + 3;
  const lastDay = new Date(y, endMonth, 0).getDate();
  return {
    start: `${y}-${String(startMonth).padStart(2, "0")}-01`,
    end: `${y}-${String(endMonth).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`,
  };
}

export default function StatementsPanel({ consignors, canWrite = true }) {
  const quarter = currentQuarter();
  const [consignorId, setConsignorId] = useState(consignors[0]?.id ?? "");
  const [start, setStart] = useState(quarter.start);
  const [end, setEnd] = useState(quarter.end);
  const [statement, setStatement] = useState(null);
  const [savedId, setSavedId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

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
    } catch (err) {
      setError(err.message || "Could not save the statement");
    } finally {
      setBusy(false);
    }
  }

  const t = statement?.totals;

  return (
    <section className="table-card statements" aria-label="Statement generator">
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
          {statement.lines.length === 0 ? (
            <div className="empty-state">
              <p className="empty-title">No movements this period</p>
              <p>This consignor had no sales, returns, or adjustments in the window — payout is zero.</p>
            </div>
          ) : (
            <table className="ledger stmt-table">
              <thead>
                <tr>
                  <th scope="col">Kind</th>
                  <th scope="col">Item</th>
                  <th scope="col" className="num">Amount</th>
                  <th scope="col" className="num col-share" title="Consignor share after the effective split">Share</th>
                  <th scope="col" className="num col-ded" title="Typed deductions applied to the share">Deductions</th>
                  <th scope="col" className="num">Net</th>
                </tr>
              </thead>
              <tbody>
                {statement.lines.map((l) => (
                  <tr key={l.eventId}>
                    <td><span className={`badge badge-${l.kind}`}>{KIND_LABEL[l.kind]}</span></td>
                    <td className="cell-title"><span className="title-sub">{l.label}</span></td>
                    <td className="num">{formatCents(l.amountCents)}</td>
                    <td className="num col-share">{formatCents(l.shareCents)}</td>
                    <td className="num col-ded">{formatCents(l.deductionCents)}</td>
                    <td className="num">{formatCents(l.netCents)}</td>
                  </tr>
                ))}
                <tr className="stmt-total">
                  <td colSpan={2}>Footed total</td>
                  <td className="num">{formatCents(t.grossCents)}</td>
                  <td className="num col-share">{formatCents(t.shareCents)}</td>
                  <td className="num col-ded">{formatCents(t.deductionsCents)}</td>
                  <td className="num">{formatCents(t.payoutCents)}</td>
                </tr>
              </tbody>
            </table>
          )}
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
    </section>
  );
}