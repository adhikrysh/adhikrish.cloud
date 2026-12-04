// What was lifted, as text an agent writes and as sets. Nothing is imported here: src/trends bundles it.
// lifts: "flat db press: 45x10, 50x8, 60x6; pull up: bwx10, +25x4" (weights in the field's unit, lb unless set).
// bw = bodyweight, +25 = bodyweight plus 25, 50x8x3 = three sets of 50x8.
export type LiftSet = { load: number | null; added: boolean; reps: number };
export type Lift = { exercise: string; sets: LiftSet[] };
const SET = /^(bw|\+?\d+(?:\.\d+)?)\s*x\s*(\d+)(?:\s*x\s*(\d+))?$/;

/** Parses and normalizes a lifts value. Returns the lifts, or an error saying what is wrong. */
export function parseLifts(text: string): Lift[] | string {
  const lifts: Lift[] = [];
  for (const part of text.replaceAll("×", "x").split(";").map((p) => p.trim()).filter(Boolean)) {
    const colon = part.indexOf(":");
    if (colon < 1) return `"${part.slice(0, 30)}" needs "exercise: sets"`;
    const exercise = part.slice(0, colon).trim().toLowerCase().replace(/\s+/g, " ");
    if (!/^[a-z0-9][a-z0-9 ()'\/-]*$/.test(exercise)) return `exercise "${exercise}" may only use letters, digits, spaces and ()'/-`;
    const sets: LiftSet[] = [];
    for (const raw of part.slice(colon + 1).split(",").map((x) => x.trim().toLowerCase()).filter(Boolean)) {
      const m = SET.exec(raw);
      if (!m) return `"${raw}" in ${exercise} must look like 50x8, bwx10, +25x6 or 50x8x3`;
      const load = m[1] === "bw" ? null : Number(m[1].replace("+", ""));
      for (let i = 0; i < Number(m[3] ?? 1); i++) sets.push({ load, added: m[1].startsWith("+"), reps: Number(m[2]) });
    }
    if (!sets.length) return `${exercise} has no sets`;
    lifts.push({ exercise, sets });
  }
  return lifts.length ? lifts : "no exercises given";
}

export const formatLifts = (lifts: Lift[]) =>
  lifts.map((l) => `${l.exercise}: ${l.sets.map((s) => `${s.load === null ? "bw" : (s.added ? "+" : "") + s.load}x${s.reps}`).join(", ")}`).join("; ");
