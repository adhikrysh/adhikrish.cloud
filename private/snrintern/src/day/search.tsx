// The search box: dims what doesn't match on the page, and lists what matches anywhere else: days on the daily page, goals
// and days on the other two.
import { useEffect, useState } from "react";
import { SearchBar } from "../shared/search.tsx";
import { dateOf, dayMonth, nice, type DayModel, type Task } from "./model.ts";

export function Search({ model: { slug, page, hint }, shown, q, set }: { model: DayModel; shown: Task[]; q: string; set: (q: string) => void }) {
  const [found, setFound] = useState<Task[]>([]);
  useEffect(() => {
    if (!q) return setFound([]);
    const stop = new AbortController(); // a newer search, or none, drops this one
    const wait = setTimeout(async () => {
      const r = await fetch(`/api/${slug}?limit=200&q=${encodeURIComponent(q)}`, { redirect: "manual", signal: stop.signal }).catch(() => null);
      if (r?.ok) setFound(((await r.json()) as { rows: Task[] }).rows.filter((t) => (t.level === "day" || (t.level === "week" && page !== "day")) && dateOf(t)).sort((a, b) => dateOf(b).localeCompare(dateOf(a))));
    }, 180);
    return () => { clearTimeout(wait); stop.abort(); };
  }, [q, slug, page]);
  const ids = new Set(shown.map((t) => t.id)), others = q ? found.filter((t) => !ids.has(t.id)).slice(0, 12) : [];
  return <div className="finder">
    <SearchBar hint={hint} value={q} type={(text) => set(text.trimStart())} onKeyDown={(e) => { if (e.key === "Escape") set(""); }} />
    {others.length > 0 && <ul className="others">{others.map((t) => <li key={t.id}><a href={`/${slug}/${page === "day" ? "" : "week/"}${dateOf(t)}`}>{t.title}</a><small>{t.level === "week" ? `week of ${dayMonth(dateOf(t))}` : nice(dateOf(t))}</small></li>)}</ul>}
  </div>;
}
