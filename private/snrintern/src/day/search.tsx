// The search box: dims what doesn't match on the page, and lists what matches anywhere else: days on the daily page, goals
// and days on the other two.
import { useEffect, useRef, useState } from "react";
import { dateOf, dayMonth, isMeeting, nice, type DayModel, type Task } from "./model.ts";

export function Search({ model: { slug, page, hint }, shown, q, set }: { model: DayModel; shown: Task[]; q: string; set: (q: string) => void }) {
  const input = useRef<HTMLInputElement>(null), [found, setFound] = useState<Task[]>([]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "/" && !(e.target as HTMLElement).closest("input, textarea, select, dialog")) { e.preventDefault(); input.current!.focus(); } };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    if (!q) return setFound([]);
    const stop = new AbortController(); // a newer search, or none, drops this one
    const wait = setTimeout(async () => {
      const r = await fetch(`/api/${slug}?limit=200&q=${encodeURIComponent(q)}`, { redirect: "manual", signal: stop.signal }).catch(() => null);
      if (r?.ok) setFound(((await r.json()) as { rows: Task[] }).rows.filter((t) => (t.level === "day" || (t.level === "week" && page !== "day")) && dateOf(t)).sort((a, b) => dateOf(b).localeCompare(dateOf(a))));
    }, 180);
    return () => { clearTimeout(wait); stop.abort(); };
  }, [q, slug, page]);
  const ids = new Set(shown.map((t) => t.id)), others = q ? found.filter((t) => !ids.has(t.id) && !isMeeting(t)).slice(0, 12) : [];
  return <div className="search" role="search">
    <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="5" /><path d="M11 11l4 4" /></svg>
    <input ref={input} type="search" value={q} onChange={(e) => set(e.target.value.trimStart())} placeholder={hint} aria-label="search" autoComplete="off" /><kbd>/</kbd>
    {others.length > 0 && <ul className="others">{others.map((t) => <li key={t.id}><a href={`/${slug}/${page === "day" ? "" : "week/"}${dateOf(t)}`}>{t.title}</a><small>{t.level === "week" ? `week of ${dayMonth(dateOf(t))}` : nice(dateOf(t))}</small></li>)}</ul>}
  </div>;
}
