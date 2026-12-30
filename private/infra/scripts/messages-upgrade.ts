// Run without a network. Only the source store is mounted, read-only.
// The destination lives on the container's private tmpfs.
import { readFileSync } from "node:fs";
import { backup, DatabaseSync } from "node:sqlite";

const [, , source, candidate, schema] = process.argv;
const original = new DatabaseSync(source, {readOnly:true});
try {
  await backup(original, candidate);
} finally {
  original.close();
}
const sql = readFileSync(schema, "utf8");
for (const path of [candidate + ".fresh", candidate]) {
  let db = new DatabaseSync(path);
  try {
    const totals = () => db.prepare(`SELECT (SELECT count(*) FROM events) events,
      (SELECT count(*) FROM media) media, (SELECT count(*) FROM conversations) rooms`).get();
    const before = path === candidate ? totals() : undefined;
    db.exec("PRAGMA foreign_keys=ON");
    db.exec(sql);
    db.close();
    db = new DatabaseSync(path);
    db.exec(sql);
    if (db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok" ||
        db.prepare("PRAGMA foreign_key_check").get() ||
        (before && JSON.stringify(totals()) !== JSON.stringify(before))) {
      throw Error("unsafe schema upgrade");
    }
    console.log(before ? "upgrade and reopen passed" : "fresh schema and reopen passed");
  } finally {
    db.close();
  }
}
