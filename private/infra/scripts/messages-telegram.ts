// Local: reduce the 1Password item to a validated credential pair on stdin.
// Node: build the private config without shell interpolation or logging.
// JSON is a YAML subset supported by the connector's config reader.
import {readFileSync,writeFileSync} from "node:fs";

type Field={label:string,value:string};
function credentials(source:string,local:boolean) {
  let id:string,hash:string;
  try {
    if(local) {
      const fields:Field[]=JSON.parse(source).fields;
      const field=(name:string)=>{
        const matched=fields.filter(f=>f.label===name);
        if(matched.length!==1) throw Error();
        return matched[0].value.trim();
      };
      id=field("api_id");
      hash=field("api_hash");
    } else {
      [id,hash]=source.trim().split("\n");
    }
    if(!/^[1-9]\d{0,9}$/.test(id) || Number(id)>2147483647 || !/^[0-9a-f]{32}$/i.test(hash)) throw Error();
  } catch {
    throw Error("expected one Telegram api_id and api_hash");
  }
  return {api_id:Number(id),api_hash:hash};
}

const mode=process.argv[2];
if(mode==="credentials") {
  if(process.stdout.isTTY) throw Error("refusing terminal output");
  const {api_id,api_hash}=credentials(readFileSync(0,"utf8"),true);
  process.stdout.write(api_id+"\n"+api_hash+"\n");
} else if(mode==="configure") {
  const auth=credentials(readFileSync(0,"utf8"),false);
  const config={
    homeserver:{domain:"messages.invalid"},
    appservice:{bot:{username:"telegrambot"},username_template:"telegram_{{.}}"},
    database:{type:"sqlite3-fk-wal",uri:"file:bridge.db?_txlock=immediate&_busy_timeout=10000",max_open_conns:1,max_idle_conns:1},
    bridge:{permissions:{"@owner:messages.invalid":"admin"},portal_event_buffer:64,private_chat_portal_meta:true},
    backfill:{enabled:true,max_initial_messages:50,max_catchup_messages:500,unread_hours_threshold:0},
    network:{
      ...auth,device_info:{device_model:"Messages",app_version:"auto",lang_code:"en",system_lang_code:"en"},
      animated_sticker:{target:"gif",args:{width:256,height:256,fps:25}},
      member_list:{max_initial_sync:100,skip_deleted:true},
      ping:{interval_seconds:30,timeout_seconds:10},proxy:{type:"disabled"},
      sync:{update_limit:-1,create_limit:-1,direct_chats:true,topic_update_limit:100,topic_create_limit:15},
      max_member_count:-1,max_telegram_delete:95,contact_names:true,contact_avatars:true,
      disable_view_once:true,image_as_file_pixels:16777216,bridge_communities:true,
      displayname_template:"{{ if .Deleted }}Deleted account {{ .UserID }}{{ else }}{{ .FullName }}{{ end }}"
    }
  };
  writeFileSync(process.argv[3],JSON.stringify(config),{mode:0o600,flag:"wx"});
} else if(mode==="compose") {
  const source=readFileSync(process.argv[3],"utf8");
  const lines=source.split("\n");
  function insert(anchor:string,extra:string) {
    const index=lines.indexOf(anchor);
    if(index<0 || lines.lastIndexOf(anchor)!==index) throw Error("unexpected Messages compose layout");
    lines.splice(index+1,0,extra);
  }
  if(source.includes("telegram") || source.includes("TELEGRAM_SOCKET")) throw Error("Telegram already configured");
  insert("services:",`  telegram:
    <<: *private
    image: messages-telegram:local
    working_dir: /data
    volumes:
      - ./inbox/telegram/bridge:/data
      - ./inbox/telegram/store:/store
      - ./telegram-socket:/run/telegram
    command: ["-socket", "/run/telegram/adapter.sock"]
    networks: [telegram-out]`);
  insert("networks:","  telegram-out: {}");
  insert("      ADAPTER_SOCKET: /run/messages/adapter.sock","      TELEGRAM_SOCKET: /run/telegram/adapter.sock");
  insert("      - ./inbox/push:/push","      - ./telegram-socket:/run/telegram:ro");
  writeFileSync(process.argv[4],lines.join("\n"),{mode:0o600,flag:"wx"});
} else throw Error("unknown Telegram setup operation");
