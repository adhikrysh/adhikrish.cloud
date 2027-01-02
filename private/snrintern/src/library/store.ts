export type View = { page: number; x: number; y: number; zoom: number };

export type Item = {
  id: string;
  kind: "book" | "note" | "movie";
  recommendation?: number;
  stream?: string;
  seconds?: number;
  duration?: number;
  title: string;
  modified: number;
  pages: number;
  pdf: boolean;
  view: View;
  bookmarks: number[];
};

export type Mark =
  | { id: string; page: number; kind: "ink"; points: number[] }
  | { id: string; page: number; kind: "text"; x: number; y: number; text: string };

// The outbox lives in the same transaction as the edit. An acknowledgement
// can advance revision but must never clear a change made during the request.
export type SyncState = {
  id: string;
  revision: number;
  dirty?: string;
  upload?: boolean;
  removed?: "local" | "everywhere";
};
export type Snapshot = { item: Item; marks: Mark[]; revision: number };
const token = () =>
  Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16).padStart(8, "0")).join("");
const initial = (item: Item, uploaded = false): SyncState => ({
  id: item.id,
  revision: 0,
  dirty: token(),
  upload: item.pdf && !uploaded,
});
let notify: (() => void) | undefined;
export function onLocalChange(listener: () => void) {
  notify = listener;
}

let opening: Promise<IDBDatabase> | undefined;

function database(): Promise<IDBDatabase> {
  if (!opening) {
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("senior-intern-library", 2);
      request.onupgradeneeded = (event) => {
        const db = request.result;
        if (event.oldVersion < 1) {
          db.createObjectStore("items", { keyPath: "id" });
          db.createObjectStore("files");
          const marks = db.createObjectStore("marks", { keyPath: ["item", "mark.id"] });
          marks.createIndex("page", ["item", "mark.page"]);
        }
        const outbox = db.createObjectStore("sync", { keyPath: "id" });
        const items = request.transaction!.objectStore("items").openCursor();
        items.onsuccess = () => {
          const cursor = items.result;
          if (!cursor) return;
          if (cursor.value.kind !== "movie") outbox.add(initial(cursor.value));
          cursor.continue();
        };
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          opening = undefined;
        };
        db.onclose = () => {
          opening = undefined;
        };
        resolve(db);
      };
    }).catch((error) => {
      opening = undefined;
      throw error;
    });
  }
  return opening;
}

function vetoUpdate(event: Event) {
  event.preventDefault();
}
let writing = 0;

async function guardWrite(operation: () => Promise<void>): Promise<void> {
  if (++writing === 1) document.addEventListener("beforeappupdate", vetoUpdate);
  try {
    await operation();
  } finally {
    if (--writing === 0) document.removeEventListener("beforeappupdate", vetoUpdate);
  }
}

async function write(stores: string[], enqueue: (tx: IDBTransaction) => void): Promise<void> {
  const db = await database();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(stores, "readwrite", { durability: "strict" });
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("Library write aborted"));
    try {
      enqueue(tx);
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}

async function read<T>(store: string, query: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store);
    const request = query(tx.objectStore(store));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error ?? new Error("Library read aborted"));
  });
}

export async function current(id: string): Promise<Item | undefined> {
  return read<Item | undefined>("items", (store) => store.get(id));
}

export async function list(): Promise<Item[]> {
  const items = await read<Item[]>("items", (store) => store.getAll());
  return items.sort((a, b) => b.modified - a.modified);
}

export function syncStates(): Promise<SyncState[]> {
  return read("sync", (store) => store.getAll());
}

export function syncState(id: string): Promise<SyncState | undefined> {
  return read("sync", (store) => store.get(id));
}

export async function hasPending(id: string) {
  const state = await syncState(id);
  return !!(state?.dirty || state?.upload);
}

function updateState(tx: IDBTransaction, id: string, edit: (state: SyncState) => void) {
  const store = tx.objectStore("sync");
  const request = store.get(id);
  request.onsuccess = () => {
    const state: SyncState | undefined = request.result;
    if (!state) return;
    edit(state);
    store.put(state);
  };
}

export function acknowledge(sent: SyncState, revision: number, uploaded: boolean) {
  return write(["sync"], (tx) => {
    updateState(tx, sent.id, (state) => {
      if (state.revision !== sent.revision) return;
      state.revision = revision;
      if (uploaded) state.upload = false;
      if (!uploaded && state.dirty === sent.dirty) {
        delete state.dirty;
        if (state.removed === "everywhere") state.removed = "local";
      }
    });
  });
}

// Some private WebKit sessions never settle a Blob write. Test a tiny Blob
// once so a large, healthy import can take as long as it needs.
let blobSupport: Promise<void> | undefined;

function checkBlobStorage(): Promise<void> {
  if (!blobSupport) {
    blobSupport = database()
      .then(
        (db) =>
          new Promise<void>((resolve, reject) => {
            const tx = db.transaction("files", "readwrite");
            const store = tx.objectStore("files");
            // Keep this one-byte record. Deleting a Blob during its insertion
            // transaction can corrupt the next stored file on WebKit after restart.
            // A numeric key cannot collide with string item IDs.
            const existing = store.getKey(0);
            existing.onsuccess = () => {
              if (existing.result === undefined) store.add(new Blob(["x"]), 0);
            };
            const timer = window.setTimeout(() => {
              reject(new Error("File storage timed out"));
              tx.abort();
            }, 10000);
            tx.oncomplete = () => {
              clearTimeout(timer);
              resolve();
            };
            tx.onabort = () => {
              clearTimeout(timer);
              reject(tx.error ?? new Error("File storage is unavailable"));
            };
          }),
      )
      .catch((error) => {
        blobSupport = undefined;
        throw new Error(
          "This browser could not save a file. Try a regular browsing window and check available storage.",
          {
            cause: error,
          },
        );
      });
  }
  return blobSupport;
}

export async function create(item: Item, file?: Blob, alreadyUploaded = false): Promise<void> {
  if (item.pdf && !file) throw new Error("The original PDF is missing");
  await guardWrite(async () => {
    if (file) await checkBlobStorage();
    await write(["items", "files", "sync"], (tx) => {
      tx.objectStore("items").add(item);
      if (file) tx.objectStore("files").add(file, item.id);
      if (item.kind !== "movie") tx.objectStore("sync").put(initial(item, alreadyUploaded));
    });
  });
  if (item.kind !== "movie") notify?.();
}

export async function save(item: Item): Promise<void> {
  let changed = false;
  await guardWrite(() =>
    write(["items", "sync"], (tx) => {
      const items = tx.objectStore("items");
      if (item.kind !== "movie") {
        const next = structuredClone(item);
        const prior = items.get(item.id);
        prior.onsuccess = () => {
          const old: Item | undefined = prior.result;
          // Opening or closing a reader updates local recency, not its content.
          if (
            old &&
            old.title === next.title &&
            old.bookmarks.join() === next.bookmarks.join() &&
            old.view.page === next.view.page &&
            old.view.x === next.view.x &&
            old.view.y === next.view.y &&
            old.view.zoom === next.view.zoom
          )
            return;
          changed = true;
          updateState(tx, item.id, (state) => {
            state.dirty = token();
          });
        };
      }
      items.put(item);
    }),
  );
  if (changed) notify?.();
}

export const libraryPath = (id: string) => "/api/_library/" + encodeURIComponent(id);

export async function file(id: string): Promise<Blob> {
  const original = await read<Blob | undefined>("files", (store) => store.get(id));
  if (original) return original;
  if (!notify || !(await current(id))?.pdf) throw new Error("The original file is missing");
  const response = await fetch(libraryPath(id) + "/pdf", { redirect: "error", signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error("This PDF hasn't synced yet. Open Library on the device with the original.");
  const pdf = await response.blob();
  if (!(await pdf.slice(0, 1024).text()).includes("%PDF-")) throw Error("Couldn't download the PDF.");
  await checkBlobStorage();
  await guardWrite(() => write(["files"], (tx) => tx.objectStore("files").put(pdf, id)));
  return pdf;
}

export async function marks(id: string, page: number): Promise<Mark[]> {
  // Matching index entries arrive in primary-key order (item, timestamp ID).
  const records = await read<{ mark: Mark }[]>("marks", (store) => store.index("page").getAll([id, page]));
  return records.map((record) => record.mark);
}

export async function change(id: string, put: Mark[], remove: string[]): Promise<void> {
  await guardWrite(() =>
    write(["marks", "sync"], (tx) => {
      const store = tx.objectStore("marks");
      for (const markId of remove) store.delete([id, markId]);
      for (const mark of put) store.put({ item: id, mark });
      updateState(tx, id, (state) => {
        state.dirty = token();
      });
    }),
  );
  notify?.();
}

// An array key sorts after every string mark ID in this document.
const markRange = (id: string) => IDBKeyRange.bound([id], [id, []]);

// Read metadata and strokes from one consistent point in time.
export async function snapshot(state: SyncState): Promise<Snapshot | undefined> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["items", "marks"]);
    const item = tx.objectStore("items").get(state.id);
    const marks = tx.objectStore("marks").getAll(markRange(state.id));
    tx.onabort = () => reject(tx.error);
    tx.oncomplete = () => {
      if (!item.result || item.result.kind === "movie") return resolve(undefined);
      resolve({ item: item.result, marks: marks.result.map((record) => record.mark), revision: state.revision });
    };
  });
}

// Caller holds the reader lock. A conflict copy and the incoming version
// commit together, so a quota failure cannot cost either version.
export async function install(id: string, remote?: Snapshot, copy?: Snapshot, keepPdf?: SyncState) {
  const original = copy?.item.pdf ? await file(id) : undefined;
  await guardWrite(() =>
    write(["items", "files", "marks", "sync"], (tx) => {
      const items = tx.objectStore("items");
      const files = tx.objectStore("files");
      const marks = tx.objectStore("marks");
      const sync = tx.objectStore("sync");
      if (copy) {
        const item = { ...copy.item, id: token(), title: copy.item.title + " (conflict copy)" };
        delete item.recommendation;
        items.add(item);
        if (original) files.add(original, item.id);
        for (const mark of copy.marks) marks.add({ item: item.id, mark });
        sync.add(initial(item));
      }
      marks.delete(markRange(id));
      if (!keepPdf) files.delete(id);
      if (remote) {
        items.put(remote.item);
        for (const mark of remote.marks) marks.add({ item: id, mark });
        sync.put({ id, revision: remote.revision, upload: keepPdf?.upload });
      } else {
        items.delete(id);
        sync.delete(id);
      }
    }),
  );
  forgetPosition(id);
  if (copy) notify?.();
}

function forgetPosition(id: string) {
  try {
    localStorage.removeItem("library-position:" + id);
  } catch {
    /* Storage may be disabled. */
  }
}

export async function remove(id: string, everywhere = false) {
  if (notify && !everywhere && (await hasPending(id)))
    throw Error("This copy hasn’t synced yet. Keep it until sync finishes.");
  await guardWrite(() =>
    write(["items", "files", "marks", "sync"], (tx) => {
      tx.objectStore("marks").delete(markRange(id));
      tx.objectStore("files").delete(id);
      tx.objectStore("items").delete(id);
      updateState(tx, id, (state) => {
        state.removed = everywhere ? "everywhere" : "local";
        state.dirty = everywhere ? token() : undefined;
        state.upload = false;
      });
    }),
  );
  forgetPosition(id);
  if (everywhere) notify?.();
}

export function deleteEverywhere(id: string) {
  return remove(id, true);
}

const held = new Set<string>();
export async function tryExclusive(id: string, run: () => Promise<void>) {
  if (navigator.locks)
    return navigator.locks.request("library:" + id, { ifAvailable: true }, async (lock) => {
      if (!lock) return false;
      await run();
      return true;
    });
  if (held.has(id)) return false;
  held.add(id);
  try {
    await run();
    return true;
  } finally {
    held.delete(id);
  }
}

export async function exclusive(id: string, run: () => Promise<void>) {
  if (!(await tryExclusive(id, run))) throw new Error("This item is open in another tab.");
}

export async function replaceVideo(item: Item, video: File) {
  if (item.kind !== "movie") throw Error("Expected a movie");
  await guardWrite(async () => {
    await checkBlobStorage();
    await write(["items", "files"], (tx) => {
      tx.objectStore("items").put({ ...item, stream: undefined, seconds: 0, duration: undefined });
      tx.objectStore("files").put(video, item.id);
    });
  });
}
