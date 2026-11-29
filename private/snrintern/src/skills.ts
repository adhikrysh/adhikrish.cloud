// skills: procedures an agent follows (the fitness coach, the daily planner), one markdown file each in ../skills, read when
// one applies. the api serves them; the pages name each one's coach, so a coach is on the top bar the moment its skill exists.
export const SKILLS: Record<string, string> = Object.fromEntries(Object.entries(import.meta.glob<string>("../skills/*.md", { query: "?raw", import: "default", eager: true }))
  .map(([path, text]) => [path.slice("../skills/".length, -".md".length), text]));

/** each skill's coach, as its heading names it ("# daily planner"), which is also how its notes name it */
export const SKILL_COACHES = Object.values(SKILLS).map((text) => /^#\s+(.+)$/m.exec(text)?.[1].trim()).filter((n): n is string => !!n);
