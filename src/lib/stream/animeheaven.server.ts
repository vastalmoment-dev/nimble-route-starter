import { z } from "zod";
import { buildUniqueTitleQueries } from "./anime-en";
import {
  fetchAnimeExternalIds,
  fetchEnglishOpenSubtitles,
  fetchFrenchOpenSubtitles,
} from "./anime-fr";
import { inferStreamType, type StreamType, type SubtitleTrack } from "./resolver";

const ANIMEHEAVEN_ORIGIN = "https://animeheaven.me";
const ANILAST_ORIGIN = "https://anilast.xyz";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MIN_FULL_MP4_BYTES = 2_000_000;

export const AnimeHeavenInputSchema = z.object({
  anilistId: z.string().regex(/^\d+$/).nullable().optional(),
  malId: z.number().int().positive().nullable().optional(),
  imdbId: z.string().max(32).nullable().optional(),
  episode: z.number().int().min(1).max(5000),
  season: z.number().int().min(1).max(100).optional(),
  lang: z.enum(["en", "fr"]).default("en"),
  isMovie: z.boolean().optional(),
  title: z.string().max(300).nullable().optional(),
  englishTitle: z.string().max(300).nullable().optional(),
  romajiTitle: z.string().max(300).nullable().optional(),
});

export type AnimeHeavenInput = z.infer<typeof AnimeHeavenInputSchema>;

export interface AnimeHeavenStreamResult {
  ok: boolean;
  streamUrl: string | null;
  type: StreamType;
  provider: string;
  browserDirect: boolean;
  headers?: Record<string, string> | undefined;
  subtitles: SubtitleTrack[];
  error?: string | undefined;
}

function normalizeTitle(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’`]/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const TITLE_STOP_WORDS = new Set([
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
  "no",
  "wa",
  "ga",
  "ni",
  "wo",
  "de",
]);

function scoreAnimeHeavenTitle(candidate: string, queries: string[], isMovie?: boolean): number {
  const normCand = normalizeTitle(candidate);
  if (!normCand) return 0;
  const cFlat = normCand.replace(/\s+/g, "");
  let best = 0;

  for (const q of queries) {
    const normQ = normalizeTitle(q);
    if (!normQ) continue;
    if (normCand === normQ) {
      best = Math.max(best, 1000);
      continue;
    }
    const qFlat = normQ.replace(/\s+/g, "");
    if (cFlat === qFlat && cFlat.length >= 3) {
      best = Math.max(best, 950);
      continue;
    }
    const rawQWords = normQ.split(" ").filter((w) => w.length > 1);
    const rawCWords = normCand.split(" ").filter((w) => w.length > 1);
    if (!rawQWords.length || !rawCWords.length) continue;

    const qMeaningful = rawQWords.filter((w) => !TITLE_STOP_WORDS.has(w));
    const cMeaningful = rawCWords.filter((w) => !TITLE_STOP_WORDS.has(w));
    const qWords = qMeaningful.length > 0 ? qMeaningful : rawQWords;
    const cWords = cMeaningful.length > 0 ? cMeaningful : rawCWords;

    const matches = qWords.filter((w) => cWords.includes(w)).length;
    if (matches === 0) continue;

    const flatBonus =
      cFlat.length >= 4 &&
      qFlat.length >= 4 &&
      (cFlat.includes(qFlat) || qFlat.includes(cFlat)) &&
      Math.min(cFlat.length, qFlat.length) / Math.max(cFlat.length, qFlat.length) >= 0.7
        ? 400
        : 0;
    if (qWords.length >= 2 && (cWords.length < 2 || matches < 2) && flatBonus === 0) {
      continue;
    }
    const ratio = matches / Math.max(qWords.length, cWords.length);
    const prefixBonus =
      (normCand.startsWith(normQ) || normQ.startsWith(normCand)) && ratio >= 0.45 ? 120 : 0;
    const score = Math.round(ratio * 500) + prefixBonus + flatBonus;
    if (score > best) best = score;
  }

  const isMovieHit = /\b(movie|film)\b/i.test(normCand);
  if (isMovie && isMovieHit) best += 80;
  if (!isMovie && isMovieHit) best -= 180;
  if (
    /\b(ova|special|recap|chibi|mini)\b/i.test(normCand) &&
    !queries.some((q) => /\b(ova|special|recap|chibi|mini)\b/i.test(q))
  ) {
    best -= 200;
  }
  return best;
}

function parseContentRangeTotal(header: string | null): number | null {
  if (!header) return null;
  const m = /\/(\d+)\s*$/.exec(header.trim());
  if (!m?.[1]) return null;
  const total = Number(m[1]);
  return Number.isFinite(total) ? total : null;
}

async function isPlayableDirectMedia(rawUrl: string): Promise<boolean> {
  if (!/^https?:\/\//i.test(rawUrl)) return false;
  if (inferStreamType(rawUrl) === "hls") return true;

  const probe = (method: "HEAD" | "GET", range?: string) =>
    fetch(rawUrl, {
      method,
      headers: {
        "User-Agent": BROWSER_UA,
        Referer: `${ANIMEHEAVEN_ORIGIN}/`,
        Accept: "*/*",
        ...(range ? { Range: range } : {}),
      },
      redirect: "follow",
      signal: AbortSignal.timeout(4500),
    });

  try {
    let res = await probe("GET", "bytes=0-0");
    if (!res.ok && res.status !== 206) {
      res = await probe("HEAD");
    }
    if (!res.ok && res.status !== 206) return false;
    const ct = (res.headers.get("content-type") ?? "").toLowerCase();
    if (ct.includes("text/html")) return false;
    const total =
      parseContentRangeTotal(res.headers.get("content-range")) ??
      Number(res.headers.get("content-length") ?? 0);
    if (Number.isFinite(total) && total > 0 && total < MIN_FULL_MP4_BYTES) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function toAbsoluteUrl(raw: string, base: string): string | null {
  try {
    const abs = new URL(raw.trim(), base).toString();
    return /^https?:\/\//i.test(abs) ? abs : null;
  } catch {
    return null;
  }
}

function extractMediaFromEpisodeHtml(
  html: string,
  pageUrl: string,
): { mediaUrls: string[]; subtitles: SubtitleTrack[] } {
  const mediaUrls: string[] = [];
  const seenMedia = new Set<string>();
  const pushMedia = (raw: string | undefined) => {
    if (!raw) return;
    const abs = toAbsoluteUrl(raw.replace(/\\\//g, "/"), pageUrl);
    if (!abs || seenMedia.has(abs)) return;
    if (/\/(?:trailer|preview|ad|promo)\b/i.test(abs)) return;
    if (/\.(?:mp4|m3u8)(?:[?#]|$)/i.test(abs) || /\/(?:stream|video|watch)\b/i.test(abs)) {
      seenMedia.add(abs);
      mediaUrls.push(abs);
    }
  };

  for (const m of html.matchAll(/<source\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)) {
    pushMedia(m[1]);
  }
  for (const m of html.matchAll(/<video\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)) {
    pushMedia(m[1]);
  }
  for (const m of html.matchAll(/https?:\/\/[^"'\\<>\s]+\.(?:mp4|m3u8)(?:\?[^"'\\<>\s]*)?/gi)) {
    pushMedia(m[0]);
  }

  const subtitles: SubtitleTrack[] = [];
  const seenSub = new Set<string>();
  for (const m of html.matchAll(/<track\b([^>]*)>/gi)) {
    const attrs = m[1] ?? "";
    const src = /\bsrc=["']([^"']+)["']/i.exec(attrs)?.[1];
    if (!src) continue;
    const abs = toAbsoluteUrl(src, pageUrl);
    if (!abs || seenSub.has(abs)) continue;
    const kind = /\bkind=["']([^"']+)["']/i.exec(attrs)?.[1]?.toLowerCase() ?? "subtitles";
    if (kind === "metadata" || kind === "chapters") continue;
    const srclang = /\bsrclang=["']([^"']+)["']/i.exec(attrs)?.[1]?.trim() || "en";
    const label = /\blabel=["']([^"']+)["']/i.exec(attrs)?.[1]?.trim() || "English";
    if (/thumb|sprite/i.test(`${label} ${abs}`)) continue;
    seenSub.add(abs);
    subtitles.push({ url: abs, lang: srclang, label });
  }

  // Prioritize .mp4 downloads ahead of .m3u8 streams when both are available
  mediaUrls.sort((a, b) => {
    const aMp4 = inferStreamType(a) === "mp4" ? 1 : 0;
    const bMp4 = inferStreamType(b) === "mp4" ? 1 : 0;
    return bMp4 - aMp4;
  });

  return { mediaUrls, subtitles };
}

async function resolveDirectFromAnimeHeavenSite(
  queries: string[],
  params: AnimeHeavenInput,
): Promise<{
  streamUrl: string;
  type: StreamType;
  subtitles: SubtitleTrack[];
} | null> {
  try {
    const searchHits: { href: string; title: string; score: number }[] = [];
    const seenHref = new Set<string>();

    for (const q of queries.slice(0, 2)) {
      const searchUrl = `${ANIMEHEAVEN_ORIGIN}/search.php?s=${encodeURIComponent(q)}`;
      const res = await fetch(searchUrl, {
        headers: {
          "User-Agent": BROWSER_UA,
          Referer: `${ANIMEHEAVEN_ORIGIN}/`,
          Accept: "text/html,application/xhtml+xml",
        },
        signal: AbortSignal.timeout(4500),
      }).catch(() => null);
      if (!res?.ok) continue;
      const html = await res.text();

      for (const m of html.matchAll(
        /<a\b([^>]*\bhref=["']([^"']*anime\.php\?[^"']+)["'][^>]*)>([\s\S]*?)<\/a>/gi,
      )) {
        const attrs = m[1] ?? "";
        const href = m[2] ?? "";
        if (!href || seenHref.has(href)) continue;
        const innerText = (m[3] ?? "")
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        const altTitle =
          /\b(?:title|alt)=["']([^"']+)["']/i.exec(attrs)?.[1] ??
          /\balt=["']([^"']+)["']/i.exec(m[3] ?? "")?.[1] ??
          "";
        const candidateTitle = innerText || altTitle;
        if (candidateTitle.length < 2) continue;
        seenHref.add(href);
        const score = scoreAnimeHeavenTitle(candidateTitle, queries, params.isMovie);
        searchHits.push({ href, title: candidateTitle, score });
      }
      if (searchHits.some((h) => h.score >= 850)) break;
    }

    searchHits.sort((a, b) => b.score - a.score);
    const best = searchHits[0];
    if (!best || best.score < 160) return null;

    const animeUrl = toAbsoluteUrl(best.href, `${ANIMEHEAVEN_ORIGIN}/`);
    if (!animeUrl) return null;

    const animeRes = await fetch(animeUrl, {
      headers: {
        "User-Agent": BROWSER_UA,
        Referer: `${ANIMEHEAVEN_ORIGIN}/`,
        Accept: "text/html,application/xhtml+xml",
      },
      signal: AbortSignal.timeout(4500),
    }).catch(() => null);
    if (!animeRes?.ok) return null;
    const animeHtml = await animeRes.text();

    // Match episode links (<a href="gate.php..."> or onclick="gate('...')" or episode.php)
    const episodeCandidates: {
      epNum: number;
      gateKey?: string;
      href?: string;
    }[] = [];

    for (const m of animeHtml.matchAll(
      /<(?:a|div|button)\b([^>]*)>([\s\S]*?)<\/(?:a|div|button)>/gi,
    )) {
      const attrs = m[1] ?? "";
      const inner = (m[2] ?? "")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      const gateKey = /\bgate\(["']([^"']+)["']\)/i.exec(attrs)?.[1];
      const href = /\bhref=["']([^"']*(?:gate|episode|watch)\.php[^"']*)["']/i.exec(attrs)?.[1];
      if (!gateKey && !href) continue;

      const dataEp = /\bdata-ep(?:isode)?=["'](\d+)["']/i.exec(attrs)?.[1];
      const innerNum =
        /\b(?:ep(?:isode)?|watch)\s*0*(\d+)\b/i.exec(inner)?.[1] ??
        /^\s*0*(\d+)\s*$/.exec(inner)?.[1];
      const epNum = Number(dataEp ?? innerNum ?? NaN);
      if (Number.isFinite(epNum)) {
        episodeCandidates.push({
          epNum,
          ...(gateKey ? { gateKey } : {}),
          ...(href ? { href } : {}),
        });
      }
    }

    const pickedEp =
      episodeCandidates.find((c) => c.epNum === params.episode) ??
      (params.isMovie && params.episode === 1 && episodeCandidates.length === 1
        ? episodeCandidates[0]
        : undefined);
    if (!pickedEp) return null;

    const gateUrl = pickedEp.href
      ? toAbsoluteUrl(pickedEp.href, animeUrl)
      : `${ANIMEHEAVEN_ORIGIN}/gate.php`;
    if (!gateUrl) return null;

    const epRes = await fetch(gateUrl, {
      headers: {
        "User-Agent": BROWSER_UA,
        Referer: animeUrl,
        Accept: "text/html,application/xhtml+xml",
        ...(pickedEp.gateKey ? { Cookie: `key=${pickedEp.gateKey}` } : {}),
      },
      signal: AbortSignal.timeout(4500),
    }).catch(() => null);
    if (!epRes?.ok) return null;
    const epHtml = await epRes.text();

    const { mediaUrls, subtitles } = extractMediaFromEpisodeHtml(epHtml, gateUrl);
    for (const candidateUrl of mediaUrls) {
      const ok = await isPlayableDirectMedia(candidateUrl);
      if (!ok) continue;
      return {
        streamUrl: candidateUrl,
        type: inferStreamType(candidateUrl),
        subtitles,
      };
    }

    return null;
  } catch {
    return null;
  }
}

async function resolveFromAniLastAnimeHeavenOnly(params: AnimeHeavenInput): Promise<{
  streamUrl: string;
  type: StreamType;
  subtitles: SubtitleTrack[];
} | null> {
  const lookupIds = [
    ...(params.malId && params.malId > 0 ? [params.malId] : []),
    ...(params.anilistId && /^\d+$/.test(params.anilistId) ? [params.anilistId] : []),
  ];
  if (!lookupIds.length) return null;

  for (const lookupId of lookupIds) {
    try {
      const qs = new URLSearchParams({ lang: "sub" });
      if (params.anilistId) qs.set("anilistId", params.anilistId);
      if (params.title) qs.set("title", params.title);
      if (params.englishTitle) qs.set("englishTitle", params.englishTitle);
      if (params.romajiTitle) qs.set("romajiTitle", params.romajiTitle);

      const res = await fetch(
        `${ANILAST_ORIGIN}/api/anime/stream/${lookupId}/${params.episode}?${qs.toString()}`,
        {
          headers: {
            "User-Agent": BROWSER_UA,
            Referer: `${ANILAST_ORIGIN}/`,
            Origin: ANILAST_ORIGIN,
            Accept: "application/json",
          },
          signal: AbortSignal.timeout(4500),
        },
      );
      if (!res.ok) continue;
      const hit = (await res.json()) as {
        provider?: string;
        type?: string;
        url?: string;
        subtitles?: { url?: string; lang?: string; label?: string }[];
      };
      if (!hit.url) continue;

      const isAnimeHeavenHit =
        /animeheaven/i.test(hit.provider ?? "") || /animeheaven/i.test(hit.url);
      if (!isAnimeHeavenHit) continue;

      // Never proxy full video files through media-proxy; require direct HTTPS media URL
      let directUrl = hit.url;
      if (directUrl.startsWith("/api/proxy/") && /[?&]url=/i.test(directUrl)) {
        try {
          const unwrapped = new URL(directUrl, ANILAST_ORIGIN).searchParams.get("url");
          if (unwrapped && /^https?:\/\//i.test(unwrapped)) {
            directUrl = unwrapped;
          }
        } catch {
          /* ignore invalid url */
        }
      }
      if (!/^https?:\/\//i.test(directUrl)) continue;

      const playable = await isPlayableDirectMedia(directUrl);
      if (!playable) continue;

      const subtitles: SubtitleTrack[] = (hit.subtitles ?? [])
        .filter((s): s is { url: string; lang?: string; label?: string } =>
          Boolean(s.url && /^https?:\/\//i.test(s.url) && !/thumb|sprite/i.test(s.label ?? s.url)),
        )
        .map((s) => ({
          url: s.url,
          lang: s.lang ?? "en",
          label: s.label ?? "English",
        }));

      return {
        streamUrl: directUrl,
        type: inferStreamType(directUrl, hit.type),
        subtitles,
      };
    } catch {
      /* try next lookup id */
    }
  }
  return null;
}

export async function resolveAnimeHeavenStream(
  rawInput: AnimeHeavenInput,
): Promise<AnimeHeavenStreamResult> {
  const params = AnimeHeavenInputSchema.parse(rawInput);
  const queries = buildUniqueTitleQueries([params.title, params.englishTitle, params.romajiTitle]);

  const extPromise = params.anilistId
    ? fetchAnimeExternalIds(params.anilistId).catch(() => null)
    : Promise.resolve(null);

  const [siteHit, apiHit, ext] = await Promise.all([
    queries.length > 0 ? resolveDirectFromAnimeHeavenSite(queries, params) : Promise.resolve(null),
    resolveFromAniLastAnimeHeavenOnly(params),
    extPromise,
  ]);

  const chosen = siteHit ?? apiHit;
  if (!chosen?.streamUrl) {
    return {
      ok: false,
      streamUrl: null,
      type: "mp4",
      provider: "AnimeHeaven",
      browserDirect: true,
      subtitles: [],
      error: "AnimeHeaven source is unavailable for this title.",
    };
  }

  let subtitles = [...chosen.subtitles];
  if (subtitles.length === 0) {
    const imdbId = params.imdbId || ext?.imdbId || null;
    if (imdbId) {
      const subArgs = {
        imdbId,
        episode: params.episode,
        season: params.season ?? 1,
        isMovie: Boolean(params.isMovie || ext?.isMovie),
      };
      if (params.lang === "fr") {
        const [frSubs, enSubs] = await Promise.all([
          fetchFrenchOpenSubtitles(subArgs).catch(() => []),
          fetchEnglishOpenSubtitles(subArgs).catch(() => []),
        ]);
        subtitles = [...frSubs, ...enSubs];
      } else {
        subtitles = await fetchEnglishOpenSubtitles(subArgs).catch(() => []);
      }
    }
  }

  return {
    ok: true,
    streamUrl: chosen.streamUrl,
    type: chosen.type,
    provider: "AnimeHeaven",
    browserDirect: true,
    headers: { Referer: `${ANIMEHEAVEN_ORIGIN}/` },
    subtitles,
  };
}
