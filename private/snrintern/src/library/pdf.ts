import type { PDFDocumentProxy } from "pdfjs-dist";

export type Pdf = {
  count: number;
  size(page: number): Promise<{ width: number; height: number }>;
  render(page: number, scale: number, signal: AbortSignal): Promise<HTMLCanvasElement>;
  text(page: number, container: HTMLElement, signal: AbortSignal): Promise<void>;
  outline(): Promise<{ page: number; title: string }[]>;
  destroy(): void;
};

const assets = "/_pdf-6.5.438/";
const rangeBytes = 64 * 1024;

// Some PDF.js requests (including getPage) lack a cancellation API. Stop
// waiting immediately, even when an underlying worker request is still pending.
function untilAbort<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export async function openPdf(file: Blob): Promise<Pdf> {
  if (!file.size) throw new Error("This PDF is empty.");
  const moduleUrl = assets + "pdf.min.mjs";
  const pdfjs: typeof import("pdfjs-dist") = await import(/* @vite-ignore */ moduleUrl);
  pdfjs.GlobalWorkerOptions.workerSrc = assets + "pdf.worker.min.mjs";

  const lifetime = new AbortController();
  const first = new Uint8Array(await file.slice(0, rangeBytes).arrayBuffer());
  class LocalRanges extends pdfjs.PDFDataRangeTransport {
    override requestDataRange(begin: number, end: number) {
      void file
        .slice(begin, end)
        .arrayBuffer()
        .then((bytes) => {
          if (lifetime.signal.aborted) return;
          if (bytes.byteLength !== end - begin) throw new Error("The PDF file changed while reading.");
          this.onDataRange(begin, new Uint8Array(bytes));
        })
        .catch(destroy);
    }
  }

  const task = pdfjs.getDocument({
    range: new LocalRanges(file.size, first),
    rangeChunkSize: rangeBytes,
    disableStream: true,
    disableAutoFetch: true,
    disableWorkerRendering: true,
    useWorkerFetch: false,
    cMapUrl: assets + "cmaps/",
    standardFontDataUrl: assets + "standard_fonts/",
    wasmUrl: assets + "wasm/",
    iccUrl: assets + "iccs/",
  });
  function destroy(reason?: unknown) {
    if (lifetime.signal.aborted) return;
    lifetime.abort(reason);
    void task.destroy().catch(() => {});
  }

  let doc: PDFDocumentProxy;
  try {
    doc = await untilAbort(task.promise, lifetime.signal);
  } catch (error) {
    destroy(error);
    if (error instanceof pdfjs.PasswordException) {
      throw new Error("This PDF requires a password. Open an unlocked copy.");
    }
    throw error;
  }

  function getPage(number: number, signal = lifetime.signal) {
    signal.throwIfAborted();
    return untilAbort(doc.getPage(number), signal);
  }

  return {
    count: doc.numPages,
    async size(number) {
      const page = await getPage(number);
      const { width, height } = page.getViewport({ scale: 1 });
      return { width, height };
    },
    async render(number, scale, signal) {
      if (!Number.isFinite(scale) || scale <= 0) throw new RangeError("Invalid PDF render scale.");
      const active = AbortSignal.any([signal, lifetime.signal]);
      const page = await getPage(number, active);
      active.throwIfAborted();
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      try {
        const render = page.render({ canvas, viewport });
        const cancel = () => render.cancel();
        active.addEventListener("abort", cancel, { once: true });
        try {
          await render.promise;
          active.throwIfAborted();
        } finally {
          active.removeEventListener("abort", cancel);
        }
        return canvas;
      } catch (error) {
        canvas.width = canvas.height = 0;
        active.throwIfAborted();
        throw error;
      } finally {
        page.cleanup();
      }
    },
    async text(number, container, signal) {
      const active = AbortSignal.any([signal, lifetime.signal]);
      const page = await getPage(number, active);
      active.throwIfAborted();
      const node = document.createElement("div");
      node.className = "textLayer";
      node.style.setProperty("--total-scale-factor", String(page.userUnit));
      node.style.setProperty("--scale-round-x", "1px");
      node.style.setProperty("--scale-round-y", "1px");
      const layer = new pdfjs.TextLayer({
        container: node,
        viewport: page.getViewport({ scale: 1 }),
        textContentSource: page.streamTextContent(),
      });
      container.replaceChildren(node);
      const cancel = () => layer.cancel();
      active.addEventListener("abort", cancel, { once: true });
      try {
        await layer.render();
        active.throwIfAborted();
      } catch (error) {
        node.remove();
        active.throwIfAborted();
        throw error;
      } finally {
        active.removeEventListener("abort", cancel);
      }
    },
    async outline() {
      lifetime.signal.throwIfAborted();
      const entries = [];
      const pending = [...((await untilAbort(doc.getOutline(), lifetime.signal)) ?? [])].reverse();
      while (pending.length) {
        const item = pending.pop()!;
        for (let i = item.items.length - 1; i >= 0; i--) pending.push(item.items[i]);
        if (!item.dest) continue;
        try {
          const dest =
            typeof item.dest === "string" ? await untilAbort(doc.getDestination(item.dest), lifetime.signal) : item.dest;
          if (!dest?.length) continue;
          const index = Number.isInteger(dest[0]) ? dest[0] : await untilAbort(doc.getPageIndex(dest[0]), lifetime.signal);
          if (index >= 0 && index < doc.numPages) entries.push({ page: index + 1, title: item.title });
        } catch {
          // A broken bookmark should not hide the remaining chapters.
          lifetime.signal.throwIfAborted();
        }
      }
      return entries;
    },
    destroy,
  };
}
