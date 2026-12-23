import { useEffect, useMemo, useRef, useState } from "react";
import { useGraphControls } from "./controls.tsx";
import { renderGraph } from "./renderer.ts";
import type { Link } from "./reader.ts";
import { matches } from "../shared/search.tsx";

type Point = Link & {topic:string; missing?:boolean; kind?:"topic"|"attachment"|"tag"; href?:string};
export type Network = {nodes:Point[]; edges:{a:number;b:number}[]};
export type GraphData = Network & {
  related?: string[];
  tags?: {a:number;name:string}[];
  missing?: {a:number;name:string}[];
  attachments?: {a:number;title:string;href:string}[];
};

// Only notes have durable positive ids. Share one virtual node across all references to the same target.
function expand(data:GraphData, archive:boolean):Network {
  const nodes = [...data.nodes], edges = [...data.edges];
  const ids = new Map<string,number>(), seen = new Set<string>();
  function connect(a:number, key:string, point:Omit<Point,"id">) {
    let id = ids.get(key);
    if (!id) {
      id = -ids.size - 1;
      ids.set(key,id);
      nodes.push({...point,id});
    }
    if (!seen.has(a+":"+id)) edges.push({a,b:id});
    seen.add(a+":"+id);
  }
  for (const {id,topic} of data.nodes) connect(id,"topic:"+topic,{
    kind:"topic",topic,title:topic,href:"/brain?topic="+encodeURIComponent(topic)+(archive?"&archive=1":"")
  });
  for (const {a,name} of data.tags ?? []) connect(a,"tag:"+name.toLowerCase(),{
    kind:"tag",topic:"",title:"#"+name,href:"/brain?q="+encodeURIComponent(name)+(archive?"&archive=1":"")
  });
  for (const {a,name} of data.missing ?? []) connect(a,"missing:"+name.toLowerCase(),{
    missing:true,topic:"",title:name,href:"/brain?q="+encodeURIComponent(name)+(archive?"&archive=1":"")
  });
  for (const {a,title,href} of data.attachments ?? []) connect(a,href,{kind:"attachment",topic:"",title,href});
  return {nodes,edges};
}

const icons = {
  "zoom in":"M5 12h14M12 5v14", "zoom out":"M5 12h14",
  "fit graph":"M3 9V4h5m8 0h5v5m0 6v5h-5M8 20H3v-5M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0",
  "full screen":"M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6",
  "exit full screen":"M10 4v6H4m16 0h-6V4m0 16v-6h6M4 14h6v6",
};
function Tool({name,run}:{name:keyof typeof icons;run:()=>void}) {
  return <button aria-label={name} title={name} onClick={run}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d={icons[name]}/></svg>
  </button>;
}

// The database allocates increasing ids. Imported notes appear in import order.
function usePlayback(network:Network, playing:boolean, play:(value:boolean)=>void) {
  const [limit,show] = useState(0);
  const order = useMemo(()=>network.nodes.filter(n=>n.id>0).sort((a,b)=>a.id-b.id),[network]);
  useEffect(()=>{
    if (!playing) {show(0); return;}
    const start = performance.now();
    const timer = setInterval(()=>{
      const fraction = (performance.now()-start)/12000;
      if (fraction >= 1) play(false);
      else show(Math.ceil(order.length*fraction));
    },120);
    return ()=>clearInterval(timer);
  },[playing,order,play]);
  return useMemo(()=>{
    if (!playing) return network;
    const nodes = order.slice(0,Math.max(1,limit));
    const ids = new Set(nodes.map(n=>n.id));
    for(const {a,b} of network.edges) if(ids.has(a) && b<0) ids.add(b);
    nodes.push(...network.nodes.filter(n=>n.id<0 && ids.has(n.id)));
    return {nodes,edges:network.edges.filter(e=>ids.has(e.a)&&ids.has(e.b))};
  },[network,playing,order,limit]);
}

export function Graph({data,q,clear,archive,results}:{data:GraphData;q:string;clear:()=>void;archive:boolean;results?:Link[]}) {
  const topic = new URLSearchParams(location.search).get("topic");
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<ReturnType<typeof renderGraph>|null>(null);
  const [focus,pick] = useState(0), [full,expandView] = useState(false);
  const [local,setLocal] = useState(Number(new URLSearchParams(location.search).get("local"))||0);
  const [playing,play] = useState(false);
  const all = useMemo(()=>expand(data,archive),[data,archive]);
  const root = data.nodes.find(n=>n.id===local);
  const {network,settings,controls} = useGraphControls(all,root?.id??0,()=>{pick(0);play(p=>!p)},playing);
  const visible = usePlayback(network,playing,play);
  const current = visible.nodes.find(n=>n.id===focus);
  const found = useMemo(()=>{
    if (!q.trim()) return [];
    const ids = new Set(results?.map(r=>r.id));
    return visible.nodes.filter(n=>matches(n.title+" "+n.topic,q)||ids.has(n.id));
  },[visible,q,results]);
  useEffect(()=>{
    function open(id:number) {
      const node=all.nodes.find(n=>n.id===id);
      if (!node) return;
      if (node.kind==="attachment") window.open(node.href,"_blank","noopener,noreferrer");
      else if (node.missing) pick(id);
      else location.assign(node.href??"/brain/"+id);
    }
    const graph=renderGraph(canvas.current!,visible,pick,open);
    scene.current=graph;
    return ()=>{graph.destroy();scene.current=null};
  },[all]);
  useEffect(()=>{scene.current?.setData(visible,!playing)},[visible,playing]);
  useEffect(()=>{
    scene.current?.update({focus:q.trim()?0:current?.id??0,root:root?.id??0,matches:q.trim()?new Set(found.map(n=>n.id)):null,settings});
  },[current,root,found,q,settings]);
  useEffect(()=>{
    function escape(e:KeyboardEvent) {
      if(e.key!=="Escape" || e.defaultPrevented || (e.target as Element).closest("input,textarea")) return;
      if(focus) pick(0);
      else if(playing) play(false);
      else expandView(false);
    }
    function revealSearch() { expandView(false); }
    const search = document.querySelector("#brain .top input");
    search?.addEventListener("focus",revealSearch);
    window.addEventListener("keydown",escape);
    return ()=>{window.removeEventListener("keydown",escape);search?.removeEventListener("focus",revealSearch)};
  },[focus,playing]);
  function neighborhood(id:number) {
    pick(0); setLocal(id); play(false);
    const url=new URL(location.href);
    if(id) url.searchParams.set("local",String(id)); else url.searchParams.delete("local");
    history.replaceState(null,"",url);
  }
  return <section className={"graph-stage"+(full?" fullscreen":"")} aria-label="graph">
    <canvas className="network" tabIndex={0} ref={canvas} aria-label="linked notes"
      aria-description="Drag a note to move it. Drag the background to pan. Use + and − to zoom, arrow keys to pan, or / to find a note."/>
    {controls}
    <div className="camera">
      <Tool name="zoom in" run={()=>scene.current?.zoom(1.4)}/>
      <Tool name="zoom out" run={()=>scene.current?.zoom(1/1.4)}/>
      <Tool name="fit graph" run={()=>scene.current?.fit()}/>
      <Tool name={full?"exit full screen":"full screen"} run={()=>expandView(!full)}/>
    </div>
    {root && <div className="local-root"><button onClick={()=>neighborhood(0)}>← {topic||"all notes"}</button> <a href={"/brain/"+root.id}>{root.title}</a></div>}
    {playing && <button className="playback" onClick={()=>play(false)}>stop import order playback</button>}
    {!network.nodes.length && <p className="empty-map">{data.nodes.length?"no matching notes":"no notes yet"}</p>}
    {q.trim() && <div className="graph-results">
      {found.slice(0,40).map(n=><div className="entry" key={n.id}>
        <a href={n.href??"/brain/"+n.id} rel="noreferrer">{n.title}</a>
        <button onClick={()=>{clear();pick(n.id);scene.current?.center(n.id)}}>locate</button>
      </div>)}
      {!found.length && results && <p>no matching nodes</p>}
      <a href={"/brain?q="+encodeURIComponent(q)+(archive?"&archive=1":"")+(topic?"&topic="+encodeURIComponent(topic):"")}>search {topic||"all notes"} →</a>
    </div>}
    {current && !playing && !q.trim() && <div className="selected" role="group" aria-label="note actions">
      <a href={current.href??"/brain/"+current.id} rel="noreferrer">{current.missing?"create ":""}{current.title}</a>
      {current.id>0 && <>
        <a href={"/brain/"+current.id} target="_blank" rel="noreferrer">new tab</a>
        {local!==current.id && <button onClick={()=>neighborhood(current.id)}>local graph</button>}
      </>}
      <button onClick={()=>pick(0)}>close</button>
    </div>}
  </section>;
}
