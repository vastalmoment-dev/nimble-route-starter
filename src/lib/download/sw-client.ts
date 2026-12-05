import type { SectionId, Source } from "@/lib/catalog/types";
import type { SiteLanguage } from "@/lib/i18n/language";
import type { AudioOption, SubtitleTrack } from "@/lib/stream/resolver";
import { hasIndexedDb, queueStorage } from "./offline-db";

export interface BackgroundFetchRegistrationLike {
  id: string;
  uploadTotal: number;
  uploaded: number;
  downloadTotal: number;
  downloaded: number;
  result: "" | "success" | "failure";
  failureReason: string;
  abort(): Promise<boolean>;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

interface BackgroundFetchManagerLike {
  fetch(
    id: string,
    requests: (RequestInfo | URL)[],
    options?: {
      title?: string;
      downloadTotal?: number;
    },
  ): Promise<BackgroundFetchRegistrationLike>;
  get(id: string): Promise<BackgroundFetchRegistrationLike | undefined>;
  getIds(): Promise<string[]>;
}

export interface PersistedBgFetchMeta {
  bgId: string;
  jobId: string;
  offlineId: string;
  source: Source;
  itemId: string;
  season: number;
  episode: number;
  audio: AudioOption;
  lang: SiteLanguage;
  includeSubtitles: boolean;
  title: string;
  clientTitle: string;
  poster?: string | null;
  mediaType?: "tv" | "movie" | undefined;
  section?: SectionId | undefined;
  category?: string | undefined;
  subtitles?: SubtitleTrack[] | undefined;
  filename: string;
  ext: string;
  mimeType: string;
  subtitleProxyUrl?: string | null;
}

export type DownloadSwEvent =
  | { type: "bgfetch-done"; bgId: string; jobId: string; offlineId: string; saved?: boolean }
  | { type: "bgfetch-fail"; bgId: string; jobId: string; reason?: string }
  | { type: "bgfetch-abort"; bgId: string; jobId: string };

let regPromise: Promise<ServiceWorkerRegistration | null> | null = null;

function canUseServiceWorker(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator
  );
}

function isDevPreviewEnvironment(): boolean {
  if (import.meta.env.DEV) return true;
  if (typeof window === "undefined") return false;
  const host = window.location?.hostname || "";
  return host === "localhost" || host === "127.0.0.1" || host.startsWith("ais-dev-");
}

export function registerDownloadServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!canUseServiceWorker()) return Promise.resolve(null);
  if (isDevPreviewEnvironment()) {
    void navigator.serviceWorker
      .getRegistrations?.()
      .then((regs) => Promise.all(regs.map((r) => r.unregister())))
      .catch(() => {});
    if (typeof caches !== "undefined") {
      void caches
        .keys()
        .then((keys) =>
          Promise.all(
            keys.filter((k) => k.startsWith("shadow-app-shell-")).map((k) => caches.delete(k)),
          ),
        )
        .catch(() => {});
    }
    return Promise.resolve(null);
  }
  if (regPromise) return regPromise;
  regPromise = navigator.serviceWorker
    .register("/download-sw.js", { scope: "/" })
    .then(async (reg) => {
      void reg.update().catch(() => {});
      return navigator.serviceWorker.ready;
    })
    .catch(() => null);
  return regPromise;
}

async function getBackgroundFetchManager(): Promise<BackgroundFetchManagerLike | null> {
  if (!canUseServiceWorker()) return null;
  if (typeof globalThis === "undefined" || !("BackgroundFetchManager" in globalThis)) {
    return null;
  }
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 1200));
  const reg = await Promise.race([registerDownloadServiceWorker(), timeout]);
  if (!reg) return null;
  const mgr = (reg as ServiceWorkerRegistration & { backgroundFetch?: BackgroundFetchManagerLike })
    .backgroundFetch;
  return mgr ?? null;
}

export function bgFetchIdForJob(jobId: string): string {
  return `shadow-dl:${jobId}`;
}

export async function startBackgroundFetchJob(params: {
  meta: Omit<PersistedBgFetchMeta, "bgId">;
  videoProxyUrl: string;
  subtitleProxyUrl?: string | null;
}): Promise<BackgroundFetchRegistrationLike | null> {
  if (!hasIndexedDb()) return null;
  const mgr = await getBackgroundFetchManager();
  if (!mgr) return null;

  const bgId = bgFetchIdForJob(params.meta.jobId);
  const fullMeta: PersistedBgFetchMeta = {
    ...params.meta,
    bgId,
    subtitleProxyUrl: params.subtitleProxyUrl ?? null,
  };

  try {
    const existing = await mgr.get(bgId);
    if (existing && existing.result === "") {
      await queueStorage.put(`bgfetch:${bgId}`, fullMeta);
      return existing;
    }
    await queueStorage.put(`bgfetch:${bgId}`, fullMeta);
    const urls = [params.videoProxyUrl];
    if (params.subtitleProxyUrl) urls.push(params.subtitleProxyUrl);
    const bgReg = await mgr.fetch(bgId, urls, {
      title: params.meta.clientTitle || params.meta.title,
    });
    return bgReg;
  } catch {
    await queueStorage.remove(`bgfetch:${bgId}`);
    return null;
  }
}

export async function getActiveBackgroundFetch(
  jobId: string,
): Promise<BackgroundFetchRegistrationLike | null> {
  const mgr = await getBackgroundFetchManager();
  if (!mgr) return null;
  try {
    const reg = await mgr.get(bgFetchIdForJob(jobId));
    return reg ?? null;
  } catch {
    return null;
  }
}

export async function abortBackgroundFetchJob(jobId: string): Promise<void> {
  const bgId = bgFetchIdForJob(jobId);
  await queueStorage.remove(`bgfetch:${bgId}`);
  const mgr = await getBackgroundFetchManager();
  if (!mgr) return;
  try {
    const reg = await mgr.get(bgId);
    if (reg && reg.result === "") {
      await reg.abort();
    }
  } catch {
    /* ignore */
  }
}

export function subscribeDownloadSwMessages(handler: (event: DownloadSwEvent) => void): () => void {
  if (!canUseServiceWorker()) return () => {};
  const listener = (event: MessageEvent) => {
    const data = event.data as DownloadSwEvent | undefined;
    if (!data || typeof data.type !== "string" || !data.type.startsWith("bgfetch-")) return;
    handler(data);
  };
  navigator.serviceWorker.addEventListener("message", listener);
  return () => navigator.serviceWorker.removeEventListener("message", listener);
}
