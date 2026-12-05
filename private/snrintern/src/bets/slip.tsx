// A bet, whole: how sure, what, how far along, and what would make it right.
import type { ReactNode } from "react";
import { full } from "../shared/dates.ts";
import { dated, gone, must, standing, tone, whose, type Dated } from "./bet.ts";
import type { Bet } from "./model.ts";

export function Slip({ b }: { b: Bet }) {
  const { who, what } = whose(b.what), right = b.must && must(b.must);
  return (
    <div className="slip">
      <header>
        {b.sure !== undefined ? <b>{b.sure}<i>%</i></b> : <b />}
        <span>{who && <span className="pill outline">{who}</span>}{b.verdict && <span className={`pill outline ${tone(b)}`}>{b.verdict}</span>}</span>
      </header>
      <h2>{what}</h2>
      {b.due && <Along b={b as Dated} />}
      {right && (
        <Part name={`right if${right.by && right.by !== b.due ? `, by ${full(right.by)}` : ""}`}>
          <ul>{right.all.map((text) => <li key={text} className={b.right ? "good" : ""}><span>{dated(text)}</span></li>)}</ul>
        </Part>
      )}
      {b.why && <Part name="because"><p>{dated(b.why)}</p></Part>}
      {b.outcome && <Part name="what happened"><p>{dated(b.outcome)}</p></Part>}
    </div>
  );
}

/** From the day it was made to the day it's settled, and where today is. */
function Along({ b }: { b: Dated }) {
  const far = `${100 * gone(b)}%`;
  return (
    <div className="along">
      <div className="track"><i className={tone(b)} style={{ width: far }} />{!b.over && <em style={{ left: far }} />}</div>
      <div className="ends"><span>{b.made && full(b.made)}</span>{!b.verdict && <span className={tone(b) || "now"}>{standing(b)}</span>}<span>{full(b.due)}</span></div>
    </div>
  );
}

const Part = ({ name, children }: { name: string; children: ReactNode }) => <section><h3>{name}</h3>{children}</section>;
