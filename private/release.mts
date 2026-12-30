// Build both private web apps with the same small resume check. The workflow
// run ID increases on a new deployment, including a revert pushed to main.
import {readFileSync, writeFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {join} from "node:path";

export function releaseFiles(directory:string) {
  const version=process.env.GITHUB_RUN_ID ?? "0";
  if(!/^\d+$/.test(version)) throw Error("Invalid release number");
  const source=readFileSync(new URL("./resume.ts",import.meta.url),"utf8");
  writeFileSync(join(directory,"version.txt"),version);
  writeFileSync(join(directory,"resume.js"),stripTypeScriptTypes(source));
  return '<script defer src="/resume.js" data-version="'+version+'"></script>';
}
