import { useState } from "react";
import { createConsignor, createItem, importItemsCsv, itemsCsvUrl } from "../api.js";
import { dollarsToCents, formatCents } from "../lib/money.js";

const CATEGORIES = ["fiction", "nonfiction", "classics", "sci-fi", "children", "mystery", "poetry", "reference"];
const CONDITIONS = ["Fine", "Very Good", "Good", "Fair"];
const DEFAULT_BASE_PCT = 60;

function Notice({ tone, children }) {
  return <p className={`notice notice-${tone}`} role="status">{children}</p>;
}

// Intake view: consignor + item intake forms. Both are idempotent server-side
// (unique keys) — duplicates surface as inline 409 notices, never double-credit.
export default function IntakeView({ consignors, canWrite = true, onIntaken }) {
  const [cName, setCName] = useState("");
  const [cContact, setCContact] = useState("");
  const [cPct, setCpct] = useState(String(DEFAULT_BASE_PCT));
  const [cBusy, cSetBusy] = useState(false);
  const [cResult, cSetResult] = useState(null); // {tone, text}

  const [iConsignor, setIConsignor] = useState(consignors[0]?.name ?? "");
  const [iIsbn, setIsbn] = useState("");
  const [iTitle, setTitle] = useState("");
  const [iCategory, setICategory] = useState(CATEGORIES[0]);
  const [iCondition, setICondition] = useState(CONDITIONS[0]);
  const [iAsking, setIAsking] = useState("");
  const [iAccession, setIAccession] = useState("");
  const [iBusy, iSetBusy] = useState(false);
  const [iResult, iSetResult] = useState(null);

  const [csvText, setCsvText] = useState("");
  const [csvBusy, csvSetBusy] = useState(false);
  const [csvResult, csvSetResult] = useState(null); // {tone, text, rows}

  async function submitCsv(e) {
    e.preventDefault();
    if (!csvText.trim()) {
      csvSetResult({ tone: "error", text: "Paste CSV text or choose a .csv file first." });
      return;
    }
    csvSetBusy(true);
    csvSetResult(null);
    try {
      const r = await importItemsCsv(csvText);
      csvSetResult({
        tone: "ok",
        text: `Imported ${r.itemsCreated} item(s)${r.consignorsCreated ? ` and ${r.consignorsCreated} new consignor(s)` : ""} — intake is zero-cent, nothing was credited yet.`,
        rows: [],
      });
      setCsvText("");
      onIntaken?.();
    } catch (err) {
      csvSetResult({ tone: "error", text: err.message || "Import failed", rows: err.rowErrors ?? [] });
    } finally {
      csvSetBusy(false);
    }
  }

  function onCsvFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setCsvText(String(reader.result ?? ""));
    reader.onerror = () => csvSetResult({ tone: "error", text: `Could not read ${file.name}.`, rows: [] });
    reader.readAsText(file);
  }

  async function submitConsignor(e) {
    e.preventDefault();
    const pct = Number(cPct);
    if (!Number.isInteger(pct) || pct < 0 || pct > 100) {
      cSetResult({ tone: "error", text: "Base split must be an integer 0–100." });
      return;
    }
    cSetBusy(true);
    cSetResult(null);
    try {
      const r = await createConsignor({ name: cName.trim(), contact: cContact.trim() || null, basePct: pct });
      cSetResult({ tone: "ok", text: `Consignor "${r.name}" intaken (id ${r.consignorId}) at ${r.basePct}% base split.` });
      setCName(""); setCContact(""); setCpct(String(DEFAULT_BASE_PCT));
      onIntaken?.();
    } catch (err) {
      cSetResult({ tone: "error", text: err.message || "Intake failed" });
    } finally {
      cSetBusy(false);
    }
  }

  async function submitItem(e) {
    e.preventDefault();
    const cents = dollarsToCents(iAsking);
    if (cents == null) {
      iSetResult({ tone: "error", text: "Asking price must be dollars with up to two decimals, e.g. 12.50." });
      return;
    }
    iSetBusy(true);
    iSetResult(null);
    try {
      const r = await createItem({
        consignor: iConsignor, isbn: iIsbn.trim(), title: iTitle.trim(),
        category: iCategory, condition: iCondition, askingCents: cents, accession: iAccession.trim(),
      });
      iSetResult({ tone: "ok", text: `Item intaken for ${iConsignor} (item ${r.itemId}) at ${formatCents(r.askingCents)} — status received, no money moved yet.` });
      setIsbn(""); setTitle(""); setIAsking(""); setIAccession("");
      onIntaken?.();
    } catch (err) {
      iSetResult({ tone: "error", text: err.message || "Intake failed" });
    } finally {
      iSetBusy(false);
    }
  }

  const locked = !canWrite;
  const lockNote = "Owner role required for intake; staff can read the ledger.";

  return (
    <div className="intake-grid">
      <section className="table-card" aria-label="Consignor intake">
        <h2 className="section-title">Intake a consignor</h2>
        <p className="aging-note">Idempotent: re-submitting the same name is rejected and nothing is credited.</p>
        <form className="intake-form" onSubmit={submitConsignor}>
          <label className="field">
            <span className="field-label">Name</span>
            <input type="text" value={cName} onChange={(e) => setCName(e.target.value)}
                   placeholder="e.g. Marisol Ortega" required disabled={locked} />
          </label>
          <label className="field">
            <span className="field-label">Contact <span className="field-optional">optional</span></span>
            <input type="text" value={cContact} onChange={(e) => setCContact(e.target.value)}
                   placeholder="email or phone" disabled={locked} />
          </label>
          <label className="field">
            <span className="field-label">Base split %</span>
            <input type="number" inputMode="numeric" min={0} max={100} step={1} value={cPct}
                   onChange={(e) => setCpct(e.target.value)} required disabled={locked}
                   title="Consignor's share of each sale, integer percent" />
          </label>
          {locked && <p className="stmt-readonly" title={lockNote}>{lockNote}</p>}
          {cResult && <Notice tone={cResult.tone}>{cResult.text}</Notice>}
          <button type="submit" className="btn btn-primary" disabled={cBusy || locked}
                  title={locked ? lockNote : "Create the consignor"}>
            {cBusy ? "Intaking…" : locked ? "Intake (owner only)" : "Intake consignor"}
          </button>
        </form>
      </section>

      <section className="table-card" aria-label="Item intake">
        <h2 className="section-title">Intake items</h2>
        <p className="aging-note">Key: consignor + ISBN + condition + accession. Intake is a zero-cent ledger event.</p>
        <form className="intake-form" onSubmit={submitItem}>
          <label className="field">
            <span className="field-label">Consignor</span>
            <select value={iConsignor} onChange={(e) => setIConsignor(e.target.value)} required disabled={locked}>
              {consignors.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
            </select>
          </label>
          <label className="field">
            <span className="field-label">ISBN (13 digits)</span>
            <input type="text" inputMode="numeric" value={iIsbn} onChange={(e) => setIsbn(e.target.value)}
                   placeholder="978…" required pattern="\d{13}" maxLength={17} disabled={locked} />
          </label>
          <label className="field field-wide">
            <span className="field-label">Title</span>
            <input type="text" value={iTitle} onChange={(e) => setTitle(e.target.value)}
                   placeholder="Book title" required disabled={locked} />
          </label>
          <label className="field">
            <span className="field-label">Category</span>
            <select value={iCategory} onChange={(e) => setICategory(e.target.value)} disabled={locked}>
              {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Condition</span>
            <select value={iCondition} onChange={(e) => setICondition(e.target.value)} disabled={locked}>
              {CONDITIONS.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Asking ($)</span>
            <input type="text" inputMode="decimal" value={iAsking} onChange={(e) => setIAsking(e.target.value)}
                   placeholder="12.50" required disabled={locked} />
          </label>
          <label className="field">
            <span className="field-label">Accession <span className="field-optional">optional</span></span>
            <input type="text" value={iAccession} onChange={(e) => setIAccession(e.target.value)}
                   placeholder="shop accession no." disabled={locked} />
          </label>
          {locked && <p className="stmt-readonly" title={lockNote}>{lockNote}</p>}
          {iResult && <Notice tone={iResult.tone}>{iResult.text}</Notice>}
          <button type="submit" className="btn btn-primary" disabled={iBusy || locked || !consignors.length}
                  title={locked ? lockNote : "Intake one physical copy"}>
            {iBusy ? "Intaking…" : locked ? "Intake (owner only)" : consignors.length ? "Intake item" : "Add a consignor first"}
          </button>
        </form>
      </section>
      <section className="table-card csv-card" aria-label="Bulk CSV import and export">
        <h2 className="section-title">Bulk CSV</h2>
        <p className="aging-note csv-note">
          Header: consignor,base_pct,isbn,title,category,condition,asking_cents,accession. Malformed rows are
          reported with line numbers and nothing is imported; re-importing is rejected, never double-credited.
        </p>
        <form className="intake-form" onSubmit={submitCsv}>
          <label className="field field-wide">
            <span className="field-label">CSV file</span>
            <input type="file" accept=".csv,text/csv" onChange={onCsvFile} disabled={locked || csvBusy} />
          </label>
          <label className="field field-wide">
            <span className="field-label">…or paste CSV text</span>
            <textarea rows={6} value={csvText} onChange={(e) => setCsvText(e.target.value)}
                      placeholder={"consignor,base_pct,isbn,title,category,condition,asking_cents,accession\nMarisol Ortega,55,9780441013593,Dune,sci-fi,Fine,1250,ACC-1"}
                      disabled={locked || csvBusy} />
          </label>
          {locked && <p className="stmt-readonly" title={lockNote}>{lockNote}</p>}
          {csvResult && (
            <div className="field-wide">
              <Notice tone={csvResult.tone}>{csvResult.text}</Notice>
              {csvResult.rows?.length > 0 && (
                <ul className="csv-errors" aria-label="Malformed rows">
                  {csvResult.rows.map((row, i) => (
                    <li key={i}><span className="csv-line">line {row.line}</span> {row.message}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <div className="csv-actions">
            <button type="submit" className="btn btn-primary" disabled={csvBusy || locked}
                    title={locked ? lockNote : "Import all rows atomically"}>
              {csvBusy ? "Importing…" : locked ? "Import (owner only)" : "Import CSV"}
            </button>
            <a className="btn" href={itemsCsvUrl()} download="items.csv"
               title="Download the full inventory as CSV (round-trips with this import)">
              Download items CSV
            </a>
          </div>
        </form>
      </section>
    </div>
  );
}