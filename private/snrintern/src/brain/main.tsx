import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { SearchBar } from "../shared/search.tsx";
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

const icons = {
  graph: <><circle cx="6" cy="6" r="3"/><circle cx="18" cy="10" r="3"/><circle cx="8" cy="19" r="3"/><path d="m9 7 6 2m-5 8 6-5M6.5 9l1 7"/></>,
  "all notes": <><rect x="4" y="3" width="16" height="18" rx="2.5"/><path d="M8 8h8M8 12h8M8 16h5"/></>,
  "new note": <path d="M12 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-6M16 5l3 3M9 12l9-9a2.12 2.12 0 0 1 3 3l-9 9-4 1z"/>,
  "archived notes": <><rect x="2.5" y="4" width="19" height="4.5" rx="1.2"/><path d="M4.5 9v9a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V9M10 13h4"/></>,
};

function NoteLink({name, href, active}: {name: keyof typeof icons; href: string; active?: boolean}) {
  return <a href={href} aria-label={name} title={name} aria-current={active ? "page" : undefined}>
    <svg viewBox="0 0 24 24" aria-hidden="true">{icons[name]}</svg>
  </a>;
}

function Brain() {
  const [q,type]=useState(params.get("q")||"");
  const [result,set]=useState<Note|Network|Results|undefined>(fresh?empty:undefined);
  const [error,report]=useState("");
  const home = !route && !topic && !archive && !q.trim() && !params.has("offset") && !params.has("list");
  useEffect(()=>{
    if(fresh)return;
    const controller=new AbortController();
    report("");
    const timer=setTimeout(()=>{
      const path=home?"/graph":route?"/"+route+(graph?location.search:""):"?"+new URLSearchParams({...Object.fromEntries(params),q});
      api(path,{signal:controller.signal}).then(set).catch(e=>{if(!controller.signal.aborted)report(e.message)});
    },q?140:0);
    return ()=>{clearTimeout(timer);controller.abort()};
  },[graph||route?"":q]);
  function search(value:string) {
    type(value);
    if (route) return;
    params.delete("offset");
    if (value) params.set("q",value); else params.delete("q");
    history.replaceState(null,"",params.size ? "?"+params : "/brain");
  }
  const page=(offset:number)=>"?"+new URLSearchParams({...Object.fromEntries(params),q,offset:String(offset)});
  const offset=Number(params.get("offset")||0);
  return <>
    <div className="top">
      <SearchBar hint={graph?"find a node":"search notes"} value={q} type={search} onKeyDown={e=>{
        if(e.key==="Escape") search("");
        if(e.key==="Enter" && route && !graph) location.assign("/brain?q="+encodeURIComponent(q));
      }}/>
      <div className="note-tools" role="group" aria-label="notes">
        {!home && <NoteLink name="graph" href="/brain"/>}
        <NoteLink name="all notes" href="/brain?list=1" active={params.has("list")}/>
        <NoteLink name="new note" href={"/brain/new"+(topic?"?topic="+encodeURIComponent(topic):"")} active={fresh}/>
        <NoteLink name="archived notes" href="/brain?archive=1" active={archive}/>
      </div>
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

type Imported = { title: string; topic: string; source: string; body: string; archived: number };

function ImportNotes() {
  const [notes, setNotes] = useState<Imported[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, report] = useState("");
  const [issues, setIssues] = useState<string[]>([]);

  async function select(file?: File) {
    setNotes([]);
    setIssues([]);
    report("");
    if (!file) return;
    setBusy(true);
    try {
      const rows = JSON.parse(await file.text());
      if (!Array.isArray(rows) || !rows.length || !rows.every(n =>
        n && typeof n.title === "string" && n.title.trim() && typeof n.topic === "string" && n.topic.trim() &&
        typeof n.body === "string" && typeof n.source === "string" && /^[\w-]{10,100}$/.test(n.source) && n.archived === 0
      ) || new Set(rows.map(n => n.source)).size !== rows.length) throw Error();
      setNotes(rows);
      report(rows.length + " notes ready");
    } catch {
      report("choose a JSON export of active notes with unique source IDs.");
    } finally { setBusy(false); }
  }

  async function run() {
    setBusy(true);
    setIssues([]);
    let verified = 0, added = 0;
    const conflicts: string[] = [];
    const summary = () => verified + " of " + notes.length + " verified, " + added + " added";
    try {
      report("checking existing notes…");
      const sources: { source: string; id: number }[] = await api("/sources", {cache:"no-store"});
      const existing = new Map(sources.map(n => [n.source, n.id]));
      for (let i = 0; i < notes.length; i += 4) {
        const batch = await Promise.allSettled(notes.slice(i, i+4).map(async ({ title, topic, body, source }) => {
          let id = existing.get(source);
          if (!id) {
            const saved = await api("", { method:"POST", headers:{"content-type":"application/json"},
              body:JSON.stringify({ title, topic, body, source }) });
            id = saved.id;
            added++;
          }
          const read = await api("/"+id, {cache:"no-store"});
          if (read.source === source && read.title === title && read.topic === topic && read.body === body && read.archived === 0) verified++;
          else conflicts.push(title);
        }));
        const failed = batch.find(r => r.status === "rejected");
        if (failed) throw failed.reason;
        report(summary());
      }
      setIssues(conflicts);
      if (!conflicts.length) setNotes([]);
    } catch (error) {
      report(summary() + ". " + (error as Error).message + ". retry to resume.");
    } finally { setBusy(false); }
  }

  return <div className="column">
    <a href="/brain">← notes</a>
    <h1>import notes</h1>
    <p>choose your JSON file. existing notes will be checked and left unchanged.</p>
    <input type="file" accept=".json" aria-label="notes file" disabled={busy}
      onChange={e => select(e.target.files?.[0])}/>
    <div className="actions">{!!notes.length && <button disabled={busy} onClick={run}>import and verify</button>}
      <p role="status">{status}</p></div>
    {!!issues.length && <><p>these notes differ from the file. kept the stored versions.</p>
      <ul>{issues.map((title,i) => <li key={i}>{title}</li>)}</ul></>}
  </div>;
}

createRoot(document.getElementById("brain")!).render(!route && params.has("import") ? <ImportNotes/> : <Brain/>);
