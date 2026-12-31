import {modules} from "./modules.ts";
import {voiceAssets} from "./voice-assets.ts";
import {icons as appIcons, iconLinks} from "./icons.ts";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { page } from "../../design/html.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const browserModule = (name:string) => stripTypeScriptTypes(read(name+".ts"))
  .replace(/"\.\/([a-z]+)\.ts"/g,'"./$1.js"');
export const script = browserModule("client");
export const ui = browserModule("ui");
export const actions = browserModule("actions");
const icons = {
  smile:"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 14q4 5 8 0M9 9h.1M15 9h.1",
  expand:"M4 9V4h5m6 0h5v5m0 6v5h-5M9 20H4v-5",
  voiceCall:"M6 3h3l2 5-2.5 2.5a15 15 0 0 0 5 5L16 13l5 2v3a3 3 0 0 1-3 3A18 18 0 0 1 3 6a3 3 0 0 1 3-3Z",
  videoCall:"M5 5h9q2 0 2 2v10q0 2-2 2H5q-3 0-3-3V8q0-3 3-3ZM16 10l6-4v12l-6-4",
  undo:"M8 5 3 10l5 5M4 10h10a6 6 0 0 1 6 6v2",
  unpin:"m3 3 18 18M9 9l-5 1 9 9 1-5M13 6l2-3 6 6-3 1-1 2M8 16l-6 6",
  pin:"M15 3l6 6-3 1-4 5-1 5-9-9 5-1 5-4 1-3ZM8 16l-6 6",
  down:"M12 4v16M5 13l7 7 7-7",
  mic:"M9 5a3 3 0 1 1 6 0v7a3 3 0 1 1-6 0zM5 11a7 7 0 0 0 14 0M12 18v4M9 22h6",
  stop:"M6 6h12v12H6z",
  edit:"M4 15 16 3a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3L9 20l-6 1zM14 5l5 5",
  delete:"M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7",
  whatsapp:"M4 17a9.5 9.5 0 1 1 3 3L2 22z M8.5 7h1l1.3 3-1.2 1.3q1.1 2.2 3.6 3.3l1.2-1.4 3 1.4q0 3.3-3.8 2.3Q8 15 7 9q0-1.4 1.5-2Z",
  instagram:"M8 3h8q5 0 5 5v8q0 5-5 5H8q-5 0-5-5V8q0-5 5-5ZM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0Zm1.3-5.3h.1",
  telegram:"M2 10.8 22 3l-4 18-7.4-6 6.9-7-10 5.4Z",
  signal:"M5 16a8 8 0 1 1 3 3l-4 1Z M2 13v-2m1-4 1-1.7M7 3l2-.7M13 2l2 .5m3.4 1.8 1.4 1.5m1.7 3.5.3 2m-.5 4-.9 1.8m-2.9 2.8-1.8 1M12 22l-2-.2",
  slack:"M9 2a2 2 0 0 0 0 4h2V4a2 2 0 0 0-2-2ZM4 8h5a2 2 0 0 1 0 4H4a2 2 0 0 1 0-4ZM22 9a2 2 0 0 0-4 0v2h2a2 2 0 0 0 2-2ZM16 4v5a2 2 0 0 1-4 0V4a2 2 0 0 1 4 0ZM15 22a2 2 0 0 0 0-4h-2v2a2 2 0 0 0 2 2ZM20 16h-5a2 2 0 0 1 0-4h5a2 2 0 0 1 0 4ZM2 15a2 2 0 0 0 4 0v-2H4a2 2 0 0 0-2 2ZM8 20v-5a2 2 0 0 1 4 0v5a2 2 0 0 1-4 0Z",
  profile:"M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0M15.3 9.4a3.3 3.3 0 1 1-6.6 0 3.3 3.3 0 1 1 6.6 0M5.6 18.8c1.1-5.4 11.7-5.4 12.8 0",
  copy:"M9 9h11v12H9zM15 6V3H4v12h2",
  forward:"M14 5l7 7-7 7v-4q-8-1-11 4Q3 9 14 9Z",
  download:"M12 3v12m-6-6 6 6 6-6M4 15v5h16v-5",
  refresh:"M20 5v6h-6M4 19v-6h6M4 9a8.5 8.5 0 0 1 16 1M20 15a8.5 8.5 0 0 1-16-1",
  photo:"M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM3 17l5-5 4 4 4-5 5 5M16 7a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0",
  camera:"M4 6h3l2-3h6l2 3h3a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2ZM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
  clip:"M20 11 11 20a5.7 5.7 0 0 1-8-8L13 2a4 4 0 0 1 5.7 5.7L9 17.4a2 2 0 0 1-2.8-2.8l9-9",
  filter:"M3 6h18M6 12h12M9 18h6",
  search:"M20 20l-5-5M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0",
  archive:"M3 4h18v5H3zM5 9v11h14V9M10 13h4",
  restore:"M4 11v9h16v-9M12 15V3m-5 5 5-5 5 5",
  mail:"M3 5h18v14H3zM3 6l9 7 9-7",
  read:"M3 9l9-6 9 6v11H3zM3 9l9 6 9-6",
  back:"M20 12H4m7-7-7 7 7 7", close:"M6 6l12 12M6 18 18 6",
  reply:"M10 5 3 12l7 7v-4q8-1 11 4Q21 9 10 9Z",
  send:"M12 20V4M5 11l7-7 7 7",
  file:"M6 3h8l4 4v14H6zM13 3v6h5M9 14h6m-6 3h4",
  messages:"M20 11a8 8 0 0 1-8 8H4l1.7-3A8 8 0 1 1 20 11ZM9 10h6m-6 3h4"
};
const icon = (id: keyof typeof icons) => `<svg aria-hidden="true"><use href="#i-${id}"/></svg>`;
export const manifest = JSON.stringify({name:"Messages",short_name:"Messages",start_url:"/",scope:"/",display:"standalone",
  icons:appIcons});
export const html = page({
  design: { base: read("../../design/base.css")+"\n"+read("base.css"), list: read("../../design/list.css") },
  title: "Messages", nav:"", viewport: ", viewport-fit=cover",
  head: '<!-- Includes adaptations of Telegram Web A (GPL-3.0). Source and license: https://github.com/adhikrysh/adhikrish.cloud/tree/main/private/messages -->'+
    '<link rel="manifest" href="/manifest.webmanifest"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="Messages">'+
    modules.map(name=>`<link rel="modulepreload" href="/${name}.js">`).join("")+
    '<script type="module" src="/client.js"></script>',
  css: read("inbox.css")+"\n"+read("media.css")+"\n"+read("composer.css")+"\n"+read("browse.css")+"\n"+read("mobile.css")+"\n"+read("pins.css")+"\n"+read("newchat.css"),
  body: `<svg class="symbols" aria-hidden="true">${Object.entries(icons).map(([name,d]) =>
    `<symbol id="i-${name}" viewBox="0 0 24 24"><path d="${d}"/></symbol>`).join("")}</svg>
  <aside>
    <header>
      <button id="profile" title="Accounts" aria-label="Accounts" popovertarget="accounts">${icon("profile")}</button>
      <div popover id="accounts" aria-label="Messaging accounts"><p>Checking accounts…</p></div>
      <form role="search">${icon("search")}<input type="search" placeholder="search" aria-label="Search chats and messages" autocomplete="off"><button type="button" id="clear-search" aria-label="Clear search">${icon("close")}</button><button type="button" id="browse-all" aria-label="Search filters" title="Search filters">${icon("filter")}</button></form>
      <button class="connection" popovertarget="diagnostics" aria-label="Connection details">Checking</button>
    </header>
    <nav aria-label="Streams">${["Priority","Unread","All","Archive"].map(label=>`<button data-view="${label.toLowerCase()}">${label}</button>`).join("")}</nav>
    <small hidden role="status" id="pull">Release to refresh</small>
    <div id="list" aria-label="Chats"></div>
    <button id="new-chat" title="New chat" aria-label="New chat">${icon("edit")}</button>
  </aside>
  <section id="thread" hidden>
    <header>
      <button id="back" aria-label="Back to chats">${icon("back")}</button>
      <div id="identity"></div>
      <button class="connection" popovertarget="diagnostics" aria-label="Connection details">Checking</button>
      <div id="actions"></div>
    </header>
    <form id="find" hidden>${icon("search")}<input type="search" aria-label="Search this chat" placeholder="Search this chat"><button type="button" aria-label="Close search">${icon("close")}</button><button type="button" id="browse-chat" aria-label="Filter this chat" title="Filter this chat">${icon("filter")}</button></form>
    <div id="history" tabindex="0" aria-label="Messages"></div>
    <footer>
      <small role="status" id="action-status"></small>
      <small role="status" id="receipt"></small>
      <form id="compose" hidden>
        <div id="attached" hidden></div>
        <div id="quote" hidden></div>
        <input id="file" type="file" hidden>
        <button id="attach" type="button" aria-expanded="false" aria-controls="attachment-choices" aria-label="Attach file" title="Attach file" aria-description="Tap for photos and videos. Hold for camera and files.">${icon("clip")}</button>
        <div id="attachment-choices" role="group" aria-label="Attachments" hidden>
          <button type="button" data-source="media">${icon("photo")}Photo or video</button>
          <button type="button" data-source="camera">${icon("camera")}Camera</button>
          <button type="button" data-source="file">${icon("file")}File</button>
        </div>
        <textarea rows="1" placeholder="message" aria-label="Message" required></textarea>
        <button id="send" aria-label="Send" title="Send">${icon("send")}</button>
      </form>
    </footer>
  </section>
  <div popover id="diagnostics" aria-label="Connection details">
    <header><strong>Connections</strong>
      <button popovertarget="diagnostics" popovertargetaction="hide" aria-label="Close connection details">${icon("close")}</button>
    </header>
    <div id="networks"></div>
    <p id="connection-note" role="status"></p>
    <dl class="latency">
      <dt>Inbox latency</dt>
      <dd id="latency-value"></dd>
    </dl>
    <div id="latency-split" hidden>
      <dl><dt>Internal node</dt><dd id="node-time"></dd>
          <dt>Network &amp; browser</dt><dd id="outside-time"></dd></dl>
    </div>
    <p id="sync-age"></p>
    <details>
      <summary>Session details${icon("down")}</summary>
      <dl id="measurements">
        <dt>Live updates</dt><dd id="stream-state"></dd>
        <dt>Before headers</dt><dd id="header-time"></dd>
        <dt>Transfer &amp; decode</dt><dd id="body-time"></dd>
        <dt>First inbox load</dt><dd id="first-load"></dd>
        <dt>Open conversation</dt><dd id="chat-time"></dd>
        <dt>Send confirmation</dt><dd id="send-time"></dd>
        <dt>Pending sends</dt><dd id="pending-count"></dd>
        <dt>Unconfirmed attempts</dt><dd id="unknown-count"></dd>
        <dt>Failed sends</dt><dd id="failed-count"></dd>
      </dl>
      <div id="keyboard-report" hidden>
        <button id="copy-layout">Copy keyboard measurements</button>
        <code id="layout-sample"></code>
      </div>
    </details>
  </div>
  <dialog aria-label="Actions"></dialog>
  <div popover id="chat-menu" role="group" aria-label="Chat actions"></div>
  <div id="empty"></div>`
 }).replace(/<link rel="icon"[^>]*>/,iconLinks);

export const csp = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; connect-src 'self'; font-src https://adhikrish.cloud; manifest-src 'self'; img-src 'self' blob: https://adhikrish.cloud; media-src 'self' blob:";
export const assets = new Map<string,[string|Buffer,string]>([
  ["/", [html,"text/html"]], ["/client.js",[script,"text/javascript"]],
  ["/sw.js",[browserModule("service-worker"),"text/javascript"]],
  ...voiceAssets,
  ...modules.map((name):[string,[string,string]]=>["/"+name+".js",[browserModule(name),"text/javascript"]]),
  ["/manifest.webmanifest",[manifest,"application/manifest+json"]]
]);
for(const {src,type} of appIcons) assets.set(src,[readFileSync(new URL("."+src,import.meta.url)),type]);
