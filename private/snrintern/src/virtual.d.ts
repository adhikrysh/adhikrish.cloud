// the browser code the plugin in vite.config.ts bundles: the daily page's (src/day) and the people map's (src/map)
declare module "virtual:day" {
  export const path: string;
}
declare module "virtual:map" {
  export const path: string;
}
