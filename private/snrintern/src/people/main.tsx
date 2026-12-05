// People: a map of who he knows and what joins them, with a search and whoever he has looked at beside it.
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { around, byId, graph, search } from "./network.ts";
import { PeopleMap, type Go } from "./map.tsx";
import { Side } from "./side.tsx";

const SEEN = "people seen"; // kept until the browser tab closes
const asked = new URLSearchParams(location.search).get("q") ?? "", named = graph.nodes.find((n) => n.label.toLowerCase() === asked.toLowerCase())?.id ?? ""; // a link to someone, from another page

function People() {
  const [seen, setSeen] = useState<string[]>(() => [...new Set([named, ...(JSON.parse(sessionStorage.getItem(SEEN) ?? "[]") as string[])])].filter((id) => byId.has(id)));
  const [open, setOpen] = useState(named), [typed, setTyped] = useState(named ? "" : asked), [over, setOver] = useState("");
  const go = useRef<Go>(() => {});
  useEffect(() => sessionStorage.setItem(SEEN, JSON.stringify(seen)), [seen]);

  const type = (text: string) => { setTyped(text); history.replaceState(null, "", text.trim() ? `?q=${encodeURIComponent(text.trim())}` : location.pathname); };
  const pick = (id: string) => { type(""); setOpen(id); if (id && !seen.includes(id)) setSeen([id, ...seen]); };
  const find = (id: string) => { pick(id); if (id) go.current(id); };
  const remove = (id: string) => { setSeen(seen.filter((x) => x !== id)); if (id === open) setOpen(""); };

  const found = typed.trim() ? search(typed.trim()) : [];
  const lit = typed.trim() ? new Set(found.map((n) => n.id)) : open ? around(open) : over ? around(over) : null;
  if (!graph.nodes.length) return <p className="empty">nothing yet.</p>;
  return <>
    <PeopleMap lit={lit} open={open} pick={pick} over={setOver} go={go} />
    <Side typed={typed} found={found} seen={seen} open={open} type={type} pick={find} remove={remove} />
  </>;
}

createRoot(document.getElementById("people")!).render(<People />);
