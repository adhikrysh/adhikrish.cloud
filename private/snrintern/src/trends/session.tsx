// A session, as its day's card tells it. Its own page has the rest.
import { short, weekday } from "../shared/dates.ts";
import { say } from "./lifts.ts";
import type { SessionsOf } from "./model.ts";
import { PAGE } from "./page.ts";
import { factsOf, lengthOf, type Session } from "./training.ts";

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const words = (s: string) => s.toLowerCase().split(/\W+/).filter(Boolean).sort().join(" ");

export function WholeSession({ of, s }: { of: SessionsOf; s: Session }) {
  const zones = of.zones.map((z) => Number(s.value(z) ?? 0)), notes = text(of.notes && s.value(of.notes));
  const length = lengthOf(of, s), facts = factsOf(of, s).filter((f) => f.name !== of.time.name || f.text !== length).filter((f) => words(f.text) !== words(s.name));
  return (
    <article className="session">
      <h2>{s.name}</h2>
      <p className="about">{[`${weekday(s.day)} ${short(s.day)}`, length].filter(Boolean).join(", ")}</p>
      {s.lifts.length > 0 && <dl>{s.lifts.map((l, i) => <div key={i}><dt>{l.exercise}</dt><dd>{say(l.sets)}</dd></div>)}</dl>}
      {facts.length > 0 && <dl>{facts.map((f) => <div key={f.name}><dt>{f.name}</dt><dd>{f.text}</dd></div>)}</dl>}
      {zones.some(Boolean) && (
        <section>
          <span className="about">minutes by heart rate zone</span>
          <div className="zones">{zones.map((m, i) => m > 0 && <i key={i} style={{ flex: m, opacity: (i + 1) / zones.length }} />)}</div>
          <div className="key">{zones.map((m, i) => <span key={i}>{i + 1} <b>{m}</b></span>)}</div>
        </section>
      )}
      {notes && <p className="said">{notes}</p>}
      <p className="whole"><a href={`/${PAGE.slug}/${s.id}`}>the whole session</a></p>
    </article>
  );
}
