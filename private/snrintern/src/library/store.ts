export type View = { page: number; x: number; y: number; zoom: number };

export type Item = {
  id: string;
  kind: "book" | "note";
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

let opening: Promise<IDBDatabase> | undefined;

function database(): Promise<IDBDatabase> {
  if (!opening) {
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("senior-intern-library", 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore("items", { keyPath: "id" });
        db.createObjectStore("files");
        const marks = db.createObjectStore("marks", { keyPath: ["item", "mark.id"] });
        marks.createIndex("page", ["item", "mark.page"]);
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
        throw new Error("This browser could not save a file. Try a regular browsing window and check available storage.", {
          cause: error,
        });
      });
  }
  return blobSupport;
}

export async function create(item: Item, file?: Blob): Promise<void> {
  if (item.pdf && !file) throw new Error("The original PDF is missing");
  await guardWrite(async () => {
    if (file) await checkBlobStorage();
    await write(file ? ["items", "files"] : ["items"], (tx) => {
      tx.objectStore("items").add(item);
      if (file) tx.objectStore("files").add(file, item.id);
    });
  });
}

export async function save(item: Item): Promise<void> {
  await guardWrite(() =>
    write(["items"], (tx) => {
      tx.objectStore("items").put(item);
    }),
  );
}

export async function file(id: string): Promise<Blob> {
  const original = await read<Blob | undefined>("files", (store) => store.get(id));
  if (!original) throw new Error("The original file is missing");
  return original;
}

export async function marks(id: string, page: number): Promise<Mark[]> {
  // Matching index entries arrive in primary-key order (item, timestamp ID).
  const records = await read<{ mark: Mark }[]>("marks", (store) => store.index("page").getAll([id, page]));
  return records.map((record) => record.mark);
}

export async function change(id: string, put: Mark[], remove: string[]): Promise<void> {
  await guardWrite(() =>
    write(["marks"], (tx) => {
      const store = tx.objectStore("marks");
      for (const markId of remove) store.delete([id, markId]);
      for (const mark of put) store.put({ item: id, mark });
    }),
  );
}
