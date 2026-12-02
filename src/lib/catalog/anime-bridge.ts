import { cachedAsync } from "@/lib/cache/client-cache";
import { fetchAnimeDetail, searchAnime } from "./anilist";
import type { MediaItem, Source } from "./types";

const BRIDGE_CACHE_TTL_MS = 1000 * 60 * 60 * 6;

export function normalizeAnimeTitle(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s*\(\d{4}\)\s*$/g, "")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isAnimeItem(
  item?: Partial<Pick<MediaItem, "source" | "section" | "genres" | "language">> | null,
): boolean {
  if (!item) return false;
  if (item.source === "anilist") return true;
  if (item.section === "anime") return true;
  const genres = (item.genres ?? []).map((g) => g.toLowerCase());
  if (genres.includes("anime")) return true;
  const langLower = (item.language ?? "").trim().toLowerCase();
  const isJapanese =
    langLower === "ja" ||
    langLower === "jp" ||
    langLower === "jpn" ||
    langLower.includes("japanese") ||
    langLower.includes("japonais");
  if (isJapanese && genres.some((g) => g.includes("animation"))) {
    return true;
  }
  return false;
}

function stripAnimeSubtitle(raw: string): string {
  return (
    raw
      .split(/[:\-–—]/)[0]
      ?.replace(/\s*\([^)]*\)\s*/g, " ")
      .trim() ?? ""
  );
}

function hasSpecialOrOvaMarker(raw: string): boolean {
  return /\b(ova|oad|ona|specials?|recap|jump\s*festa|chibi|mini|spinoff|spin-off|summary)\b/i.test(
    raw,
  );
}

/**
 * Collapses Cinemeta/TVMaze/TMDB duplicates of anime titles (such as Black Clover
 * or Noble Reincarnation) whenever the canonical AniList entry is present in the same result set.
 */
export function dedupeSearchAnimePriority(items: MediaItem[]): MediaItem[] {
  const anilistTitles = new Set<string>();
  const anilistColonBases = new Set<string>();
  const anilistEntries: { item: MediaItem; titles: string[] }[] = [];

  for (const item of items) {
    if (item.source !== "anilist") continue;
    const rawTitles = [
      item.title,
      item.englishTitle,
      item.romajiTitle,
      ...(item.synonyms ?? []),
    ].filter((t): t is string => typeof t === "string" && t.trim().length >= 2);
    anilistEntries.push({ item, titles: rawTitles });
    for (const t of rawTitles) {
      const norm = normalizeAnimeTitle(t);
      if (norm.length >= 2) anilistTitles.add(norm);
      const base = normalizeAnimeTitle(stripAnimeSubtitle(t));
      const baseWords = base.split(" ").filter((w) => w.length > 1);
      if (base && base !== norm && baseWords.length >= 2) {
        anilistColonBases.add(base);
      }
    }
  }

  const seenKeys = new Set<string>();
  const out: MediaItem[] = [];
  for (const item of items) {
    if (seenKeys.has(item.key)) continue;
    if (item.source !== "anilist") {
      const norm = normalizeAnimeTitle(item.title);
      if (norm && anilistTitles.has(norm)) {
        continue;
      }
      if (norm && anilistColonBases.has(norm)) {
        continue;
      }
      const wordCount = norm.split(" ").filter((w) => w.length > 1).length;
      if (wordCount >= 2) {
        const matchesAniEntry = anilistEntries.some(({ item: ani, titles }) => {
          if (ani.mediaType && item.mediaType && ani.mediaType !== item.mediaType) return false;
          return titles.some((t) => titleSimilarity(item.title, t) >= 0.85);
        });
        if (matchesAniEntry) continue;
      }
    }
    seenKeys.add(item.key);
    out.push(item);
  }
  return out;
}

const BRIDGE_STOP_WORDS = new Set([
  "the",
  "a",
  "an",
  "of",
  "in",
  "on",
  "to",
  "for",
  "and",
  "or",
  "by",
  "at",
  "with",
  "from",
  "so",
  "ill",
]);

function meaningfulWords(norm: string): string[] {
  const all = norm.split(" ").filter((w) => w.length > 1);
  const filtered = all.filter((w) => !BRIDGE_STOP_WORDS.has(w));
  return filtered.length > 0 ? filtered : all;
}

function titleSimilarity(a: string, b: string): number {
  const na = normalizeAnimeTitle(a);
  const nb = normalizeAnimeTitle(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ca = na.replace(/\s+/g, "");
  const cb = nb.replace(/\s+/g, "");
  if (ca === cb) return 1;

  // Guard against matching regular TV/movie entries with OVA/Special/Recap/Jump Festa entries.
  const specialMismatch = hasSpecialOrOvaMarker(a) !== hasSpecialOrOvaMarker(b);

  if (ca.length >= 4 && cb.length >= 4 && (ca.includes(cb) || cb.includes(ca))) {
    const lenRatio = Math.min(ca.length, cb.length) / Math.max(ca.length, cb.length);
    if (lenRatio >= 0.7 && !specialMismatch) return Math.max(0.85, lenRatio);
  }

  // Handle short titles vs full colon-subtitled titles (e.g. "Noble Reincarnation"
  // vs "Noble Reincarnation: Born Blessed, So I'll Obtain Ultimate Power") cleanly
  // across both EN and FR without matching unrelated 1-word homonyms.
  const aBase = normalizeAnimeTitle(stripAnimeSubtitle(a));
  const bBase = normalizeAnimeTitle(stripAnimeSubtitle(b));
  const aBaseWords = meaningfulWords(aBase);
  const bBaseWords = meaningfulWords(bBase);
  if (!specialMismatch && aBase === bBase && aBaseWords.length >= 2) {
    return 0.92;
  }

  const mwa = meaningfulWords(na);
  const mwb = meaningfulWords(nb);
  if (
    !specialMismatch &&
    ((mwa.length >= 2 && nb.startsWith(`${na} `)) || (mwb.length >= 2 && na.startsWith(`${nb} `)))
  ) {
    return 0.88;
  }

  const wa = new Set(na.split(" ").filter((w) => w.length > 1));
  const wb = new Set(nb.split(" ").filter((w) => w.length > 1));
  if (wa.size === 0 || wb.size === 0) return 0;
  let shared = 0;
  for (const w of wa) {
    if (wb.has(w)) shared++;
  }
  return shared / Math.max(wa.size, wb.size);
}

export async function resolveAniListIdForItem(params: {
  source: Source;
  id: string;
  title?: string | null | undefined;
  englishTitle?: string | null | undefined;
  romajiTitle?: string | null | undefined;
  imdbId?: string | null | undefined;
  tmdbId?: string | null | undefined;
}): Promise<string | null> {
  if (params.source === "anilist" && /^\d+$/.test(params.id)) {
    return params.id;
  }

  const imdb =
    params.imdbId ??
    (/^(movie|series)-(tt\d{5,10})$/.exec(params.id)?.[2] ||
      (/^tt\d{5,10}$/.test(params.id) ? params.id : null));
  const tmdb =
    params.tmdbId ??
    (params.source === "tmdb"
      ? (/^(movie|tv)-(\d{1,10})$/.exec(params.id)?.[2] ??
        (/^\d{1,10}$/.test(params.id) ? params.id : null))
      : null);
  const cleanTitle = (params.englishTitle || params.title || "").trim();
  const altTitle = (params.romajiTitle || params.title || "").trim();
  if (!imdb && !tmdb && cleanTitle.length < 2 && altTitle.length < 2) return null;

  return cachedAsync<string | null>(
    `anime-bridge:v2:${params.source}:${params.id}:${imdb ?? ""}:${tmdb ?? ""}:${cleanTitle.toLowerCase()}`,
    BRIDGE_CACHE_TTL_MS,
    async () => {
      const mappingQueries: string[] = [];
      if (imdb) {
        mappingQueries.push(`https://api.ani.zip/mappings?imdb_id=${encodeURIComponent(imdb)}`);
      }
      if (tmdb) {
        mappingQueries.push(`https://api.ani.zip/mappings?tmdb_id=${encodeURIComponent(tmdb)}`);
      }

      const candidateQueryTitles = [cleanTitle, altTitle].filter((t) => t.length >= 2);
      for (const mappingUrl of mappingQueries) {
        try {
          const res = await fetch(mappingUrl, {
            headers: { Accept: "application/json" },
            signal: AbortSignal.timeout(3500),
          });
          if (res.ok) {
            const json = (await res.json()) as {
              titles?: Record<string, string | null | undefined>;
              mappings?: { anilist_id?: string | number | null; type?: string | null };
            };
            const mapped = json.mappings?.anilist_id ? String(json.mappings.anilist_id) : null;
            const mappedType = (json.mappings?.type ?? "").toUpperCase();
            const mappedTitles = Object.values(json.titles ?? {}).filter(
              (t): t is string => typeof t === "string" && t.trim().length > 0,
            );
            const titleMatches =
              candidateQueryTitles.length === 0 ||
              mappedTitles.length === 0 ||
              candidateQueryTitles.some((qt) =>
                mappedTitles.some((mt) => titleSimilarity(qt, mt) >= 0.75),
              );
            const isMismatchedOva =
              candidateQueryTitles.length > 0 &&
              (mappedType === "OVA" || mappedType === "SPECIAL") &&
              !titleMatches;
            if (mapped && /^\d+$/.test(mapped) && !isMismatchedOva && titleMatches) {
              return mapped;
            }
          }
        } catch {
          /* fall through to next mapping query or AniList title search */
        }
      }

      for (const queryTitle of candidateQueryTitles) {
        try {
          const scoreHits = (hits: Awaited<ReturnType<typeof searchAnime>>) =>
            hits
              .map((h) => ({
                id: h.id,
                score: Math.max(
                  titleSimilarity(queryTitle, h.title),
                  titleSimilarity(queryTitle, h.englishTitle ?? ""),
                  titleSimilarity(queryTitle, h.romajiTitle ?? ""),
                ),
              }))
              .sort((a, b) => b.score - a.score);

          let scored = scoreHits(await searchAnime(queryTitle, "en"));
          const collapsed = queryTitle.replace(/\s+/g, "");
          if (
            (!scored[0] || scored[0].score < 0.75) &&
            collapsed !== queryTitle &&
            collapsed.length >= 4
          ) {
            const altScored = scoreHits(await searchAnime(collapsed, "en"));
            if ((altScored[0]?.score ?? 0) > (scored[0]?.score ?? 0)) {
              scored = altScored;
            }
          }
          if (scored[0] && scored[0].score >= 0.75 && /^\d+$/.test(scored[0].id)) {
            return scored[0].id;
          }
        } catch {
          /* ignore lookup failures */
        }
      }

      return null;
    },
    { persist: "session" },
  );
}

export interface ResolvedAnimeSeasonTarget {
  anilistId: string;
  malId: number | null;
  episode: number;
  title?: string | null;
  englishTitle?: string | null;
  romajiTitle?: string | null;
}

/**
 * Maps multi-season Cinemeta/TVmaze anime lookups (e.g. Black Clover Season 2 Ep 1)
 * onto the matching released AniList sequel entry (e.g. AniList 195604 Ep 1) when one
 * exists, or falls back to continuous episode numbering when the franchise uses a single entry.
 */
export async function resolveAnimeSeasonTarget(params: {
  source: Source;
  canonicalAnilistId: string;
  season?: number | undefined;
  episode: number;
  mediaType?: "tv" | "movie" | undefined;
  malId?: number | null | undefined;
  title?: string | null | undefined;
  englishTitle?: string | null | undefined;
  romajiTitle?: string | null | undefined;
  continuousEpisode?: number | undefined;
}): Promise<ResolvedAnimeSeasonTarget> {
  const seasonNum = params.season ?? 1;
  const baseTarget: ResolvedAnimeSeasonTarget = {
    anilistId: params.canonicalAnilistId,
    malId: params.malId ?? null,
    episode: params.episode,
    title: params.title ?? null,
    englishTitle: params.englishTitle ?? null,
    romajiTitle: params.romajiTitle ?? null,
  };

  if (params.source === "anilist" || seasonNum <= 1 || params.mediaType === "movie") {
    return baseTarget;
  }

  try {
    const baseDetail = await fetchAnimeDetail(params.canonicalAnilistId, "en");
    const tvSequels = (baseDetail.relations ?? []).filter((rel) => {
      if (rel.mediaType === "movie") return false;
      const fmt = (rel.format ?? "").toUpperCase();
      if (fmt === "OVA" || fmt === "SPECIAL" || fmt === "MUSIC") return false;
      const status = (rel.status ?? "").toLowerCase();
      if (status === "not yet released" || status === "upcoming") return false;
      const relType = rel.relationType.toLowerCase();
      return relType.includes("sequel") || relType.includes("suite");
    });

    const targetRel = tvSequels[seasonNum - 2];
    if (targetRel && /^\d+$/.test(targetRel.id)) {
      let targetDetail: Awaited<ReturnType<typeof fetchAnimeDetail>> | null = null;
      try {
        targetDetail = await fetchAnimeDetail(targetRel.id, "en");
      } catch {
        /* use relation title if detail fetch fails */
      }
      return {
        anilistId: targetRel.id,
        malId: targetDetail?.malId ?? null,
        episode: params.episode,
        title: targetDetail?.title ?? targetRel.title,
        englishTitle: targetDetail?.englishTitle ?? null,
        romajiTitle: targetDetail?.romajiTitle ?? null,
      };
    }

    return {
      anilistId: params.canonicalAnilistId,
      malId: params.malId ?? baseDetail.malId ?? null,
      episode: params.continuousEpisode ?? params.episode,
      title: params.title ?? baseDetail.title,
      englishTitle: params.englishTitle ?? baseDetail.englishTitle ?? null,
      romajiTitle: params.romajiTitle ?? baseDetail.romajiTitle ?? null,
    };
  } catch {
    return {
      ...baseTarget,
      episode: params.continuousEpisode ?? params.episode,
    };
  }
}
