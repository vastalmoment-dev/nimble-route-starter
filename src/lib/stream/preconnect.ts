import type { QueryClient } from "@tanstack/react-query";
import { detailQuery } from "@/lib/catalog";
import { isAnimeItem } from "@/lib/catalog/anime-bridge";
import type { MediaItem } from "@/lib/catalog/types";
import type { SiteLanguage } from "@/lib/i18n/language";
import { preloadChunk } from "@/lib/preload-chunks";
import { getAniLastAnimeStream } from "@/lib/stream/anilast.functions";
import { getMediaStream } from "@/lib/stream/media.functions";
import type { AudioOption } from "@/lib/stream/resolver";

export const CORE_MEDIA_ORIGINS = [
  "https://graphql.anilist.co",
  "https://v3-cinemeta.strem.io",
  "https://api.tvmaze.com",
  "https://image.tmdb.org",
  "https://images.metahub.space",
  "https://s4.anilist.co",
  "https://vidlink.pro",
  "https://vidfast.pro",
  "https://vidcore.io",
] as const;

const preconnectedOrigins = new Set<string>();
const prefetchedMetadataKeys = new Set<string>();

function normalizeOrigin(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  try {
    const parsed = new URL(rawUrl, "https://shadow.local");
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.hostname === "shadow.local") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Injects idempotent <link rel="preconnect"> and <link rel="dns-prefetch"> hints
 * for media CDN and API origins so TLS/DNS handshakes finish before player mount.
 */
export function preconnectOrigin(rawUrl: string | null | undefined): boolean {
  if (typeof document === "undefined" || !document.head) return false;
  const origin = normalizeOrigin(rawUrl);
  if (!origin || preconnectedOrigins.has(origin)) return false;
  preconnectedOrigins.add(origin);

  const preconnect = document.createElement("link");
  preconnect.rel = "preconnect";
  preconnect.href = origin;
  preconnect.crossOrigin = "anonymous";
  document.head.appendChild(preconnect);

  const dns = document.createElement("link");
  dns.rel = "dns-prefetch";
  dns.href = origin;
  document.head.appendChild(dns);

  return true;
}

export function preconnectMediaOriginsForItem(
  item?: Pick<MediaItem, "poster" | "posterHd" | "backdrop" | "videoStreamUrl"> | null,
): void {
  for (const origin of CORE_MEDIA_ORIGINS) {
    preconnectOrigin(origin);
  }
  if (item) {
    preconnectOrigin(item.poster);
    preconnectOrigin(item.posterHd);
    preconnectOrigin(item.backdrop);
    preconnectOrigin(item.videoStreamUrl);
  }
}

export function resetPreconnectCache(): void {
  preconnectedOrigins.clear();
  prefetchedMetadataKeys.clear();
}

function isTestMode(): boolean {
  try {
    return (import.meta.env as Record<string, unknown> | undefined)?.["MODE"] === "test";
  } catch {
    return false;
  }
}

/**
 * Warms chunk bundle + origin TLS connections + browser-direct metadata on pointer/hover intent,
 * and prefetches stream resolution metadata cleanly on direct play intent (tap/pointerdown/play focus).
 */
export function prefetchPlayIntentMetadata(opts: {
  item: MediaItem;
  queryClient?: QueryClient | undefined;
  lang: SiteLanguage;
  season?: number | undefined;
  episode?: number | undefined;
  audio?: AudioOption | undefined;
  includeStream?: boolean | undefined;
  forceInTest?: boolean | undefined;
}): void {
  const {
    item,
    queryClient,
    lang,
    season = 1,
    episode = 1,
    audio = "sub",
    includeStream = false,
    forceInTest = false,
  } = opts;

  preloadChunk("/watch", forceInTest ? { force: true } : undefined);
  preconnectMediaOriginsForItem(item);

  if (isTestMode() && !forceInTest) return;

  const isAnime = item.source === "anilist" || isAnimeItem(item);

  if (queryClient) {
    // Only prefetch browser-direct detail sources automatically (anilist, cinemeta, tvmaze).
    if (item.source !== "tmdb" || includeStream) {
      void queryClient.prefetchQuery(detailQuery(item.source, item.id, lang)).catch(() => {});
    }

    if (includeStream && !item.videoStreamUrl) {
      const streamKey = `${item.source}:${item.id}:${season}:${episode}:${audio}:${lang}`;
      if (!prefetchedMetadataKeys.has(streamKey)) {
        prefetchedMetadataKeys.add(streamKey);
        if (item.source === "anilist") {
          void queryClient
            .prefetchQuery({
              queryKey: [
                "anime-stream",
                item.id,
                item.malId ?? null,
                season,
                episode,
                audio,
                lang,
                item.mediaType ?? null,
                item.synonyms?.join("|") ?? null,
              ],
              queryFn: () =>
                getAniLastAnimeStream({
                  data: {
                    anilistId: item.id,
                    malId: item.malId ?? null,
                    episode,
                    audio,
                    lang,
                    isMovie: item.mediaType === "movie",
                    title: item.title,
                    englishTitle: item.englishTitle ?? null,
                    romajiTitle: item.romajiTitle ?? null,
                    synonyms: item.synonyms ?? null,
                  },
                }),
              staleTime: 1000 * 60 * 5,
            })
            .catch(() => {
              prefetchedMetadataKeys.delete(streamKey);
            });
        } else if (
          !isAnime &&
          item.section !== "cartoons" &&
          (item.genres?.length ?? 0) > 0 &&
          Boolean(item.language)
        ) {
          const mediaType = item.mediaType ?? (item.source === "tvmaze" ? "tv" : "movie");
          const rawImdb = item.imdbId ?? item.id.match(/(tt\d{5,10})/)?.[1] ?? null;
          const rawTmdb =
            item.tmdbId ?? (item.source === "tmdb" ? item.id.replace(/^(movie|tv)-/, "") : null);
          const rawTvmaze = item.source === "tvmaze" && /^\d{1,10}$/.test(item.id) ? item.id : null;
          if (rawImdb || rawTmdb || rawTvmaze || item.title) {
            void queryClient
              .prefetchQuery({
                queryKey: [
                  "media-stream",
                  item.source,
                  item.id,
                  mediaType,
                  mediaType === "movie" ? 1 : season,
                  mediaType === "movie" ? 1 : episode,
                  rawImdb,
                  rawTmdb,
                  rawTvmaze,
                  item.title ?? null,
                  item.year ?? null,
                  item.section ?? null,
                  lang,
                ],
                queryFn: () =>
                  getMediaStream({
                    data: {
                      mediaType,
                      imdbId: rawImdb,
                      tmdbId: rawTmdb,
                      tvmazeId: rawTvmaze,
                      title: item.title ?? null,
                      year: item.year ?? null,
                      section: item.section ?? null,
                      season: mediaType === "movie" ? 1 : season,
                      episode: mediaType === "movie" ? 1 : episode,
                      lang,
                    },
                  }),
                staleTime: 1000 * 60 * 5,
              })
              .catch(() => {
                prefetchedMetadataKeys.delete(streamKey);
              });
          }
        }
      }
    }
  }
}
