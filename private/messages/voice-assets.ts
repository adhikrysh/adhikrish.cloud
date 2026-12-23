import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";

// Serve only the encoder's browser modules. Keep the same flat asset names
// on the local gateway and Worker, with the dependency notices in the JS.
const read=(path:string)=>readFileSync(new URL(path,import.meta.url),"utf8");
const opus=(path:string)=>read("node_modules/@audio/encode-opus/"+path);
const mit=opus("LICENSE");
const resamplerLicense=mit.replace("2026 Dmitry Iv.","Dmitry Iv");
const js=(body:string,license?:string):[string,string]=>[license?"/*!\n"+license+"\n*/\n"+body:body,"text/javascript"];
export const voiceAssets=new Map<string,[string,string]>([
  ["/voice.js",js(stripTypeScriptTypes(read("voice.ts")))],
  ["/opus-encode.js",js(opus("opus-encode.js").replace("./core.js","./opus-core.js"),mit)],
  ["/opus-core.js",js(opus("core.js").replace("./src/opus.wasm.js","./opus-wasm.js")
    .replace("@audio/resample-polyphase","./polyphase.js"),mit)],
  ["/opus-wasm.js",js(opus("src/opus.wasm.js"),opus("LICENSE.libopus"))],
  ["/polyphase.js",js(read("node_modules/@audio/resample-polyphase/polyphase.js"),resamplerLicense)]
]);
