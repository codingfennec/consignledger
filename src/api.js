export async function fetchSummary(signal) {
  const res = await fetch("/api/summary", { signal });
  if (!res.ok) throw new Error(`Summary request failed (${res.status})`);
  return res.json();
}