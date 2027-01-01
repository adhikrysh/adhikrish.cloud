import { type Item, marks } from "./store.ts";
import type { Pdf } from "./pdf.ts";
import { paint } from "./ink.ts";
import { width } from "./pages.ts";
import { button, el } from "./ui.ts";

export function navigation(item: Item, pdf: Pdf, go: (page: number) => void) {
  const dialog = el("dialog", "lib-panel destinations");
  dialog.setAttribute("aria-label", "navigate pages");
  dialog.innerHTML = `<form method="dialog"><label>page <input type="number" min="1" max="${item.pages}" value="${item.view.page}" required></label>
    <span>of ${item.pages}</span><button class="jump">go</button>${button("close", "close")}</form>`;
  const form = dialog.querySelector("form")!,
    input = dialog.querySelector("input")!;
  const jump = (page: number) => {
    dialog.close();
    go(page);
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    jump(input.valueAsNumber);
  };
  dialog.querySelector("button[type=button]")!.addEventListener("click", () => dialog.close());
  const abort = new AbortController();
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries)
        if (entry.isIntersecting) {
          observer.unobserve(entry.target);
          const page = Number((entry.target as HTMLElement).dataset.number);
          void preview(entry.target, page).catch(() => {}); // the page link works without its preview
        }
    },
    { root: dialog },
  );
  async function preview(node: Element, page: number) {
    const size = await pdf.size(page),
      signal = abort.signal;
    const ratio = Math.min(210 / size.width, 270 / size.height);
    const [canvas, data] = await Promise.all([pdf.render(page, ratio, signal), marks(item.id, page)]);
    if (signal.aborted) return;
    const ctx = canvas.getContext("2d")!;
    ctx.scale(canvas.width / width, canvas.width / width);
    paint(ctx, data);
    node.prepend(canvas);
  }
  if (item.bookmarks.length) {
    const grid = el("div", "bookmark-grid");
    dialog.append(el("h2", "lib-section", "bookmarks"), grid);
    for (const page of [...item.bookmarks].sort((a, b) => a - b)) {
      const b = el("button", "", "page " + page);
      b.dataset.number = String(page);
      b.onclick = () => jump(page);
      grid.append(b);
      observer.observe(b);
    }
  }
  void pdf
    .outline()
    .then((rows) => {
      if (!dialog.open || !rows.length) return;
      dialog.append(el("h2", "lib-section", "contents"));
      for (const { page, title } of rows) {
        const b = el("button", "chapter");
        b.append(el("span", "", title), el("small", "", String(page)));
        b.onclick = () => jump(page);
        dialog.append(b);
      }
    })
    .catch(() => {});
  dialog.onclose = () => {
    observer.disconnect();
    abort.abort();
    dialog.remove();
  };
  dialog.onclick = (e) => {
    if (e.target === dialog) dialog.close();
  };
  document.querySelector("#library")!.append(dialog);
  dialog.showModal();
  input.select();
}
