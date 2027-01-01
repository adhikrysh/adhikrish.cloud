import { type Item, list, current, create, file } from "./store.ts";
import { openPdf, type Pdf } from "./pdf.ts";
import { button, el, icon, report, root } from "./ui.ts";
import { reader } from "./reader.ts";

if ("serviceWorker" in navigator) {
  navigator.serviceWorker
    .register("/library-worker.js", { scope: "/library" })
    .catch(() => report("Offline launch unavailable. Keep this tab open while disconnected."));
}
const connected = root.hasAttribute("data-connected");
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

// Keep a single writer for the whole time the page is open, including stale tabs.
async function open(item: Item, pdf?: Pdf, fresh = false) {
  if (busy && !pdf && !fresh) return;
  const session = ++revision;
  busy = true;
  root.setAttribute("aria-busy", "true");
  const run = async (lock: Lock | null | true) => {
    if (!lock) throw new Error("This document is already open in another tab.");
    // Another tab may have saved since this shelf was drawn.
    if (!fresh && !pdf) item = (await current(item.id)) ?? item;
    if (item.pdf && !pdf) pdf = await loadPdf(await file(item.id));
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
    active = reader(
      item,
      pdf,
      fresh,
      () => {
        if (history.state?.library) history.back();
        else {
          history.replaceState(null, "", location.pathname);
          void show();
        }
      },
      release,
    );
    busy = false;
    root.removeAttribute("aria-busy");
    return held;
  };
  try {
    if (navigator.locks) await navigator.locks.request("library:" + item.id, { ifAvailable: true }, run);
    else await run(true);
  } catch (error) {
    pdf?.destroy();
    busy = false;
    root.removeAttribute("aria-busy");
    history.replaceState(null, "", location.pathname);
    report(error);
    void show();
  }
}

async function add(kind: Item["kind"], blob?: File) {
  if (busy) return;
  busy = true;
  root.setAttribute("aria-busy", "true");
  let pdf: Pdf | undefined;
  try {
    pdf = blob ? await loadPdf(blob) : undefined;
    const item: Item = {
      // Plain HTTP previews have getRandomValues but no randomUUID.
      id: Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16).padStart(8, "0")).join(""),
      kind,
      pdf: !!pdf,
      pages: pdf?.count ?? 1,
      title: blob?.name.replace(/\.pdf$/i, "") || "untitled note",
      modified: Date.now(),
      view: { page: 1, zoom: 1, x: 0, y: 0 },
      bookmarks: [],
    };
    await create(item, blob);
    if (navigator.storage?.persist) void navigator.storage.persist().catch(() => {});
    void open(item, pdf, !blob);
  } catch (error) {
    pdf?.destroy();
    busy = false;
    root.removeAttribute("aria-busy");
    report(error);
  }
}

function choose(kind: Item["kind"]) {
  const input = el("input");
  input.type = "file";
  input.accept = "application/pdf,.pdf";
  input.onchange = () => {
    if (input.files?.[0]) void add(kind, input.files[0]);
  };
  input.click();
}

type Recommendation = { id: number; kind: string; title: string; creator?: string; status: string };
async function loadRecommendations() {
  const rows: Recommendation[] = [];
  let offset: number | null = 0;
  do {
    const response = await fetch("/api/recommendations?limit=100&offset=" + offset);
    if (!response.ok) throw Error();
    const data = (await response.json()) as { rows: Recommendation[]; next_offset: number | null };
    rows.push(...data.rows);
    offset = data.next_offset;
  } while (offset !== null && root.querySelector(".shelf"));
  return rows;
}

function showRecommendations(panel: HTMLElement, rows: Recommendation[], kind: string, term: string) {
  const groups = new Map<string, Recommendation[]>();
  for (const row of rows) {
    if (row.kind !== kind || !row.title.toLowerCase().includes(term)) continue;
    if (!groups.has(row.status)) groups.set(row.status, []);
    groups.get(row.status)!.push(row);
  }
  for (const [key, label] of [
    ["on it", "in progress"],
    ["next", "not started"],
    ["finished", "done"],
  ]) {
    const rows = groups.get(key);
    if (!rows) continue;
    panel.append(el("h2", "lib-section", label));
    for (const row of rows) {
      const a = el("a", "lib-row");
      a.href = "/recommendations/" + row.id;
      a.append(el("span", "", row.title), el("small", "", row.creator));
      panel.append(a);
    }
  }
}

function home(items: Item[]) {
  document.title = title;
  root.innerHTML = `<div class="shelf">
    <div class="lib-top"><label>${icon("search")}<input type="search" aria-label="search library" placeholder="search library"></label>
    ${button("add", "add to library")}</div>
    <div class="kinds">${button("note", "notes", "notes")}${button("book", "books", "books")}${connected ? button("movie", "movies", "movies") : ""}</div>
    <div class="results"></div>
    <dialog aria-label="add to library" class="lib-panel">
      ${button("edit", "new note", "new note")}${button("book", "open PDF book", "open PDF book")}${button("page", "import lecture PDF", "import lecture PDF")}
    </dialog>
    </div>`;
  const drawer = root.querySelector("dialog")!;
  const search = root.querySelector("input")!;
  const results = root.querySelector<HTMLElement>(".results")!;
  search.value = query;
  // Keep one in-flight request per shelf visit. Never cache private rows on disk.
  let catalog: Promise<Recommendation[]> | undefined;
  async function recommendations(panel: HTMLElement, kind: string, term: string, localMatches: boolean) {
    try {
      const rows = await (catalog ??= loadRecommendations());
      if (!panel.isConnected) return;
      showRecommendations(panel, rows, kind, term);
      if (!panel.childElementCount && !localMatches && (term || kind === "movie"))
        panel.append(el("p", "quiet", term ? "no matches" : "no movies yet"));
    } catch {
      catalog = undefined;
      panel.append(el("p", "quiet", "connect to see recommendations"));
    }
  }
  function refresh() {
    for (const b of root.querySelectorAll<HTMLButtonElement>(".kinds button"))
      b.setAttribute("aria-pressed", String(filter === b.dataset.action));
    const term = query.toLowerCase().trim();
    const matches = items.filter((i) => (!filter || i.kind === filter) && i.title.toLowerCase().includes(term));
    const includeCatalog = connected && (filter === "book" || filter === "movie");
    results.replaceChildren();
    if (matches.length) {
      results.append(el("h2", "lib-section", term ? "results" : filter === "note" ? "recently edited" : "recently opened"));
      for (const item of matches) {
        const row = el("button", "lib-row");
        const glyph = el("span", "lib-cover " + item.kind);
        glyph.innerHTML = icon(item.kind);
        const info = el("span", "lib-info");
        info.append(
          el("strong", "", item.title),
          el("small", "", item.pdf ? "page " + item.view.page + " of " + item.pages : "note"),
        );
        const date = new Date(item.modified);
        row.append(glyph, info, el("small", "", date.toLocaleDateString(undefined, { month: "short", day: "numeric" })));
        row.onclick = () => {
          if (!busy) void open(item);
        };
        results.append(row);
      }
    } else if (!term && filter !== "movie") {
      const empty = el("div", "lib-empty");
      empty.innerHTML = `<div class="paper-stack" aria-hidden="true"><i></i><i></i><i>${icon("edit")}</i></div>
        <div>${filter === "book" ? "" : button("edit", "new note", "new note")}
        ${filter === "note" ? button("page", "import lecture PDF", "import lecture PDF") : button("book", "open PDF book", "open PDF book")}</div>`;
      results.append(empty);
    } else if (!includeCatalog) results.append(el("p", "quiet", "no matches"));
    if (includeCatalog) {
      const more = el("div");
      results.append(more);
      void recommendations(more, filter, term, matches.length > 0);
    }
  }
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
    if (action === "book" || action === "page") choose(action === "book" ? "book" : "note");
  };
  refresh();
}

async function show() {
  const turn = ++revision;
  busy = false;
  root.removeAttribute("aria-busy");
  const previous = active;
  active = undefined;
  await previous?.close();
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
void show();
