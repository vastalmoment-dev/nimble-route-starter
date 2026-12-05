/* SHADOW Offline Background Fetch & PWA App Shell Service Worker */
const DB_NAME = "shadow-offline-library";
const DB_VERSION = 3;
const EPISODES_STORE = "episodes";
const QUEUE_STORE = "queue";
const APP_SHELL_CACHE = "shadow-app-shell-v3";
const APP_SHELL_ASSETS = [
  "/",
  "/watchlist",
  "/manifest.webmanifest",
  "/favicon.svg",
  "/pwa-192x192.png",
  "/pwa-512x512.png",
  "/apple-touch-icon.png",
];

function isDevPreviewHost() {
  try {
    const host = (self.location && self.location.hostname) || "";
    return host === "localhost" || host === "127.0.0.1" || host.startsWith("ais-dev-");
  } catch {
    return false;
  }
}

function isCacheableAppRequest(request) {
  if (!request || request.method !== "GET") return false;
  if (request.cache === "only-if-cached" && request.mode !== "same-origin") return false;
  if (request.headers && request.headers.has("range")) return false;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }
  if (url.origin !== self.location.origin) return false;
  const path = url.pathname;
  if (
    path.startsWith("/api/") ||
    path.startsWith("/_serverFn/") ||
    path.startsWith("/__l5e/") ||
    path.startsWith("/__aistudio") ||
    path.startsWith("/_aistudio") ||
    path.startsWith("/__cookie_check") ||
    path.startsWith("/@") ||
    path.startsWith("/node_modules/") ||
    path.startsWith("/src/") ||
    path === "/download-sw.js" ||
    url.searchParams.has("__aistudio_auth_token") ||
    url.searchParams.has("__storage_access_granted") ||
    url.searchParams.has("__session_index")
  ) {
    return false;
  }
  return true;
}

function isCacheableResponse(response) {
  if (!response || !response.ok || response.type !== "basic") return false;
  const cacheControl = (response.headers?.get?.("cache-control") || "").toLowerCase();
  if (cacheControl.includes("no-store") || cacheControl.includes("private")) return false;
  return true;
}

function isStaticAssetPath(pathname) {
  return (
    pathname.startsWith("/assets/") ||
    /\.(?:js|mjs|css|png|svg|webp|ico|woff2?|webmanifest)$/i.test(pathname)
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      if (!isDevPreviewHost()) {
        try {
          const cache = await caches.open(APP_SHELL_CACHE);
          await Promise.allSettled(APP_SHELL_ASSETS.map((asset) => cache.add(asset)));
        } catch {
          /* ignore offline/precache failure during install */
        }
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const keys = await caches.keys();
        const deleteAll = isDevPreviewHost();
        await Promise.all(
          keys
            .filter(
              (key) =>
                key.startsWith("shadow-app-shell-") && (deleteAll || key !== APP_SHELL_CACHE),
            )
            .map((key) => caches.delete(key)),
        );
      } catch {
        /* ignore cache cleanup failure */
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  if (isDevPreviewHost()) return;
  const { request } = event;
  if (!isCacheableAppRequest(request)) return;
  const url = new URL(request.url);

  if (request.mode === "navigate") {
    // Only intercept document navigations when offline so 302 auth/session redirects work natively.
    if (typeof self.navigator !== "undefined" && self.navigator.onLine !== false) {
      return;
    }
    event.respondWith(
      (async () => {
        try {
          const networkRes = await fetch(request);
          if (isCacheableResponse(networkRes)) {
            const cache = await caches.open(APP_SHELL_CACHE);
            void cache.put(request, networkRes.clone());
          }
          return networkRes;
        } catch {
          const cache = await caches.open(APP_SHELL_CACHE);
          const cached =
            (await cache.match(request)) ||
            (await cache.match("/watchlist")) ||
            (await cache.match("/"));
          return (
            cached ||
            new Response("Offline", {
              status: 503,
              statusText: "Service Unavailable",
              headers: { "Content-Type": "text/plain" },
            })
          );
        }
      })(),
    );
    return;
  }

  if (isStaticAssetPath(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(APP_SHELL_CACHE);
        const cached = await cache.match(request);
        const networkPromise = fetch(request)
          .then((res) => {
            if (isCacheableResponse(res)) {
              void cache.put(request, res.clone());
            }
            return res;
          })
          .catch(() => null);
        if (cached) {
          event.waitUntil(networkPromise);
          return cached;
        }
        const netRes = await networkPromise;
        return netRes || new Response("", { status: 504 });
      })(),
    );
  }
});

function openOfflineDb() {
  return new Promise((resolve) => {
    try {
      const req = self.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(EPISODES_STORE)) {
          db.createObjectStore(EPISODES_STORE, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("chunks")) {
          const chunkStore = db.createObjectStore("chunks", { keyPath: "id" });
          chunkStore.createIndex("by_job", "jobId", { unique: false });
        }
        if (!db.objectStoreNames.contains(QUEUE_STORE)) {
          db.createObjectStore(QUEUE_STORE, { keyPath: "key" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGetQueue(key) {
  const db = await openOfflineDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(QUEUE_STORE, "readonly");
      const req = tx.objectStore(QUEUE_STORE).get(key);
      req.onsuccess = () => resolve(req.result ? req.result.value : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbDeleteQueue(key) {
  const db = await openOfflineDb();
  if (!db) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction(QUEUE_STORE, "readwrite");
      tx.objectStore(QUEUE_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbPutEpisode(entry) {
  const db = await openOfflineDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(EPISODES_STORE, "readwrite");
      tx.objectStore(EPISODES_STORE).put(entry);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

function assTimeToVtt(raw) {
  const m = String(raw || "")
    .trim()
    .match(/^(\d+):(\d{2}):(\d{2})[.,](\d{1,3})$/);
  if (!m) return null;
  const hh = m[1].padStart(2, "0");
  const frac = m[4].length === 1 ? `${m[4]}00` : m[4].length === 2 ? `${m[4]}0` : m[4].slice(0, 3);
  return `${hh}:${m[2]}:${m[3]}.${frac}`;
}

function convertSubtitleToVttSw(raw) {
  const cleaned = String(raw || "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (!cleaned) return "";
  if (/^WEBVTT(?:\s|$)/i.test(cleaned)) {
    return `${cleaned}\n`;
  }
  if (/\[Events\]/i.test(cleaned) || /^Dialogue:/im.test(cleaned)) {
    const lines = cleaned.split("\n");
    const cues = [];
    for (const line of lines) {
      if (!line.startsWith("Dialogue:")) continue;
      const body = line.slice("Dialogue:".length).trimStart();
      const parts = body.split(",");
      if (parts.length < 10) continue;
      const start = assTimeToVtt(parts[1]);
      const end = assTimeToVtt(parts[2]);
      if (!start || !end) continue;
      const rawText = parts.slice(9).join(",");
      if (/\{\\p[1-9]\d*/i.test(rawText)) continue;
      const text = rawText
        .replace(/\{[^}]*\}/g, "")
        .replace(/\\N/g, "\n")
        .replace(/\\n/g, "\n")
        .replace(/\\h/g, " ")
        .trim();
      if (!text) continue;
      cues.push(`${start} --> ${end}\n${text}`);
    }
    return cues.length ? `WEBVTT\n\n${cues.join("\n\n")}\n` : "";
  }
  const srtBlocks = cleaned.split(/\n{2,}/);
  const out = [];
  for (const block of srtBlocks) {
    const lines = block.split("\n").map((l) => l.trimEnd());
    const idx = lines.findIndex((l) => l.includes("-->"));
    if (idx < 0) continue;
    const tsLine = lines[idx].replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
    const text = lines
      .slice(idx + 1)
      .join("\n")
      .trim();
    if (text) out.push(`${tsLine}\n${text}`);
  }
  return out.length ? `WEBVTT\n\n${out.join("\n\n")}\n` : "";
}

async function notifyClients(payload) {
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const client of clients) {
    try {
      client.postMessage(payload);
    } catch {
      /* ignore closed clients */
    }
  }
}

self.addEventListener("backgroundfetchsuccess", (event) => {
  const bgFetch = event.registration;
  event.waitUntil(
    (async () => {
      const queueKey = `bgfetch:${bgFetch.id}`;
      const meta = await idbGetQueue(queueKey);
      if (!meta) return;

      const records = await bgFetch.matchAll();
      let videoBlob = null;
      let subtitleVtt = null;

      for (let i = 0; i < records.length; i += 1) {
        const record = records[i];
        const reqUrl = record.request?.url || "";
        const res = await record.responseReady.catch(() => null);
        if (!res || !res.ok) continue;

        if (meta.subtitleProxyUrl && reqUrl === meta.subtitleProxyUrl) {
          const rawSub = await res.text().catch(() => "");
          const vtt = convertSubtitleToVttSw(rawSub);
          if (vtt && vtt.includes("-->")) {
            subtitleVtt = vtt;
          }
          continue;
        }

        if (!videoBlob) {
          const blob = await res.blob().catch(() => null);
          if (!blob || blob.size === 0) continue;
          const headText = await blob
            .slice(0, 192)
            .text()
            .catch(() => "");
          const trimmed = headText.trimStart();
          if (trimmed.startsWith("#EXTM3U") || /^(<!doctype|<html\b)/i.test(trimmed)) {
            await idbDeleteQueue(queueKey);
            await notifyClients({
              type: "bgfetch-fail",
              bgId: bgFetch.id,
              jobId: meta.jobId,
              reason: "invalid-payload",
            });
            return;
          }
          videoBlob = blob;
        }
      }

      if (!videoBlob || videoBlob.size === 0) {
        await idbDeleteQueue(queueKey);
        await notifyClients({
          type: "bgfetch-fail",
          bgId: bgFetch.id,
          jobId: meta.jobId,
          reason: "empty-payload",
        });
        return;
      }

      const includeSubtitles = Boolean(meta.includeSubtitles);
      const saved = await idbPutEpisode({
        id: meta.offlineId,
        source: meta.source,
        itemId: meta.itemId,
        season: meta.season,
        episode: meta.episode,
        audio: meta.audio,
        lang: meta.lang,
        includeSubtitles,
        needsSubtitleMux: Boolean(includeSubtitles && subtitleVtt && meta.ext === "mp4"),
        title: meta.title,
        poster: meta.poster || null,
        mediaType: meta.mediaType,
        ...(meta.section ? { section: meta.section } : {}),
        ...(meta.category ? { category: meta.category } : {}),
        ...(Array.isArray(meta.subtitles) && meta.subtitles.length
          ? { subtitles: meta.subtitles }
          : {}),
        filename: meta.filename,
        ext: meta.ext || "mp4",
        mimeType: videoBlob.type || meta.mimeType || "video/mp4",
        byteSize: videoBlob.size,
        savedAt: Date.now(),
        videoBlob,
        subtitleVtt: includeSubtitles ? subtitleVtt : null,
      });

      await idbDeleteQueue(queueKey);
      try {
        await event.updateUI({
          title: saved ? `${meta.clientTitle || meta.title} — Ready offline` : meta.title,
        });
      } catch {
        /* updateUI may throw if no permission */
      }

      await notifyClients({
        type: "bgfetch-done",
        bgId: bgFetch.id,
        jobId: meta.jobId,
        offlineId: meta.offlineId,
        saved,
      });
    })(),
  );
});

self.addEventListener("backgroundfetchfail", (event) => {
  const bgFetch = event.registration;
  event.waitUntil(
    (async () => {
      const queueKey = `bgfetch:${bgFetch.id}`;
      const meta = await idbGetQueue(queueKey);
      await idbDeleteQueue(queueKey);
      if (meta) {
        await notifyClients({
          type: "bgfetch-fail",
          bgId: bgFetch.id,
          jobId: meta.jobId,
          reason: bgFetch.failureReason || "failed",
        });
      }
    })(),
  );
});

self.addEventListener("backgroundfetchabort", (event) => {
  const bgFetch = event.registration;
  event.waitUntil(
    (async () => {
      const queueKey = `bgfetch:${bgFetch.id}`;
      const meta = await idbGetQueue(queueKey);
      await idbDeleteQueue(queueKey);
      if (meta) {
        await notifyClients({
          type: "bgfetch-abort",
          bgId: bgFetch.id,
          jobId: meta.jobId,
        });
      }
    })(),
  );
});

self.addEventListener("backgroundfetchclick", (event) => {
  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of clients) {
        if ("focus" in client) {
          await client.focus();
          return;
        }
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow("/watchlist?tab=downloads");
      }
    })(),
  );
});
