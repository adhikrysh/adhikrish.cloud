import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from "d3-force";
import type { Network } from "./graph.tsx";
import { gestures } from "./gestures.ts";

export type Settings = {
  arrows?:boolean; nodeSize?:number; lineWidth?:number; labels?:number; colors?:Map<number,string>;
  center?:number; repel?:number; link?:number; distance?:number;
};
type Node = Network["nodes"][number] & {
  x:number; y:number; fx?:number|null; fy?:number|null; neighbors:Set<number>;
  sx:number; sy:number; radius:number;
};
type Edge = { source:Node; target:Node };
type Point = {x:number;y:number};

export function renderGraph(canvas:HTMLCanvasElement, data:Network, select:(id:number)=>void, open:(id:number)=>void) {
  const ctx = canvas.getContext("2d")!;
  const css = getComputedStyle(canvas);
  const color = (key:string)=>css.getPropertyValue("--"+key).trim();
  const bg=color("surface"), text=color("text"), bright=color("bright"), muted=color("muted"), faint=color("faint");
  const font = parseFloat(css.fontSize);
  const toolbar = parseFloat(color("graph-hit")) + parseFloat(color("graph-gap"));
  const widths = new Map<string,number>();
  const cache = new Map<number,Node>();
  let nodes:Node[] = [], edges:Edge[] = [];
  let width=0, height=0, scale=1, tx=0, ty=0, frame=0, fitting=true;
  let settings:Settings={}, matches:Set<number>|null=null, focus=0, root=0, hover=0, dragging:Node|undefined;

  // Simulate in world coordinates. The camera and text never affect forces.
  const links = forceLink<Node,Edge>();
  const charge = forceManyBody<Node>();
  const horizontal = forceX<Node>(), vertical = forceY<Node>();
  const sim = forceSimulation<Node>().force("link",links).force("charge",charge)
    .force("x",horizontal).force("y",vertical).force("collide",forceCollide<Node>(20))
    .alphaDecay(0.045).on("tick",draw).stop();
  function forces() {
    const {center=1,repel=1,link=1,distance=1}=settings;
    const aspect = Math.sqrt(width/height);
    horizontal.strength(0.055*center/aspect);
    vertical.strength(0.055*center*aspect);
    charge.strength(-220*repel);
    links.distance(95*distance).strength(e=>link*0.55/Math.min(e.source.neighbors.size,e.target.neighbors.size));
  }
  let previous:Network|undefined;
  function setData(network:Network,reset=true) {
    if (network===previous) return;
    previous=network;
    hover=0;
    const first = !cache.size;
    nodes=network.nodes.map(note=>{
      // Keep positions for hidden notes when toggling a filter.
      const n=cache.get(note.id) ?? {x:NaN,y:NaN,sx:0,sy:0,radius:0,neighbors:new Set<number>(),...note};
      Object.assign(n,note);
      n.neighbors.clear();
      cache.set(n.id,n);
      return n;
    });
    edges=network.edges.map(({a,b})=>{
      const source=cache.get(a)!, target=cache.get(b)!;
      source.neighbors.add(b);
      target.neighbors.add(a);
      return {source,target};
    });
    nodes.sort((a,b)=>b.neighbors.size-a.neighbors.size);
    links.links([]);
    sim.nodes(nodes);
    links.links(edges);
    forces();
    // Start close to equilibrium, then let the graph settle on screen.
    if (reset) sim.alpha(1).tick(first ? 60 : 25).restart();
    else sim.alpha(0.15).restart();
    fitting=reset;
    draw();
  }
  function fit() {
    if (!nodes.length) return;
    const x = nodes.map(n=>n.x), y = nodes.map(n=>n.y);
    const left=Math.min(...x), right=Math.max(...x), top=Math.min(...y), bottom=Math.max(...y);
    scale=Math.min(1.7,width*0.88/Math.max(1,right-left),height*0.84/Math.max(1,bottom-top));
    tx=(width-(right+left)*scale)/2;
    ty=(height-(bottom+top)*scale)/2;
    fitting=true;
  }
  function resize() {
    const ratio=window.devicePixelRatio || 1;
    const w=canvas.clientWidth || 1, h=canvas.clientHeight || 1;
    tx+=(w-width)/2; ty+=(h-height)/2;
    width=w; height=h;
    canvas.width=Math.round(w*ratio); canvas.height=Math.round(h*ratio);
    ctx.setTransform(ratio,0,0,ratio,0,0);
    ctx.font=css.fontSize+" "+css.fontFamily;
    ctx.textAlign="center"; ctx.textBaseline="middle"; ctx.lineJoin="round";
    draw();
  }
  function zoom(factor:number,p:Point={x:width/2,y:height/2}) {
    const next=Math.min(12,Math.max(0.03,scale*factor));
    tx=p.x-(p.x-tx)*next/scale;
    ty=p.y-(p.y-ty)*next/scale;
    scale=next;
    hover=0;
    fitting=false;
    schedule();
  }
  function measure(title:string) {
    if (!widths.has(title)) widths.set(title,ctx.measureText(title).width);
    return widths.get(title)!;
  }

  // Labels stay in CSS pixels. Place hubs first and reserve space for each
  // label. Always show the focused title, wrapping it within the viewport.
  function labels(visible:Node[], active:number) {
    const density=settings.labels??1;
    const space=font*1.35;
    const occupied:{x:number;y:number;w:number;h:number}[]=[];
    const detail=scale*density;
    const budget=Math.sqrt(width*height)/space * detail**0.8;
    const unrestricted=active || matches;
    // Reserve part of the overview for hubs even inside a dense cluster.
    // Never paint over another label or a higher-degree node.
    const hubs=Math.ceil(budget/3);
    const sorted=visible.filter(n=>n.id===active || density>0)
      .sort((a,b)=>Number(b.id===active)-Number(a.id===active));
    for (const n of sorted) {
      const priority=n.id===active;
      if (!unrestricted && occupied.length>=budget) break;
      const limit=Math.min(width-toolbar-space,space*(priority?20:11));
      let lines=[n.title];
      if (measure(n.title)>limit) {
        lines=[""];
        for (const word of n.title.split(" ")) {
          const last=lines.at(-1)!;
          if (last && measure(last+" "+word)>limit) lines.push(word);
          else lines[lines.length-1]=(last+" "+word).trim();
        }
      }
      const w=Math.min(limit,Math.max(...lines.map(measure)))+font, h=space*lines.length;
      const x=Math.max(w/2,Math.min(width-toolbar-w/2,n.sx));
      const offset=n.radius+h/2+font*0.25;
      let y=n.sy+offset;
      if (y+h/2>height) y=n.sy-offset;
      if (!priority) {
        if (lines.length>2 && detail<1) continue;
        const hub=n.neighbors.size>0 && occupied.length<hubs;
        const fits=(baseline:number)=>baseline>=h/2 && baseline+h/2<=height
          && !occupied.some(r=>Math.abs(r.x-x)<(r.w+w)/2 && Math.abs(r.y-baseline)<(r.h+h)/2+font/3)
          && !visible.some(r=>r!==n && (!hub || r.radius>n.radius) && Math.abs(r.sx-x)<w/2+r.radius && Math.abs(r.sy-baseline)<h/2+r.radius);
        if (!fits(y)) {
          y=n.sy-offset;
          if (!fits(y)) continue;
        }
      }
      // Fade lower-ranked titles in as the camera approaches.
      ctx.globalAlpha=unrestricted ? 1 : Math.min(1,(budget-occupied.length)/Math.max(1,budget*0.2));
      occupied.push({x,y,w,h});
      ctx.strokeStyle=bg;
      ctx.lineWidth=font*0.48;
      ctx.fillStyle=priority ? bright : text;
      lines.forEach((line,i)=>{
        const baseline=y+space*(i-(lines.length-1)/2);
        ctx.strokeText(line,x,baseline,limit);
        ctx.fillText(line,x,baseline,limit);
      });
    }
  }
  function draw() {
    if (fitting) fit();
    ctx.clearRect(0,0,width,height);
    const active=hover||focus;
    const neighbors=cache.get(active)?.neighbors;
    const lit=(n:Node)=>active ? n.id===active || neighbors?.has(n.id) : !matches || matches.has(n.id);
    const visible:Node[]=[];
    for (const n of nodes) {
      n.sx=n.x*scale+tx; n.sy=n.y*scale+ty;
      n.radius=(settings.nodeSize??1)*Math.max(0.35,Math.min(1.8,Math.sqrt(scale)))*(3+Math.sqrt(n.neighbors.size)*1.2);
      if (lit(n) && n.sx>=0 && n.sy>=0 && n.sx<=width && n.sy<=height) visible.push(n);
    }
    for (const highlighted of [false,true]) {
      if (highlighted && !active && !matches) break;
      ctx.strokeStyle=highlighted?text:faint;
      ctx.globalAlpha=highlighted ? 0.9 : active || matches ? 0.12 : 0.43;
      ctx.lineWidth=(settings.lineWidth??1)*(highlighted ? 1.5 : 1);
      ctx.beginPath();
      for (const {source:a,target:b} of edges) {
        const on=active ? active===a.id || active===b.id : matches && (lit(a)||lit(b));
        if (!!on!==highlighted) continue;
        ctx.moveTo(a.sx,a.sy);
        ctx.lineTo(b.sx,b.sy);
        if (settings.arrows) {
          const angle=Math.atan2(b.sy-a.sy,b.sx-a.sx);
          const x=b.sx-b.radius*Math.cos(angle), y=b.sy-b.radius*Math.sin(angle);
          for (const d of [-0.5,0.5]) {
            ctx.moveTo(x,y); ctx.lineTo(x-font/2*Math.cos(angle+d),y-font/2*Math.sin(angle+d));
          }
        }
      }
      ctx.stroke();
    }
    for (const n of nodes) {
      ctx.globalAlpha=lit(n) ? 1 : 0.19;
      ctx.fillStyle=settings.colors?.get(n.id) || (n.id===active?bright:lit(n)?text:muted);
      ctx.beginPath(); ctx.arc(n.sx,n.sy,n.radius,0,2*Math.PI);
      if (n.missing) {
        ctx.strokeStyle=ctx.fillStyle; ctx.lineWidth=1.5; ctx.fillStyle=bg;
        ctx.fill(); ctx.stroke();
      } else ctx.fill();
      if (n.id===active || n.id===root || matches?.has(n.id)) {
        ctx.beginPath(); ctx.arc(n.sx,n.sy,n.radius+3,0,2*Math.PI);
        ctx.strokeStyle=bright; ctx.lineWidth=1.5; ctx.stroke();
      }
    }
    ctx.globalAlpha=1;
    labels(visible,active || root);
    ctx.globalAlpha=1;
  }
  function schedule() {
    if (!frame) frame=requestAnimationFrame(()=>{frame=0;draw()});
  }
  resize();
  setData(data);
  const observer=new ResizeObserver(resize);
  const fontsReady=()=>{ widths.clear(); schedule() };
  document.fonts.addEventListener("loadingdone",fontsReady);
  observer.observe(canvas);
  const stop=gestures(canvas,{
    select,open,zoom,selected:()=>focus,
    hit(p,touch) {
      let id=0,best=Infinity;
      for (const n of nodes) {
        const d=Math.hypot(n.sx-p.x,n.sy-p.y);
        if (d<best && d<=Math.max(n.radius+3,touch?18:8)) {id=n.id;best=d}
      }
      return id;
    },
    hover(id) { if (id!==hover) {hover=id;schedule()} },
    pan(dx,dy) { hover=0; fitting=false; tx+=dx; ty+=dy; schedule() },
    drag(id,p) {
      const n=cache.get(id)!;
      fitting=false;
      if (!dragging) sim.alphaTarget(0.15).restart();
      dragging=n;
      n.x=n.fx=(p.x-tx)/scale;
      n.y=n.fy=(p.y-ty)/scale;
      schedule();
    },
    release() {
      if (!dragging) return;
      dragging.fx=dragging.fy=null;
      dragging=undefined;
      sim.alphaTarget(0);
    },
  });
  return {
    setData,zoom,
    fit() { hover=0; fitting=true; schedule() },
    center(id:number) {
      const n=cache.get(id);
      if (!n) return;
      fitting=false;
      hover=0;
      scale=Math.max(1.5,scale);
      tx=width/2-n.x*scale; ty=height/2-n.y*scale;
      schedule();
    },
    update(next:{focus:number;root:number;matches:Set<number>|null;settings:Settings}) {
      const reheat=(["center","repel","link","distance"] as const).some(k=>(settings[k]??1)!==(next.settings[k]??1));
      ({focus,root,matches,settings}=next);
      if (reheat) { forces(); sim.alpha(0.5).restart() }
      schedule();
    },
    destroy() {
      stop();
      document.fonts.removeEventListener("loadingdone",fontsReady);
      observer.disconnect();
      sim.stop();
      cancelAnimationFrame(frame);
    },
  };
}
