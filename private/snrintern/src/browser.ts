// A page drawn in the browser: where it draws, what it draws as json, and its code, a file beside the worker (vite.config.ts).
import shared from "./shared/shared.css?raw";

export const BROWSER_CSS = shared;
/** A page as high as the window: one thing you move around in, which takes what's left under the search. */
export const FILLS_CSS = `
  body { padding-bottom: 0; } .reading { display: flex; flex-direction: column; height: 100svh; min-height: 600px; }
  main { flex: 1; min-height: 0; display: flex; flex-direction: column; } .top { margin-bottom: 24px; } .wide { flex: 1; min-height: 0; } .schema { margin: 12px 0 16px; align-self: start; }
`;
/** `json` is already json: what a page draws can be years of rows, which sqlite writes. */
export const drawnBy = (path: string, id: string, json: string) =>
  `<div id="${id}"></div><script type="application/json" id="page-data">${json.replaceAll("<", "\\u003c")}</script><script src="${path}"></script>`;
