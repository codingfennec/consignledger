// Integer cents in, display strings out. The API never sends floats.
export function formatCents(cents) {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100);
  const remainder = String(abs % 100).padStart(2, "0");
  return `${sign}$${dollars}.${remainder}`;
}

export function formatPct(pct) {
  return `${pct}%`;
}

// Strict dollars → integer cents ("12.50" → 1250). Never floats: the string
// is parsed digit-by-digit, and more than two decimals is rejected (null).
export function dollarsToCents(input) {
  const m = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(String(input ?? "").trim());
  if (!m) return null;
  return Number(m[1]) * 100 + Number(String(m[2] ?? "").padEnd(2, "0"));
}