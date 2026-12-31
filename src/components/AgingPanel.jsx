import { useCallback, useEffect, useState } from "react";
import { fetchProposals, scanMarkdown, decideProposal } from "../api.js";
import { formatCents } from "../lib/money.js";

const REASON_LABEL = {
  aging_30d: "30d aged",
  aging_60d: "60d aged",
  aging_90d: "90d aged",
  slow_category: "slow category",
  overpriced_vs_comps: "overpriced vs comps",
};

// Aging & markdown scheduler: scan listed stock into reason-coded proposals,
// then accept (writes a markdown ledger event) or decline. Owner-gated writes.
export default function AgingPanel({ canWrite = true }) {
  const [proposals, setProposals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [scanResult, setScanResult] = useState(null);
  const [error, setError] = useState(null);

  const reload = useCallback(() => {
    return fetchProposals("proposed")
      .then((data) => setProposals(data.proposals))
      .catch((err) => setError(err.message || "Could not load proposals"));
  }, []);

  useEffect(() => {
    reload().finally(() => setLoading(false));
  }, [reload]);

  async function scan() {
    setBusy(true);
    setError(null);
    try {
      const result = await scanMarkdown();
      setScanResult(result);
      await reload();
    } catch (err) {
      setError(err.message || "Scan failed");
    } finally {
      setBusy(false);
    }
  }

  async function decide(id, action) {
    setBusy(true);
    setError(null);
    try {
      await decideProposal(id, action);
      await reload();
    } catch (err) {
      setError(err.message || `Could not ${action}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="table-card aging" aria-label="Aging and markdown scheduler">
      <h2 className="section-title">Aging &amp; markdowns</h2>
      <p className="aging-note">
        Stock is bucketed by days on shelf (30 / 60 / 90+); the decay curve cuts 10% per
        month, capped at 40%. Accepting a proposal writes a markdown ledger event.
      </p>
      <div className="aging-actions">
        <button type="button" className="btn btn-primary" onClick={scan} disabled={busy || !canWrite}
                title={canWrite ? "Scan listed stock for markdown proposals" : "Owner role required to scan"}>
          {busy ? "Working…" : canWrite ? "Scan for markdowns" : "Scan (owner only)"}
        </button>
        {scanResult && (
          <span className="aging-scan-result" role="status">
            Scanned {scanResult.scanned} items · {scanResult.created} new proposals · {scanResult.stale} swept stale
          </span>
        )}
      </div>

      {error && <p className="error-detail" role="alert">{error}</p>}

      {loading ? (
        <div className="empty-state"><p>Loading proposals…</p></div>
      ) : proposals.length === 0 ? (
        <div className="empty-state">
          <p className="empty-title">No open markdowns</p>
          <p>{canWrite ? "Run a scan to propose cuts for aged, slow, or overpriced stock." : "Nothing is waiting on a markdown decision."}</p>
        </div>
      ) : (
        <table className="ledger aging-table">
          <thead>
            <tr>
              <th scope="col">Item</th>
              <th scope="col">Reason</th>
              <th scope="col" className="num col-days">Days</th>
              <th scope="col" className="num col-asking">Asking</th>
              <th scope="col" className="num">Proposed</th>
              {canWrite && <th scope="col" className="col-decide"><span className="sr-only">Actions</span></th>}
            </tr>
          </thead>
          <tbody>
            {proposals.map((p) => (
              <tr key={p.id}>
                <td className="cell-title">
                  <span className="title-main">{p.item.title}</span>
                  <span className="title-sub">{p.item.consignor} · {p.item.category}</span>
                </td>
                <td>
                  <span className={`badge badge-${p.reasonCode.startsWith("aging_") ? "aging" : p.reasonCode}`}
                        title={p.reasons.map((r) => REASON_LABEL[r] ?? r).join(", ")}>
                    {REASON_LABEL[p.reasonCode] ?? p.reasonCode}
                  </span>
                </td>
                <td className="num col-days">{p.daysOnShelf}d</td>
                <td className="num col-asking">{formatCents(p.askingCents)}</td>
                <td className="num">{formatCents(p.proposedCents)}</td>
                {canWrite && (
                  <td className="col-decide">
                    <span className="decide-actions">
                      <button type="button" className="btn btn-small" onClick={() => decide(p.id, "accept")}
                              disabled={busy} title={`Cut to ${formatCents(p.proposedCents)} and write a markdown ledger event`}>
                        Accept
                      </button>
                      <button type="button" className="btn btn-small" onClick={() => decide(p.id, "decline")}
                              disabled={busy} title="Keep the current asking price">
                        Decline
                      </button>
                    </span>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}