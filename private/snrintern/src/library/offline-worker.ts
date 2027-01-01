/// <reference lib="webworker" />
declare const revision: string;
declare const config: {
  script: string;
  shell: string;
  pdf: string;
  resources: string[];
};
const worker = self as unknown as ServiceWorkerGlobalScope;
const prefix = "senior-intern-library:";
const appCache = prefix + "app:" + revision;
const pdfCache = prefix + config.pdf;
const resources = new Set(config.resources);
const modules = [config.pdf + "pdf.min.mjs", config.pdf + "pdf.worker.min.mjs"];

async function cachedAsset(cache: Cache, path: string): Promise<Response> {
  const hit = await cache.match(path);
  if (hit) return hit;
  const response = await fetch(path, { redirect: "error" });
  const mime = response.headers.get("content-type") ?? "";
  const isScript = /\.m?js$/.test(path);
  if (response.status !== 200 || /html/i.test(mime) || (isScript && !/javascript/i.test(mime))) {
    throw Error("Library asset unavailable");
  }
  await cache.put(path, response.clone());
  return response;
}

worker.addEventListener("install", (event) => {
  event.waitUntil(caches.open(appCache).then((cache) => cachedAsset(cache, config.script)));
});

worker.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith(prefix) && name !== appCache && name !== pdfCache) await caches.delete(name);
      }
      await worker.clients.claim();
    })(),
  );
});

// Share in-flight work between PDF.js, its worker, and a first-visit warmup.
const loading = new Map<string, Promise<Response>>();
function pdfAsset(path: string): Promise<Response> {
  let pending = loading.get(path);
  if (!pending) {
    pending = caches
      .open(pdfCache)
      .then((cache) => cachedAsset(cache, path))
      .finally(() => loading.delete(path));
    loading.set(path, pending);
  }
  return pending.then((response) => response.clone());
}

worker.addEventListener("message", (event) => {
  if (event.data === "library-pdf-opened") {
    event.waitUntil(Promise.all(modules.map(pdfAsset)));
  }
});

worker.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== worker.location.origin) return;
  const path = url.pathname;
  if (request.mode === "navigate") {
    if (path === "/library" || path === "/library/") {
      event.respondWith(
        fetch(request).catch(
          () =>
            new Response(config.shell, {
              headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
            }),
        ),
      );
    }
    return;
  }
  if (url.search) return;
  if (path === config.script) event.respondWith(caches.open(appCache).then((cache) => cachedAsset(cache, path)));
  if (modules.includes(path) || resources.has(path)) event.respondWith(pdfAsset(path));
});
