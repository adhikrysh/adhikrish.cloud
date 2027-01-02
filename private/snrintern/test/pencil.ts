import assert from "node:assert/strict";
import type { Page } from "playwright";

// "it is time." in small separate strokes, including dots, crosses and a long underline.
const letters: Record<string, number[][]> = {
  i: [
    [0, 3, 0, 9],
    [0, 0],
  ],
  t: [
    [1, 0, 1, 8, 2, 9, 4, 8],
    [0, 3, 4, 3],
  ],
  s: [[4, 4, 3, 3, 1, 3, 0, 4, 1, 6, 3, 6, 4, 7, 3, 9, 1, 9, 0, 8]],
  m: [[0, 9, 0, 3, 0, 5, 2, 3, 3, 5, 3, 9, 3, 5, 5, 3, 6, 5, 6, 9]],
  e: [[0, 6, 4, 6, 3, 3, 1, 3, 0, 5, 0, 8, 2, 9, 4, 8]],
  ".": [[0, 9]],
  " ": [],
};

async function stored(p: Page) {
  return p.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const db = indexedDB.open("senior-intern-library");
        db.onerror = () => reject(db.error);
        db.onsuccess = () => {
          const tx = db.result.transaction("marks");
          const count = tx
            .objectStore("marks")
            .count(IDBKeyRange.bound([location.hash.slice(1)], [location.hash.slice(1), []]));
          tx.oncomplete = () => {
            resolve(count.result);
            db.result.close();
          };
          tx.onabort = () => reject(tx.error);
        };
      }),
  );
}

export async function sentence(p: Page, type: "touch" | "pen", y: number) {
  const before = await stored(p);
  const lines = [..."it is time."].flatMap((c, i) =>
    letters[c].map((path) => path.map((a, j) => 3 * (a + (j % 2 ? 0 : i * 8)))),
  );
  lines.push([0, 36, 248, 36]);
  await p.locator(".stage").evaluate(
    async (stage, { type, lines, y }) => {
      const r = stage.getBoundingClientRect();
      function send(name: string, x: number, dy: number, id: number, pointerType: string, width = 2) {
        stage.dispatchEvent(
          new PointerEvent("pointer" + name, {
            pointerId: id,
            pointerType,
            width,
            height: width,
            button: 0,
            bubbles: true,
            clientX: r.left + r.width / 2 - 124 + x,
            clientY: r.top + y + dy,
          }),
        );
      }
      for (const [i, line] of lines.entries()) {
        const id = i + 1;
        if (type === "pen" && i % 4 === 0) send("down", 270, 40, 90, "touch", 20);
        send("down", line[0], line[1], id, type);
        send("down", 300, 40, 91, "touch", 75);
        send("move", 120, 80, 91, "touch", 75);
        for (let j = 2; j < line.length; j += 2) send("move", line[j], line[j + 1], id, type);
        send("up", line.at(-2)!, line.at(-1)!, id, type);
        send("up", 120, 80, 91, "touch", 75);
        if (type === "pen" && i % 4 === 0) send("up", 270, 40, 90, "touch", 20);
        await new Promise((resolve) => setTimeout(resolve, i % 5 === 4 ? 145 : 25));
      }
    },
    { type, lines, y },
  );
  assert.equal((await stored(p)) - before, lines.length, type + " must keep every separate stroke");
}
