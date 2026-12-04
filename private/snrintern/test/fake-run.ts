// A run's file the way garmin hands it over: a zip holding one FIT file, written with garmin's own library, so the worker's reader
// (src/track.ts) is held to the format and not to itself.
import { Encoder, Profile } from "@garmin/fitsdk";
import { crc32, deflateRawSync } from "node:zlib";

/** One entry, its sizes only in the directory at the end, like a zip written as it's sent. */
function zip(name: string, body: Uint8Array): Uint8Array {
  const packed = deflateRawSync(body), n = Buffer.from(name), local = Buffer.alloc(30), after = Buffer.alloc(16), entry = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 6); local.writeUInt16LE(8, 8); local.writeUInt16LE(n.length, 26);
  after.writeUInt32LE(0x08074b50, 0); after.writeUInt32LE(crc32(body), 4); after.writeUInt32LE(packed.length, 8); after.writeUInt32LE(body.length, 12);
  entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(8, 8); entry.writeUInt16LE(8, 10);
  entry.writeUInt32LE(crc32(body), 16); entry.writeUInt32LE(packed.length, 20); entry.writeUInt32LE(body.length, 24); entry.writeUInt16LE(n.length, 28);
  const at = local.length + n.length + packed.length + after.length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(entry.length + n.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([local, n, packed, after, entry, n, end]);
}

/** A run of `metres`: the first kilometre in 6:00, the second in 5:00, the rest at 6:12, at 150 bpm, up 20 m and down again; after ten minutes
 * the watch is paused for 40 seconds. `gps: false` is a treadmill. */
export function runFile(metres: number, gps = true): Uint8Array {
  const fit = new Encoder(), start = Date.parse("2026-11-18T15:10:00Z"), at = (s: number) => new Date(start + s * 1000), { FILE_ID, EVENT, RECORD } = Profile.MesgNum;
  fit.onMesg(FILE_ID, { manufacturer: "garmin", product: 1, timeCreated: at(0), type: "activity" });
  fit.onMesg(EVENT, { timestamp: at(0), event: "timer", eventType: "start" });
  const gone = (s: number) => (s <= 360 ? s / 360 : s <= 660 ? 1 + (s - 360) / 300 : 2 + (s - 660) / 372) * 1000;
  for (let s = 0, paused = 0; ; s++) {
    if (s === 600) {
      fit.onMesg(EVENT, { timestamp: at(600), event: "timer", eventType: "stopAll" });
      paused = 40;
      fit.onMesg(EVENT, { timestamp: at(640), event: "timer", eventType: "start" });
    }
    const d = Math.min(metres, gone(s)), turn = (2 * Math.PI * d) / metres; // once round a circle
    fit.onMesg(RECORD, { timestamp: at(s + paused), distance: d, heartRate: 150, enhancedAltitude: 30 - 10 * Math.cos(turn), cadence: 81, power: 260,
      ...(gps ? { positionLat: Math.round(((40.78 + 0.005 * Math.cos(turn)) * 2 ** 31) / 180), positionLong: Math.round(((-73.96 + 0.005 * Math.sin(turn)) * 2 ** 31) / 180) } : {}) });
    if (d >= metres) break;
  }
  return zip("run_ACTIVITY.fit", fit.close());
}
