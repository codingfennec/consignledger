import { useCallback, useEffect, useState } from "react";
import { fetchSummary, fetchConsignors, fetchItems } from "./api.js";
import StatCards from "./components/StatCards.jsx";
import LedgerTable from "./components/LedgerTable.jsx";
import ConsignorRoster from "./components/ConsignorRoster.jsx";
import StatementsPanel from "./components/StatementsPanel.jsx";

function LoadingSkeleton() {
  return (
    <div className="skeleton" aria-label="Loading summary" role="status">
      <div className="stat-grid">
        {[0, 1, 2, 3].map((i) => <div className="stat-card skeleton-card" key={i} />)}
      </div>
      <div className="panel-grid">
        <div className="table-card skeleton-card tall" />
        <div className="table-card skeleton-card short" />
      </div>
    </div>
  );
}

function ErrorBanner({ message, onRetry }) {
  return (
    <div className="error-banner" role="alert">
      <div>
        <p className="error-title">Couldn't load the ledger</p>
        <p className="error-detail">{message}</p>
      </div>
      <button type="button" className="btn btn-primary" onClick={onRetry}>Retry</button>
    </div>
  );
}

export default function App() {
  const [summary, setSummary] = useState(null);
  const [items, setItems] = useState([]);
  const [consignors, setConsignors] = useState([]);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    Promise.all([fetchSummary(), fetchConsignors(), fetchItems()])
      .then(([summaryData, consignorsData, itemsData]) => {
        setSummary(summaryData);
        setConsignors(consignorsData.consignors);
        setItems(itemsData.items);
      })
      .catch((err) => setError(err.message || "Network error"))
      .finally(() => setLoading(false));
  }, []);

  useEffect(load, [load]);

  return (
    <div className="page">
      <header className="masthead">
        <div className="masthead-inner">
          <h1 className="wordmark">Consignment<span className="wordmark-accent">Ledger</span></h1>
          <p className="tagline">Intake · splits · payout statements for the shop floor</p>
        </div>
      </header>

      <main className="content">
        {loading && <LoadingSkeleton />}
        {!loading && error && <ErrorBanner message={error} onRetry={load} />}
        {!loading && !error && summary && (
          <>
            <StatCards totals={summary.totals} />
            <div className="panel-grid">
              <LedgerTable items={items} />
              <ConsignorRoster rows={summary.byConsignor} />
            </div>
            <StatementsPanel consignors={consignors} />
          </>
        )}
      </main>

      <footer className="colophon">
        <p>All amounts are integer cents; payouts are rounded per line. Statements foot exactly to the ledger and export as CSV or JSON.</p>
      </footer>
    </div>
  );
}