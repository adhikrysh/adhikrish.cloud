// Run offline from the staged gateway with private copies of both files.
// Never print keys or pass them as command-line arguments.
import {createECDH} from "node:crypto";
import {readFileSync, appendFileSync, writeFileSync} from "node:fs";
import {parseEnv} from "node:util";
import {generateVAPIDKeys} from "web-push";

const dir=process.argv[2];
const env=dir+"/gateway.env", compose=dir+"/compose.yml";
const config=readFileSync(compose,"utf8");
const app="      - ./app:/app:ro";
const push="      - ./inbox/push:/push";
const lines=config.split("\n");
const index=lines.indexOf(app);
const service=lines.slice(0,index).reverse().find(line=>/^  [^ #]/.test(line));
if(index<0 || lines.lastIndexOf(app)!==index || service!=="  messages:")
  throw Error("unexpected gateway mount layout");
const mounts=lines.filter(line=>line.includes(":/push") || line.includes("./inbox/push"));
if(!mounts.length) {
  lines.splice(index+1,0,push);
  writeFileSync(compose,lines.join("\n"));
} else if(mounts.length!==1 || lines[index+1]!==push) {
  throw Error("unexpected push mount");
}

const source=readFileSync(env,"utf8");
const keys=source.match(/^\s*(?:export\s+)?VAPID_(?:PUBLIC|PRIVATE)_KEY\b/gm) ?? [];
const {VAPID_PUBLIC_KEY:pub,VAPID_PRIVATE_KEY:priv}=parseEnv(source);
if(!keys.length && pub===undefined && priv===undefined) {
  const pair=generateVAPIDKeys();
  appendFileSync(env,`\nVAPID_PUBLIC_KEY=${pair.publicKey}\nVAPID_PRIVATE_KEY=${pair.privateKey}\n`);
} else {
  if(keys.length!==2 || !pub || !priv || !/^[\w-]{43}$/.test(priv)) throw Error("incomplete VAPID configuration");
  const ec=createECDH("prime256v1");
  ec.setPrivateKey(Buffer.from(priv,"base64url"));
  if(ec.getPublicKey().toString("base64url")!==pub) throw Error("inconsistent VAPID configuration");
}
