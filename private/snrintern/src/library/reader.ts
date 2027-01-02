import { button, el, icon, report, root } from "./ui.ts";
import { type Item, type Mark, change, save } from "./store.ts";
import { Pages, line, width } from "./pages.ts";
import { type Stroke, type TextNote, hit, paint, segment, style } from "./ink.ts";
import { gestures, type Point } from "./input.ts";
import { navigation } from "./navigation.ts";
import type { Pdf } from "./pdf.ts";

type Edit = { put: Mark[]; remove: Mark[] };
let sequence = 0;
const uid = () => Date.now() + "-" + String(sequence++).padStart(8, "0");

export function reader(item: Item, pdf: Pdf | undefined, fresh: boolean, back: () => void, release: () => void) {
  root.onclick = null;
  root.innerHTML = `<section class="reader" data-block-update>
    <div class="reader-bar">
      ${button("back", "back to library")}
      <input class="doc-title" aria-label="document title" maxlength="180" spellcheck="false">
      <div class="tools" role="group" aria-label="writing">
        ${button("pen", "pen")}${button("erase", "erase stroke")}${button("type", "type")}
        ${button("undo", "undo")}${button("redo", "redo")}
      </div>
      <div class="paging">${button("prev", "previous page")}<button data-action="page" aria-label="go to page"></button>
      ${button("next", "next page")}${button("bookmark", "bookmark page")}</div>
    </div>
    <div class="stage" tabindex="0" aria-label="paper">
      <div class="sheets"></div><canvas class="marks"></canvas>
    </div>${button("edit", "edit")}
  </section>`;
  const shell = root.querySelector<HTMLElement>(".reader")!;
  const stage = shell.querySelector<HTMLElement>(".stage")!;
  const title = shell.querySelector("input")!;
  const canvas = shell.querySelector("canvas")!;
  const ctx = canvas.getContext("2d")!;
  const btn = (id: string) => shell.querySelector<HTMLButtonElement>(`[data-action="${id}"]`)!;
  const pages = new Pages(item, pdf, stage.querySelector(".sheets")!, schedule, fresh);
  const view = item.view,
    book = item.kind === "book";
  const undos: Edit[] = [],
    redos: Edit[] = [];
  const pending = new Set<Promise<void>>();
  let frame = 0,
    timer = 0,
    disposed = false;
  let w = 0,
    h = 0,
    dpr = 1,
    base = 1;
  let editing = fresh,
    tool = "pen";
  let stroke: Stroke | undefined, removed: Mark[] | undefined;
  let editor: HTMLTextAreaElement | undefined, draft: TextNote | undefined;
  let original: TextNote | undefined;
  let textTimer = 0;
  let saveFailed = false;
  const scale = () => base * view.zoom;
  const sheetAt = (y: number) => pages.at(view.y + y / scale());
  const toPaper = ({ x, y }: Point, top: number) => ({
    x: (x - w / 2) / scale() + width / 2 + view.x,
    y: y / scale() + view.y - top,
  });
  const left = () => w / 2 - (width / 2 + view.x) * scale();
  const events = new AbortController();
  const { signal } = events;

  function write(job: Promise<void>) {
    pending.add(job);
    void job
      .catch((error) => {
        saveFailed = true;
        report("Couldn't save on this device. Keep this tab open. " + error.message);
      })
      .finally(() => pending.delete(job));
  }
  function store() {
    clearTimeout(timer);
    item.modified = Date.now();
    write(save(item));
  }
  function soon() {
    clearTimeout(timer);
    timer = window.setTimeout(store, 160);
  }
  function updateTools() {
    shell.classList.toggle("editing", editing);
    title.readOnly = !editing;
    stage.dataset.tool = editing ? tool : "read";
    for (const id of ["pen", "erase", "type"]) btn(id).setAttribute("aria-pressed", String(tool === id));
    btn("undo").disabled = !undos.length;
    btn("redo").disabled = !redos.length;
    const toggle = btn("edit");
    toggle.innerHTML = icon(editing ? "done" : "edit");
    toggle.title = editing ? "done" : "edit";
    toggle.setAttribute("aria-label", toggle.title);
  }
  let lastPage = 0;
  function updatePage() {
    if (!pdf) return;
    btn("page").textContent = view.page + " / " + item.pages;
    btn("prev").disabled = view.page <= 1;
    btn("next").disabled = view.page >= item.pages;
    btn("bookmark").setAttribute("aria-pressed", String(item.bookmarks.includes(view.page)));
    lastPage = view.page;
  }
  function schedule() {
    if (!frame && !disposed) frame = requestAnimationFrame(draw);
  }
  function transform(top: number) {
    const k = scale() * dpr;
    ctx.setTransform(k, 0, 0, k, left() * dpr, (top - view.y) * k);
  }
  function draw() {
    frame = 0;
    if (disposed || !w || !h) return;
    const sheet = pages.sheets.get(view.page);
    // In landscape, a book opens as a whole page with space to write beside it.
    // Portrait and continuous notes use the full available width.
    if (book && sheet?.ready && w > h) base = Math.min(w / width, h / sheet.height);
    const s = scale();
    pages.layout(s, w, h, editing);
    if (pdf && view.page !== lastPage) {
      updatePage();
      store();
    }
    ctx.resetTransform();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!pdf) {
      stage.style.backgroundSize = `100% ${line * s}px`;
      stage.style.backgroundPosition = `0 ${(line - 5 - view.y) * s}px`;
    }
    for (const sheet of pages.visible) {
      transform(sheet.top);
      const lt = toPaper({ x: -2, y: -2 }, sheet.top),
        rb = toPaper({ x: w + 2, y: h + 2 }, sheet.top);
      paint(ctx, sheet.marks, { left: lt.x, right: rb.x, top: lt.y, bottom: rb.y }, draft?.id);
      if (stroke?.page === sheet.page) segment(ctx, stroke.points, 0);
      if (draft?.page === sheet.page && editor) {
        editor.style.transform = `translate(${left() + draft.x * s}px,${(draft.y + sheet.top - view.y) * s}px) scale(${s})`;
      }
    }
  }
  function resize() {
    w = stage.clientWidth;
    h = stage.clientHeight;
    base = Math.min(w / width, 1.35);
    dpr = Math.min(devicePixelRatio, 2, Math.sqrt(4_000_000 / Math.max(1, w * h)));
    const cw = Math.round(w * dpr),
      ch = Math.round(h * dpr);
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    schedule();
  }
  function apply(edit: Edit, record = true, drawn = false) {
    const { put, remove } = edit;
    const gone = new Set([...remove, ...put].map((m) => m.id));
    if (drawn) pages.sheets.get(put[0].page)!.marks.push(put[0]);
    else
      for (const s of pages.sheets.values()) {
        s.marks = s.marks.filter((m) => !gone.has(m.id));
        s.marks.push(...put.filter((m) => m.page === s.page));
      }
    if (record) {
      redos.length = 0;
      undos.push(edit);
      if (undos.length > 150) undos.shift();
    }
    write(
      change(
        item.id,
        put,
        remove.map((m) => m.id),
      ),
    );
    if (!drawn) schedule();
    btn("undo").disabled = !undos.length;
    btn("redo").disabled = !redos.length;
  }
  function undo(redo: boolean) {
    const edit = (redo ? redos : undos).pop();
    if (!edit) return;
    (redo ? undos : redos).push(edit);
    apply(redo ? edit : { put: edit.remove, remove: edit.put }, false);
    const page = (edit.put[0] ?? edit.remove[0]).page;
    if (!pages.visible.some((s) => s.page === page)) go(page);
  }
  function commitText() {
    if (!editor || !draft) return;
    clearTimeout(textTimer);
    const typed = { ...draft, text: editor.value };
    const old = original;
    const field = editor;
    draft = original = editor = undefined;
    field.remove();
    if (typed.text !== (old?.text ?? "")) {
      apply({ put: typed.text ? [typed] : [], remove: old ? [old] : [] });
    } else {
      // A draft might already have been checkpointed before the user undid it.
      write(change(item.id, old ? [old] : [], old ? [] : [typed.id]));
    }
    schedule();
  }
  function type(p: Point) {
    const sheet = sheetAt(p.y);
    if (!sheet?.ready || (pdf && !sheet.pixelWidth)) return;
    const { x, y } = toPaper(p, sheet.top);
    original = sheet.marks.findLast((m): m is TextNote => m.kind === "text" && hit(m, x, y, 6, ctx));
    draft = original
      ? { ...original }
      : { kind: "text", id: uid(), page: sheet.page, x, y: pdf ? y - 14 : Math.floor(y / line) * line, text: "" };
    const field = (editor = el("textarea", "writing"));
    field.setAttribute("aria-label", "type on page");
    field.wrap = "soft";
    field.value = draft.text;
    function fit() {
      field.style.width = Math.max(120, width - (draft?.x ?? x) - 16) + "px";
      field.style.height = "1px";

      field.style.height = Math.max(line, field.scrollHeight) + "px";
    }
    field.oninput = () => {
      fit();
      if (!draft) return;
      draft.text = field.value;
      clearTimeout(textTimer);
      textTimer = window.setTimeout(() => {
        if (draft) write(change(item.id, draft.text ? [{ ...draft }] : [], draft.text ? [] : [draft.id]));
      }, 180);
    };
    field.onblur = commitText;
    field.onkeydown = (e) => {
      if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) field.blur();
    };
    stage.append(field);
    fit();
    if (frame) cancelAnimationFrame(frame);
    draw();
    field.focus({ preventScroll: true });
  }
  function start(p: Point, eraser: boolean) {
    const s = sheetAt(p.y);
    if (!s?.ready || (pdf && !s.pixelWidth) || view.page !== pages.visible[0]?.page) return false;
    if (tool === "type" && !eraser) {
      type(p);
      return false;
    }
    if (tool === "erase" || eraser) removed = [];
    else stroke = { id: uid(), kind: "ink", page: s.page, points: [] };
    move([p]);
    return true;
  }
  function move(points: Point[]) {
    if (stroke) {
      const sheet = pages.sheets.get(stroke.page)!;
      const coords = stroke.points,
        before = coords.length;
      for (const p of points) {
        const { x, y } = toPaper(p, sheet.top);
        if (Math.abs(coords.at(-2)! - x) < 0.1 && Math.abs(coords.at(-1)! - y) < 0.1) continue;
        coords.push(x, y);
      }
      if (coords.length !== before) {
        transform(sheet.top);
        style(ctx);
        segment(ctx, coords, Math.max(0, before - 2));
      }
    } else if (removed) {
      for (const p of points) {
        const s = sheetAt(p.y);
        const { x, y } = toPaper(p, s.top);
        for (let i = s.marks.length - 1; i >= 0; i--) {
          if (hit(s.marks[i], x, y, 10 / scale(), ctx)) {
            removed.push(...s.marks.splice(i, 1));
            schedule();
          }
        }
      }
    }
  }
  function finish() {
    if (stroke) apply({ put: [stroke], remove: [] }, true, true);
    if (removed?.length) apply({ put: [], remove: removed });
    stroke = removed = undefined;
  }
  function go(page: number) {
    if (page < 1 || page > item.pages || stroke || removed || !Number.isInteger(page)) return;
    commitText();
    view.page = page;
    view.y = 0;
    updatePage();
    store();
    schedule();
  }
  function reset() {
    view.x = 0;
    view.zoom = 1;
    if (pdf) view.y = 0;
    store();
    schedule();
  }
  function zoom(p: Point, ratio: number) {
    const before = scale();
    view.zoom = Math.min(7, Math.max(0.35, view.zoom * ratio));
    const diff = 1 / before - 1 / scale();
    view.x += (p.x - w / 2) * diff;
    view.y += p.y * diff;
    schedule();
    soon();
  }
  function pan(x: number, y: number) {
    view.x -= x / scale();
    view.y -= y / scale();
    schedule();
    soon();
  }
  function rename() {
    item.title = title.value.trim() || item.title;
    title.value = item.title;
    document.title = item.title;
    store();
  }
  title.value = item.title;
  title.onfocus = () => {
    if (editing) title.select();
  };
  title.onblur = rename;
  title.oninput = () => {
    if (title.value.trim()) item.title = title.value.trim();
    soon();
  };
  title.onkeydown = (e) => {
    if (e.key === "Enter" || e.key === "Escape") title.blur();
  };
  shell.querySelector<HTMLElement>(".paging")!.hidden = !pdf;
  stage.classList.toggle("ruled", !pdf);
  const stop = gestures(stage, {
    start,
    move,
    finish,
    cancel() {
      for (const mark of removed ?? []) pages.sheets.get(mark.page)?.marks.push(mark);
      stroke = removed = undefined;
      schedule();
    },
    zoom,
    reset,
    pan,
    type,
    book,
    editing: () => editing,
    typing: () => !!editor,
    turn: (n) => go(view.page + n),
    settle: soon,
  });
  shell.onclick = (e) => {
    const action = (e.target as Element).closest("button")?.dataset.action;
    if (!action || stroke || removed) return;
    commitText();
    if (action === "back") {
      back();
      return;
    }
    stop();
    if (action === "edit") {
      editing = !editing;
      tool = "pen";
      updateTools();
      schedule();
    }
    if (action === "pen" || action === "erase" || action === "type") {
      tool = action;
      updateTools();
    }
    if (action === "undo" || action === "redo") undo(action === "redo");
    if (action === "prev" || action === "next") go(view.page + (action === "next" ? 1 : -1));
    if (action === "page" && pdf) navigation(item, pdf, go);
    if (action === "bookmark") {
      item.bookmarks = item.bookmarks.includes(view.page)
        ? item.bookmarks.filter((n) => n !== view.page)
        : [...item.bookmarks, view.page];
      updatePage();
      store();
    }
  };
  document.addEventListener(
    "keydown",
    (e) => {
      if (
        editor ||
        e.target instanceof HTMLTextAreaElement ||
        e.target === title ||
        root.querySelector("dialog") ||
        stroke ||
        removed
      )
        return;
      if (editing && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo(e.shiftKey);
      }
      if (e.key === "Escape") {
        if (editing) btn("edit").click();
        else back();
      }
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") go(view.page + (e.key === "ArrowLeft" ? -1 : 1));
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        pan(0, e.key === "ArrowDown" ? -60 : 60);
      }
      if (e.key === "0") reset();
      if (e.key === "+" || e.key === "=" || e.key === "-") {
        e.preventDefault();
        zoom({ x: w / 2, y: h / 2 }, e.key === "-" ? 0.8 : 1.25);
      }
    },
    { signal },
  );
  function flush() {
    stop();
    commitText();
    store();
  }
  window.addEventListener("pagehide", flush, { signal });
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) flush();
    },
    { signal },
  );
  window.addEventListener(
    "beforeunload",
    (e) => {
      if (stroke || removed || saveFailed || pending.size) {
        e.preventDefault();
        e.returnValue = true;
      }
    },
    { signal },
  );
  // A page can be frozen before an asynchronous pagehide write commits.
  // Only checkpoint the camera locally. The PDF and marks stay in IndexedDB.
  const resumeKey = "library-position:" + item.id;
  try {
    const resume = localStorage.getItem(resumeKey);
    if (resume) {
      const saved = JSON.parse(resume);
      if (saved.time >= item.modified) Object.assign(view, saved.view);
      localStorage.removeItem(resumeKey);
    }
  } catch {
    /* browser storage may be disabled */
  }
  window.addEventListener(
    "pagehide",
    () => {
      try {
        localStorage.setItem(resumeKey, JSON.stringify({ time: Date.now(), view }));
      } catch {}
    },
    { signal },
  );
  const observer = new ResizeObserver(resize);
  observer.observe(stage);
  resize();
  updateTools();
  updatePage();
  store();
  return {
    async close() {
      events.abort();
      observer.disconnect();
      flush();
      disposed = true;
      cancelAnimationFrame(frame);
      root.querySelector("dialog")?.close();
      pages.close();
      shell.remove();
      await Promise.allSettled(pending);
      release();
    },
  };
}
