import { useEffect, useMemo, useRef, useState } from "react";
import type { Network } from "./graph.tsx";

type Node = Network["nodes"][number];
const palette = ["blue", "lilac", "gold", "pink", "cyan"];
type Group = { query: string; color: string };
const defaults = {
  arrows:false, labels:1, nodeSize:1, lineWidth:1,
  center:1, repel:1, link:1, distance:1,
};
// Remember only display and physics preferences. Keep search strings and groups in memory.
const preferences = "brain.graph.display";
function savedDisplay() {
  try {
    const saved = JSON.parse(localStorage.getItem(preferences) || "null");
    if (saved && typeof saved.arrows==="boolean" && Object.keys(defaults).every(k=>
      k==="arrows" || (Number.isFinite(saved[k]) && saved[k]>=0 && saved[k]<=3))) {
      return saved as typeof defaults;
    }
  } catch { /* Storage may be unavailable in private browsing. */ }
  return defaults;
}
const all = { query:"", existing:true, orphans:true, tags:false, topics:false, attachments:false, depth:1 };

// Terms intersect. Quotes keep a phrase together and a leading minus excludes matches.
function matcher(query: string) {
  const terms = Array.from(query.toLowerCase().matchAll(/(-?)(?:(topic|title):)?("[^"]*"?|\S+)/g),
    ([, minus, field, term]) => ({ exclude:!!minus, field, text:term.replaceAll('"',"") }));
  return ({title,topic}:Node) => terms.every(({exclude,field,text}) => {
    const value = field==="topic" ? topic : field==="title" ? title : title+" "+topic;
    return value.toLowerCase().includes(text)!==exclude;
  });
}

function filter(data:Network, local:number, options:typeof all): Network {
  const match = matcher(options.query);
  let nodes = data.nodes.filter(n => n.id===local || (
    (!options.existing || !n.missing) && (options.topics || n.kind!=="topic")
    && (options.tags || n.kind!=="tag") && (options.attachments || n.kind!=="attachment") && match(n)));
  const ids = new Set(nodes.map(n=>n.id));
  let edges = data.edges.filter(({a,b})=>ids.has(a) && ids.has(b));
  if (local) {
    const seen = new Set([local]);
    for (let step=0; step<options.depth; step++) {
      const next = edges.filter(({a,b})=>seen.has(a) || seen.has(b));
      for (const {a,b} of next) { seen.add(a); seen.add(b); }
    }
    nodes = nodes.filter(n=>seen.has(n.id));
    edges = edges.filter(({a,b})=>seen.has(a) && seen.has(b));
  } else if (!options.orphans) {
    const linked = new Set(edges.flatMap(({a,b})=>[a,b]));
    nodes = nodes.filter(n=>linked.has(n.id));
  }
  return { nodes, edges };
}

function groupColors(data:Network, groups:Group[]) {
  const style = getComputedStyle(document.documentElement);
  const colors = new Map<number,string>();
  for (const {query,color} of groups) {
    if (!query.trim()) continue;
    const match = matcher(query);
    const paint = style.getPropertyValue("--graph-"+color).trim();
    for (const n of data.nodes) if (!colors.has(n.id) && match(n)) colors.set(n.id, paint);
  }
  return colors;
}

function Toggle({name,checked,onChange}:{name:string; checked:boolean; onChange:(v:boolean)=>void}) {
  return <label>{name}<input type="checkbox" checked={checked} onChange={e=>onChange(e.target.checked)}/></label>;
}

export function useGraphControls(data:Network, local=0, onAnimate?:()=>void, animating=false) {
  const [options, setOptions] = useState(all);
  const [display, setDisplay] = useState(savedDisplay);
  useEffect(()=>{
    try { localStorage.setItem(preferences,JSON.stringify(display)); } catch { /* In-memory settings still work. */ }
  },[display]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const network = useMemo(()=>filter(data,local,options),[data,local,options]);
  const colors = useMemo(()=>groupColors(data,groups),[data,groups]);
  const settings = useMemo(()=>({...display, colors}),[display,colors]);

  useEffect(()=>{
    if (!open) return;
    function outside(e:PointerEvent) {
      if (!panel.current?.contains(e.target as Element)) setOpen(false);
    }
    document.addEventListener("pointerdown",outside);
    return ()=>document.removeEventListener("pointerdown",outside);
  },[open]);

  function flag(name:string, key:"existing"|"orphans"|"tags"|"topics"|"attachments") {
    return <Toggle name={name} checked={options[key]} onChange={value=>setOptions({...options,[key]:value})}/>;
  }
  function slider(name:string,key:Exclude<keyof typeof defaults,"arrows">,min=0.25,max=3) {
    return <label>{name}<input type="range" min={min} max={max} step="0.05" value={display[key]}
      onChange={e=>setDisplay({...display,[key]:e.target.valueAsNumber})}/></label>;
  }
  function update(i:number, patch:Partial<Group>) {
    setGroups(groups.map((g,j)=>i===j ? {...g,...patch} : g));
  }
  const controls = <div ref={panel} className="graph-controls" onKeyDown={e=>{
    if (!open) return;
    if(e.key==="Escape"){ setOpen(false); trigger.current?.focus(); }
    e.stopPropagation();
  }}>
    <button ref={trigger} aria-label="graph settings" title="graph settings" aria-expanded={open}
      aria-controls="graph-options" onClick={()=>setOpen(!open)}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10"/>
        <circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="9" cy="18" r="2"/>
      </svg>
    </button>
    <div id="graph-options" hidden={!open}>
      <button onClick={()=>{setOptions(all); setDisplay(defaults); setGroups([])}}>restore defaults</button>
      <details open>
        <summary><span className="pill">filters</span></summary>
        {!!local && <label>depth {options.depth}<input aria-label="depth" type="range" min="1" max="5" value={options.depth}
          onChange={e=>setOptions({...options,depth:e.target.valueAsNumber})}/></label>}
        <input type="search" aria-label="filter notes" placeholder="title or topic" value={options.query}
          title='Use title: or topic: to narrow a search, quotes for a phrase, and - to exclude terms.'
          onChange={e=>setOptions({...options,query:e.target.value})}/>
        {data.nodes.some(n=>n.kind==="tag") && flag("tags","tags")}
        {data.nodes.some(n=>n.kind==="topic") && flag("topics","topics")}
        {data.nodes.some(n=>n.kind==="attachment") && flag("attachments","attachments")}
        {flag("existing notes only","existing")}
        {!local && flag("orphans","orphans")}
      </details>
      <details>
        <summary><span className="pill">groups</span></summary>
        {groups.map(({query,color},i)=><div className="graph-group" key={i}>
          <select aria-label="group color" value={color} style={{color:"var(--graph-"+color+")"}}
            onChange={e=>update(i,{color:e.target.value})}>
            {palette.map(c=><option key={c} value={c} style={{color:"var(--graph-"+c+")"}}>● {c}</option>)}
          </select>
          <input type="search" aria-label="group filter" placeholder="title or topic" value={query}
            onChange={e=>update(i,{query:e.target.value})}/>
          <button aria-label="remove group" onClick={()=>setGroups(groups.filter((_,j)=>j!==i))}>×</button>
        </div>)}
        <button onClick={()=>setGroups([...groups,{query:"",color:palette[groups.length%palette.length]}])}>new group</button>
      </details>
      <details>
        <summary><span className="pill">display</span></summary>
        <Toggle name="arrows" checked={display.arrows} onChange={arrows=>setDisplay({...display,arrows})}/>
        {slider("text fade threshold","labels",0)}
        {slider("node size","nodeSize")}
        {slider("link thickness","lineWidth")}
        {onAnimate && <button onClick={()=>{onAnimate();setOpen(false)}} title="Play notes in import order">{animating?"stop":"animate"}</button>}
      </details>
      <details>
        <summary><span className="pill">forces</span></summary>
        {slider("center force","center",0)}
        {slider("repel force","repel",0)}
        {slider("link force","link",0)}
        {slider("link distance","distance")}
      </details>
    </div>
  </div>;
  return {network,settings,controls};
}
