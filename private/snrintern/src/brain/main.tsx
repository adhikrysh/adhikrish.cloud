import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { Graph, type Network } from "./graph.tsx";
import { read, preview, type Note } from "./reader.ts";

const route = location.pathname.split("/")[2] || "";
const params = new URLSearchParams(location.search);
const archive = params.get("archive")==="1";
const topic = params.get("topic");
const graph = route==="graph";
const fresh = route==="new";
const empty: Note = {id:0,title:"",topic:topic||"",body:"",links:[],backlinks:[],revision:0,archived:0};
type Results = {notes: (Note & {excerpt:string})[];next_offset:number|null};

async function api(path:string,options?:RequestInit) {
  const r=await fetch("/api/_brain"+path,options);
  if (!r.headers.get("content-type")?.includes("application/json")) throw Error("couldn't reach your notes. check sign-in.");
  const value=await r.json();
  if (!r.ok) throw Error(value.error);
  return value;
}

function Reader({note}:{note:Note}) {
  const [edit,setEdit]=useState(fresh), [draft,change]=useState(note), [saving,save]=useState(false);
  const [error,report]=useState(""), [pdf,open]=useState(""), [full,expand]=useState(false);
  useEffect(()=>{
    const guard=(e:BeforeUnloadEvent)=>{if(edit && draft!==note && !saving)e.preventDefault()};
    const escape=(e:KeyboardEvent)=>{if(e.key==="Escape")open("")};
    window.addEventListener("beforeunload",guard);
    window.addEventListener("keydown",escape);
    return ()=>{window.removeEventListener("beforeunload",guard);window.removeEventListener("keydown",escape)};
  },[edit,draft,saving,note]);
  if(edit) return <form className="column editor" onSubmit={async e=>{
    e.preventDefault(); save(true);
    try {
      const {title,topic,body,revision,archived}=draft;
      const result=await api(fresh?"":"/"+note.id,{method:fresh?"POST":"PUT",headers:{"content-type":"application/json"},
        body:JSON.stringify({title,topic,body,revision,archived})});
      location.replace("/brain/"+result.id);
    } catch(e){ report((e as Error).message);save(false); }
  }}>
    <input required aria-label="title" placeholder="title" value={draft.title} onChange={e=>change({...draft,title:e.target.value})}/>
    <input required aria-label="topic" placeholder="topic" value={draft.topic} onChange={e=>change({...draft,topic:e.target.value})}/>
    <textarea aria-label="Markdown" placeholder="write in Markdown. link with [[note title]]." value={draft.body} onChange={e=>change({...draft,body:e.target.value})}/>
    <div className="actions"><button disabled={saving}>save</button>
      {fresh?<a href="/brain">cancel</a>:<button type="button" onClick={()=>{change(note);setEdit(false)}}>cancel</button>}
      <label><input type="checkbox" checked={!!draft.archived} onChange={e=>change({...draft,archived:+e.target.checked})}/> archived</label>
    </div>{error && <p role="alert">{error}</p>}
  </form>;
  return <div className={pdf?"split":""}>
    <div className="column">
      <div className="actions"><a href={"/brain?topic="+encodeURIComponent(note.topic)+(note.archived?"&archive=1":"")}>{note.topic}</a>
        {note.archived===1 && <span>archived</span>}<button onClick={()=>setEdit(true)}>edit</button></div>
      <h1>{note.title}</h1>
      <div className="prose" onClick={e=>{
        const a=(e.target as Element).closest("a");
        if(a && !e.metaKey && !e.ctrlKey && preview(a.href)){e.preventDefault();open(a.href);expand(false)}
      }} dangerouslySetInnerHTML={{__html:read(note)}}/>
      {!!note.backlinks.length && <><h2>linked from</h2>{note.backlinks.map(l=><p key={l.id}><a href={"/brain/"+l.id}>{l.title}</a></p>)}</>}
    </div>
    {pdf && <aside className={full?"expanded":""}><div className="actions">
      <button onClick={()=>expand(!full)}>{full?"restore":"full screen"}</button>
      <a target="_blank" rel="noreferrer" href={pdf}>open original</a>
      <button onClick={()=>open("")}>close</button></div>
      <iframe title="PDF preview" referrerPolicy="no-referrer" src={preview(pdf)}/></aside>}
  </div>;
}

function excerpt(text:string) {
  return text.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g,"$2")
    .replace(/\[([^\]]+)\]\([^)]+\)/g,"$1")
    .replace(/\|[ :|-]+\|/g," ").replace(/[\[\]*#`|]/g,"").replace(/\s+/g," ").trim();
}

function Brain() {
  const [q,type]=useState(params.get("q")||"");
  const [result,set]=useState<Note|Network|Results|undefined>(fresh?empty:undefined);
  const [error,report]=useState("");
  useEffect(()=>{
    if(fresh)return;
    const controller=new AbortController();
    report("");
    const timer=setTimeout(()=>{
      const path=route?"/"+route+(graph?location.search:""):"?"+new URLSearchParams({...Object.fromEntries(params),q});
      api(path,{signal:controller.signal}).then(set).catch(e=>{if(!controller.signal.aborted)report(e.message)});
    },q?140:0);
    return ()=>{clearTimeout(timer);controller.abort()};
  },[graph||route?"":q]);
  useEffect(()=>{
    const slash=(e:KeyboardEvent)=>{
      if(e.key==="/" && !/INPUT|TEXTAREA/.test((e.target as Element).tagName)){
        e.preventDefault();document.querySelector<HTMLInputElement>("#brain input[type=search]")?.focus();
      }
    };
    window.addEventListener("keydown",slash);return ()=>window.removeEventListener("keydown",slash);
  },[]);
  const page=(offset:number)=>"?"+new URLSearchParams({...Object.fromEntries(params),q,offset:String(offset)});
  const offset=Number(params.get("offset")||0);
  return <>
    <div className="top">
      <div className="actions"><a href="/brain">notes</a><a href="/brain/graph">graph</a><a href="/brain/new">new</a><a href="/brain?archive=1">archive</a></div>
      <form action="/brain" className="search"><input aria-label="search notes" name="q" type="search" placeholder={graph?"find a node":"search notes"} value={q} onChange={e=>{
        type(e.target.value);
        if(!route){params.delete("offset");params.set("q",e.target.value);history.replaceState(null,"","?"+params)}
      }}/><kbd>/</kbd>
      {archive && <input type="hidden" name="archive" value="1"/>}
      {topic && <input type="hidden" name="topic" value={topic}/>}</form>
    </div>
    {error?<p role="alert">{error}</p>:!result?<p>loading…</p>:"nodes" in result?<Graph data={result} q={q}/>:
      "notes" in result?<div className="column">
        {(topic||archive)&&<h2>{topic||"archive"}</h2>}
        {!result.notes.length&&<p>{q?"no matching notes":"no notes yet"}</p>}
        {result.notes.map(n=><div className="entry" key={n.id}><a href={"/brain/"+n.id}>{n.title}</a>
          <small>{n.topic}</small><p>{excerpt(n.excerpt)}</p></div>)}
        <div className="actions">{offset>0&&<a href={page(Math.max(0,offset-40))}>previous</a>}
        {result.next_offset!=null&&<a href={page(result.next_offset)}>next</a>}</div>
      </div>:<Reader note={result}/>}
  </>;
}
createRoot(document.getElementById("brain")!).render(<Brain/>);
