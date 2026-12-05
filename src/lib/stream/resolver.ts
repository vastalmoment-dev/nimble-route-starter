import type { SectionId, Source } from "@/lib/catalog/types";
import { siteLanguage, type SiteLanguage } from "@/lib/i18n/language";
import type { SkipInterval, SkipSegments } from "./skip-times";

export type { SkipInterval, SkipSegments };

export type StreamType = "hls" | "mp4";
export type AudioOption = "sub" | "dub";
export type DownloadMode = "sub-subs" | "standard";

export interface SubtitleTrack {
  url: string;
  lang: string;
  label: string;
}

export interface StreamSource {
  url: string;
  type: StreamType;
  label: string;
  lang?: string | null | undefined;
  subtitles?: SubtitleTrack[] | undefined;
  serverId?: string | undefined;
  provider?: string | undefined;
  headers?: Record<string, string> | undefined;
  downloadUrl?: string | null | undefined;
  downloadType?: StreamType | undefined;
  skipSegments?: SkipSegments | undefined;
  browserDirect?: boolean | undefined;
}

export interface ResolvedStream {
  url: string;
  type: StreamType;
  /** Human label, e.g. which resolver answered. */
  provider: string;
  /** True when the stream is a placeholder sample, not the licensed title. */
  isDemo: boolean;
  headers?: Record<string, string> | undefined;
  subtitles?: SubtitleTrack[];
  sources?: StreamSource[];
  downloadUrl?: string | null | undefined;
  downloadType?: StreamType | undefined;
  skipSegments?: SkipSegments | null | undefined;
  /** When true, fetch video segments directly in the browser worker without hitting server media-proxy. */
  browserDirect?: boolean | undefined;
}

export interface StreamRequest {
  source: Source;
  id: string;
  episode: number;
  season?: number | undefined;
  mediaType?: "tv" | "movie" | undefined;
  title: string;
  year?: number | null | undefined;
  audio?: AudioOption | undefined;
  lang?: SiteLanguage | undefined;
  includeSubtitles?: boolean | undefined;
  malId?: number | null | undefined;
  anilistId?: string | null | undefined;
  isAnime?: boolean | undefined;
  imdbId?: string | null | undefined;
  tmdbId?: string | null | undefined;
  englishTitle?: string | null | undefined;
  romajiTitle?: string | null | undefined;
  serverId?: string | undefined;
  serverLabel?: string | undefined;
  preferredStream?: ResolvedStream | null | undefined;
  forDownload?: boolean | undefined;
  downloadMode?: DownloadMode | undefined;
  section?: SectionId | undefined;
  category?: string | undefined;
}

export class AnimeHeavenUnavailableError extends Error {
  readonly permanent = true;
  readonly fallbackAvailable = true;
  readonly animeHeavenUnavailable = true;

  constructor(message = "AnimeHeaven source is unavailable for this title.") {
    super(message);
    this.name = "AnimeHeavenUnavailableError";
  }
}

/** Any backend that can answer `{ url, type }` for a title plugs in here. */
export interface StreamResolver {
  name: string;
  resolve(req: StreamRequest): Promise<ResolvedStream | null>;
}

export function inferStreamType(url: string, hint?: string | null): StreamType {
  const h = hint?.toLowerCase() ?? "";
  if (h === "hls" || h === "m3u8" || h.includes("mpegurl")) return "hls";
  if (h === "mp4" || h === "video/mp4") return "mp4";
  if (
    /\.m3u8(\?|#|$)/i.test(url) ||
    /\/api\/(?:media|anilast)\/hls(?:\?|#|$)/i.test(url) ||
    /master\.txt(\?|#|$)/i.test(url)
  ) {
    return "hls";
  }
  return "mp4";
}

/**
 * Endpoint resolver: set VITE_STREAM_RESOLVER_URL to an endpoint that returns JSON
 * `{ "url": "...", "type": "hls" | "mp4" }` for `?source=&id=&episode=`.
 */
export function endpointResolver(base: string): StreamResolver {
  return {
    name: "endpoint",
    async resolve(req) {
      const u = new URL(base);
      u.searchParams.set("source", req.source);
      u.searchParams.set("id", req.id);
      u.searchParams.set("episode", String(req.episode));
      if (req.season) u.searchParams.set("season", String(req.season));
      if (req.audio) u.searchParams.set("audio", req.audio);
      const res = await fetch(u.toString(), { headers: { Accept: "application/json" } });
      if (!res.ok) return null;
      const body = (await res.json()) as {
        url?: string;
        type?: string;
        headers?: Record<string, string>;
      };
      if (!body.url) return null;
      const streamType = inferStreamType(body.url, body.type);
      const resolvedUrl =
        typeof window !== "undefined" && /^https?:\/\//i.test(body.url)
          ? `/api/media/download?url=${encodeURIComponent(body.url)}${body.headers?.["Referer"] ? `&ref=${encodeURIComponent(body.headers["Referer"])}` : ""}`
          : body.url;
      return {
        url: resolvedUrl,
        type: streamType,
        provider: "SHADOW Stream",
        isDemo: false,
        ...(body.headers ? { headers: body.headers } : {}),
      };
    },
  };
}

export async function resolveContinuousAnimeEpisode(
  req: Pick<StreamRequest, "source" | "id" | "season" | "episode" | "mediaType">,
): Promise<number> {
  if (req.source !== "anilist" && (req.season ?? 1) > 1 && req.mediaType !== "movie") {
    try {
      const { loadDetail } = await import("@/lib/catalog");
      const srcDetail = await loadDetail(req.source, req.id);
      const earlierCount = (srcDetail.episodes ?? []).filter(
        (e) => (e.season ?? 1) < req.season!,
      ).length;
      if (earlierCount > 0) return earlierCount + req.episode;
    } catch {
      /* use raw episode if detail lookup fails */
    }
  }
  return req.episode;
}

/** Internal anime stream resolver (supports sub and dub). */
export const aniLastResolver: StreamResolver = {
  name: "anime-stream",
  async resolve(req) {
    let targetAnilistId = req.anilistId ?? (req.source === "anilist" ? req.id : null);
    if (!targetAnilistId && req.isAnime) {
      const { resolveAniListIdForItem } = await import("@/lib/catalog/anime-bridge");
      targetAnilistId = await resolveAniListIdForItem({
        source: req.source,
        id: req.id,
        title: req.title,
        englishTitle: req.englishTitle,
        romajiTitle: req.romajiTitle,
        imdbId: req.imdbId,
        tmdbId: req.tmdbId,
      });
    }
    const validAnilistId =
      targetAnilistId && /^\d+$/.test(targetAnilistId) ? targetAnilistId : null;
    if (!validAnilistId && !req.title && !req.englishTitle && !req.romajiTitle) return null;

    let resolvedEpisode = req.episode;
    let continuousEpisode = req.episode;
    let resolvedAnilistId = validAnilistId;
    let malId = req.malId ?? null;
    let resolvedTitle = req.title;
    let englishTitle = req.englishTitle ?? null;
    let romajiTitle = req.romajiTitle ?? null;

    if (resolvedAnilistId) {
      continuousEpisode = await resolveContinuousAnimeEpisode(req);
      const { resolveAnimeSeasonTarget } = await import("@/lib/catalog/anime-bridge");
      const target = await resolveAnimeSeasonTarget({
        source: req.source,
        canonicalAnilistId: resolvedAnilistId,
        season: req.season,
        episode: req.episode,
        mediaType: req.mediaType,
        malId: req.malId,
        title: req.title,
        englishTitle: req.englishTitle,
        romajiTitle: req.romajiTitle,
        continuousEpisode,
      });

      resolvedAnilistId = target.anilistId;
      resolvedEpisode = target.episode;
      malId = target.malId ?? malId;
      resolvedTitle = target.title ?? resolvedTitle;
      englishTitle = target.englishTitle ?? englishTitle;
      romajiTitle = target.romajiTitle ?? romajiTitle;

      if (!malId) {
        try {
          const { fetchAnimeDetail } = await import("@/lib/catalog/anilist");
          const detail = await fetchAnimeDetail(resolvedAnilistId);
          malId = detail.malId ?? null;
          resolvedTitle = detail.title || resolvedTitle;
          englishTitle = englishTitle ?? detail.englishTitle ?? null;
          romajiTitle = romajiTitle ?? detail.romajiTitle ?? null;
        } catch {
          /* continue with AniList id */
        }
      }
    }

    const { getAniLastAnimeStream } = await import("@/lib/stream/anilast.functions");
    const seasonParam =
      req.source !== "anilist" && (req.season ?? 1) > 1 ? { season: req.season } : {};
    const continuousParam =
      req.mediaType !== "movie" && continuousEpisode > resolvedEpisode ? { continuousEpisode } : {};
    let result = await getAniLastAnimeStream({
      data: {
        anilistId: resolvedAnilistId,
        malId,
        ...seasonParam,
        ...continuousParam,
        episode: resolvedEpisode,
        audio: req.audio ?? "sub",
        lang: req.lang ?? siteLanguage.get(),
        isMovie: req.mediaType === "movie",
        ...(req.forDownload ? { forDownload: true } : {}),
        title: resolvedTitle,
        englishTitle,
        romajiTitle,
      },
    });
    if (
      !result.ok &&
      !result.dubNotAvailable &&
      !result.streamUrl &&
      !result.sources?.length &&
      req.mediaType !== "movie" &&
      continuousEpisode > resolvedEpisode
    ) {
      const retryResult = await getAniLastAnimeStream({
        data: {
          anilistId: resolvedAnilistId,
          malId,
          episode: continuousEpisode,
          audio: req.audio ?? "sub",
          lang: req.lang ?? siteLanguage.get(),
          isMovie: false,
          ...(req.forDownload ? { forDownload: true } : {}),
          title: resolvedTitle,
          englishTitle,
          romajiTitle,
        },
      }).catch(() => null);
      if (retryResult && (retryResult.ok || retryResult.streamUrl || retryResult.sources?.length)) {
        result = retryResult;
      }
    }
    if (result.dubNotAvailable) return null;

    const rawSources: StreamSource[] = [...(result.sources ?? [])];
    const seenUrls = new Set(rawSources.map((s) => s.url));
    for (const srv of result.servers ?? []) {
      const srvUrl = srv.downloadUrl || srv.streamUrl;
      if (!srvUrl || seenUrls.has(srvUrl)) continue;
      seenUrls.add(srvUrl);
      rawSources.push({
        url: srv.streamUrl || srvUrl,
        type: srv.streamType ?? inferStreamType(srv.streamUrl || srvUrl),
        label: srv.label,
        serverId: srv.id,
        provider: srv.provider,
        ...(srv.headers ? { headers: srv.headers } : {}),
        ...(srv.subtitles?.length ? { subtitles: srv.subtitles } : {}),
        ...(srv.downloadUrl
          ? {
              downloadUrl: srv.downloadUrl,
              downloadType: srv.downloadType ?? inferStreamType(srv.downloadUrl),
            }
          : {}),
        ...(srv.skipSegments ? { skipSegments: srv.skipSegments } : {}),
      });
    }

    if (rawSources.length === 0 && (!result.ok || !result.streamUrl)) return null;

    const matched = req.serverId ? rawSources.find((s) => s.serverId === req.serverId) : undefined;
    const orderedSources = matched
      ? [matched, ...rawSources.filter((s) => s.url !== matched.url)]
      : rawSources;
    const primarySource = matched ?? orderedSources[0];
    const primaryUrl = primarySource?.downloadUrl || primarySource?.url || result.streamUrl!;
    const primaryType = primarySource?.downloadUrl
      ? (primarySource.downloadType ?? inferStreamType(primarySource.downloadUrl))
      : (primarySource?.type ?? result.type);
    const skipSegments = primarySource?.skipSegments ?? result.skipSegments ?? undefined;
    return {
      url: primaryUrl,
      type: primaryType,
      provider: primarySource?.provider || result.provider || "SHADOW Stream",
      isDemo: false,
      ...(primarySource?.headers ? { headers: primarySource.headers } : {}),
      subtitles: primarySource?.subtitles?.length ? primarySource.subtitles : result.subtitles,
      ...(orderedSources.length ? { sources: orderedSources } : {}),
      ...(primarySource?.downloadUrl
        ? {
            downloadUrl: primarySource.downloadUrl,
            downloadType: primarySource.downloadType ?? inferStreamType(primarySource.downloadUrl),
          }
        : {}),
      ...(skipSegments ? { skipSegments } : {}),
    };
  },
};

function extractImdbAndTmdb(req: StreamRequest): {
  imdbId: string | null;
  tmdbId: string | null;
  mediaType: "movie" | "tv";
} {
  let imdbId = req.imdbId ?? null;
  let tmdbId = req.tmdbId ?? null;
  let mediaType: "movie" | "tv" = req.mediaType ?? "movie";

  if (req.source === "cinemeta") {
    const m = /^(movie|series)-(tt\d{5,10})$/.exec(req.id);
    if (m) {
      mediaType = m[1] === "movie" ? "movie" : "tv";
      imdbId = m[2]!;
    } else if (/^tt\d{5,10}$/.test(req.id)) {
      imdbId = req.id;
    }
  } else if (req.source === "tmdb") {
    const m = /^(movie|tv)-(\d+)$/.exec(req.id);
    if (m) {
      mediaType = m[1] === "movie" ? "movie" : "tv";
      tmdbId = m[2]!;
    }
  } else if (req.source === "tvmaze") {
    mediaType = "tv";
  }

  return { imdbId, tmdbId, mediaType };
}

/** Stream resolver for cartoons, movies, and series. */
export const mediaStreamResolver: StreamResolver = {
  name: "media-stream",
  async resolve(req) {
    const isAnimeDownloadFallback =
      req.source === "anilist" && Boolean(req.forDownload && req.audio !== "dub");
    if (req.source === "anilist" && !isAnimeDownloadFallback) return null;
    const extracted = extractImdbAndTmdb(req);
    let imdbId = extracted.imdbId;
    const { tmdbId } = extracted;
    const mediaType: "movie" | "tv" = isAnimeDownloadFallback
      ? (req.mediaType ?? "tv")
      : extracted.mediaType;

    if (!imdbId && !tmdbId && req.source === "tvmaze") {
      try {
        const { fetchShowDetail } = await import("@/lib/catalog/tvmaze");
        const detail = await fetchShowDetail(req.id);
        imdbId = detail.imdbId ?? null;
      } catch {
        /* ignore */
      }
    }

    const fallbackTitle = req.title || req.englishTitle || req.romajiTitle || null;
    if (!imdbId && !tmdbId && !fallbackTitle) return null;

    const { getMediaStream } = await import("./media.functions");
    const result = await getMediaStream({
      data: {
        mediaType,
        imdbId,
        tmdbId,
        title: fallbackTitle,
        year: req.year ?? null,
        season: req.season ?? 1,
        episode: req.episode,
        lang: req.lang ?? siteLanguage.get(),
        ...(isAnimeDownloadFallback
          ? { section: "anime" }
          : req.section
            ? { section: req.section }
            : {}),
      },
    });
    if (!result.ok || !result.streamUrl) return null;
    return {
      url: result.streamUrl,
      type: result.type,
      provider: result.provider || "SHADOW Stream",
      isDemo: false,
      subtitles: result.subtitles,
      ...(result.sources?.length ? { sources: result.sources } : {}),
    };
  },
};

export function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const RESOLVER_BASE = (() => {
  try {
    return (import.meta.env as Record<string, string | undefined> | undefined)?.[
      "VITE_STREAM_RESOLVER_URL"
    ];
  } catch {
    return undefined;
  }
})();

/** True only when a real stream source is configured. */
export const hasStreamSource = Boolean(RESOLVER_BASE);

/** True when the given item source can resolve a downloadable/playable stream. */
export function canStreamSource(source?: Source): boolean {
  return (
    source === "anilist" ||
    source === "cinemeta" ||
    source === "tmdb" ||
    source === "tvmaze" ||
    hasStreamSource
  );
}

/** Dedicated AnimeHeaven resolver for "Sub + Subtitles" browser-direct downloads. */
export const animeHeavenResolver: StreamResolver = {
  name: "animeheaven",
  async resolve(req) {
    let targetAnilistId = req.anilistId ?? (req.source === "anilist" ? req.id : null);
    if (!targetAnilistId && req.isAnime) {
      const { resolveAniListIdForItem } = await import("@/lib/catalog/anime-bridge");
      targetAnilistId = await resolveAniListIdForItem({
        source: req.source,
        id: req.id,
        title: req.title,
        englishTitle: req.englishTitle,
        romajiTitle: req.romajiTitle,
        imdbId: req.imdbId,
        tmdbId: req.tmdbId,
      }).catch(() => null);
    }

    const validAnilistId =
      targetAnilistId && /^\d+$/.test(targetAnilistId) ? targetAnilistId : null;
    let resolvedEpisode = req.episode;
    let resolvedAnilistId = validAnilistId;
    let malId = req.malId ?? null;
    let resolvedTitle = req.title;
    let englishTitle = req.englishTitle ?? null;
    let romajiTitle = req.romajiTitle ?? null;

    if (resolvedAnilistId) {
      const continuousEpisode = await resolveContinuousAnimeEpisode(req);
      const { resolveAnimeSeasonTarget } = await import("@/lib/catalog/anime-bridge");
      const target = await resolveAnimeSeasonTarget({
        source: req.source,
        canonicalAnilistId: resolvedAnilistId,
        season: req.season,
        episode: req.episode,
        mediaType: req.mediaType,
        malId: req.malId,
        title: req.title,
        englishTitle: req.englishTitle,
        romajiTitle: req.romajiTitle,
        continuousEpisode,
      });
      resolvedAnilistId = target.anilistId;
      resolvedEpisode = target.episode;
      malId = target.malId ?? malId;
      resolvedTitle = target.title ?? resolvedTitle;
      englishTitle = target.englishTitle ?? englishTitle;
      romajiTitle = target.romajiTitle ?? romajiTitle;
    }

    const { getAnimeHeavenDownloadStream } = await import("./animeheaven.functions");
    const result = await getAnimeHeavenDownloadStream({
      data: {
        anilistId: resolvedAnilistId,
        malId,
        imdbId: req.imdbId ?? null,
        episode: resolvedEpisode,
        season: req.season ?? 1,
        lang: req.lang ?? siteLanguage.get(),
        isMovie: req.mediaType === "movie",
        title: resolvedTitle,
        englishTitle,
        romajiTitle,
      },
    });

    if (!result.ok || !result.streamUrl) {
      throw new AnimeHeavenUnavailableError(
        result.error || "AnimeHeaven source is unavailable for this title.",
      );
    }

    return {
      url: result.streamUrl,
      type: result.type,
      provider: result.provider || "AnimeHeaven",
      isDemo: false,
      browserDirect: true,
      ...(result.headers ? { headers: result.headers } : {}),
      subtitles: result.subtitles ?? [],
    };
  },
};

function isAnimeStreamRequest(req: StreamRequest): boolean {
  return Boolean(
    req.isAnime || req.source === "anilist" || req.anilistId || req.section === "anime",
  );
}

function configuredResolvers(req: StreamRequest): StreamResolver[] {
  const isAnimeReq = isAnimeStreamRequest(req);
  if (req.downloadMode === "sub-subs" && isAnimeReq) {
    return [animeHeavenResolver];
  }
  const list: StreamResolver[] = [];
  if (isAnimeReq) {
    list.push(aniLastResolver);
  }
  if (req.source !== "anilist" || (req.forDownload && req.audio !== "dub")) {
    list.push(mediaStreamResolver);
  }
  if (RESOLVER_BASE) list.push(endpointResolver(RESOLVER_BASE));
  return list;
}

/** Tries each resolver in order; the first `{url, type}` wins. */
export async function resolveStream(
  req: StreamRequest,
  resolvers?: StreamResolver[],
): Promise<ResolvedStream> {
  const isAnimeReq = isAnimeStreamRequest(req);
  const forceAnimeHeaven = req.downloadMode === "sub-subs" && isAnimeReq;
  if (!forceAnimeHeaven && req.preferredStream?.url) {
    return req.preferredStream;
  }
  const activeResolvers = resolvers ?? configuredResolvers(req);
  let lastError: unknown = null;
  for (const r of activeResolvers) {
    try {
      const out = await r.resolve(req);
      if (out) return out;
    } catch (error) {
      lastError = error;
      if (error instanceof AnimeHeavenUnavailableError) {
        throw error;
      }
      console.warn(`Stream resolver "${r.name}" failed`, error);
    }
  }
  if (forceAnimeHeaven) {
    throw lastError instanceof AnimeHeavenUnavailableError
      ? lastError
      : new AnimeHeavenUnavailableError("AnimeHeaven source is unavailable for this title.");
  }
  throw new Error(
    isAnimeReq
      ? "No downloadable stream is available for this title yet."
      : "Offline download unavailable for this server — try another server",
  );
}
