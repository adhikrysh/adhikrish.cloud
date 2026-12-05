// Predictions: how the settled ones went, then every bet on a timeline.
import { useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { Pop } from "../shared/pop.tsx";
import { DATA } from "../shared/page.ts";
import { Search } from "../shared/search.tsx";
import { soonest, standing, tone, type Dated } from "./bet.ts";
import type { Bet, Data } from "./model.ts";
import { Slip } from "./slip.tsx";
import { Timeline } from "./timeline.tsx";

const { bets, hint } = DATA as Data;
const dated = bets.filter((b): b is Dated => !!b.due).sort(soonest), undated = bets.filter((b) => !b.due);
const scored = bets.filter((b) => b.verdict && b.sure !== undefined), open = bets.filter((b) => !b.over), next = dated.find((b) => !b.over);
const says = (b: Bet) => [b.why, b.must, b.outcome, b.made, b.due, b.over ? "settled" : "open"].join(" ");

function Page() {
  const [opened, setOpened] = useState<{ b: Bet; where: DOMRect } | null>(null);
  const show = (b: Bet, where: DOMRect) => setOpened({ b, where });
  return <>
    {createPortal(<Search hint={hint} things={bets.map((b) => ({ key: String(b.id), name: b.what, about: standing(b), says: says(b), open: (where) => show(b, where) }))} />, document.getElementById("finder")!)}
    {createPortal(<>
      {scored.length > 0 && <div><b>{scored.filter((b) => b.right).length} of {scored.length}</b><span>came true</span></div>}
      {scored.length > 0 && <div><b>{Math.round(scored.reduce((sum, b) => sum + b.sure!, 0) / scored.length)}%</b><span>how sure you were</span></div>}
      {open.length > 0 && <div><b>{open.length}</b><span>open{next && <>, next <span className={tone(next)}>{standing(next)}</span></>}</span></div>}
    </>, document.getElementById("lead")!)}
    {undated.length > 0 && <p className="undated">{undated.map((b) => <button key={b.id} onClick={(e) => show(b, e.currentTarget.getBoundingClientRect())}><span>{b.sure !== undefined && <b>{b.sure}%</b>} {b.what}</span> <small>{standing(b)}</small></button>)}</p>}
    {dated.length > 0 && <Timeline bets={dated} open={show} />}
    {!bets.length && <p className="empty">nothing yet.</p>}
    {opened && <Pop at={opened.where} close={() => setOpened(null)}><Slip b={opened.b} /></Pop>}
  </>;
}

createRoot(document.getElementById("bets")!).render(<Page />);
