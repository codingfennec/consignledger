export async function fetchSummary(signal) {
  const res = await fetch("/api/summary", { signal });
  if (!res.ok) throw new Error(`Summary request failed (${res.status})`);
  return res.json();
}

export async function fetchConsignors(signal) {
  const res = await fetch("/api/consignors", { signal });
  if (!res.ok) throw new Error(`Consignor list failed (${res.status})`);
  return res.json();
}

export async function fetchItems(signal, limit = 12) {
  const res = await fetch(`/api/items?limit=${limit}`, { signal });
  if (!res.ok) throw new Error(`Item list failed (${res.status})`);
  return res.json();
}

export async function previewStatement({ consignorId, start, end }, signal) {
  const qs = new URLSearchParams({ consignor: consignorId, start, end });
  const res = await fetch(`/api/statements/preview?${qs}`, { signal });
  if (!res.ok) throw new Error((await res.json()).error || `Preview failed (${res.status})`);
  return res.json();
}

export async function saveStatement({ consignorId, periodStart, periodEnd }) {
  const res = await fetch("/api/statements", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ consignorId, periodStart, periodEnd }),
  });
  if (!res.ok) throw new Error((await res.json()).error || `Save failed (${res.status})`);
  return res.json();
}

export async function fetchStatements(signal) {
  const res = await fetch("/api/statements", { signal });
  if (!res.ok) throw new Error(`Statement list failed (${res.status})`);
  return res.json();
}

// One persisted statement, regenerated from the ledger (always foots).
export async function fetchStatement(id, signal) {
  const res = await fetch(`/api/statements/${id}`, { signal });
  if (!res.ok) throw new Error((await res.json()).error || `Statement ${id} failed (${res.status})`);
  return res.json();
}

// Intake writes (owner-gated on the API: staff gets 403).
export async function createConsignor({ name, contact, basePct }) {
  const res = await fetch("/api/consignors", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, contact, basePct }),
  });
  if (!res.ok) throw new Error((await res.json()).error || `Intake failed (${res.status})`);
  return res.json();
}

export async function createItem({ consignor, isbn, title, category, condition, askingCents, accession }) {
  const res = await fetch("/api/items", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ consignor, isbn, title, category, condition, askingCents, accession }),
  });
  if (!res.ok) throw new Error((await res.json()).error || `Intake failed (${res.status})`);
  return res.json();
}

// Bulk inventory CSV: export download is a plain GET; import posts the text.
export function itemsCsvUrl() {
  return "/api/items.csv";
}

export async function importItemsCsv(csv) {
  const res = await fetch("/api/items/import", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ csv }),
  });
  const data = await res.json();
  if (!res.ok) {
    const err = new Error(data.error || `Import failed (${res.status})`);
    err.rowErrors = data.errors ?? [];
    throw err;
  }
  return data;
}

// --- Aging & markdown scheduler --------------------------------------------

export async function fetchProposals(status = "proposed", signal) {
  const qs = new URLSearchParams({ status });
  const res = await fetch(`/api/markdown/proposals?${qs}`, { signal });
  if (!res.ok) throw new Error((await res.json()).error || `Proposal list failed (${res.status})`);
  return res.json();
}

export async function scanMarkdown() {
  const res = await fetch("/api/markdown/scan", { method: "POST" });
  if (!res.ok) throw new Error((await res.json()).error || `Scan failed (${res.status})`);
  return res.json();
}

export async function decideProposal(id, action) {
  const res = await fetch(`/api/markdown/proposals/${id}/${action}`, { method: "POST" });
  if (!res.ok) throw new Error((await res.json()).error || `Could not ${action} the proposal`);
  return res.json();
}

// --- Auth: session login, identity, logout (cookies ride along) -----------

export async function fetchMe(signal) {
  const res = await fetch("/api/auth/me", { signal });
  if (!res.ok) throw new Error(`Session check failed (${res.status})`);
  return (await res.json()).user ?? null;
}

export async function login(username, password) {
  const res = await fetch("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  if (!res.ok) throw new Error((await res.json()).error || `Sign in failed (${res.status})`);
  return (await res.json()).user;
}

export async function logout() {
  await fetch("/api/auth/logout", { method: "POST" });
}