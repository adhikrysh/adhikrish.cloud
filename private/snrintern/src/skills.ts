export const coaches = ["daily-planner", "fitness-coach", "forecaster"];

// Existing coach and guide links have short public names. New guides use the
// full relative path, so two skills can both ship a references/example.md.
const aliases = new Map([...coaches, "coaching"].map(name => [`senior-intern/services/${name}.md`, name]));
aliases.set("brain-yeet/consolidate.md", "consolidate");

type TreeEntry = { type: string; mode: string; path: string };

// Only regular files inside a personal package at the pinned commit are readable.
// Never construct a GitHub contents path from a caller's input.
export async function skillDirectory(config: AgentConfig, revision: string) {
  if (!validSha(revision)) throw new Error("Invalid revision");
  const response = await github(config, `/git/trees/${revision}?recursive=1`);
  if (!response.ok) throw new Error("GitHub tree unavailable");
  const {tree, truncated} = await response.json<{tree: TreeEntry[]; truncated: boolean}>();
  if (truncated !== false) throw new Error("Incomplete GitHub tree");
  const prefix = "skills/personal/";
  const files = new Set(tree.filter(entry => entry.type === "blob" && /^100(644|755)$/.test(entry.mode)
    && entry.path.startsWith(prefix) && entry.path.endsWith(".md")).map(entry => entry.path.slice(prefix.length)));
  const skills = new Map<string, string>();
  for (const file of files) {
    const [owner, ...parts] = file.split("/");
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(owner) || !files.has(owner + "/SKILL.md")) continue;
    if (!parts.every(part => /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(part))) continue;
    const name = file === owner + "/SKILL.md" ? owner : aliases.get(file) ?? file.replaceAll("/", "~");
    if (skills.has(name)) throw new Error("Duplicate skill name");
    skills.set(name, prefix + file);
  }
  return skills;
}

export type AgentConfig = { AI_CONFIGS_TOKEN?: string; AI_CONFIGS_URL?: string };
export const validSha = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);

export function github(config: AgentConfig, path: string, body?: string) {
  if (!config.AI_CONFIGS_TOKEN) throw new Error("GitHub unavailable");
  const repo = (config.AI_CONFIGS_URL || "https://api.github.com") + "/repos/adhikrysh/ai-configs";
  return fetch(repo + path, {
    method: body === undefined ? "GET" : "PUT", body,
    headers: {
      authorization: `Bearer ${config.AI_CONFIGS_TOKEN}`, "user-agent": "senior-intern",
      accept: "application/vnd.github+json", "content-type": "application/json",
    },
    signal: AbortSignal.timeout(10000), redirect: "manual", cache: "no-store",
  });
}

export async function mainRevision(config: AgentConfig) {
  const response = await github(config, "/git/ref/heads/main");
  if (!response.ok) throw new Error("GitHub unavailable");
  const {object} = await response.json<{object:{sha:string}}>();
  if (!validSha(object.sha)) throw new Error("Missing revision");
  return object.sha;
}

export async function readFileAt(config: AgentConfig, path: string, revision: string) {
  if (!validSha(revision)) throw new Error("Invalid revision");
  const response = await github(config, `/contents/${path}?ref=${revision}`);
  if (!response.ok) throw new Error("GitHub file unavailable");
  const file = await response.json<{sha:string; encoding:string; content:string}>();
  if (file.encoding !== "base64" || !validSha(file.sha)) throw new Error("Invalid GitHub file");
  const text = new TextDecoder("utf-8", {fatal:true, ignoreBOM:true}).decode(
    Uint8Array.from(atob(file.content), c=>c.charCodeAt(0)));
  if (!text.trim()) throw new Error("Empty GitHub file");
  return {sha:file.sha, text};
}

export async function readSkill(config: AgentConfig, name: string, revision: string, directory: Map<string, string>) {
  const path = directory.get(name);
  if (!path) throw new Error("Unknown skill");
  return (await readFileAt(config, path, revision)).text;
}
