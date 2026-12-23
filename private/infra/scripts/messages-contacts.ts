// Offline companion to the gateway. Opening the local socket requests one
// snapshot. There is no query language or access to message bodies.
import { createServer } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { rmSync } from "node:fs";

const [database,path] = process.argv.slice(2);
function snapshot() {
  const db = new DatabaseSync(database,{readOnly:true,timeout:500});
  try {
    db.exec("BEGIN");
    const accounts = db.prepare("SELECT u.id,u.bridge_id,d.jid FROM user_login u JOIN whatsmeow_device d ON d.jid LIKE u.id||':%' WHERE u.user_mxid='@owner:messages.invalid'").all();
    if (accounts.length!==1) throw Error("Expected one linked owner");
    const {id,bridge_id,jid} = accounts[0];
    // WhatsApp contacts can be stored by phone number or by linked ID.
    // Only resolve existing bridge users. A push name is not a saved name.
    const users = db.prepare(`
      WITH users AS (
        SELECT id FROM ghost WHERE bridge_id=?
        UNION SELECT other_user_id FROM portal WHERE bridge_id=? AND receiver=?
      )
      SELECT u.id, g.name, CAST(m.pn AS TEXT) AS phone,
        coalesce(nullif(trim(c.full_name),''),nullif(trim(b.full_name),''),
                 nullif(trim(c.first_name),''),nullif(trim(b.first_name),'')) AS saved
      FROM users u
      LEFT JOIN ghost g ON g.bridge_id=? AND g.id=u.id
      LEFT JOIN whatsmeow_lid_map m ON (u.id GLOB 'lid-*' AND m.lid=substr(u.id,5))
        OR (u.id NOT GLOB 'lid-*' AND m.pn=u.id)
      LEFT JOIN whatsmeow_contacts c ON c.their_jid=coalesce(m.pn,u.id)||'@s.whatsapp.net'
        AND c.our_jid=?
      LEFT JOIN whatsmeow_contacts b ON b.their_jid=(CASE WHEN u.id GLOB 'lid-*' THEN substr(u.id,5) ELSE m.lid END)||'@lid'
        AND b.our_jid=?
    `).all(bridge_id,bridge_id,id,bridge_id,jid,jid);
    const senders = new Map<string,string>(), saved = new Set<string>();
    for (const user of users) {
      if (typeof user.id!=="string" || !/^(lid-)?\d+$/.test(user.id)) continue;
      const ghost=typeof user.name==="string" ? user.name.replace(/ \(WA\)$/,"").trim() : "";
      const phone=user.id.startsWith("lid-") ? user.phone : user.id;
      const valid=ghost && !/^unknown user$/i.test(ghost) && ghost!==user.id &&
        "lid-"+ghost.replace(/^\+/,"")!==user.id;
      const name=typeof user.saved==="string" ? user.saved : valid ? ghost :
        typeof phone==="string" && /^\d+$/.test(phone) ? "+"+phone : "";
      if (name) senders.set("@whatsapp_"+user.id+":messages.invalid",name);
      if (user.saved) saved.add(user.id);
    }
    const rooms = new Map<string,string>(), fallbacks = new Map<string,string>();
    const pins = new Map<string,boolean>();
    // Group portals can be shared. Only consult the linked owner's settings.
    const settings = new Map<string,boolean>();
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='whatsmeow_chat_settings'").get()) {
      for (const row of db.prepare("SELECT chat_jid,pinned FROM whatsmeow_chat_settings WHERE our_jid=?").iterate(jid)) {
        if (typeof row.chat_jid==="string") settings.set(row.chat_jid,!!row.pinned);
      }
    }
    for (const row of db.prepare(`
      SELECT p.mxid,p.id,p.other_user_id,
        coalesce(l.pn||'@s.whatsapp.net',n.lid||'@lid') AS alternate
      FROM portal p
      LEFT JOIN whatsmeow_lid_map l ON p.id LIKE '%@lid' AND l.lid=substr(p.id,1,instr(p.id,'@')-1)
      LEFT JOIN whatsmeow_lid_map n ON p.id LIKE '%@s.whatsapp.net' AND n.pn=substr(p.id,1,instr(p.id,'@')-1)
      WHERE p.bridge_id=? AND p.receiver IN (?, '')
    `).iterate(bridge_id,id)) {
      if (typeof row.mxid!=="string" || typeof row.id!=="string") continue;
      const pinned=settings.get(row.id) ?? (typeof row.alternate==="string" ? settings.get(row.alternate) : undefined);
      if (pinned!==undefined) pins.set(row.mxid,pinned);
      if (typeof row.other_user_id!=="string") continue;
      const name=senders.get("@whatsapp_"+row.other_user_id+":messages.invalid");
      if (name) (saved.has(row.other_user_id) ? rooms : fallbacks).set(row.mxid,name);
    }
    return JSON.stringify({senders:[...senders],rooms:[...rooms],fallbacks:[...fallbacks],pins:[...pins]});
  } finally { db.close(); }
}

process.umask(0o077);
rmSync(path,{force:true});
createServer(socket=>{
  socket.on("error",()=>socket.destroy());
  try { socket.end(snapshot()); }
  catch { socket.destroy(); }
}).listen(path);
