// Footnotes: how a page's numbers are made, worked through with its own. A mark is shown once, where its kind of number first appears.
import type { ReactNode } from "react";
import { Change } from "./change.tsx";
import { standing, type Series } from "./series.ts";

export const Mark = ({ n }: { n: number }) => <sup className="mark">{n}</sup>;
export const Notes = ({ children }: { children: ReactNode }) => <ol className="notes">{children}</ol>;

/** One number worked through: what it is now, what it usually is, and the difference. */
export function Example({ s, now }: { s: Series; now: string }) {
  const at = standing(s);
  return at && (
    <table>
      <thead><tr><th /><th>{now}</th><th>usually</th><th>change</th></tr></thead>
      <tbody><tr><td>{s.name}</td><td>{s.show(at.now)}</td><td>{s.show(at.usual)}</td><td><Change by={at.by} better={s.better} normal={at.normal} /></td></tr></tbody>
    </table>
  );
}
