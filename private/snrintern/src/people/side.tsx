// The search, and under it everyone looked at: the last one open, the rest folded to a name.
import { createPortal } from "react-dom";
import { full } from "../shared/dates.ts";
import { SearchBar } from "../shared/search.tsx";
import type { Node } from "./graph.ts";
import { byId, graph, hint, labelOf } from "./network.ts";

type Props = { typed: string; found: Node[]; seen: string[]; open: string; type: (text: string) => void; pick: (id: string) => void; remove: (id: string) => void };

export function Side({ typed, found, seen, open, type, pick, remove }: Props) {
  return (
    <aside className="side">
      {createPortal(<SearchBar hint={hint} value={typed} type={type} onKeyDown={(e) => { if (e.key === "Enter" && found[0]) pick(found[0].id); if (e.key === "Escape") type(""); }} />, document.getElementById("people-search")!)}
      {typed.trim() ? (found.length ? found.map((n) => <button key={n.id} className="name" onClick={() => pick(n.id)}>{n.label}</button>) : <p className="empty">nothing matches "{typed.trim()}".</p>)
        : seen.map((id) => (
          <article key={id} className={id === open ? "open" : ""}>
            <button className="name" aria-expanded={id === open} onClick={() => pick(id === open ? "" : id)}>{byId.get(id)!.label}</button>
            <button className="remove" aria-label={`remove ${byId.get(id)!.label}`} onClick={() => remove(id)}>×</button>
            {id === open && <About n={byId.get(id)!} pick={pick} />}
          </article>
        ))}
    </aside>
  );
}

const label = (field: string) => field.replaceAll("_", " ");
/** Everything their row holds, whoever says they're linked to them, and the way to their page. */
function About({ n, pick }: { n: Node; pick: (id: string) => void }) {
  const links = (ids: string[]) => ids.map((id) => <button key={id} onClick={() => pick(id)}>{byId.get(id)!.label}</button>);
  const mine = graph.edges.filter((e) => e.from === n.id), theirs = [...new Set(graph.edges.filter((e) => e.to === n.id && !mine.some((m) => m.to === e.from)).map((e) => e.from))].sort((a, b) => byId.get(a)!.label.localeCompare(byId.get(b)!.label));
  return (
    <div className="about">
      {Object.entries(n.data).map(([field, value]) => {
        const to = mine.filter((e) => e.field === field).map((e) => e.to);
        return <section key={field}><h3>{label(field)}</h3>{to.length ? links(to) : <p><Said value={value} /></p>}</section>;
      })}
      {[...new Set(theirs.map((id) => labelOf(byId.get(id)!)))].map((tab) => <section key={tab}><h3>{tab === labelOf(n) ? `other ${tab}` : tab}</h3>{links(theirs.filter((id) => labelOf(byId.get(id)!) === tab))}</section>)}
      <p className="whole"><a href={`/${n.tab}/${n.row}`}>the whole row</a></p>
    </div>
  );
}

function Said({ value }: { value: Node["data"][string] }) {
  const text = Array.isArray(value) ? value.join(", ") : String(value);
  if (/^https?:\/\//.test(text)) return <a href={text} target="_blank" rel="noopener noreferrer">{text.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</a>;
  return /^\d{4}-\d\d-\d\d$/.test(text) ? full(text) : text;
}
