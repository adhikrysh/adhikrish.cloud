import { type Card, type Entry, cards, catalog, detail, hide, source, status } from "./catalog.ts";
import { startSync, syncNow } from "./sync.ts";
import { movie } from "./movie.ts";
import { type Item, list, current, create, file, exclusive, remove, deleteEverywhere, replaceVideo } from "./store.ts";
import { openPdf, type Pdf } from "./pdf.ts";
import { button, el, icon, report, root } from "./ui.ts";
import { reader } from "./reader.ts";

if ("serviceWorker" in navigator) {
  navigator.serviceWorker
    .register("/library-worker.js", { scope: "/library" })
    .catch(() => report("Offline launch unavailable. Keep this tab open while disconnected."));
}
const connected = root.hasAttribute("data-connected") || location.hostname === "seniorintern.adhikrish.cloud";
const title = document.title;
let active: ReturnType<typeof reader> | undefined;
let revision = 0;
let filter = "";
let query = "";
let busy = false;

async function loadPdf(blob: Blob) {
  const pdf = await openPdf(blob);
  if ("serviceWorker" in navigator)
    void navigator.serviceWorker.ready.then((r) => r.active?.postMessage("library-pdf-opened"));
  return pdf;
}

function pending(value: boolean) {
  busy = value;
  if (value) root.setAttribute("aria-busy", "true");
  else root.removeAttribute("aria-busy");
}

function back() {
  if (history.state?.library) history.back();
  else {
    history.replaceState(null, "", location.pathname);
    void show();
  }
}

// The same per-item lock covers editing, replacing a broken video and deletion.
async function open(item: Item, pdf?: Pdf, fresh = false) {
  shelfRequest?.abort();
  const session = ++revision;
  pending(true);
  try {
    await exclusive(item.id, async () => {
      if (!fresh && !pdf) {
        const saved = await current(item.id);
        if (!saved) throw Error("This item was removed in another tab.");
        item = saved;
      }
      if (item.pdf && !pdf) pdf = await loadPdf(await file(item.id));
      const video = item.kind === "movie" ? (item.stream ?? (await file(item.id))) : undefined;
      if (session !== revision) {
        pdf?.destroy();
        return;
      }
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      if (location.hash !== "#" + item.id) history.pushState({ library: true }, "", "#" + item.id);
      document.title = item.title;
      document.querySelector("#library-error")?.remove();
      if (video) {
        const replace = () =>
          pick("movie", async (replacement) => {
            if (session !== revision) return;
            await replaceVideo(item, replacement);
            if (session === revision) await show();
          });
        active = movie(item, video, back, release, replace);
      } else active = reader(item, pdf, fresh, back, release);
      pending(false);
      return held;
    });
  } catch (error) {
    pdf?.destroy();
    if (session !== revision) return;
    history.replaceState(null, "", location.pathname);
    report(error);
    void show();
  }
}

async function add(kind: Item["kind"], blob?: Blob, row?: Entry, stream?: string, uploaded = false) {
  if (busy) return;
  const session = revision;
  pending(true);
  let pdf: Pdf | undefined;
  try {
    if (kind !== "movie" && blob) pdf = await loadPdf(blob);
    if (session !== revision) return pdf?.destroy();
    const item: Item = {
      id: row
        ? "saved-" + row.id
        : Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16).padStart(8, "0")).join(""),
      kind,
      recommendation: row?.id,
      stream,
      pdf: !!pdf,
      pages: pdf?.count ?? 1,
      title: row?.title || (blob instanceof File && blob.name.replace(/\.[^.]+$/, "")) || "untitled note",
      modified: Date.now(),
      view: { page: 1, zoom: 1, x: 0, y: 0 },
      bookmarks: [],
    };
    await create(item, blob, uploaded);
    if (session !== revision) return pdf?.destroy();
    if (navigator.storage?.persist) void navigator.storage.persist().catch(() => {});
    void open(item, pdf, !blob && kind === "note");
  } catch (error) {
    pdf?.destroy();
    if (session !== revision) return;
    pending(false);
    if (row && error instanceof DOMException && error.name === "ConstraintError") return void show();
    report(error);
  }
}

function pick(kind: Item["kind"], accept: (file: File) => Promise<void>) {
  const input = el("input");
  input.type = "file";
  input.accept = kind === "movie" ? "video/*,.mp4,.m4v,.webm,.mov" : "application/pdf,.pdf";
  input.onchange = () => {
    const selected = input.files?.[0];
    if (selected) void accept(selected).catch(report);
  };
  input.click();
}

function choose(kind: Item["kind"], row?: Entry) {
  pick(kind, (file) => add(kind, file, row));
}

async function launch({ item, row }: Card) {
  if (busy) return;
  if (item) return open(item);
  if (!row) return;
  const url = source(row);
  if (!url) return choose(row.kind, row);
  if (row.kind === "movie") return add("movie", undefined, row, url);
  const session = revision;
  pending(true);
  try {
    const response = await fetch(url, {
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw Error();
    const pdf = await response.blob();
    if (!(await pdf.slice(0, 1024).text()).includes("%PDF-")) throw Error();
    if (session !== revision) return;
    pending(false);
    return add("book", pdf, row, undefined, true);
  } catch {
    if (session !== revision) return;
    pending(false);
    report("Can't open the linked PDF.");
    const attach = el("button", "", "choose PDF");
    attach.onclick = () => choose("book", row);
    document.querySelector("#library-error")?.append(attach);
  }
}

async function discard({ item, row }: Card) {
  if (busy) return;
  let everywhere = false;
  if (connected && item && item.kind !== "movie") {
    const dialog = el("dialog", "lib-panel discard");
    const label = el("strong", "", item.title);
    dialog.setAttribute("aria-label", "remove " + item.title);
    dialog.append(
      label,
      el(
        "p",
        "",
        "Removing from this device keeps the synced copy. Deleting everywhere removes the document, notes and progress on all devices." +
          (item.pdf ? " Any PDF already in cloud storage stays there." : ""),
      ),
    );
    for (const [value, text] of [
      ["cancel", "cancel"],
      ["local", "remove from this device"],
      ["all", "delete everywhere"],
    ]) {
      const choice = el("button", "", text);
      choice.onclick = () => dialog.close(value);
      dialog.append(choice);
    }
    root.append(dialog);
    await new Promise<void>((resolve) => {
      dialog.onclose = () => resolve();
      dialog.showModal();
    });
    const result = dialog.returnValue;
    dialog.remove();
    if (result !== "local" && result !== "all") return;
    everywhere = result === "all";
  } else {
    const message = item
      ? "Delete “" +
        item.title +
        "” from this browser? This removes its local copy, progress and notes." +
        (item.recommendation ? " The saved title stays in Library." : "")
      : "Remove “" + row!.title + "” from Library? Its history will be kept.";
    if (!confirm(message)) return;
  }
  pending(true);
  try {
    if (item)
      await exclusive(item.id, async () => {
        if (everywhere) {
          await deleteEverywhere(item.id);
          if (item.recommendation) await hide({ id: item.recommendation });
        } else await remove(item.id);
      });
    else if (row) await hide(row);
    await show();
  } catch (error) {
    pending(false);
    report(error);
  }
}

let refreshShelf: (() => Promise<void>) | undefined;
let shelfRequest: AbortController | undefined;
function home(items: Item[]) {
  document.title = title;
  root.innerHTML = `<div class="shelf">
    <div class="kinds">${button("note", "notes", "notes")}${button("book", "books", "books")}${button("movie", "movies", "movies")}</div>
    <div class="lib-top"><label>${icon("search")}<input type="search" aria-label="search library" placeholder="search library"></label>
    ${button("add", "add to library")}</div>
    <div class="results"></div>
    <dialog aria-label="add to library" class="lib-panel">
      ${button("edit", "new note", "new note")}${button("book", "open PDF book", "open PDF book")}${button("page", "import lecture PDF", "import lecture PDF")}${button("movie", "open movie", "open movie")}
    </dialog>
    </div>`;
  const drawer = root.querySelector("dialog")!;
  const search = root.querySelector("input")!;
  const results = root.querySelector<HTMLElement>(".results")!;
  search.value = query;
  let saved: Entry[] | undefined;
  let loading = false;
  function section(label: string, group: Card[]) {
    if (!group.length) return;
    const grid = el("div", "lib-grid");
    for (const card of group) {
      const { item, row } = card;
      const title = item?.title ?? row!.title;
      const kind = item?.kind ?? row!.kind;
      const wrap = el("div", "lib-item");
      const main = el("button", "lib-row");
      const glyph = el("span", "lib-cover " + kind);
      glyph.innerHTML = icon(kind);
      const info = el("span", "lib-info");
      info.append(el("strong", "", title), el("small", "", detail(card)));
      main.append(glyph, info);
      if (item && !filter) {
        const date = new Date(item.modified);
        main.append(el("small", "", date.toLocaleDateString(undefined, { month: "short", day: "numeric" })));
      }
      main.onclick = () => void launch(card).catch(report);
      const trash = el("button", "lib-trash");
      trash.innerHTML = icon("trash");
      trash.title = item ? "remove" : "remove from library";
      trash.setAttribute("aria-label", item ? "remove " + title : "remove " + title + " from library");
      trash.onclick = () => void discard(card);
      wrap.append(main, trash);
      grid.append(wrap);
    }
    results.append(el("h2", "lib-section", label), grid);
  }

  function refresh() {
    for (const b of root.querySelectorAll<HTMLButtonElement>(".kinds button"))
      b.setAttribute("aria-pressed", String(filter === b.dataset.action));
    const term = query.toLowerCase().trim();
    const include = connected && filter !== "note" && (!!filter || !!term);
    if (include && !saved && !loading) {
      loading = true;
      const controller = new AbortController();
      shelfRequest = controller;
      void catalog(controller.signal)
        .then((entries) => {
          if (!results.isConnected) return;
          saved = entries;
          refresh();
        })
        .catch(() => {
          if (!results.isConnected || controller.signal.aborted) return;
          saved = [];
          refresh();
          report("Library is offline. Showing local files.");
          saved = undefined;
        })
        .finally(() => {
          loading = false;
        });
    }
    const matches = cards(items, include ? (saved ?? []) : []).filter(({ item, row }) => {
      if (filter && (item?.kind ?? row?.kind) !== filter) return false;
      return !term || [item?.title, row?.title, row?.creator].some((value) => value?.toLowerCase().includes(term));
    });
    results.replaceChildren();
    if (matches.length) {
      if (filter === "book" || filter === "movie") {
        for (const [key, label] of [
          ["on it", "in progress"],
          ["next", "not started"],
          ["finished", "done"],
        ])
          section(
            label,
            matches.filter((card) => status(card) === key),
          );
      } else section(term ? "results" : "recently opened", matches);
    } else if (include && !saved) {
      results.setAttribute("aria-busy", "true");
      return;
    } else if (term) results.append(el("p", "quiet", "no matches"));
    else {
      const empty = el("div", "lib-empty");
      empty.innerHTML = `<div class="paper-stack" aria-hidden="true"><i></i><i></i><i>${icon(filter === "movie" ? "movie" : "edit")}</i></div>
        <div>${filter === "book" || filter === "movie" ? "" : button("edit", "new note", "new note")}
        ${
          filter === "movie"
            ? button("movie", "open movie", "open movie")
            : filter === "note"
              ? button("page", "import lecture PDF", "import lecture PDF")
              : button("book", "open PDF book", "open PDF book")
        }</div>`;
      results.append(empty);
    }
    results.removeAttribute("aria-busy");
  }
  refreshShelf = async () => {
    const next = await list();
    if (results.isConnected && !busy && !active) {
      items = next;
      refresh();
    }
  };
  search.oninput = () => {
    query = search.value;
    refresh();
  };
  root.onclick = (e) => {
    const b = (e.target as Element).closest("button");
    if (e.target === drawer) drawer.close();
    if (!b || busy) return;
    const action = b.dataset.action;
    if (b.closest(".kinds")) {
      filter = filter === action ? "" : action!;
      refresh();
      return;
    }
    if (action === "add") {
      drawer.showModal();
      return;
    }
    drawer.close();
    if (action === "edit") void add("note");
    if (action === "book" || action === "movie") choose(action);
    if (action === "page") choose("note");
  };
  refresh();
}

async function show() {
  shelfRequest?.abort();
  const turn = ++revision;
  busy = false;
  root.removeAttribute("aria-busy");
  const previous = active;
  active = undefined;
  await previous?.close();
  if (previous && connected) void syncNow().catch(report);
  if (turn !== revision) return;
  try {
    const items = await list();
    if (turn !== revision) return;
    const item = items.find((entry) => entry.id === location.hash.slice(1));
    if (item) void open(item);
    else home(items);
  } catch (error) {
    report(error);
  }
}
window.addEventListener("popstate", show);
document.addEventListener("keydown", (e) => {
  if (e.key === "/" && !active && !(e.target instanceof HTMLInputElement)) {
    e.preventDefault();
    root.querySelector("input")?.focus();
  }
});
if (connected)
  startSync(() => {
    void refreshShelf?.().catch(report);
  });
void show();
