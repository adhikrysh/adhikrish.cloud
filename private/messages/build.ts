import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { releaseFiles } from "../release.mts";
import { assets, csp } from "./page.ts";

const site = new URL("./site/",import.meta.url);
mkdirSync(site,{recursive:true});
const resume = releaseFiles(fileURLToPath(site));
for (const [route,[data]] of assets) {
  writeFileSync(new URL(route==="/"?"index.html":route.slice(1),site),route==="/" ? String(data).replace("</head>",resume+"</head>") : data);
}
writeFileSync(new URL("_headers",site),`/*
  Cache-Control: private, no-store
  Content-Security-Policy: ${csp}
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
`);
