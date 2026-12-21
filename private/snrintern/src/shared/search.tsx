// The search above the content: it lists what matches what is typed. "/" goes to it.
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

type BarProps = { hint: string; value: string; type: (text: string) => void; onKeyDown: (e: KeyboardEvent) => void };

export function SearchBar({ hint, value, type, onKeyDown }: BarProps) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const slash = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "/" || (e.target as Element).closest("input, textarea")) return;
      e.preventDefault();
      input.current!.focus();
    };
    addEventListener("keydown", slash);
    return () => removeEventListener("keydown", slash);
  }, []);
  return (
    <div className="search" role="search">
      <svg viewBox="0 0 16 16" aria-hidden><circle cx="7" cy="7" r="5" /><path d="M11 11l3.5 3.5" /></svg>
      <input ref={input} type="search" aria-label={hint.startsWith("search") ? hint : `search ${hint}`} placeholder={hint} autoComplete="off" value={value} onChange={(e) => type(e.target.value)} onKeyDown={onKeyDown} />
      <kbd>/</kbd>
    </div>
  );
}

export const matches = (text: string, typed: string) => typed.toLowerCase().split(/\s+/).every((word) => text.toLowerCase().includes(word));

/** Something a page can find, and what choosing it does. `says` is found too, though not shown. `where` is the search bar, for a card to open beside. */
export type Thing = { key: string; name: string; about?: string; says?: string; open: (where: DOMRect) => void };
const MOST = 8;

/** The bar, with what it found under it: arrows and enter, or a click. */
export function Search({ hint, things }: { hint: string; things: Thing[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [typed, setTyped] = useState("");
  const [on, setOn] = useState(0);
  const found = typed.trim() ? things.filter((t) => matches(`${t.name} ${t.about ?? ""} ${t.says ?? ""}`, typed.trim())).slice(0, MOST) : [];
  const type = (text: string) => { setTyped(text); setOn(0); };
  const choose = (t: Thing) => { type(""); t.open(box.current!.getBoundingClientRect()); };
  const key = (e: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) { e.preventDefault(); setOn(Math.max(0, Math.min(found.length - 1, on + step))); }
    if (e.key === "Enter" && found[on]) choose(found[on]);
    if (e.key === "Escape") type("");
  };
  return (
    <div className="finder" ref={box}>
      <SearchBar hint={hint} value={typed} type={type} onKeyDown={key} />
      {typed.trim() && (
        <div className="found">
          {found.map((t, i) => <button key={t.key} className={i === on ? "on" : ""} onPointerEnter={() => setOn(i)} onClick={() => choose(t)}><span>{t.name}</span><small>{t.about}</small></button>)}
          {!found.length && <p>nothing</p>}
        </div>
      )}
    </div>
  );
}
