import {
  type Snapshot,
  type SyncState,
  acknowledge,
  current,
  file,
  install,
  libraryPath,
  onLocalChange,
  snapshot,
  syncState,
  syncStates,
  tryExclusive,
} from "./store.ts";
import { report } from "./ui.ts";

type Revision = { id: string; revision: number; deleted: boolean };
let refresh: (() => void) | undefined;
let timer: number | undefined;
let retry: number | undefined;
let active: Promise<void> | undefined;
let queued = false;
let pull = false;
let pdfUnavailable = false;
const warnings = new Set<string>();

function warnOnce(message: string) {
  if (warnings.has(message)) return;
  warnings.add(message);
  report(message);
}

export function startSync(refreshShelf: () => void) {
  refresh = refreshShelf;
  onLocalChange(() => {
    clearTimeout(timer);
    timer = window.setTimeout(() => void run(false), 1000);
  });
  window.addEventListener("online", () => void syncNow());
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) void run(false);
    else void syncNow();
  });
  void syncNow();
}

export function syncNow() {
  clearTimeout(timer);
  return run(true);
}

function run(readIndex: boolean): Promise<void> {
  if (!refresh || !navigator.onLine) return Promise.resolve();
  pull ||= readIndex;
  queued = true;
  if (!active) {
    const work = async () => {
      while (queued) {
        queued = false;
        const read = pull;
        pull = false;
        await reconcile(read);
      }
    };
    active = (async () => {
      if (navigator.locks) await navigator.locks.request("library-sync", work);
      else await work();
    })()
      .catch(failed)
      .finally(() => {
        active = undefined;
      });
  }
  return active;
}

function failed(error: unknown) {
  if (!navigator.onLine || retry) return;
  report(
    error instanceof Error && error.name === "Error" ? error : "Library sync interrupted. Retrying automatically.",
  );
  retry = window.setTimeout(() => {
    retry = undefined;
    void syncNow();
  }, 60000);
}

function request(path: string, options: RequestInit = {}) {
  return fetch(path, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000), ...options });
}

async function json(response: Response) {
  if (!response.ok) throw Error("Library sync interrupted. Retrying automatically.");
  return response.json();
}

// A lost response is safe to retry. The server only acknowledges a matching
// revision or a byte-for-byte replay of the same edit.
async function push(state: SyncState) {
  const value = state.removed ? { revision: state.revision } : await snapshot(state);
  if (!value) return true;
  const body = JSON.stringify(value);
  if (new Blob([body]).size > 1_800_000) {
    warnOnce("This item is too large to sync. Your local copy is safe.");
    return true;
  }
  const response = await request(libraryPath(state.id), {
    method: state.removed ? "DELETE" : "PUT",
    headers: { "content-type": "application/json" },
    body,
  });
  if (response.status === 409) return false;
  if (response.status === 413) throw Error("This item is too large to sync. Your local copy is safe.");
  const { revision } = await json(response);
  if (revision !== state.revision + 1) throw Error("Unexpected Library revision.");
  await acknowledge(state, revision, false);
  return true;
}

async function receive(row: Revision, differentPdf = false) {
  const { id, deleted } = row;
  const prior = await syncState(id);
  if (prior?.removed === "local" || (!differentPdf && prior?.revision === row.revision) || (!prior && deleted)) return;
  const remote: Snapshot | undefined = deleted ? undefined : await json(await request(libraryPath(id)));
  if (!deleted && (remote?.item?.id !== id || remote.revision < row.revision)) throw Error("Unexpected Library item.");
  // Only hold the reader lock during installation, never while waiting on GET.
  await tryExclusive(id, async () => {
    const state = await syncState(id);
    if (state?.revision !== prior?.revision || state?.dirty !== prior?.dirty || state?.removed !== prior?.removed)
      return;
    if (!state && (await current(id))) return;
    // A new snapshot for a known document leaves its immutable original
    // untouched, including an upload still waiting for R2.
    const keepPdf = !differentPdf && remote?.item.pdf && state?.revision ? state : undefined;
    const conflict = state?.dirty || (state?.upload && !keepPdf);
    const copy = state && !state.removed && conflict ? await snapshot(state) : undefined;
    await install(id, remote, copy, keepPdf);
    if (copy) report("This item changed on another device. Both versions were kept.");
    if (state?.removed && remote) report("This item changed on another device. The newer version was kept.");
    refresh?.();
  });
}

async function upload(state: SyncState) {
  const body = await file(state.id);
  if (body.size > 64 * 1024 * 1024) return warnOnce("PDFs over 64 MiB stay on this device.");
  const response = await request(libraryPath(state.id) + "/pdf", {
    method: "PUT",
    headers: { "content-type": "application/pdf" },
    body,
    signal: AbortSignal.timeout(120000),
  });
  if (response.status === 409) {
    await receive({ id: state.id, revision: state.revision, deleted: false }, true);
    return;
  }
  if (response.status === 503) return unavailable();
  if (response.status === 413) return warnOnce("PDFs over 64 MiB stay on this device.");
  if ((await json(response)).id !== state.id) throw Error("Unexpected PDF response.");
  await acknowledge(state, state.revision, true);
}

function unavailable() {
  pdfUnavailable = true;
  warnOnce("PDF storage is unavailable. Originals stay on this device until sync resumes.");
}

async function reconcile(readIndex: boolean) {
  // A slow PDF or oversized note shouldn't prevent other edits from reaching D1.
  for (const state of await syncStates()) {
    if (!state.dirty) continue;
    try {
      if (!(await push(state))) readIndex = true;
    } catch (error) {
      failed(error);
    }
  }
  if (readIndex) {
    const { items }: { items: Revision[] } = await json(await request("/api/_library"));
    for (const row of items) {
      try {
        await receive(row);
      } catch (error) {
        failed(error);
      }
    }
  }
  const pending = (await syncStates()).filter((state) => state.upload && state.revision && !state.dirty);
  if (!pending.length || (pdfUnavailable && !readIndex)) return;
  const storage = await request("/api/_library/pdfs");
  if (storage.status === 503 || !(await json(storage)).enabled) return unavailable();
  pdfUnavailable = false;
  for (const state of pending) {
    try {
      await upload(state);
    } catch (error) {
      failed(error);
    }
    if (pdfUnavailable) break;
  }
}
