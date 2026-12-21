import { useEffect, useMemo, useRef, useState } from "react";
import { select } from "d3-selection";
import { zoom } from "d3-zoom";
import type { Link } from "./reader.ts";

export type Network = { nodes: (Link & {topic:string})[]; edges: {a:number;b:number}[] };

// Keep each topic together. A stable spiral around each centre makes the map stay put while searching.
function layout(data: Network) {
  const groups = Map.groupBy(data.nodes, n => n.topic);
  const mobile = window.matchMedia("(max-width:720px)").matches;
  const cols = Math.max(1, Math.min(groups.size, Math.ceil(Math.sqrt(groups.size * (mobile ? 0.75 : 1.8)))));
  const topics = [...groups].map(([topic,notes],i) => {
    const row = Math.floor(i/cols);
    const rowSize = Math.min(cols, groups.size - row*cols);
    const x = 140 + (cols-rowSize)*140 + i%cols*280, y = 115 + row*250;
    const points = notes.map((n,j) => {
      const r = 89*Math.sqrt(j/notes.length), angle = j*2.39996;
      return {...n,x:x+r*Math.cos(angle),y:y+r*Math.sin(angle)};
    });
    return {topic,x,y,points};
  });
  const nodes = topics.flatMap(t => t.points);
  const byId = new Map(nodes.map(p => [p.id,p]));
  const lines = data.edges.map(e => [byId.get(e.a)!,byId.get(e.b)!]);
  return {topics,nodes,lines,width:cols*280,height:Math.ceil(groups.size/cols)*250};
}

export function Graph({data,q}:{data:Network;q:string}) {
  const svg = useRef<SVGSVGElement>(null);
  const [focus,pick] = useState(0);
  const {topics,nodes,lines,width,height} = useMemo(()=>layout(data),[data]);
  const matches = nodes.filter(n => (n.title+" "+n.topic).toLowerCase().includes(q.toLowerCase()));
  const lit = new Set(focus ? [focus,...lines.filter(pair=>pair.some(n=>n.id===focus)).flat().map(n=>n.id)] : matches.map(n=>n.id));
  const current = nodes.find(n=>n.id===focus);
  const camera = useMemo(()=>zoom<SVGSVGElement,unknown>().scaleExtent([0.5,12]).on("zoom",e=>{
    svg.current?.querySelector("g")?.setAttribute("transform",e.transform.toString());
  }),[]);
  useEffect(()=>{
    if (!svg.current) return;
    const s=select(svg.current);
    s.call(camera);
    return ()=>{s.on(".zoom",null)};
  },[camera]);
  if (!nodes.length) return <p>no notes yet</p>;
  return <>
    <svg ref={svg} className="network" viewBox={`0 0 ${width} ${height}`} aria-label="linked notes">
      <g>
        {lines.map(([a,b])=><line key={a.id+"-"+b.id} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={focus===a.id||focus===b.id?"lit":""}/>)}
        {topics.map(t=><text key={t.topic} x={t.x} y={t.y+112}>{t.topic}</text>)}
        {nodes.map(n=><circle key={n.id} cx={n.x} cy={n.y} r={focus===n.id?10:6}
          opacity={lit.has(n.id)?1:0.15} onClick={()=>pick(n.id===focus?0:n.id)}><title>{n.title}</title></circle>)}
      </g>
    </svg>
    <div className="column">{current ? <><p className="selected"><a href={"/brain/"+current.id}>{current.title} →</a></p><h2>linked notes</h2>{nodes.filter(n=>lit.has(n.id)&&n.id!==focus).map(n=><p key={n.id}><a href={"/brain/"+n.id}>{n.title}</a></p>)}</> :
      q && matches.map(n=><p key={n.id}><a href={"/brain/"+n.id}>{n.title}</a></p>)}</div>
    <div className="cards topics" aria-label="topics">
      {topics.map(({topic,points})=><a key={topic} className="card" href={"/brain?topic="+encodeURIComponent(topic)}>
        <h3>{topic}</h3>
        {points.slice(0,3).map(n=><p key={n.id}>{n.title}</p>)}
      </a>)}
    </div>
  </>;
}
