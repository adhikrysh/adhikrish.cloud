// skills: procedures an agent follows (the fitness coach, the daily planner), one markdown file each in ../skills, read when
// one applies. the api serves them; the pages name each one's coach, so a coach is at the top right of every page the moment its skill exists.
export const SKILLS: Record<string, string> = Object.fromEntries(Object.entries(import.meta.glob<string>("../skills/*.md", { query: "?raw", import: "default", eager: true }))
  .map(([path, text]) => [path.slice("../skills/".length, -".md".length), text]));

/** each coach with a skill, as its heading names it ("# daily planner"), which is also how its notes name it, and its skill's name */
export const SKILL_OF: Record<string, string> = Object.fromEntries(Object.entries(SKILLS)
  .map(([name, text]) => [/^#\s+(.+)$/m.exec(text)?.[1].trim(), name]).filter((e): e is [string, string] => !!e[0]));
export const SKILL_COACHES = Object.keys(SKILL_OF);
