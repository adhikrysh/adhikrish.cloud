// What the server put in the page (src/trends.ts). Everything here draws from it and nothing changes it.
import { DATA } from "../shared/page.ts";
import type { Data } from "./model.ts";

export const PAGE = DATA as Data;
