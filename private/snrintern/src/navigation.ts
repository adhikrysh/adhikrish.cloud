// A small inline set keeps the tabs legible without fetching an icon font.
// Unknown schema tabs retain their labels and get a neutral collection glyph.
const icons: Record<string, string> = {
  "/daily": "M6 5h12q3 0 3 3v10q0 3-3 3H6q-3 0-3-3V8q0-3 3-3M8 3v4m8-4v4M3 10h18m-13 5h3",
  "/brain":
    "M10 6a3 3 0 1 1 6 0 3 3 0 1 1-6 0M3 17a3 3 0 1 1 6 0 3 3 0 1 1-6 0m12 0a3 3 0 1 1 6 0 3 3 0 1 1-6 0M11 9l-4 5m7-5 3 5m-8 3h6",
  "/training": "M2 10v4m3-8v12m3-9v6m0-3h8m0-3v6m3-9v12m3-8v4",
  "/people": "M5 8a3.5 3.5 0 1 1 7 0 3.5 3.5 0 0 1-7 0ZM2 20a6.5 6 0 0 1 13 0m1-15a3.5 3.5 0 0 1 0 7m1 2a6 6 0 0 1 5 6",
  "/health": "M2 12h5l3-8 4 16 3-8h5",
  "/predictions": "M3 19h18M4 14l5-6 5 4 6-8m-5 0h5v5",
  "/library": "M4 4v16m4-16v16m4-16v16m4-15 4 15",
  "/skills": "m2 8 10-5 10 5-10 5L2 8Zm4 3v6q6 5 12 0v-6m4-3v8",
  "/agents": "m8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18",
};
export function tabIcon(path: string) {
  return `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${icons[path] ?? "M4 5h16M4 12h16M4 19h16"}"/></svg>`;
}
