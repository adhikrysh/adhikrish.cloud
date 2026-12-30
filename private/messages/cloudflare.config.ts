import {modules} from "./modules.ts";
import {defineConfig, triggers} from "cf/config";
import {icons} from "./icons.ts";

// Only the static files. All API and event requests stay on the tunnel.
const files = ["/","/index.html","/version.txt","/resume.js","/client.js","/sw.js",...modules.map(name=>"/"+name+".js"),"/voice.js","/opus-encode.js","/opus-core.js","/opus-wasm.js","/polyphase.js",...icons.map(icon=>icon.src),"/manifest.webmanifest"];
export default defineConfig({
  accountId: "463c6f3b7afadacdf235877e8e36a028",
  worker: {
    name: "messages",
    compatibilityDate: "2026-11-01",
    workersDev: false,
    previewUrls: false,
    assets: {htmlHandling:"auto-trailing-slash",notFoundHandling:"404-page"},
    triggers: files.map(path=>triggers.fetch({pattern:"messages.adhikrish.cloud"+path,zone:"adhikrish.cloud"}))
  }
});
