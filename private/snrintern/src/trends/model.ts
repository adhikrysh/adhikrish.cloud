// What the server puts in a page for this code to draw (src/trends.ts): the numbers to list, and every day of them as columns.
import type { Unit } from "../units.ts";

/** One number: where its values are, how it reads, and what it's judged by. The text and goal fields are columns of the same table. */
export type NumberOf = {
  table: string; field: string; unit: Unit; name: string; better?: "higher" | "lower";
  rare?: boolean; // measured now and then, so it's drawn as it is; everything else is the average of 7 days
  unfinished?: boolean; // still being counted today
  parts?: NumberOf[]; // what it's made of: their graphs open under its own
  word?: string; // a text field with garmin's own word for the day
  scale?: { upTo: number; word: string }[]; // garmin's bands
  goal?: string; per?: "week"; // a field with garmin's goal for the day, or for the week
  limit?: number; // a clinical bound
  times?: [from: string, to: string]; // two datetime fields: when he fell asleep and woke
};
/** Rows oldest first: their ids, their days, and each field's values. */
export type Table = { id: number[]; day: string[]; columns: Record<string, (number | string | null)[]> };
export type FormOf = { name: string; fields: string[] };
export type Data = { slug: string; hint: string; today: string; groups: { name: string; numbers: NumberOf[] }[]; form?: [FormOf, FormOf]; tables: Record<string, Table> };
