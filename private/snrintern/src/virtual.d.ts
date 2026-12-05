// the browser code the plugin in vite.config.ts bundles: the daily page's (src/day), the people map's (src/map), the bets' (src/bets) and the graphs (src/trends)
declare module "virtual:day" {
  export const path: string;
}
declare module "virtual:map" {
  export const path: string;
}
declare module "virtual:trends" {
  export const path: string;
}
declare module "virtual:bets" {
  export const path: string;
}
