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

/** A field of a session, as it's called and read. */
export type Fact = { field: string; name: string; unit: Unit };
/** A number of some sports; with `over` it's divided by that field (minutes over km is the pace). */
export type SportNumberOf = Fact & { over?: string; better?: "higher" | "lower"; only?: string[] };
/** Sessions: rows of the page's own table. `by` says the sport, and `time` how long it took. */
export type SessionsOf = {
  by: string; title: string; time: Fact; notes?: string; facts: Fact[]; zones: string[];
  names: Record<string, string>; // what a sport is called, when that isn't the value itself: run is running
  numbers: SportNumberOf[];
  lifts?: { field: string; unit: string };
  parts: { order: string[]; of: Record<string, string> }; // the parts of the body, and which one each exercise is for
  weight?: { table: string; field: string; unit: string }; // what he weighs: part of every lift done with his own weight
};
export type Data = { slug: string; hint: string; today: string; groups: { name: string; numbers: NumberOf[] }[]; form?: [FormOf, FormOf]; sessions?: SessionsOf; tables: Record<string, Table> };
