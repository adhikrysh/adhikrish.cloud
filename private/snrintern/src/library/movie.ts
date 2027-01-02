import { type Item, save } from "./store.ts";
import { button, el, report, root } from "./ui.ts";

export function movie(item: Item, source: string | Blob, back: () => void, release: () => void, replace?: () => void) {
  root.onclick = null;
  root.innerHTML = `<section class="movie" data-block-update>
    <header class="reader-bar">${button("back", "back to library")}<strong></strong></header>
    <video controls playsinline preload="metadata"></video>
  </section>`;
  const shell = root.querySelector<HTMLElement>(".movie")!;
  const video = shell.querySelector("video")!;
  shell.querySelector("strong")!.textContent = item.title;
  shell.querySelector("button")!.onclick = back;
  video.setAttribute("aria-label", item.title);

  const events = new AbortController();
  const { signal } = events;
  const pending = new Set<Promise<void>>();
  let started = false;
  let lastSave = 0;
  function flush() {
    if (!started || video.error || !Number.isFinite(video.currentTime)) return;
    const duration = video.duration;
    const seconds = video.ended && Number.isFinite(duration) ? duration : video.currentTime;
    if (lastSave && item.seconds === seconds && item.duration === duration) return;
    item.seconds = seconds;
    if (Number.isFinite(duration)) item.duration = duration;
    item.modified = Date.now();
    lastSave = performance.now();
    const job = save(item);
    pending.add(job);
    void job.catch(report).finally(() => pending.delete(job));
  }
  video.addEventListener(
    "loadedmetadata",
    () => {
      const resume = item.seconds ?? 0;
      if (resume > 0 && resume < video.duration) video.currentTime = resume;
    },
    { signal, once: true },
  );
  // Loading a paused video and resuming its saved position can both fire timeupdate.
  video.addEventListener(
    "playing",
    () => {
      started = true;
      flush();
    },
    { signal, once: true },
  );
  video.addEventListener(
    "timeupdate",
    () => {
      if (performance.now() - lastSave >= 5000) flush();
    },
    { signal },
  );
  video.addEventListener("pause", flush, { signal });
  video.addEventListener("ended", flush, { signal });
  video.addEventListener(
    "seeked",
    () => {
      if (video.paused) flush();
    },
    { signal },
  );
  window.addEventListener("pagehide", flush, { signal });
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) flush();
    },
    { signal },
  );
  video.addEventListener(
    "error",
    () => {
      video.hidden = true;
      const error = el("p", "movie-error", "This movie couldn’t play. ");
      error.setAttribute("role", "alert");
      if (replace) {
        const choose = el("button", "", "choose a video file");
        choose.onclick = replace;
        error.append(choose);
      } else error.append("Try an MP4 file with H.264 video.");
      shell.append(error);
    },
    { signal, once: true },
  );

  const url = typeof source === "string" ? source : URL.createObjectURL(source);
  video.src = url;
  // If autoplay is blocked, the native play button remains available.
  void video.play().catch(() => {});

  return {
    async close() {
      events.abort();
      flush();
      video.pause();
      video.removeAttribute("src");
      video.load();
      if (typeof source !== "string") URL.revokeObjectURL(url);
      shell.remove();
      await Promise.allSettled(pending);
      release();
    },
  };
}
