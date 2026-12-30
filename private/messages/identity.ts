import { createConnection } from "node:net";

function readContacts(path:string) {
  return new Promise<string>((resolve,reject)=>{
    const socket=createConnection(path);
    const timer=setTimeout(()=>socket.destroy(Error("Contact lookup timed out")),1500);
    let data="";
    socket.setEncoding("utf8");
    socket.on("data",chunk=>{ data+=chunk; });
    socket.once("end",()=>resolve(data));
    socket.once("error",reject);
    socket.once("close",()=>clearTimeout(timer));
  });
}

export function identity(path?:string) {
  let rooms=new Map<string,string>(), senders=new Map<string,string>();
  let fallbacks=new Map<string,string>(), pins=new Map<string,boolean>();
  let pending:Promise<void>|undefined;
  let available=false;
  async function load() {
    if (!path) return;
    try {
      const data=JSON.parse(await readContacts(path));
      rooms=new Map(data.rooms);
      senders=new Map(data.senders);
      fallbacks=new Map(data.fallbacks);
      pins=new Map(data.pins);
      available=true;
    } catch {
      rooms.clear();
      senders.clear();
      fallbacks.clear();
      pins.clear();
      available=false;
    }
  }
  return {
    get available() { return available; },
    refresh() {
      return pending ??= load().finally(()=>{pending=undefined;});
    },
    pinned(room:string) { return pins.get(room); },
    title(room:string, current?:string) {
      return rooms.get(room) || (!current || /^unknown user$/i.test(current.trim()) ? fallbacks.get(room) : current);
    },
    sender(id:string,displayName?:string) {
      if(id?.startsWith("@telegram_")) return displayName || id.split(":")[0].slice(10);
      return senders.get(id) || displayName?.replace(/ \(WA\)$/,"") || id?.split(":")[0].replace(/^@whatsapp_/,"");
    }
  };
}
