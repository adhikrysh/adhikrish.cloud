// The page's data, read once. Everything here draws from it and nothing changes it.
import type { Data } from "./model.ts";

export const PAGE = JSON.parse(document.getElementById("trends-data")!.textContent!) as Data;
