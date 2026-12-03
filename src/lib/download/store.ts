import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { t as translate } from "@/lib/i18n";
import { siteLanguage } from "@/lib/i18n/language";
import { isThumbnailSubtitleTrack } from "@/lib/player/subtitles";
import {
  AnimeHeavenUnavailableError,
  inferStreamType,
  resolveStream,
  type DownloadMode,
  type ResolvedStream,
  type StreamRequest,
  type SubtitleTrack,
} from "@/lib/stream/resolver";
import { PermanentDownloadError, resolveDownloadUrl } from "./chunk-engine";
import { downloadStream, safeFilename } from "./downloader";
import { embedSubtitlesInMp4 } from "./mp4-subs";
import {
  chunkStorage,
  hasIndexedDb,
  offlineLibrary,
  queueStorage,
  saveDeviceDownload,
} from "./offline-db";
import {
  abortBackgroundFetchJob,
  getActiveBackgroundFetch,
  registerDownloadServiceWorker,
  startBackgroundFetchJob,
  subscribeDownloadSwMessages,
} from "./sw-client";

export type DownloadStatus =
  "queued" | "resolving" | "downloading" | "done" | "error" | "cancelled";

export interface DownloadJob {
  id: string;
  offlineId?: string | undefined;
  title: string;
  status: DownloadStatus;
  progress: number;
  error?: string | undefined;
  throttled?: boolean | undefined;
  retrying?: boolean | undefined;
  recoverable?: boolean | undefined;
  includeSubtitles?: boolean | undefined;
  downloadMode?: DownloadMode | undefined;
  fallbackAvailable?: boolean | undefined;
}

export type DownloadRequest = StreamRequest & { poster?: string | null };

interface QueuedTask {
  id: string;
  req: DownloadRequest;
  resolve: () => void;
}

interface PersistedQueuePayload {
  version: 1;
  jobs: DownloadJob[];
  requests: Record<string, DownloadRequest>;
  cancelledIds: string[];
}

const QUEUE_STORAGE_KEY = "shadow:download-queue:v1";
const AUTO_RETRY_DELAY_MS = 10_000;

let jobs: DownloadJob[] = [];
const controllers = new Map<string, AbortController>();
const cancelledQueued = new Set<string>();
const cancelledIds = new Set<string>();
const requestsById = new Map<string, DownloadRequest>();
const pendingQueue: QueuedTask[] = [];
const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
const bgWaiters = new Map<
  string,
  {
    resolveDone: (offlineId: string) => void;
    rejectFail: (err: Error) => void;
    rejectAbort: () => void;
  }
>();

let activeRunning = false;
let hydratedQueue = false;
let hydratePromise: Promise<void> | null = null;
let listenersBound = false;
const listeners = new Set<() => void>();

function isTestRuntime(): boolean {
  try {
    return (
      typeof import.meta !== "undefined" &&
      Boolean((import.meta as { env?: { MODE?: string } }).env?.MODE === "test")
    );
  } catch {
    return false;
  }
}

function clearRetryTimer(id: string) {
  const timer = retryTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    retryTimers.delete(id);
  }
}

function buildPersistPayload(): PersistedQueuePayload {
  const persistedJobs = jobs.slice(0, 60).map((j) => ({
    ...j,
    // Active jobs that haven't settled across reload revert cleanly to queued on hydrate
    throttled: false,
  }));
  const requests: Record<string, DownloadRequest> = {};
  for (const job of persistedJobs) {
    const req = requestsById.get(job.id);
    if (req) requests[job.id] = req;
  }
  return {
    version: 1,
    jobs: persistedJobs,
    requests,
    cancelledIds: Array.from(cancelledIds).slice(-60),
  };
}

function persistQueue() {
  if (typeof window === "undefined") return;
  const payload = buildPersistPayload();
  const isEmpty =
    payload.jobs.length === 0 &&
    Object.keys(payload.requests).length === 0 &&
    payload.cancelledIds.length === 0;

  try {
    if (isEmpty) {
      window.localStorage.removeItem(QUEUE_STORAGE_KEY);
    } else {
      window.localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(payload));
    }
  } catch {
    /* ignore storage quota / private mode */
  }

  if (hasIndexedDb() && !isTestRuntime()) {
    if (isEmpty) {
      void queueStorage.remove(QUEUE_STORAGE_KEY);
    } else {
      void queueStorage.put(QUEUE_STORAGE_KEY, payload);
    }
  }
}

const emit = () => {
  persistQueue();
  listeners.forEach((l) => l());
};

const update = (id: string, patch: Partial<DownloadJob>) => {
  jobs = jobs.map((j) => (j.id === id ? { ...j, ...patch } : j));
  emit();
};

function notifyToast(kind: "info" | "success" | "warning" | "error", message: string) {
  if (typeof document === "undefined") return;
  try {
    if (kind === "success") toast.success(message, { duration: 2800 });
    else if (kind === "warning") toast.warning(message, { duration: 3000 });
    else if (kind === "error") toast.error(message, { duration: 5000 });
    else toast.info(message, { duration: 2400 });
  } catch {
    /* ignore in headless environments */
  }
}

function notifyErrorWithFallback(message: string, jobId: string) {
  if (typeof document === "undefined") return;
  try {
    toast.error(message, {
      duration: 7500,
      action: {
        label: translate(siteLanguage.get(), "downloads.fallbackStandard"),
        onClick: () => {
          downloads.fallbackToStandard(jobId);
        },
      },
    });
  } catch {
    /* ignore in headless environments */
  }
}

function mergeSubtitles(
  primary?: SubtitleTrack[] | null,
  secondary?: SubtitleTrack[] | null,
): SubtitleTrack[] {
  const out: SubtitleTrack[] = [];
  const seen = new Set<string>();
  for (const list of [primary, secondary]) {
    if (!list?.length) continue;
    for (const track of list) {
      if (!track?.url || seen.has(track.url) || isThumbnailSubtitleTrack(track)) continue;
      seen.add(track.url);
      out.push(track);
    }
  }
  return out;
}

function pickBestSubtitleUrlForBgFetch(
  subtitles: SubtitleTrack[] | undefined,
  lang: string,
): string | null {
  if (!subtitles?.length) return null;
  const valid = subtitles.filter((s) => s?.url && !isThumbnailSubtitleTrack(s));
  if (!valid.length) return null;
  const target = lang.toLowerCase();
  const isFullDialogue = (t: SubtitleTrack) => !/sign|song|forced|sdh/i.test(t.label ?? "");
  const exactFull = valid.find(
    (s) => s.lang?.toLowerCase().startsWith(target) && isFullDialogue(s),
  );
  const exact = valid.find((s) => s.lang?.toLowerCase().startsWith(target));
  const fullAny = valid.find(isFullDialogue);
  const picked = exactFull ?? exact ?? fullAny ?? valid[0];
  return picked?.url ?? null;
}

function isDirectMp4Candidate(candidate: ResolvedStream): boolean {
  const url = candidate.url || "";
  if (!url || /^data:|^blob:/i.test(url)) return false;
  if (
    /\.m3u8(\?|#|$)/i.test(url) ||
    /\/api\/(?:media|anilast)\/hls(?:\?|#|$)/i.test(url) ||
    /master\.txt(\?|#|$)/i.test(url)
  ) {
    return false;
  }
  return candidate.type === "mp4" || /\.mp4(\?|#|$)/i.test(url);
}

function resolveDownloadCategory(
  req: Pick<
    StreamRequest,
    "category" | "section" | "isAnime" | "source" | "anilistId" | "mediaType"
  >,
): string {
  if (req.category?.trim()) return req.category.trim();
  if (req.isAnime || req.source === "anilist" || req.anilistId || req.section === "anime") {
    return "anime";
  }
  switch (req.section) {
    case "k-dramas":
      return "kdrama";
    case "nollywood":
      return "nollywood";
    case "bollywood":
      return "bollywood";
    case "tollywood":
      return "tollywood";
    case "cartoons":
      return "cartoon";
    case "hollywood":
      return req.mediaType === "movie" ? "movie" : "series";
    default:
      return req.mediaType === "movie" ? "movie" : "series";
  }
}

function isLikelyEmbedPageUrl(url: string): boolean {
  if (!url) return false;
  if (/\/api\/embed\b/i.test(url)) return true;
  return /^https?:\/\/[^/]*(?:bingeapi\.|primesrc\.|vidcore\.|vidsrc\.|vidfast\.|vidnest\.|vidlink\.|frembed\.|fsapi\.|nontongo\.|youtube\.com|youtu\.be)/i.test(
    url,
  );
}

function buildJobMeta(req: StreamRequest) {
  const isAnime = Boolean(
    req.isAnime || req.source === "anilist" || req.anilistId || req.section === "anime",
  );
  const isSubSubsMode = req.downloadMode === "sub-subs";
  const useAnimeHeaven = isSubSubsMode && isAnime;
  const audio = useAnimeHeaven ? "sub" : (req.audio ?? "sub");
  const lang = req.lang ?? siteLanguage.get();
  const includeSubs = isSubSubsMode ? true : Boolean(req.includeSubtitles);
  const effectiveServerId = useAnimeHeaven ? "animeheaven" : req.serverId;
  const effectiveServerLabel = useAnimeHeaven ? "AnimeHeaven" : req.serverLabel;
  const seasonTag = req.season && req.mediaType !== "movie" ? `S${req.season}` : "";
  const isMovie = req.mediaType === "movie";
  const category = resolveDownloadCategory(req);
  const subTag = includeSubs ? " + Subs in video" : isAnime ? " · No Subs" : "";
  const srvTag = effectiveServerLabel ? ` · ${effectiveServerLabel}` : "";
  const audioTag = isAnime
    ? ` (${audio.toUpperCase()}${subTag}${srvTag})`
    : lang === "fr"
      ? ` (FR${includeSubs ? " + Subs in video" : ""}${srvTag})`
      : includeSubs || effectiveServerLabel
        ? ` (${[includeSubs ? "Subs in video" : "", effectiveServerLabel].filter(Boolean).join(" · ")})`
        : "";
  const id = `${req.source}:${req.id}:${req.season ?? 1}:${req.episode}:${audio}:${lang}:${includeSubs ? "subs" : "nosubs"}${effectiveServerId ? `:${effectiveServerId}` : ""}`;
  const offlineId = offlineLibrary.buildId({
    source: req.source,
    id: req.id,
    season: req.season ?? 1,
    episode: req.episode,
    audio,
    lang,
    includeSubtitles: includeSubs,
  });
  const epPart = isMovie ? "Full Movie" : `${seasonTag ? `${seasonTag}·` : ""}Ep ${req.episode}`;
  const title = `${req.title} — ${epPart}${audioTag}`;
  const filePart = isMovie ? "Movie" : `${seasonTag ? `${seasonTag}_` : ""}E${req.episode}`;
  const filename = safeFilename(
    `${req.title}_${filePart}${
      isAnime
        ? `_${audio.toUpperCase()}${includeSubs ? "" : "_NoSub"}`
        : `${lang === "fr" ? "_FR" : ""}${includeSubs ? "_Subs" : ""}`
    }`,
  );
  return {
    id,
    offlineId,
    title,
    filename,
    audio,
    lang,
    includeSubs,
    seasonTag,
    isMovie,
    isAnime,
    useAnimeHeaven,
    category,
  };
}

async function finalizeBackgroundFetchOfflineEntry(offlineId: string, filename: string) {
  await offlineLibrary.refresh();
  const entry = await offlineLibrary.get(offlineId);
  if (!entry) return;
  let exportBlob = entry.videoBlob;
  if (entry.needsSubtitleMux && entry.subtitleVtt && entry.ext === "mp4") {
    try {
      const buf = new Uint8Array(await entry.videoBlob.arrayBuffer());
      const muxed = embedSubtitlesInMp4(buf, entry.subtitleVtt, entry.lang);
      exportBlob = new Blob([muxed as BlobPart], { type: entry.mimeType });
      await offlineLibrary.save({
        ...entry,
        videoBlob: exportBlob,
        byteSize: exportBlob.size,
        needsSubtitleMux: false,
      });
    } catch {
      /* keep unmuxed entry playable via <track> */
    }
  }
  await saveDeviceDownload(exportBlob, `${filename || entry.filename}.${entry.ext}`);
}

async function tryBackgroundFetchCandidate(params: {
  id: string;
  offlineId: string;
  req: DownloadRequest;
  candidate: ResolvedStream;
  filename: string;
  title: string;
  audio: "sub" | "dub";
  lang: "en" | "fr";
  includeSubs: boolean;
  signal: AbortSignal;
}): Promise<boolean> {
  if (
    typeof window === "undefined" ||
    !("BackgroundFetchManager" in globalThis) ||
    params.req.downloadMode === "sub-subs" ||
    params.candidate.browserDirect ||
    params.includeSubs ||
    !isDirectMp4Candidate(params.candidate) ||
    isTestRuntime()
  ) {
    return false;
  }

  const videoProxyUrl = resolveDownloadUrl(
    params.candidate.url,
    params.candidate.headers,
    params.filename,
  );
  const rawSubUrl = params.includeSubs
    ? pickBestSubtitleUrlForBgFetch(params.candidate.subtitles, params.lang)
    : null;
  const subtitleProxyUrl = rawSubUrl
    ? resolveDownloadUrl(rawSubUrl, params.candidate.headers)
    : null;

  const bgReg = await startBackgroundFetchJob({
    meta: {
      jobId: params.id,
      offlineId: params.offlineId,
      source: params.req.source,
      itemId: params.req.id,
      season: params.req.season ?? 1,
      episode: params.req.episode,
      audio: params.audio,
      lang: params.lang,
      includeSubtitles: params.includeSubs,
      title: params.req.title,
      clientTitle: params.title,
      poster: params.req.poster ?? null,
      mediaType: params.req.mediaType,
      ...(params.req.section ? { section: params.req.section } : {}),
      category: resolveDownloadCategory(params.req),
      ...(params.candidate.subtitles?.length ? { subtitles: params.candidate.subtitles } : {}),
      filename: params.filename,
      ext: "mp4",
      mimeType: "video/mp4",
    },
    videoProxyUrl,
    subtitleProxyUrl,
  });

  if (!bgReg) return false;

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const onProgress = () => {
      if (settled) return;
      const frac =
        bgReg.downloadTotal > 0
          ? Math.min(0.99, Math.max(0.02, bgReg.downloaded / bgReg.downloadTotal))
          : bgReg.downloaded > 0
            ? 0.25
            : 0.02;
      update(params.id, { progress: frac, retrying: false });
    };

    const cleanup = () => {
      bgWaiters.delete(params.id);
      bgReg.removeEventListener("progress", onProgress);
      params.signal.removeEventListener("abort", onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      void abortBackgroundFetchJob(params.id);
      reject(new DOMException("Aborted", "AbortError"));
    };

    if (params.signal.aborted) {
      onAbort();
      return;
    }

    bgWaiters.set(params.id, {
      resolveDone: (doneOfflineId) => {
        if (settled) return;
        settled = true;
        cleanup();
        void finalizeBackgroundFetchOfflineEntry(doneOfflineId, params.filename).then(
          () => resolve(),
          () => resolve(),
        );
      },
      rejectFail: (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      },
      rejectAbort: () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new DOMException("Aborted", "AbortError"));
      },
    });

    params.signal.addEventListener("abort", onAbort, { once: true });
    bgReg.addEventListener("progress", onProgress);

    // Handle edge case where registration already completed synchronously before listeners bound
    if (bgReg.result === "success") {
      bgWaiters.get(params.id)?.resolveDone(params.offlineId);
    } else if (bgReg.result === "failure") {
      bgWaiters
        .get(params.id)
        ?.rejectFail(new Error(bgReg.failureReason || "Background fetch failed"));
    }
  });

  return true;
}

function scheduleAutoRetry(id: string) {
  clearRetryTimer(id);
  if (typeof window === "undefined" || isTestRuntime()) return;
  if (cancelledIds.has(id)) return;
  const job = jobs.find((j) => j.id === id);
  if (!job || job.status !== "error" || !job.recoverable) return;
  const req = requestsById.get(id);
  if (!req) return;

  const timer = setTimeout(() => {
    retryTimers.delete(id);
    if (cancelledIds.has(id)) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    const current = jobs.find((j) => j.id === id);
    if (current && current.status === "error" && current.recoverable) {
      void enqueueRequest(req, true);
    }
  }, AUTO_RETRY_DELAY_MS);

  retryTimers.set(id, timer);
}

async function runDownload(req: DownloadRequest, isResume = false) {
  const {
    id,
    offlineId,
    title,
    filename: builtFilename,
    audio,
    lang,
    includeSubs,
    isAnime,
    useAnimeHeaven,
    category,
  } = buildJobMeta(req);
  requestsById.set(id, req);
  clearRetryTimer(id);

  if (cancelledQueued.delete(id) || cancelledIds.has(id)) {
    update(id, { status: "cancelled", throttled: false, retrying: false, recoverable: false });
    return;
  }

  const existing = jobs.find((j) => j.id === id);
  if (existing && (existing.status === "downloading" || existing.status === "resolving")) return;

  // If completed offline previously (e.g. via Background Fetch while site was closed), mark done!
  if (isResume && hasIndexedDb()) {
    const existingOffline = await offlineLibrary.get(offlineId).catch(() => null);
    if (existingOffline && existingOffline.byteSize > 0) {
      await offlineLibrary.refresh();
      update(id, {
        status: "done",
        progress: 1,
        offlineId,
        throttled: false,
        retrying: false,
        recoverable: false,
      });
      return;
    }
  }

  jobs = [
    {
      id,
      offlineId,
      title,
      status: "resolving",
      progress: existing?.progress ?? 0,
      throttled: false,
      retrying: isResume,
      includeSubtitles: includeSubs,
      downloadMode: req.downloadMode,
      fallbackAvailable: false,
    },
    ...jobs.filter((j) => j.id !== id),
  ];
  emit();

  const controller = new AbortController();
  controllers.set(id, controller);
  let notifiedRetry = false;
  const isSubSubsMode = req.downloadMode === "sub-subs";

  try {
    const pref = useAnimeHeaven ? null : req.preferredStream;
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
      : await resolveStream({
          ...req,
          audio,
          includeSubtitles: includeSubs,
          preferredStream: null,
          lang,
          isAnime,
          forDownload: true,
        });

    if (pref?.url && !useAnimeHeaven) {
      const backupStream = await resolveStream({
        ...req,
        preferredStream: null,
        lang,
        isAnime,
        forDownload: true,
      }).catch(() => null);
      if (backupStream) {
        const mergedSubs = mergeSubtitles(stream.subtitles, backupStream.subtitles);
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
              ...(backupStream.subtitles?.length ? { subtitles: backupStream.subtitles } : {}),
            },
          ]
        ).filter((s) => !existingUrls.has(s.url));
        stream = {
          ...stream,
          ...(mergedSubs.length ? { subtitles: mergedSubs } : {}),
          sources: [...(stream.sources ?? []), ...extraSources],
        };
      }
    }

    update(id, { status: "downloading", retrying: false });
    const filename = builtFilename;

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
      const allResolvedSubs = mergeSubtitles(
        s.subtitles,
        s.sources?.flatMap((src) => src.subtitles ?? []),
      );
      const pushCandidate = (
        url: string | null | undefined,
        type: ResolvedStream["type"],
        headers?: Record<string, string>,
        subtitles?: ResolvedStream["subtitles"],
      ) => {
        if (!url || seen.has(url) || isLikelyEmbedPageUrl(url)) return;
        seen.add(url);
        const combinedSubs = mergeSubtitles(subtitles, allResolvedSubs);
        list.push({
          ...s,
          url,
          type,
          ...(headers ? { headers } : {}),
          ...(combinedSubs.length ? { subtitles: combinedSubs } : {}),
        });
        const directProxyFallback = s.browserDirect ? null : buildAniLastDirectProxyUrl(url);
        if (directProxyFallback && !seen.has(directProxyFallback)) {
          seen.add(directProxyFallback);
          list.push({
            ...s,
            url: directProxyFallback,
            type,
            ...(headers ? { headers } : {}),
            ...(combinedSubs.length ? { subtitles: combinedSubs } : {}),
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
          const candidateSubs = mergeSubtitles(src.subtitles, s.subtitles);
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
    let completedViaBackgroundFetch = false;

    for (const candidate of candidates) {
      if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
      triedUrls.add(candidate.url);

      // Prefer Chromium Background Fetch for direct MP4 downloads when supported (survives closing all tabs)
      try {
        const handledByBgFetch = await tryBackgroundFetchCandidate({
          id,
          offlineId,
          req,
          candidate,
          filename,
          title,
          audio,
          lang,
          includeSubs,
          signal: controller.signal,
        });
        if (handledByBgFetch) {
          completedViaBackgroundFetch = true;
          break;
        }
      } catch (bgErr) {
        if (controller.signal.aborted) throw bgErr;
        // Fall through seamlessly to checkpointed Worker / chunk-engine downloader
      }

      try {
        update(id, { retrying: false });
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

    if (!completedViaBackgroundFetch && !downloaded && req.preferredStream && !useAnimeHeaven) {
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
            update(id, { retrying: false });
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

    if (!completedViaBackgroundFetch && !downloaded) {
      throw lastErr instanceof Error
        ? lastErr
        : new Error(
            isAnime ? "Download failed" : translate(lang, "download.unavailableServerTooltip"),
          );
    }

    if (downloaded && downloaded.blob.size > 0) {
      const resolvedSubTracks = mergeSubtitles(
        stream.subtitles,
        stream.sources?.flatMap((src) => src.subtitles ?? []),
      );
      await offlineLibrary
        .save({
          id: offlineId,
          source: req.source,
          itemId: req.id,
          season: req.season ?? 1,
          episode: req.episode,
          audio,
          lang,
          includeSubtitles: includeSubs,
          title: req.title,
          poster: req.poster ?? null,
          mediaType: req.mediaType,
          ...(req.section ? { section: req.section } : {}),
          category,
          ...(resolvedSubTracks.length ? { subtitles: resolvedSubTracks } : {}),
          filename,
          ext: downloaded.ext,
          mimeType: downloaded.mimeType,
          byteSize: downloaded.blob.size,
          savedAt: Date.now(),
          videoBlob: downloaded.blob,
          subtitleVtt: includeSubs ? downloaded.subtitleVtt : null,
        })
        .catch(() => false);
    }

    update(id, {
      status: "done",
      progress: 1,
      offlineId,
      throttled: false,
      retrying: false,
      recoverable: false,
      fallbackAvailable: false,
      error: undefined,
    });
    notifyToast(
      "success",
      translate(siteLanguage.get(), "downloads.doneToast").replace("{title}", title),
    );
  } catch (error) {
    if (controller.signal.aborted || cancelledIds.has(id)) {
      cancelledIds.add(id);
      update(id, {
        status: "cancelled",
        throttled: false,
        retrying: false,
        recoverable: false,
        fallbackAvailable: false,
      });
      void chunkStorage.clearJobChunks(id);
    } else {
      const isAnimeHeavenFail =
        useAnimeHeaven ||
        error instanceof AnimeHeavenUnavailableError ||
        Boolean((error as { animeHeavenUnavailable?: boolean }).animeHeavenUnavailable);
      const rawMessage = error instanceof Error ? error.message : "Download failed";
      const isNoDirectServer =
        !isAnime &&
        /Offline download unavailable for this server|No downloadable stream/i.test(rawMessage);
      const isPermanent =
        error instanceof PermanentDownloadError || isAnimeHeavenFail || isNoDirectServer;
      const recoverable = !isPermanent;
      const errMsg =
        error instanceof AnimeHeavenUnavailableError
          ? translate(siteLanguage.get(), "downloads.animeHeavenUnavailable")
          : isAnimeHeavenFail
            ? `${translate(siteLanguage.get(), "downloads.animeHeavenUnavailable")} (${rawMessage})`
            : isNoDirectServer
              ? translate(siteLanguage.get(), "download.unavailableServerTooltip")
              : rawMessage;
      update(id, {
        status: "error",
        throttled: false,
        retrying: false,
        recoverable,
        fallbackAvailable: isAnimeHeavenFail,
        error: errMsg,
      });
      if (isAnimeHeavenFail) {
        notifyErrorWithFallback(errMsg, id);
      } else if (isPermanent) {
        notifyToast("error", errMsg);
      }
      if (recoverable) {
        scheduleAutoRetry(id);
      }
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
      const shouldResume = Boolean(
        jobs.find((j) => j.id === task.id && (j.retrying || j.progress > 0)),
      );
      try {
        await runDownload(task.req, shouldResume);
      } finally {
        task.resolve();
      }
    }
  } finally {
    activeRunning = false;
  }
}

function enqueueRequest(req: DownloadRequest, isResume = false): Promise<void> {
  const { id, offlineId, title, includeSubs } = buildJobMeta(req);
  requestsById.set(id, req);
  cancelledIds.delete(id);
  clearRetryTimer(id);

  const existing = jobs.find((j) => j.id === id);
  if (
    existing &&
    (existing.status === "queued" ||
      existing.status === "resolving" ||
      existing.status === "downloading") &&
    controllers.has(id)
  ) {
    return Promise.resolve();
  }
  if (pendingQueue.some((t) => t.id === id)) {
    return Promise.resolve();
  }

  cancelledQueued.delete(id);
  jobs = [
    {
      id,
      offlineId,
      title,
      status: "queued",
      progress: existing?.progress ?? 0,
      throttled: false,
      retrying: isResume,
      includeSubtitles: includeSubs,
      downloadMode: req.downloadMode,
      fallbackAvailable: false,
    },
    ...jobs.filter((j) => j.id !== id),
  ];
  emit();

  if (!isResume && (activeRunning || pendingQueue.length > 0)) {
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

function bindLifecycleListeners() {
  if (listenersBound || typeof window === "undefined") return;
  listenersBound = true;

  if (!isTestRuntime()) {
    void registerDownloadServiceWorker();
  }

  subscribeDownloadSwMessages((ev) => {
    if (ev.type === "bgfetch-done") {
      const waiter = bgWaiters.get(ev.jobId);
      if (waiter) {
        waiter.resolveDone(ev.offlineId);
      } else {
        void offlineLibrary.refresh().then(() => {
          update(ev.jobId, {
            status: "done",
            progress: 1,
            offlineId: ev.offlineId,
            throttled: false,
            retrying: false,
            recoverable: false,
          });
        });
      }
    } else if (ev.type === "bgfetch-fail") {
      const waiter = bgWaiters.get(ev.jobId);
      if (waiter) {
        waiter.rejectFail(new Error(ev.reason || "Background fetch failed"));
      } else {
        const req = requestsById.get(ev.jobId);
        if (req && !cancelledIds.has(ev.jobId)) {
          void enqueueRequest(req, true);
        }
      }
    } else if (ev.type === "bgfetch-abort") {
      const waiter = bgWaiters.get(ev.jobId);
      if (waiter) {
        waiter.rejectAbort();
      } else {
        cancelledIds.add(ev.jobId);
        update(ev.jobId, {
          status: "cancelled",
          throttled: false,
          retrying: false,
          recoverable: false,
        });
      }
    }
  });

  const handleResumeTrigger = () => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    downloads.resumeAll();
  };

  window.addEventListener("online", handleResumeTrigger);
  window.addEventListener("pageshow", handleResumeTrigger);
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleResumeTrigger);
  }
}

export const downloads = {
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  snapshot: () => jobs,

  async hydrate(): Promise<void> {
    if (typeof window === "undefined") return;
    bindLifecycleListeners();
    if (hydratedQueue) return;
    if (hydratePromise) return hydratePromise;

    hydratePromise = (async () => {
      try {
        let rawPayload: PersistedQueuePayload | null = null;
        try {
          const raw = window.localStorage.getItem(QUEUE_STORAGE_KEY);
          if (raw) rawPayload = JSON.parse(raw) as PersistedQueuePayload;
        } catch {
          rawPayload = null;
        }

        if (!rawPayload && hasIndexedDb() && !isTestRuntime()) {
          rawPayload = await queueStorage.get<PersistedQueuePayload>(QUEUE_STORAGE_KEY);
        }

        if (!rawPayload || !Array.isArray(rawPayload.jobs)) {
          hydratedQueue = true;
          return;
        }

        for (const cid of rawPayload.cancelledIds ?? []) {
          cancelledIds.add(cid);
        }
        for (const [reqId, req] of Object.entries(rawPayload.requests ?? {})) {
          if (!requestsById.has(reqId)) {
            requestsById.set(reqId, req);
          }
        }

        // Merge persisted jobs without overwriting any jobs already started this session
        const currentIds = new Set(jobs.map((j) => j.id));
        const merged = [...jobs];
        for (const pj of rawPayload.jobs) {
          if (currentIds.has(pj.id)) continue;
          const wasInFlight =
            pj.status === "queued" || pj.status === "resolving" || pj.status === "downloading";
          merged.push({
            ...pj,
            status: wasInFlight ? "queued" : pj.status,
            throttled: false,
            retrying: wasInFlight,
          });
        }
        jobs = merged;
        emit();
        hydratedQueue = true;

        // Re-sync offline entries / active Background Fetches and resume unfinished uncancelled downloads
        await offlineLibrary.refresh().catch(() => {});
        for (const j of jobs) {
          if (cancelledIds.has(j.id)) continue;
          if (j.offlineId) {
            const saved = await offlineLibrary.get(j.offlineId).catch(() => null);
            if (saved && saved.byteSize > 0 && j.status !== "done") {
              update(j.id, {
                status: "done",
                progress: 1,
                throttled: false,
                retrying: false,
                recoverable: false,
              });
              continue;
            }
          }
          if (!isTestRuntime()) {
            const activeBg = await getActiveBackgroundFetch(j.id).catch(() => null);
            if (activeBg && activeBg.result === "") {
              // Keep watching existing Chromium OS Background Fetch without duplicating
              const req = requestsById.get(j.id);
              if (req) {
                const { filename } = buildJobMeta(req);
                const ctrl = new AbortController();
                controllers.set(j.id, ctrl);
                update(j.id, { status: "downloading", retrying: false });
                bgWaiters.set(j.id, {
                  resolveDone: (doneOfflineId) => {
                    controllers.delete(j.id);
                    bgWaiters.delete(j.id);
                    void finalizeBackgroundFetchOfflineEntry(doneOfflineId, filename).finally(
                      () => {
                        update(j.id, {
                          status: "done",
                          progress: 1,
                          offlineId: doneOfflineId,
                          throttled: false,
                          retrying: false,
                          recoverable: false,
                        });
                      },
                    );
                  },
                  rejectFail: () => {
                    controllers.delete(j.id);
                    bgWaiters.delete(j.id);
                    void enqueueRequest(req, true);
                  },
                  rejectAbort: () => {
                    controllers.delete(j.id);
                    bgWaiters.delete(j.id);
                    cancelledIds.add(j.id);
                    update(j.id, { status: "cancelled", throttled: false, retrying: false });
                  },
                });
                activeBg.addEventListener("progress", () => {
                  const frac =
                    activeBg.downloadTotal > 0
                      ? Math.min(0.99, Math.max(0.02, activeBg.downloaded / activeBg.downloadTotal))
                      : 0.25;
                  update(j.id, { progress: frac });
                });
                continue;
              }
            }
          }
          const req = requestsById.get(j.id);
          if (
            req &&
            (j.status === "queued" || (j.status === "error" && j.recoverable)) &&
            !controllers.has(j.id)
          ) {
            void enqueueRequest(req, true);
          }
        }
      } finally {
        hydratePromise = null;
      }
    })();

    return hydratePromise;
  },

  resumeAll() {
    if (typeof window === "undefined") return;
    for (const j of jobs) {
      if (cancelledIds.has(j.id)) continue;
      if (controllers.has(j.id) || pendingQueue.some((t) => t.id === j.id)) continue;
      const shouldResume =
        j.status === "queued" ||
        j.status === "resolving" ||
        j.status === "downloading" ||
        (j.status === "error" && j.recoverable);
      if (!shouldResume) continue;
      const req = requestsById.get(j.id);
      if (req) {
        void enqueueRequest(req, true);
      }
    }
  },

  async start(req: DownloadRequest) {
    bindLifecycleListeners();
    await enqueueRequest(req, false);
  },

  async startBatch(requests: DownloadRequest[], _concurrency = 1) {
    if (!requests.length) return;
    bindLifecycleListeners();
    const promises: Promise<void>[] = [];
    for (const req of requests) {
      promises.push(enqueueRequest(req, false));
    }
    await Promise.all(promises);
  },

  retry(id: string) {
    const req = requestsById.get(id);
    if (!req) return;
    cancelledIds.delete(id);
    void enqueueRequest(req, true);
  },

  fallbackToStandard(id: string) {
    const req = requestsById.get(id);
    if (!req) return;
    clearRetryTimer(id);
    cancelledQueued.delete(id);
    cancelledIds.delete(id);
    requestsById.delete(id);
    void chunkStorage.clearJobChunks(id);
    jobs = jobs.filter((j) => j.id !== id);
    emit();

    const fallbackAudio = req.audio ?? "sub";
    void downloads.start({
      ...req,
      audio: fallbackAudio,
      includeSubtitles: false,
      downloadMode: "standard",
    });
  },

  cancel(id: string) {
    cancelledIds.add(id);
    clearRetryTimer(id);
    void abortBackgroundFetchJob(id);
    void chunkStorage.clearJobChunks(id);

    const waiter = bgWaiters.get(id);
    if (waiter) {
      waiter.rejectAbort();
    }

    const active = controllers.get(id);
    if (active) {
      active.abort();
      return;
    }
    const queueIdx = pendingQueue.findIndex((t) => t.id === id);
    if (queueIdx >= 0) {
      const [removed] = pendingQueue.splice(queueIdx, 1);
      cancelledQueued.add(id);
      update(id, { status: "cancelled", throttled: false, retrying: false, recoverable: false });
      removed?.resolve();
      return;
    }
    const job = jobs.find((j) => j.id === id);
    if (job && job.status !== "done") {
      cancelledQueued.add(id);
      update(id, { status: "cancelled", throttled: false, retrying: false, recoverable: false });
    }
  },

  dismiss(id: string) {
    clearRetryTimer(id);
    cancelledQueued.delete(id);
    cancelledIds.delete(id);
    requestsById.delete(id);
    void chunkStorage.clearJobChunks(id);
    jobs = jobs.filter((j) => j.id !== id);
    emit();
  },

  clearFinished() {
    const removed = jobs.filter(
      (j) => j.status !== "queued" && j.status !== "resolving" && j.status !== "downloading",
    );
    for (const j of removed) {
      clearRetryTimer(j.id);
      cancelledQueued.delete(j.id);
      cancelledIds.delete(j.id);
      requestsById.delete(j.id);
    }
    jobs = jobs.filter(
      (j) => j.status === "queued" || j.status === "resolving" || j.status === "downloading",
    );
    emit();
  },

  resetForTest() {
    for (const id of retryTimers.keys()) clearRetryTimer(id);
    for (const ctrl of controllers.values()) ctrl.abort();
    controllers.clear();
    bgWaiters.clear();
    pendingQueue.splice(0, pendingQueue.length);
    cancelledQueued.clear();
    cancelledIds.clear();
    requestsById.clear();
    jobs = [];
    hydratedQueue = false;
    hydratePromise = null;
    persistQueue();
    listeners.forEach((l) => l());
  },
};

const EMPTY: DownloadJob[] = [];
export function useDownloads() {
  return useSyncExternalStore(downloads.subscribe, downloads.snapshot, () => EMPTY);
}
