// How a number reads. The server writes pages and the agents' answers with these, and the browser draws its graphs with them, so a
// number reads the same everywhere. Nothing is imported here: src/trends bundles it.
export type Unit = { type?: string; unit?: string };

export const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
/** A whole number with commas every three digits, as toLocaleString("en-US") writes it, without the cost of a locale lookup
 * on every call (it was the largest single cost of the health page). */
export const grouped = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
/** A value in its unit, as precise as the field: whole numbers for int fields, one decimal otherwise; minutes past an hour read "7h 40m". */
export function amount(f: Unit | undefined, v: number): string {
  if (f?.unit === "s" && Math.abs(v) >= 60) { // a time: 28:22, 1:02:05
    const t = Math.round(Math.abs(v)), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = String(t % 60).padStart(2, "0");
    return `${v < 0 ? "-" : ""}${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${sec}`;
  }
  if (f?.unit?.startsWith("min/")) { const s = Math.round(v * 60); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} ${f.unit.slice(3)}`; } // a pace: 5:42 /km
  if (f?.unit === "min" && Math.abs(Math.round(v)) >= 60) { const t = Math.abs(Math.round(v)); return `${v < 0 ? "-" : ""}${Math.floor(t / 60)}h${t % 60 ? ` ${t % 60}m` : ""}`; }
  const n = Math.abs(v) >= 100 || f?.type === "int" ? grouped(Math.round(v)) : fmt(Math.round(v * 10) / 10);
  return f?.unit ? `${n}${f.unit === "%" ? "" : " "}${f.unit}` : n;
}
/** "resting_hr" -> "resting hr", "hrv_ms" -> "hrv": the unit is shown with the value. */
export const metricName = (name: string) => name.replace(/_(ms|min|kg|km|bpm|s|m)$/, "").replaceAll("_", " ");
/** A clock time for minutes from midnight ("-20" is 11:40pm the night before). */
export const hhmm = (m: number) => { const d = ((Math.round(m) % 1440) + 1440) % 1440, h = Math.floor(d / 60); return `${h % 12 || 12}${d % 60 ? `:${String(d % 60).padStart(2, "0")}` : ""}${h < 12 ? "am" : "pm"}`; };
