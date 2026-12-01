import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { t as translate } from "@/lib/i18n";
import { siteLanguage } from "@/lib/i18n/language";
import {
  inferStreamType,
  resolveStream,
  type ResolvedStream,
  type StreamRequest,
} from "@/lib/stream/resolver";
import { downloadStream, safeFilename } from "./downloader";
import { offlineLibrary } from "./offline-db";

export type DownloadStatus =
  "queued" | "resolving" | "downloading" | "done" | "error" | "cancelled";

export interface DownloadJob {
  id: string;
  offlineId?: string;
  title: string;
  status: DownloadStatus;
  progress: number;
  error?: string;
  throttled?: boolean;
  retrying?: boolean;
}

export type DownloadRequest = StreamRequest & { poster?: string | null };

interface QueuedTask {
  id: string;
  req: DownloadRequest;
  resolve: () => void;
}

let jobs: DownloadJob[] = [];
const controllers = new Map<string, AbortController>();
const cancelledQueued = new Set<string>();
const requestsById = new Map<string, DownloadRequest>();
const pendingQueue: QueuedTask[] = [];
let activeRunning = false;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((l) => l());
const update = (id: string, patch: Partial<DownloadJob>) => {
  jobs = jobs.map((j) => (j.id === id ? { ...j, ...patch } : j));
  emit();
};

function notifyToast(kind: "info" | "success" | "warning", message: string) {
  if (typeof document === "undefined") return;
  try {
    if (kind === "success") toast.success(message, { duration: 2800 });
    else if (kind === "warning") toast.warning(message, { duration: 3000 });
    else toast.info(message, { duration: 2400 });
  } catch {
    /* ignore in headless environments */
  }
}

function buildJobMeta(req: StreamRequest) {
  const audio = req.audio ?? "sub";
  const lang = req.lang ?? siteLanguage.get();
  const isAnime = Boolean(req.isAnime || req.source === "anilist" || req.anilistId);
  const includeSubs = Boolean(req.includeSubtitles);
  const seasonTag = req.season && req.mediaType !== "movie" ? `S${req.season}` : "";
  const isMovie = req.mediaType === "movie";
  const subTag = isAnime ? (includeSubs ? " + Subs in video" : " · No Subs") : "";
  const srvTag = req.serverLabel ? ` · ${req.serverLabel}` : "";
  const audioTag = isAnime
    ? ` (${audio.toUpperCase()}${subTag}${srvTag})`
    : lang === "fr"
      ? ` (FR${srvTag})`
      : srvTag
        ? ` (${req.serverLabel})`
        : "";
  const id = `${req.source}:${req.id}:${req.season ?? 1}:${req.episode}:${audio}:${lang}:${includeSubs ? "subs" : "nosubs"}${req.serverId ? `:${req.serverId}` : ""}`;
  const offlineId = offlineLibrary.buildId({
    source: req.source,
    id: req.id,
    season: req.season ?? 1,
    episode: req.episode,
    audio,
    lang,
  });
  const epPart = isMovie ? "Full Movie" : `${seasonTag ? `${seasonTag}·` : ""}Ep ${req.episode}`;
  const title = `${req.title} — ${epPart}${audioTag}`;
  return { id, offlineId, title, audio, lang, includeSubs, seasonTag, isMovie, isAnime };
}

async function runDownload(req: DownloadRequest) {
  const { id, offlineId, title, audio, lang, includeSubs, seasonTag, isMovie, isAnime } =
    buildJobMeta(req);
  requestsById.set(id, req);
  if (cancelledQueued.delete(id)) {
    update(id, { status: "cancelled", throttled: false, retrying: false });
    return;
  }
  const existing = jobs.find((j) => j.id === id);
  if (existing && (existing.status === "downloading" || existing.status === "resolving")) return;
  jobs = [
    { id, offlineId, title, status: "resolving", progress: 0, throttled: false, retrying: false },
    ...jobs.filter((j) => j.id !== id),
  ];
  emit();

  const controller = new AbortController();
  controllers.set(id, controller);
  let notifiedRetry = false;

  try {
    const pref = req.preferredStream;
    let stream: ResolvedStream = pref?.url
      ? {
          url: pref.downloadUrl || pref.url,
          type: pref.downloadUrl
            ? (pref.downloadType ?? inferStreamType(pref.downloadUrl))
            : pref.type,
          provider: pref.provider ?? req.serverLabel ?? "SHADOW Stream",
          isDemo: false,
          ...(pref.headers ? { headers: pref.headers } : {}),
          ...(pref.downloadUrl
            ? {
                downloadUrl: pref.downloadUrl,
                downloadType: pref.downloadType ?? inferStreamType(pref.downloadUrl),
              }
            : {}),
          ...(pref.subtitles?.length ? { subtitles: pref.subtitles } : {}),
          sources:
            pref.sources && pref.sources.length > 0
              ? pref.sources
              : [
                  {
                    url: pref.url,
                    type: pref.type,
                    label: req.serverLabel ?? pref.provider ?? "Active Server",
                    ...(pref.headers ? { headers: pref.headers } : {}),
                    ...(pref.downloadUrl
                      ? {
                          downloadUrl: pref.downloadUrl,
                          downloadType: pref.downloadType ?? inferStreamType(pref.downloadUrl),
                        }
                      : {}),
                    ...(pref.subtitles?.length ? { subtitles: pref.subtitles } : {}),
                  },
                ],
        }
      : await resolveStream({ ...req, lang, isAnime, forDownload: true });

    if (pref?.url) {
      const backupStream = await resolveStream({
        ...req,
        preferredStream: null,
        lang,
        isAnime,
        forDownload: true,
      }).catch(() => null);
      if (backupStream) {
        const mergedSubs = stream.subtitles?.length ? stream.subtitles : backupStream.subtitles;
        const existingUrls = new Set((stream.sources ?? []).map((src) => src.url));
        existingUrls.add(pref.url);
        const extraSources = (
          backupStream.sources ?? [
            {
              url: backupStream.url,
              type: backupStream.type,
              label: backupStream.provider,
              ...(backupStream.headers ? { headers: backupStream.headers } : {}),
              ...(backupStream.downloadUrl
                ? {
                    downloadUrl: backupStream.downloadUrl,
                    downloadType:
                      backupStream.downloadType ?? inferStreamType(backupStream.downloadUrl),
                  }
                : {}),
            },
          ]
        ).filter((s) => !existingUrls.has(s.url));
        stream = {
          ...stream,
          ...(mergedSubs?.length ? { subtitles: mergedSubs } : {}),
          sources: [...(stream.sources ?? []), ...extraSources],
        };
      }
    }

    update(id, { status: "downloading", retrying: false });
    const filePart = isMovie ? "Movie" : `${seasonTag ? `${seasonTag}_` : ""}E${req.episode}`;
    const filename = safeFilename(
      `${req.title}_${filePart}${isAnime ? `_${audio.toUpperCase()}${includeSubs ? "" : "_NoSub"}` : lang === "fr" ? "_FR" : ""}`,
    );

    const buildAniLastDirectProxyUrl = (candidateUrl: string): string | null => {
      if (!/^\/api\/anilast\/(?:hls|stream)\?/i.test(candidateUrl)) return null;
      try {
        const parsed = new URL(candidateUrl, "http://localhost");
        const target = parsed.searchParams.get("url");
        if (!target || !/^https?:\/\//i.test(target)) return null;
        const ref = parsed.searchParams.get("ref") ?? parsed.searchParams.get("referer");
        const qs = new URLSearchParams({ url: target, filename });
        if (ref && /^https?:\/\//i.test(ref)) qs.set("ref", ref);
        return `/api/proxy-download?${qs.toString()}`;
      } catch {
        return null;
      }
    };

    const buildCandidates = (s: ResolvedStream, skipUrls?: Set<string>): ResolvedStream[] => {
      const list: ResolvedStream[] = [];
      const seen = new Set<string>(skipUrls);
      const pushCandidate = (
        url: string | null | undefined,
        type: ResolvedStream["type"],
        headers?: Record<string, string>,
        subtitles?: ResolvedStream["subtitles"],
      ) => {
        if (!url || seen.has(url)) return;
        seen.add(url);
        list.push({
          ...s,
          url,
          type,
          ...(headers ? { headers } : {}),
          ...(subtitles?.length ? { subtitles } : {}),
        });
        const directProxyFallback = buildAniLastDirectProxyUrl(url);
        if (directProxyFallback && !seen.has(directProxyFallback)) {
          seen.add(directProxyFallback);
          list.push({
            ...s,
            url: directProxyFallback,
            type,
            ...(headers ? { headers } : {}),
            ...(subtitles?.length ? { subtitles } : {}),
          });
        }
      };

      if (s.downloadUrl) {
        pushCandidate(
          s.downloadUrl,
          s.downloadType ?? inferStreamType(s.downloadUrl),
          s.headers,
          s.subtitles,
        );
      }
      if (s.sources && s.sources.length > 0) {
        // Keep the primary active server first, then prefer direct MP4 backup servers ahead of HLS backups.
        const [firstSrc, ...restSrcs] = s.sources;
        const orderedSrcs = [
          firstSrc!,
          ...restSrcs.sort((a, b) => {
            const aMp4 = a.downloadUrl || a.type === "mp4" ? 1 : 0;
            const bMp4 = b.downloadUrl || b.type === "mp4" ? 1 : 0;
            return bMp4 - aMp4;
          }),
        ];
        for (const src of orderedSrcs) {
          const candidateSubs = src.subtitles?.length ? src.subtitles : s.subtitles;
          const candidateHeaders = src.headers ?? s.headers;
          if (src.downloadUrl && src.downloadUrl !== src.url) {
            pushCandidate(
              src.downloadUrl,
              src.downloadType ?? inferStreamType(src.downloadUrl),
              candidateHeaders,
              candidateSubs,
            );
          }
          pushCandidate(src.url, src.type, candidateHeaders, candidateSubs);
        }
      }
      pushCandidate(s.url, s.type, s.headers, s.subtitles);
      return list;
    };

    const triedUrls = new Set<string>();
    const candidates = buildCandidates(stream);

    let lastErr: unknown = null;
    let downloaded: Awaited<ReturnType<typeof downloadStream>> | null = null;
    for (const candidate of candidates) {
      if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
      triedUrls.add(candidate.url);
      try {
        update(id, { progress: 0, retrying: false });
        downloaded = await downloadStream(candidate, {
          jobId: id,
          filename,
          includeSubtitles: includeSubs,
          audio,
          lang,
          signal: controller.signal,
          onProgress: (p) => update(id, { progress: p, retrying: false }),
          onThrottleChange: (throttled) => update(id, { throttled }),
          onRetry: () => {
            update(id, { retrying: true });
            if (!notifiedRetry) {
              notifiedRetry = true;
              notifyToast(
                "warning",
                translate(siteLanguage.get(), "downloads.retryToast").replace("{title}", title),
              );
            }
          },
        });
        break;
      } catch (err) {
        if (controller.signal.aborted) throw err;
        lastErr = err;
      }
    }
    if (!downloaded && req.preferredStream) {
      try {
        const freshStream = await resolveStream({
          ...req,
          preferredStream: null,
          lang,
          isAnime,
          forDownload: true,
        });
        const freshCandidates = buildCandidates(freshStream, triedUrls);
        for (const candidate of freshCandidates) {
          if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
          triedUrls.add(candidate.url);
          try {
            update(id, { progress: 0, retrying: false });
            downloaded = await downloadStream(candidate, {
              jobId: id,
              filename,
              includeSubtitles: includeSubs,
              audio,
              lang,
              signal: controller.signal,
              onProgress: (p) => update(id, { progress: p, retrying: false }),
              onThrottleChange: (throttled) => update(id, { throttled }),
              onRetry: () => {
                update(id, { retrying: true });
              },
            });
            break;
          } catch (innerErr) {
            if (controller.signal.aborted) throw innerErr;
            lastErr = innerErr;
          }
        }
      } catch (err) {
        if (controller.signal.aborted) throw err;
        lastErr = err;
      }
    }
    if (!downloaded) {
      throw lastErr instanceof Error ? lastErr : new Error("Download failed");
    }
    if (downloaded.blob.size > 0) {
      await offlineLibrary
        .save({
          id: offlineId,
          source: req.source,
          itemId: req.id,
          season: req.season ?? 1,
          episode: req.episode,
          audio,
          lang,
          title: req.title,
          poster: req.poster ?? null,
          mediaType: req.mediaType,
          filename,
          ext: downloaded.ext,
          mimeType: downloaded.mimeType,
          byteSize: downloaded.blob.size,
          savedAt: Date.now(),
          videoBlob: downloaded.blob,
          subtitleVtt: downloaded.subtitleVtt,
        })
        .catch(() => false);
    }
    update(id, { status: "done", progress: 1, offlineId, throttled: false, retrying: false });
    notifyToast(
      "success",
      translate(siteLanguage.get(), "downloads.doneToast").replace("{title}", title),
    );
  } catch (error) {
    if (controller.signal.aborted) {
      update(id, { status: "cancelled", throttled: false, retrying: false });
    } else {
      update(id, {
        status: "error",
        throttled: false,
        retrying: false,
        error: error instanceof Error ? error.message : "Download failed",
      });
    }
  } finally {
    controllers.delete(id);
  }
}

async function drainQueue(): Promise<void> {
  if (activeRunning) return;
  activeRunning = true;
  try {
    while (pendingQueue.length > 0) {
      const task = pendingQueue.shift()!;
      try {
        await runDownload(task.req);
      } finally {
        task.resolve();
      }
    }
  } finally {
    activeRunning = false;
  }
}

function enqueueRequest(req: DownloadRequest): Promise<void> {
  const { id, offlineId, title } = buildJobMeta(req);
  requestsById.set(id, req);

  const existing = jobs.find((j) => j.id === id);
  if (
    existing &&
    (existing.status === "queued" ||
      existing.status === "resolving" ||
      existing.status === "downloading")
  ) {
    return Promise.resolve();
  }
  if (pendingQueue.some((t) => t.id === id)) {
    return Promise.resolve();
  }

  cancelledQueued.delete(id);
  jobs = [
    { id, offlineId, title, status: "queued", progress: 0, throttled: false, retrying: false },
    ...jobs.filter((j) => j.id !== id),
  ];
  emit();

  if (activeRunning || pendingQueue.length > 0) {
    notifyToast(
      "info",
      translate(siteLanguage.get(), "downloads.startedToast").replace("{title}", title),
    );
  }

  return new Promise<void>((resolve) => {
    pendingQueue.push({ id, req, resolve });
    void drainQueue();
  });
}

export const downloads = {
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  snapshot: () => jobs,
  async start(req: DownloadRequest) {
    await enqueueRequest(req);
  },
  async startBatch(requests: DownloadRequest[], _concurrency = 1) {
    if (!requests.length) return;
    const promises: Promise<void>[] = [];
    for (const req of requests) {
      promises.push(enqueueRequest(req));
    }
    await Promise.all(promises);
  },
  retry(id: string) {
    const req = requestsById.get(id);
    if (!req) return;
    void enqueueRequest(req);
  },
  cancel(id: string) {
    const active = controllers.get(id);
    if (active) {
      active.abort();
      return;
    }
    const queueIdx = pendingQueue.findIndex((t) => t.id === id);
    if (queueIdx >= 0) {
      const [removed] = pendingQueue.splice(queueIdx, 1);
      cancelledQueued.add(id);
      update(id, { status: "cancelled", throttled: false, retrying: false });
      removed?.resolve();
      return;
    }
    const job = jobs.find((j) => j.id === id);
    if (job?.status === "queued") {
      cancelledQueued.add(id);
      update(id, { status: "cancelled", throttled: false, retrying: false });
    }
  },
  dismiss(id: string) {
    cancelledQueued.delete(id);
    jobs = jobs.filter((j) => j.id !== id);
    emit();
  },
  clearFinished() {
    jobs = jobs.filter(
      (j) => j.status === "queued" || j.status === "resolving" || j.status === "downloading",
    );
    emit();
  },
};

const EMPTY: DownloadJob[] = [];
export function useDownloads() {
  return useSyncExternalStore(downloads.subscribe, downloads.snapshot, () => EMPTY);
}
