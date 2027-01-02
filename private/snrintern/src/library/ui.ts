const paths = {
  back: "M19 12H5m7-7-7 7 7 7",
  prev: "m15 6-6 6 6 6",
  next: "m9 6 6 6-6 6",
  add: "M12 5v14M5 12h14",
  trash: "M4 6h16M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 6l1 13a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-13M10 10v7m4-7v7",
  close: "M6 6l12 12M6 18 18 6",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6",
  note: "M5 3h13a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5V3Zm4 0v18M3 7h3m-3 5h3m-3 5h3m6-10h5",
  book: "M12 6Q8 3 2 5v14q5-2 10 1 5-3 10-1V5q-6-2-10 1v14",
  movie: "M3 9h18v10q0 2-2 2H5q-2 0-2-2V9L2 5l18-3 1 4-18 3m4-4 3 3m3-4 3 3",
  edit: "m4 16 13-13q1-1 2 0l2 2q1 1 0 2L8 20l-5 1 1-5Zm10-10 4 4M4 16l4 4",
  pen: "m4 20 3-11 8-3 4 4-3 8-12 2Zm0 0 7-7m3-9 6 6 2-2-6-6-2 2Zm-1 8a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z",
  erase: "m3 13 10-10q1-1 2 0l6 6q1 1 0 2L11 21H8l-5-5q-1-1 0-3ZM7 9l8 8m-5 4h11",
  type: "M5 8V5h14v3M12 5v14m-4 0h8",
  done: "m4 12 5 5 11-11",
  undo: "M9 5 3 11l6 6M3 11h11q7 0 7 8",
  redo: "m15 5 6 6-6 6m6-6H10q-7 0-7 8",
  bookmark: "M6 4q0-1 1-1h10q1 0 1 1v17l-6-4-6 4Z",
  page: "M5 3h9l5 5v13H5V3Zm9 0v6h5m-10 4h6m-6 4h4",
};
export type Icon = keyof typeof paths;
export function icon(id: Icon) {
  return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[id]}"/></svg>`;
}
export function button(id: Icon, label: string, caption = "") {
  return `<button type="button" data-action="${id}" title="${label}" aria-label="${label}">${icon(id)}${caption}</button>`;
}
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") {
  const node = document.createElement(tag);
  node.className = cls;
  node.textContent = text;
  return node;
}
export const root = document.querySelector<HTMLElement>("#library")!;
export function report(error: unknown) {
  const alert = document.querySelector("#library-error") || document.body.appendChild(el("div"));
  alert.id = "library-error";
  alert.setAttribute("role", "alert");
  alert.textContent = error instanceof Error ? error.message : String(error);
  const close = el("button", "", "dismiss");
  close.onclick = () => alert.remove();
  alert.append(close);
}
