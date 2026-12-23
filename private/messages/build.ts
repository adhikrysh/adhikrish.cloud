import { mkdirSync, writeFileSync } from "node:fs";
import { assets, csp } from "./page.ts";

const site = new URL("./site/",import.meta.url);
mkdirSync(site,{recursive:true});
for (const [route,[data]] of assets) {
  writeFileSync(new URL(route==="/"?"index.html":route.slice(1),site),data);
}
writeFileSync(new URL("_headers",site),`/*
  Cache-Control: private, no-store
  Content-Security-Policy: ${csp}
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
`);
