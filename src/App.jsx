import { useCallback, useEffect, useState } from "react";
import { fetchSummary, fetchConsignors, fetchItems, fetchMe, login, logout } from "./api.js";
import StatCards from "./components/StatCards.jsx";
import LedgerTable from "./components/LedgerTable.jsx";
import ConsignorsView from "./components/ConsignorsView.jsx";
import StatementsView from "./components/StatementsView.jsx";
import IntakeView from "./components/IntakeView.jsx";
import AgingPanel from "./components/AgingPanel.jsx";

const TABS = [
  { id: "ledger", label: "Ledger" },
  { id: "consignors", label: "Consignors" },
  { id: "statements", label: "Statements" },
  { id: "intake", label: "Intake" },
];

function LoadingSkeleton() {
  return (
    <div className="skeleton" aria-label="Loading summary" role="status">
      <div className="stat-grid">
        {[0, 1, 2, 3].map((i) => <div className="stat-card skeleton-card" key={i} />)}
      </div>
      <div className="panel-grid">
        <div className="table-card skeleton-card tall" />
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

// Session sign-in card (auth mode only). Styled like the ledger forms.
function LoginCard({ onSignedIn }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await login(username.trim(), password));
    } catch (err) {
      setError(err.message || "Sign in failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="login-card" onSubmit={submit} aria-label="Sign in">
      <h2 className="section-title">Sign in</h2>
      <p className="login-note">Owner generates statements; staff reads the ledger.</p>
      <label className="field">
        <span className="field-label">Username</span>
        <input type="text" value={username} onChange={(e) => setUsername(e.target.value)}
               autoComplete="username" required />
      </label>
      <label className="field">
        <span className="field-label">Password</span>
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
               autoComplete="current-password" required />
      </label>
      {error && <p className="error-detail" role="alert">{error}</p>}
      <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
    </form>
  );
}

export default function App() {
  const [summary, setSummary] = useState(null);
  const [items, setItems] = useState([]);
  const [consignors, setConsignors] = useState([]);
  const [user, setUser] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState("ledger");

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    // Full catalog (cap 200) powers the consignor detail; the ledger table
    // shows the newest slice.
    Promise.all([fetchSummary(), fetchConsignors(), fetchItems(null, 200), fetchMe()])
      .then(([summaryData, consignorsData, itemsData, me]) => {
        setSummary(summaryData);
        setConsignors(consignorsData.consignors);
        setItems(itemsData.items);
        setUser(me);
      })
      .catch((err) => setError(err.message || "Network error"))
      .finally(() => setLoading(false));
  }, []);

  useEffect(load, [load]);

  const authEnabled = summary?.authEnabled === true;
  const needsLogin = authEnabled && !user;
  const roleLabel = user?.role ?? (authEnabled ? null : "dev");
  // Open dev mode acts as owner on the API (see server/auth.js), so the UI
  // grants writes too; with auth on, only the owner role writes.
  const canWrite = roleLabel === "owner" || !authEnabled;

  async function signOut() {
    await logout();
    setUser(null);
  }

  return (
    <div className="page">
      <header className="masthead">
        <div className="masthead-inner">
          <div>
            <h1 className="wordmark">Consignment<span className="wordmark-accent">Ledger</span></h1>
            <p className="tagline">Intake · splits · payout statements for the shop floor</p>
          </div>
          {roleLabel && (
            <div className="session-bar">
              <span className={`badge badge-role-${user ? user.role : "dev"}`} title={user ? `Signed in as ${user.username}` : "Open dev mode — no sign-in required"}>
                {user ? `${user.username} · ${user.role}` : "dev mode"}
              </span>
              {user && <button type="button" className="btn btn-small" onClick={signOut}>Sign out</button>}
            </div>
          )}
        </div>
        {!loading && !error && !needsLogin && (
          <nav className="tabs" aria-label="Views">
            {TABS.map((t) => (
              <button key={t.id} type="button"
                      className={`tab${view === t.id ? " tab-active" : ""}`}
                      aria-current={view === t.id ? "page" : undefined}
                      onClick={() => setView(t.id)}>
                {t.label}
              </button>
            ))}
          </nav>
        )}
      </header>

      <main className="content">
        {loading && <LoadingSkeleton />}
        {!loading && error && <ErrorBanner message={error} onRetry={load} />}
        {!loading && !error && needsLogin && <LoginCard onSignedIn={setUser} />}
        {!loading && !error && !needsLogin && summary && (
          <>
            {view === "ledger" && (
              <>
                <StatCards totals={summary.totals} />
                <div className="panel-grid">
                  <LedgerTable items={items.slice(0, 12)} />
                </div>
                <AgingPanel canWrite={canWrite} />
              </>
            )}
            {view === "consignors" && <ConsignorsView rows={summary.byConsignor} items={items} />}
            {view === "statements" && <StatementsView consignors={consignors} canWrite={canWrite} />}
            {view === "intake" && <IntakeView consignors={consignors} canWrite={canWrite} onIntaken={load} />}
          </>
        )}
      </main>

      <footer className="colophon">
        <p>All amounts are integer cents; payouts are rounded per line. Statements foot exactly to the ledger and export as CSV or JSON.</p>
      </footer>
    </div>
  );
}