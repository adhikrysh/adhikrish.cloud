// The schedule is the only entry point. No user-supplied URLs or credentials.
type Env = {
  DB: D1Database;
  WISPR_KEY: string;
  WISPR_HEARTBEAT: string;
  WISPR_TEST_URL?: string;
};
type Session = { client_id: string; refresh_token: string; access_token: string; expires_at: number };
type Meeting = {
  id: string; start: string; title?: string; modified_at: string; finalized: boolean; history_locked?: boolean;
  transcript?: string; content?: string; summary?: string; todos?: unknown[]; has_transcript?: boolean;
};
type Link = { note: number; revision: number; modified: string };
const api = "https://api.wisprflow.ai/connect/mcp";
const tokenUrl = "https://mcp-auth.wisprflow.com/oauth2/token";
const heartbeat = "https://uptime.adhikrish.cloud/_heartbeat/meeting%20backup";
const bytes = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const encode = (v: Uint8Array) => btoa(String.fromCharCode(...v));

async function client(env: Env, sealed: string) {
  const key = await crypto.subtle.importKey("raw", bytes(env.WISPR_KEY), "AES-GCM", false, ["encrypt", "decrypt"]);
  const [iv, data] = sealed.split(".");
  let auth: Session = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(iv) }, key, bytes(data))));
  const base = env.WISPR_TEST_URL;
  let calls = 0;
  async function send(url: string, headers: Record<string,string>, body: string) {
    if (++calls > 36) throw Error("request budget");
    return fetch(url, { method: "POST", redirect: "manual", headers, body, signal: AbortSignal.timeout(15000) });
  }
  async function refresh() {
    const response = await send(base ? base + "/token" : tokenUrl, {"content-type":"application/x-www-form-urlencoded"},
      new URLSearchParams({grant_type:"refresh_token", refresh_token:auth.refresh_token, client_id:auth.client_id, resource:api}).toString());
    if (!response.ok) throw Error("authorization");
    const grant = await response.json<{access_token:string; refresh_token?:string; expires_in?:number}>();
    if (!grant.access_token) throw Error("authorization");
    auth = { ...auth, access_token:grant.access_token, refresh_token:grant.refresh_token || auth.refresh_token,
      expires_at:Date.now() + (grant.expires_in || 3600)*1000 };
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce}, key, new TextEncoder().encode(JSON.stringify(auth)));
    await env.DB.prepare("UPDATE wispr_sync SET session=? WHERE singleton=1").bind(encode(nonce)+"."+encode(new Uint8Array(encrypted))).run();
  }
  if (auth.expires_at < Date.now()+60000) await refresh();
  let session = "", protocol = "2025-06-18", sequence = 0;
  async function rpc(method:string, params:unknown, retry=true): Promise<any> {
    const id = ++sequence, notify = method==="notifications/initialized";
    const r = await send(base ? base+"/mcp" : api, {
      authorization:"Bearer "+auth.access_token, "content-type":"application/json", accept:"application/json, text/event-stream",
      "mcp-protocol-version":protocol, ...(session ? {"mcp-session-id":session} : {})
    }, JSON.stringify({jsonrpc:"2.0", ...(notify ? {} : {id}), method, params}));
    if (retry && r.status===401) { await refresh(); return rpc(method,params,false); }
    if (!r.ok) throw Error("transport");
    session = r.headers.get("mcp-session-id") || session;
    if (notify) return;
    const text = await r.text();
    const messages = r.headers.get("content-type")?.includes("event-stream")
      ? text.split("\n").filter(l=>l.startsWith("data:")).map(l=>JSON.parse(l.slice(5))) : [JSON.parse(text)];
    const reply = messages.find(m=>m.id===id);
    if (!reply?.result || reply.error || reply.result.isError) throw Error("tool");
    return reply.result;
  }
  const init = await rpc("initialize",{protocolVersion:protocol,capabilities:{},clientInfo:{name:"wispr-meetings",version:"1"}});
  protocol = init.protocolVersion || protocol;
  await rpc("notifications/initialized",{});
  return async function tool(name:"search_meetings"|"get_meeting",args:object) {
    const result = await rpc("tools/call",{name,arguments:args});
    return JSON.parse(result.content.map((c:{text?:string})=>c.text||"").join(""));
  };
}

type Tool = Awaited<ReturnType<typeof client>>;
const page = {char_limit:40000};
const MORE = /\n\n\(\.\.\.truncated, \d+ chars remaining; continue with \w+\.start_char=(\d+)\.\.\.\)$/;
// the transcript is wrapped in two guard lines meant for a model reading it; they aren't part of what was said
const clean = (s = "") => s.replace(/^<<<PARTICIPANT NAMES[^\n]*>>>\n/, "").replace(/\n<<<END TRANSCRIPT>>>\s*$/, "");

/** One field (transcript or content) in full: the first page as given, then every page after it. */
async function whole(tool: Tool, id: string, field: "transcript" | "content", first: string): Promise<string> {
  let text = "", page = clean(first);
  for (;;) {
    const more = page.match(MORE);
    text += more ? page.slice(0, more.index) : page;
    if (!more) return text.trim();
    const next: Meeting = await tool("get_meeting", { meeting_id: id, [`view_${field}`]: { start_char: Number(more[1]), char_limit: 40000 } });
    if (!next[field] || next.id!==id) throw Error("missing page");
    page = clean(next[field]);
  }
}

async function save(db:D1Database, tool:Tool, item:Meeting, linked?:Link) {
  const m:Meeting = await tool("get_meeting",{meeting_id:item.id,view_transcript:page,view_content:page});
  if (m.id!==item.id || m.history_locked || m.finalized===false) throw Error("meeting changed");
  const transcript = await whole(tool,m.id,"transcript",m.transcript || "");
  const notes = await whole(tool,m.id,"content",m.content || "");
  if ((m.has_transcript || item.has_transcript) && !transcript) throw Error("missing transcript");
  const todos = (m.todos||[]).map(t=>"- "+(typeof t==="string"?t:JSON.stringify(t))).join("\n");
  const sections = [["summary",m.summary?.trim()],["my notes",notes],["to-dos",todos],["transcript",transcript]];
  const body = sections.filter(([,value])=>value).map(([label,value])=>"## "+label+"\n\n"+value).join("\n\n");
  if (!body) throw Error("empty source");
  if (new TextEncoder().encode(body).length>500000) throw Error("note too large");
  const modified = m.modified_at || item.modified_at;
  const prior = linked && await db.prepare("SELECT revision,archived FROM brain WHERE id=?").bind(linked.note).first<{revision:number; archived:number}>();
  if (linked && prior?.revision===linked.revision && !prior.archived) {
    await db.batch([
      db.prepare("UPDATE brain SET body=?,revision=revision+1,changed=CURRENT_TIMESTAMP WHERE id=? AND revision=?").bind(body,linked.note,linked.revision),
      db.prepare("UPDATE wispr_notes SET modified=?,revision=revision+1 WHERE meeting=? AND changes()=1").bind(modified,item.id)
    ]);
  } else {
    // The user edited the old copy. Keep it intact. Give the new source a unique title.
    const date = new Intl.DateTimeFormat("en-CA",{timeZone:"America/Los_Angeles"}).format(new Date(item.start));
    let title = (date+" "+(m.title || item.title || "untitled")).slice(0,440).trim();
    if (linked || await db.prepare("SELECT 1 FROM brain_names WHERE name=?").bind(title).first())
      title+=" (Wispr "+crypto.randomUUID().slice(0,8)+")";
    await db.batch([
      db.prepare("INSERT INTO brain(title,topic,body,refs) VALUES(?,'work',?,'[]')").bind(title,body),
      db.prepare("INSERT INTO wispr_notes(meeting,modified,note,revision) SELECT ?,?,id,revision FROM brain WHERE title=? ON CONFLICT(meeting) DO UPDATE SET note=excluded.note,modified=excluded.modified,revision=excluded.revision").bind(m.id,modified,title)
    ]);
  }
  const copy = await db.prepare("SELECT b.body FROM brain b JOIN wispr_notes w ON w.note=b.id WHERE w.meeting=? AND w.modified=?").bind(item.id,modified).first<string>("body");
  if (copy!==body) throw Error("verification");
}

// Claim a short lease. Delay another full scan for a day only after a confirmed heartbeat.
export async function backup(env: Env) {
  const db=env.DB, now=Date.now();
  const row=await db.prepare("UPDATE wispr_sync SET due=? WHERE singleton=1 AND due<=? RETURNING session,cursor").bind(now+900000,now).first<{session:string;cursor:string|null}>();
  if (!row) return;
  let stage="authentication";
  try {
    const tool=await client(env,row.session);
    stage="listing";
    const result=await tool("search_meetings",{sort:"start",since:new Date(now-31*86400000).toISOString(),limit:100,...(row.cursor?{cursor:row.cursor}:{})});
    const meetings:Meeting[]=result.meetings;
    if (!Array.isArray(meetings) || result.has_more && (!result.next_cursor || result.next_cursor===row.cursor)) throw Error("page");
    const ready=meetings.filter(m=>m.finalized && !m.history_locked);
    if (ready.some(m=>!m.id || !m.modified_at)) throw Error("metadata");
    const known=await db.prepare("SELECT meeting,note,revision,modified FROM wispr_notes WHERE meeting IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(ready.map(m=>m.id))).all<Link & {meeting:string}>();
    const byId=new Map(known.results.map(x=>[x.meeting,x]));
    const pending=ready.filter(m=>byId.get(m.id)?.modified!==m.modified_at);
    stage="copy";
    // One transcript per invocation keeps memory and request counts bounded.
    if (pending.length) await save(db,tool,pending[0],byId.get(pending[0].id));
    if (pending.length>1 || result.has_more) {
      await db.prepare("UPDATE wispr_sync SET due=0,cursor=?,failure=NULL WHERE singleton=1")
        .bind(pending.length>1?row.cursor:result.next_cursor).run();
      return;
    }
    stage="heartbeat";
    const response=await fetch(env.WISPR_TEST_URL?env.WISPR_TEST_URL+"/heartbeat":heartbeat,
      {method:"POST",headers:{authorization:"Bearer "+env.WISPR_HEARTBEAT},redirect: "manual",signal:AbortSignal.timeout(10000)});
    if (!response.ok) throw Error("report");
    await db.prepare("UPDATE wispr_sync SET completed=?,due=?,cursor=NULL,failure=NULL WHERE singleton=1").bind(now,now+86400000).run();
  } catch {
    await db.prepare("UPDATE wispr_sync SET failure=?,cursor=NULL WHERE singleton=1").bind(stage).run();
    throw Error("meeting backup failed during "+stage);
  }
}
