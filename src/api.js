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

export async function fetchItems(signal) {
  const res = await fetch("/api/items?limit=12", { signal });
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