// Tick precision is 0–6 digits. Reuse the formatter across all marks on a chart.
const prices = new Map();
export function fmtPx(value, digits) {
  if (!Number.isFinite(value)) return "—";
  let formatter = prices.get(digits);
  if (!formatter) {
    formatter = new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
    prices.set(digits, formatter);
  }
  return formatter.format(value);
}
