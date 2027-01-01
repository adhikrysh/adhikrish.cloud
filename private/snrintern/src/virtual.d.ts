// the browser code the plugin in vite.config.ts bundles: the daily page's (src/day), the people map's (src/people), the bets' (src/bets) and the graphs (src/trends)
declare module "virtual:day" {
  export const path: string;
}
declare module "virtual:people" {
  export const path: string;
}
declare module "virtual:trends" {
  export const path: string;
}
declare module "virtual:bets" {
  export const path: string;
}
declare module "virtual:brain" { export const path: string; }
declare module "virtual:library" { export const path: string; }
