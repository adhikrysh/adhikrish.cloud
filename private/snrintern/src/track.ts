// A run, second by second, from the file the watch recorded (docs/training.md): garmin's api hands it over as a zip holding one FIT file.
//   the file   a list of messages. a definition says which fields the messages after it have, at which byte; data messages follow it.
//              only two kinds are read: `record` (one a second: where, how fast the heart, how far) and `event` (the timer stopped, or
//              started again). everything else, running form and power included, is stepped over.
//   the track  a point every 10 seconds: enough for a chart and a map, and 21 KB for an hour's run instead of 340. its clock stops when the
//              watch's timer does, so a wait at a light isn't part of a kilometre's time.
// Read by hand, because the official library builds an object for every field of every second, and a worker has 10 ms of cpu. The test
// writes its file with the official library, so the two have to agree.
export type Point = [second: number, heart: number | null, metres: number, height: number | null, lat: number | null, lng: number | null];
export type Track = { track: Point[] };

const EVERY = 10; // seconds between the points kept
const RECORD = 20, EVENT = 21, TIMER = 0, START = 0; // numbers from garmin's FIT profile
const DEGREES = 180 / 2 ** 31; // garmin writes a full turn as 2^32

/** The one file in a zip. Its size is read from the directory at the end, because a zip written as it's sent has none at the start. */
async function unzip(zip: ArrayBuffer): Promise<ArrayBuffer> {
  const v = new DataView(zip);
  let end = zip.byteLength - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("not a zip");
  const entry = v.getUint32(end + 16, true), method = v.getUint16(entry + 10, true), size = v.getUint32(entry + 20, true), local = v.getUint32(entry + 42, true);
  const from = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true), body = zip.slice(from, from + size);
  return method === 0 ? body : new Response(new Response(body).body!.pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer();
}

export async function readTrack(zip: ArrayBuffer): Promise<Point[]> {
  const file = await unzip(zip), v = new DataView(file), header = v.getUint8(0), end = header + v.getUint32(4, true);
  if (v.getUint32(8, true) !== 0x5449462e) throw new Error("not a fit file"); // ".FIT"
  type Definition = { message: number; size: number; at: (number | undefined)[]; little: boolean }; // at[field]: how far into the message it is
  const definitions: Definition[] = [], points: Point[] = [];
  let first: number | null = null, stopped = 0, since: number | null = null; // `stopped`: seconds the timer wasn't running
  let skipped: { d: Definition; at: number; second: number } | null = null; // the last second not kept, read only if it was the finish
  const u32 = (d: Definition, at: number, f: number) => { const o = d.at[f], x = o === undefined ? 0xffffffff : v.getUint32(at + o, d.little); return x === 0xffffffff ? null : x; };
  const u8 = (d: Definition, at: number, f: number) => { const o = d.at[f], x = o === undefined ? 0xff : v.getUint8(at + o); return x === 0xff ? null : x; };
  const degrees = (d: Definition, at: number, f: number) => { const o = d.at[f], x = o === undefined ? 0x7fffffff : v.getInt32(at + o, d.little); return x === 0x7fffffff ? null : Math.round(x * DEGREES * 1e5) / 1e5; };
  const keep = (d: Definition, at: number, second: number) => {
    const metres = u32(d, at, 5), height = u32(d, at, 78);
    if (metres !== null) points.push([second, u8(d, at, 3), Math.round(metres / 10) / 10, height === null ? null : Math.round((height / 5 - 500) * 10) / 10, degrees(d, at, 0), degrees(d, at, 1)]);
    return metres !== null;
  };
  for (let p = header; p < end; ) {
    const head = v.getUint8(p++);
    if (head & 0x40 && !(head & 0x80)) {
      const little = v.getUint8(p + 1) === 0, d: Definition = { message: v.getUint16(p + 2, little), size: 0, at: [], little };
      let fields = v.getUint8(p + 4);
      p += 5;
      for (; fields; fields--, p += 3) { d.at[v.getUint8(p)] = d.size; d.size += v.getUint8(p + 1); }
      if (head & 0x20) for (let own = v.getUint8(p++); own; own--, p += 3) d.size += v.getUint8(p + 1); // fields an app on the watch added
      definitions[head & 15] = d;
      continue;
    }
    const d = definitions[head & 0x80 ? (head >> 5) & 3 : head & 15], at = p;
    if (!d) throw new Error("a message with no definition");
    p += d.size;
    if (d.message === EVENT && u8(d, at, 0) === TIMER) {
      const t = u32(d, at, 253);
      if (t === null) continue;
      if (u8(d, at, 1) !== START) since ??= t;
      else if (since !== null) { stopped += t - since; since = null; }
    }
    if (d.message !== RECORD || since !== null) continue;
    const t = u32(d, at, 253);
    if (t === null) continue;
    const second = first === null ? 0 : t - first - stopped;
    if (points.length && second - points[points.length - 1][0] < EVERY) { skipped = { d, at, second }; continue; }
    if (keep(d, at, second)) { first ??= t - stopped; skipped = null; }
  }
  if (skipped) keep(skipped.d, skipped.at, skipped.second);
  return points;
}

/** Each kilometre's time and average heart rate, and the part of one at the end: where a kilometre ends falls between two points, so its
 * second is read off the line between them. */
export function splits(track: Point[]): { km: number; seconds: number; heart: number | null }[] {
  const out: { km: number; seconds: number; heart: number | null }[] = [];
  let from = track[0]?.[0] ?? 0, hearts: number[] = [];
  const close = (km: number, at: number) => { out.push({ km, seconds: at - from, heart: hearts.length ? hearts.reduce((a, b) => a + b, 0) / hearts.length : null }); from = at; hearts = []; };
  for (let i = 1; i < track.length; i++) {
    const [t0, , d0] = track[i - 1], [t1, heart, d1] = track[i];
    for (let mark = (out.length + 1) * 1000; d1 >= mark; mark += 1000) close(1, t0 + ((t1 - t0) * (mark - d0)) / (d1 - d0));
    if (heart !== null) hearts.push(heart);
  }
  const left = (track.at(-1)?.[2] ?? 0) / 1000 - out.length;
  if (left >= 0.05) close(left, track.at(-1)![0]);
  return out;
}

/** Minutes per km at each point, over the half minute either side; null when standing still. */
export function paces(track: Point[]): (number | null)[] {
  let a = 0, b = 0;
  return track.map(([t]) => {
    while (track[a][0] < t - 30) a++;
    while (b < track.length - 1 && track[b + 1][0] <= t + 30) b++;
    const km = (track[b][2] - track[a][2]) / 1000, minutes = (track[b][0] - track[a][0]) / 60;
    return km > 0 && minutes / km < 30 ? minutes / km : null;
  });
}
