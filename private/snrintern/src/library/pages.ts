import type { Pdf } from "./pdf.ts";
import { type Item, type Mark, marks } from "./store.ts";
import { el, report } from "./ui.ts";

// Ink is always in paper coordinates. Every page is 720 units wide, even
// if the PDF mixes page sizes, the iPad rotates, or the bitmap is replaced.
export const width = 720;
export const line = 32;
export const gap = 24;
type Sheet = {
  page: number;
  box: HTMLElement;
  overlay: HTMLElement;
  top: number;
  w: number;
  h: number;
  height: number;
  marks: Mark[];
  life: AbortController;
  drawing?: AbortController;
  pixelWidth: number;
  text: boolean;
  ready: boolean;
};
export class Pages {
  item: Item;
  pdf?: Pdf;
  host: HTMLElement;
  redraw: () => void;
  sheets = new Map<number, Sheet>();
  visible: Sheet[] = [];
  private warm = 0;
  private sharpen = 0;
  private disposed = false;
  constructor(item: Item, pdf: Pdf | undefined, host: HTMLElement, redraw: () => void, fresh: boolean) {
    this.item = item;
    this.pdf = pdf;
    this.host = host;
    this.redraw = redraw;
    // A new blank page has no saved marks. Accept the first stroke before the first frame.
    if (fresh) this.visible = [this.sheet(1, true)];
  }
  private sheet(page: number, empty = false) {
    const existing = this.sheets.get(page);
    if (existing) return existing;
    const box = el("div", "sheet"),
      overlay = el("div", "selectable");
    box.dataset.page = String(page);
    box.append(overlay);
    const sheet: Sheet = {
      page,
      box,
      overlay,
      top: 0,
      w: width,
      h: 960,
      height: 960,
      marks: [],
      life: new AbortController(),
      text: false,
      ready: empty,
      pixelWidth: 0,
    };
    this.sheets.set(page, sheet);
    if (empty) return sheet;
    Promise.all([this.pdf?.size(page), marks(this.item.id, page)])
      .then(([size, data]) => {
        if (sheet.life.signal.aborted) return;
        sheet.marks = data;
        if (size) {
          sheet.w = size.width;
          sheet.h = size.height;
          sheet.height = (width * size.height) / size.width;
          box.style.width = size.width + "px";
          box.style.height = size.height + "px";
        }
        sheet.ready = true;
        this.redraw();
      })
      .catch((error) => {
        if (!sheet.life.signal.aborted) report(error);
      });
    return sheet;
  }
  private remove(sheet: Sheet) {
    sheet.life.abort();
    sheet.drawing?.abort();
    sheet.box.remove();
    const canvas = sheet.box.querySelector("canvas");
    if (canvas) canvas.width = canvas.height = 0;
    this.sheets.delete(sheet.page);
  }
  private draw(sheet: Sheet, pixels: number) {
    if (!this.pdf || !sheet.ready || sheet.drawing) return;
    // Bound bitmap allocations, including tall scans, independently of pinch zoom.
    const scale = Math.min(pixels / sheet.w, Math.sqrt(3_200_000 / (sheet.w * sheet.h)), 4096 / Math.max(sheet.w, sheet.h));
    if (sheet.pixelWidth >= sheet.w * scale * 0.88) return;
    const task = (sheet.drawing = new AbortController());
    void this.pdf
      .render(sheet.page, scale, task.signal)
      .then((canvas) => {
        if (task.signal.aborted) {
          canvas.width = canvas.height = 0;
          return;
        }
        const old = sheet.box.querySelector("canvas");
        if (old) {
          old.remove();
          old.width = old.height = 0;
        }
        sheet.box.prepend(canvas);
        sheet.pixelWidth = canvas.width;
        if (this.visible.includes(sheet)) this.redraw();
      })
      .catch((error) => {
        if (!task.signal.aborted) report(error);
      })
      .finally(() => {
        sheet.drawing = undefined;
      });
  }
  // Rebase vertical lecture notes as the previous page leaves the viewport.
  // This also lets a direct jump skip all intervening PDF bytes.
  layout(scale: number, screenWidth: number, screenHeight: number, edit: boolean) {
    const { view, pages, kind } = this.item;
    let current = this.sheet(view.page);
    const stack = this.pdf && kind === "note";
    if (stack && current.ready) {
      if (view.y >= current.height + gap && view.page < pages) {
        view.y -= current.height + gap;
        current = this.sheet(++view.page);
        this.redraw();
      } else if (view.y < 0 && view.page > 1) {
        const prev = this.sheet(view.page - 1);
        if (prev.ready) {
          view.y += prev.height + gap;
          current = prev;
          view.page--;
          this.redraw();
        }
      }
    }
    current.top = 0;
    this.visible = [current];
    if (stack) {
      let bottom = current.height + gap;
      for (let n = current.page + 1; n <= pages && bottom < view.y + screenHeight / scale && this.visible.length < 8; n++) {
        const after = this.sheet(n);
        after.top = bottom;
        bottom += after.height + gap;
        this.visible.push(after);
      }
    }
    const first = current.page,
      last = this.visible.at(-1)!.page;
    for (const s of this.sheets.values()) {
      if (s.page < first - 1 || s.page > last + 1) this.remove(s);
      else if (!this.visible.includes(s)) s.box.remove();
    }
    if (!this.pdf || this.disposed) return;
    const pixels = Math.ceil(scale * width * Math.min(devicePixelRatio, 2));
    for (const s of this.visible) {
      if (!s.ready) continue;
      if (!s.box.isConnected) this.host.append(s.box);
      const left = screenWidth / 2 - (width / 2 + view.x) * scale;
      s.box.style.transform = `translate(${left}px,${(s.top - view.y) * scale}px) scale(${(scale * width) / s.w})`;
      if (!s.pixelWidth) this.draw(s, pixels);
    }
    clearTimeout(this.sharpen);
    this.sharpen = window.setTimeout(() => {
      for (const s of this.visible) {
        this.draw(s, pixels);
        if (!edit && !s.text && s.ready) {
          s.text = true;
          void this.pdf!.text(s.page, s.overlay, s.life.signal).catch(() => {
            s.text = false;
          });
        }
      }
    }, 130);
    clearTimeout(this.warm);
    this.warm = window.setTimeout(() => {
      for (const n of [last + 1, first - 1]) {
        if (n >= 1 && n <= pages) this.draw(this.sheet(n), Math.min(pixels, 960));
      }
    }, 320);
  }
  at(y: number) {
    return this.visible.findLast((s) => s.top <= y) ?? this.visible[0];
  }
  close() {
    this.disposed = true;
    clearTimeout(this.warm);
    clearTimeout(this.sharpen);
    for (const s of this.sheets.values()) this.remove(s);
    this.pdf?.destroy();
  }
}
