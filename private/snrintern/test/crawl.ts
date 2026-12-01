// Runs the crawl in node, which playwright supports: under bun its browser connection stalled deep into long runs.
// bun test starts it as `node test/crawl.ts <origin> <access jwt> <artifacts dir>` and reads the problems as json from stdout.
import { checkSite } from "./layout.ts";

const [origin, token, artifacts] = process.argv.slice(2);
const problems = await checkSite(origin, { "cf-access-jwt-assertion": token }, artifacts);
process.stdout.write(JSON.stringify(problems));
