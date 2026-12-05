// The page's data, as the server put it in the page (drawn in src/browser.ts), read once. Nothing changes it.
export const DATA = JSON.parse(document.getElementById("page-data")!.textContent!) as { today: string };
