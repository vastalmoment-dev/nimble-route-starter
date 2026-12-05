import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import {
  extractDirectStreamsFromEmbeds,
  fetchFrenchOpenSubtitles,
  isDecoyOrSampleMediaUrl,
} from "./anime-fr";
import { filterAndRankEmbeds } from "./embed-probe";
import { signMediaProxyUrl } from "./media-proxy";
import type { StreamSource, StreamType, SubtitleTrack } from "./resolver";

const STREAM_ORIGIN = "https://vidsrc.buzz";
const FREMBED_ORIGIN = "https://frembed.one";
const FREMBED_REST_ORIGIN = "https://frembed.rest";
const FREMBED_COM_ORIGIN = "https://frembed.com";
const FREMBED_PICS_ORIGIN = "https://frembed.pics";
const FSAPI_ORIGIN = "https://fsapi.xyz";
const BINGEAPI_ORIGIN = "https://bingeapi.st";
const PRIMESRC_ORIGIN = "https://primesrc.me";
const VIDCORE_ORIGIN = "https://vidcore.io";
const VIDSRC_PM_ORIGIN = "https://vidsrc.pm";
const VIDFAST_ORIGIN = "https://vidfast.pro";
const VIDSRC_SU_ORIGIN = "https://vidsrc.su";
const VIDNEST_ORIGIN = "https://vidnest.fun";
const VIDLINK_ORIGIN = "https://vidlink.pro";

const STREAM_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Referer: `${STREAM_ORIGIN}/`,
  Origin: STREAM_ORIGIN,
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "none",
};

export interface EmbedFallback {
  label: string;
  url: string;
  available?: boolean;
}

export interface MediaStreamResult {
  ok: boolean;
  streamUrl: string | null;
  type: StreamType;
  provider: string;
  subtitles: SubtitleTrack[];
  embedUrl: string | null;
  sources?: StreamSource[];
  embedFallbacks?: EmbedFallback[];
  hasFrenchAudio?: boolean;
  titleUnavailable?: boolean;
  error?: string;
}

const MediaStreamInputSchema = z.object({
  mediaType: z.enum(["movie", "tv"]),
  imdbId: z
    .string()
    .regex(/^tt\d{5,10}$/)
    .nullable()
    .optional(),
  tmdbId: z
    .string()
    .regex(/^\d{1,10}$/)
    .nullable()
    .optional(),
  tvmazeId: z
    .string()
    .regex(/^\d{1,10}$/)
    .nullable()
    .optional(),
  title: z.string().max(300).nullable().optional(),
  year: z.number().int().min(1900).max(2100).nullable().optional(),
  season: z.number().int().min(1).max(100).default(1),
  episode: z.number().int().min(1).max(2000).default(1),
  lang: z.enum(["en", "fr"]).default("en"),
  section: z.string().max(40).nullable().optional(),
});

interface EmbeddedQ {
  t?: string;
  ssr?: {
    servers?: { ref?: string; name?: string; lang?: string | null }[];
  };
}

export function buildMediaEmbedFallbacks(params: {
  mediaType: "movie" | "tv";
  imdbId?: string | null | undefined;
  tmdbId?: string | null | undefined;
  season: number;
  episode: number;
  lang?: "en" | "fr" | undefined;
}): EmbedFallback[] {
  const out: EmbedFallback[] = [];
  const seen = new Set<string>();
  const push = (label: string, url: string) => {
    if (!seen.has(url)) {
      seen.add(url);
      out.push({ label, url });
    }
  };

  // Prefer numeric TMDB IDs when known, otherwise fall back to IMDb IDs.
  // Never emit 2embed.cc or vidsrc.me because they block playback in modern browsers
  // with "Sandbox not allowed" errors under nested previews.
  const mediaKey = params.tmdbId || params.imdbId || null;
  if (!mediaKey) return out;

  // When viewer switches to French ("fr"), put French VF/VOSTFR streaming server first
  // (works with either numeric TMDB ID or IMDb ID).
  const frKey = params.tmdbId || params.imdbId || null;
  if (params.lang === "fr" && frKey) {
    push(
      "frembed.one · VF/VOSTFR",
      params.mediaType === "movie"
        ? `${FREMBED_ORIGIN}/api/film.php?id=${frKey}`
        : `${FREMBED_ORIGIN}/api/serie.php?id=${frKey}&sa=${params.season}&epi=${params.episode}`,
    );
  }

  // Put bingeapi.st FIRST: confirmed working inside Cloudflare Pages sandboxed iframes,
  // supports both TMDB and IMDb IDs for movies and TV series.
  push(
    "bingeapi.st",
    params.mediaType === "movie"
      ? `${BINGEAPI_ORIGIN}/embed/movie/${mediaKey}`
      : `${BINGEAPI_ORIGIN}/embed/tv/${mediaKey}/${params.season}/${params.episode}`,
  );

  // primesrc.me supports sandboxed iframes cleanly with explicit tmdb= / imdb= query params.
  const primeParam = params.tmdbId ? `tmdb=${params.tmdbId}` : `imdb=${params.imdbId!}`;
  push(
    "primesrc.me",
    params.mediaType === "movie"
      ? `${PRIMESRC_ORIGIN}/embed/movie?${primeParam}`
      : `${PRIMESRC_ORIGIN}/embed/tv?${primeParam}&s=${params.season}&e=${params.episode}`,
  );

  push(
    "vidcore.io",
    params.mediaType === "movie"
      ? `${VIDCORE_ORIGIN}/embed/movie/${mediaKey}`
      : `${VIDCORE_ORIGIN}/embed/tv/${mediaKey}/${params.season}/${params.episode}`,
  );

  push(
    "vidsrc.pm",
    params.mediaType === "movie"
      ? `${VIDSRC_PM_ORIGIN}/embed/movie/${mediaKey}`
      : `${VIDSRC_PM_ORIGIN}/embed/tv/${mediaKey}/${params.season}/${params.episode}`,
  );

  push(
    "vidfast.pro",
    params.mediaType === "movie"
      ? `${VIDFAST_ORIGIN}/movie/${mediaKey}`
      : `${VIDFAST_ORIGIN}/tv/${mediaKey}/${params.season}/${params.episode}`,
  );

  push(
    "vidsrc.su",
    params.mediaType === "movie"
      ? `${VIDSRC_SU_ORIGIN}/embed/movie/${mediaKey}`
      : `${VIDSRC_SU_ORIGIN}/embed/tv/${mediaKey}/${params.season}/${params.episode}`,
  );

  push(
    "vidnest.fun",
    params.mediaType === "movie"
      ? `${VIDNEST_ORIGIN}/movie/${mediaKey}`
      : `${VIDNEST_ORIGIN}/tv/${mediaKey}/${params.season}/${params.episode}`,
  );

  push(
    "vidlink.pro",
    params.mediaType === "movie"
      ? `${VIDLINK_ORIGIN}/movie/${mediaKey}`
      : `${VIDLINK_ORIGIN}/tv/${mediaKey}/${params.season}/${params.episode}`,
  );

  // Additional French & multi-audio fallback servers appended after default list so existing indices stay stable.
  if (params.lang === "fr") {
    if (frKey) {
      push(
        "frembed.com · VF/VOSTFR",
        params.mediaType === "movie"
          ? `${FREMBED_COM_ORIGIN}/api/film.php?id=${frKey}`
          : `${FREMBED_COM_ORIGIN}/api/serie.php?id=${frKey}&sa=${params.season}&epi=${params.episode}`,
      );
      push(
        "frembed.pics · VF/VOSTFR",
        params.mediaType === "movie"
          ? `${FREMBED_PICS_ORIGIN}/embed/movie/${frKey}?id=${frKey}`
          : `${FREMBED_PICS_ORIGIN}/embed/serie/${frKey}?id=${frKey}&sa=${params.season}&epi=${params.episode}`,
      );
    }
    if (params.imdbId) {
      push(
        "fsapi.xyz · VF/Multi",
        params.mediaType === "movie"
          ? `${FSAPI_ORIGIN}/movie/${params.imdbId}`
          : `${FSAPI_ORIGIN}/tv-imdb/${params.imdbId}-${params.season}-${params.episode}`,
      );
    }
  }

  return out;
}

const FRENCH_EMBED_HOST_OR_LABEL_RE =
  /\b(vf|vff|vfq|vostfr|french|fran[cç]ais)\b|frembed\.|fsapi\./i;

export function prioritizeEmbedsForLanguage<T extends { label: string; url: string }>(
  embeds: T[],
  lang: "en" | "fr",
): T[] {
  if (lang === "fr") {
    const frenchFirst = embeds.filter((e) =>
      FRENCH_EMBED_HOST_OR_LABEL_RE.test(`${e.label} ${e.url}`),
    );
    const others = embeds.filter((e) => !FRENCH_EMBED_HOST_OR_LABEL_RE.test(`${e.label} ${e.url}`));
    return [...frenchFirst, ...others];
  }
  return embeds.filter((e) => !/frembed\./i.test(e.url));
}

const MEDIA_TITLE_STOP_WORDS = new Set([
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
  "is",
  "it",
  "no",
  "wa",
  "ga",
  "ni",
  "wo",
  "de",
  "la",
  "le",
  "les",
  "du",
  "des",
  "un",
  "une",
]);

function normalizeMediaTitle(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isPlausibleMediaTitleMatch(
  candidateTitle: string | null | undefined,
  queries: string[],
): boolean {
  if (!candidateTitle) return false;
  const normCand = normalizeMediaTitle(candidateTitle);
  if (!normCand) return false;
  const cFlat = normCand.replace(/\s+/g, "");
  const rawCWords = normCand.split(" ").filter((w) => w.length > 1);
  const cMeaningful = rawCWords.filter((w) => !MEDIA_TITLE_STOP_WORDS.has(w));
  const cSet = cMeaningful.length > 0 ? cMeaningful : rawCWords;
  if (cSet.length === 0) return false;

  for (const q of queries) {
    const normQ = normalizeMediaTitle(q);
    if (!normQ) continue;
    if (normCand === normQ) return true;
    const qFlat = normQ.replace(/\s+/g, "");
    if (cFlat === qFlat && cFlat.length >= 3) return true;

    const rawQWords = normQ.split(" ").filter((w) => w.length > 1);
    const qMeaningful = rawQWords.filter((w) => !MEDIA_TITLE_STOP_WORDS.has(w));
    const qSet = qMeaningful.length > 0 ? qMeaningful : rawQWords;
    if (qSet.length === 0) continue;

    // Only allow glued-substring shortcut when both sides have >= 2 meaningful words (or both have 1),
    // preventing single-word titles like "Reincarnation" from matching "Noble Reincarnation".
    const bothMultiOrBothSingle =
      (qSet.length >= 2 && cSet.length >= 2) || (qSet.length === 1 && cSet.length === 1);
    if (
      bothMultiOrBothSingle &&
      cFlat.length >= 6 &&
      qFlat.length >= 6 &&
      (cFlat.includes(qFlat) || qFlat.includes(cFlat)) &&
      Math.min(cFlat.length, qFlat.length) / Math.max(cFlat.length, qFlat.length) >= 0.72
    ) {
      return true;
    }

    const matches = qSet.filter((w) => cSet.includes(w)).length;
    if (matches === 0) continue;

    const minLen = Math.min(qSet.length, cSet.length);
    const ratio = matches / Math.max(qSet.length, cSet.length);
    if (qSet.length === 1) {
      if (matches === 1 && cSet.length === 1) return true;
    } else if ((matches >= 2 && ratio >= 0.5) || (matches === minLen && minLen >= 2)) {
      return true;
    }
  }
  return false;
}

export async function resolveImdbByTitle(
  title: string,
  mediaType: "movie" | "tv",
  year?: number | null,
): Promise<string | null> {
  const cleanTitle = title.trim();
  if (cleanTitle.length < 2) return null;

  const shortTitle = cleanTitle.replace(/[:\-–—].*$/, "").trim();
  const variants = Array.from(
    new Set([cleanTitle, ...(shortTitle.length >= 3 ? [shortTitle] : [])]),
  );

  for (const variant of variants) {
    try {
      const cmType = mediaType === "movie" ? "movie" : "series";
      const cmRes = await fetch(
        `https://v3-cinemeta.strem.io/catalog/${cmType}/top/search=${encodeURIComponent(variant)}.json`,
        { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(4000) },
      );
      if (cmRes.ok) {
        const json = (await cmRes.json()) as {
          metas?: { id?: string; name?: string; releaseInfo?: string; year?: string | number }[];
        };
        const metas = (json.metas ?? []).filter(
          (m) => m.id && /^tt\d{5,10}$/.test(m.id) && isPlausibleMediaTitleMatch(m.name, variants),
        );
        if (metas.length > 0) {
          if (year) {
            const yearMatch = metas.find((m) =>
              String(m.releaseInfo ?? m.year ?? "").includes(String(year)),
            );
            if (yearMatch?.id) return yearMatch.id;
          }
          return metas[0]!.id!;
        }
      }
    } catch {
      /* try next variant or IMDb suggestions */
    }
  }

  for (const variant of variants) {
    try {
      const clean = variant.toLowerCase().replace(/[^a-z0-9\s-]/g, " ");
      const firstChar = /^[a-z0-9]/.test(clean) ? clean[0]! : "x";
      const res = await fetch(
        `https://v3.sg.media-imdb.com/suggestion/${firstChar}/${encodeURIComponent(variant)}.json`,
        { signal: AbortSignal.timeout(4000) },
      );
      if (!res.ok) continue;
      const json = (await res.json()) as {
        d?: { id?: string; l?: string; qid?: string; y?: number }[];
      };
      const allowed =
        mediaType === "movie" ? new Set(["movie"]) : new Set(["tvSeries", "tvMiniSeries"]);
      const candidates = (json.d ?? []).filter(
        (entry) =>
          entry.id &&
          /^tt\d{5,10}$/.test(entry.id) &&
          (!entry.qid || allowed.has(entry.qid)) &&
          isPlausibleMediaTitleMatch(entry.l, variants),
      );
      if (year) {
        const exact = candidates.find((c) => c.y === year);
        if (exact?.id) return exact.id;
      }
      if (candidates[0]?.id) return candidates[0].id;
    } catch {
      /* try next source */
    }
  }

  if (mediaType === "tv") {
    for (const variant of variants) {
      try {
        const res = await fetch(
          `https://api.tvmaze.com/search/shows?q=${encodeURIComponent(variant)}`,
          { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(3500) },
        );
        if (!res.ok) continue;
        const hits = (await res.json()) as {
          show?: {
            name?: string;
            premiered?: string | null;
            externals?: { imdb?: string | null } | null;
          };
        }[];
        const withImdb = hits
          .map((h) => h.show)
          .filter(
            (s): s is { name?: string; premiered?: string | null; externals: { imdb: string } } =>
              Boolean(
                s?.externals?.imdb &&
                /^tt\d{5,10}$/.test(s.externals.imdb) &&
                isPlausibleMediaTitleMatch(s.name, variants),
              ),
          );
        if (year) {
          const yearHit = withImdb.find((s) => s.premiered?.startsWith(String(year)));
          if (yearHit) return yearHit.externals.imdb;
        }
        if (withImdb[0]) return withImdb[0].externals.imdb;
      } catch {
        /* ignore TVmaze fallback errors */
      }
    }
  }

  return null;
}

const EXPLICIT_LANG_PATTERNS: { code: string; pattern: RegExp }[] = [
  {
    code: "fr",
    pattern:
      /(?:^|[^a-z])(?:fr|fre|fra|french|fran[cç]ais|francais|vf|vff|vfq|truefrench|subfrench|vostfr)(?:$|[^a-z])/i,
  },
  {
    code: "en",
    pattern: /(?:^|[^a-z])(?:en|eng|english|anglais|usa|us)(?:$|[^a-z])/i,
  },
  { code: "hi", pattern: /(?:^|[^a-z])(?:hi|hin|hindi)(?:$|[^a-z])/i },
  { code: "ta", pattern: /(?:^|[^a-z])(?:ta|tam|tamil)(?:$|[^a-z])/i },
  { code: "te", pattern: /(?:^|[^a-z])(?:te|tel|telugu)(?:$|[^a-z])/i },
  { code: "ml", pattern: /(?:^|[^a-z])(?:ml|mal|malayalam)(?:$|[^a-z])/i },
  { code: "kn", pattern: /(?:^|[^a-z])(?:kn|kan|kannada)(?:$|[^a-z])/i },
  { code: "bn", pattern: /(?:^|[^a-z])(?:bn|ben|bengali|bangla)(?:$|[^a-z])/i },
  { code: "mr", pattern: /(?:^|[^a-z])(?:mr|mar|marathi)(?:$|[^a-z])/i },
  { code: "pa", pattern: /(?:^|[^a-z])(?:pa|pan|punjabi)(?:$|[^a-z])/i },
  { code: "ur", pattern: /(?:^|[^a-z])(?:ur|urd|urdu)(?:$|[^a-z])/i },
  { code: "ko", pattern: /(?:^|[^a-z])(?:ko|kor|korean|cor[eé]en)(?:$|[^a-z])/i },
  { code: "ja", pattern: /(?:^|[^a-z])(?:ja|jp|jpn|japanese|japonais)(?:$|[^a-z])/i },
  {
    code: "es",
    pattern:
      /(?:^|[^a-z])(?:es|esp|spa|spanish|espa[nñ]ol|espanol|latino|latam|lat|castellano|espagnol|mex)(?:$|[^a-z])/i,
  },
  { code: "de", pattern: /(?:^|[^a-z])(?:de|ger|deu|german|deutsch|allemand)(?:$|[^a-z])/i },
  { code: "it", pattern: /(?:^|[^a-z])(?:it|ita|italian|italien)(?:$|[^a-z])/i },
  {
    code: "pt",
    pattern:
      /(?:^|[^a-z])(?:pt|por|ptbr|portuguese|portugu[eê]s|portugues|dublado|brasil|brazil|portugais)(?:$|[^a-z])/i,
  },
  { code: "ru", pattern: /(?:^|[^a-z])(?:ru|rus|russian|russe)(?:$|[^a-z])/i },
  { code: "pl", pattern: /(?:^|[^a-z])(?:pl|pol|polish|polonais|lektor|napisy)(?:$|[^a-z])/i },
  { code: "nl", pattern: /(?:^|[^a-z])(?:nl|nld|dut|dutch|n[eé]erlandais)(?:$|[^a-z])/i },
  { code: "cs", pattern: /(?:^|[^a-z])(?:cs|ces|cze|czech)(?:$|[^a-z])/i },
  { code: "hu", pattern: /(?:^|[^a-z])(?:hu|hun|hungarian)(?:$|[^a-z])/i },
  { code: "ro", pattern: /(?:^|[^a-z])(?:ro|ron|rum|romanian)(?:$|[^a-z])/i },
  { code: "uk", pattern: /(?:^|[^a-z])(?:uk|ukr|ukrainian)(?:$|[^a-z])/i },
  { code: "el", pattern: /(?:^|[^a-z])(?:el|ell|gre|greek)(?:$|[^a-z])/i },
  { code: "he", pattern: /(?:^|[^a-z])(?:he|heb|hebrew)(?:$|[^a-z])/i },
  { code: "fa", pattern: /(?:^|[^a-z])(?:fa|fas|per|persian|farsi)(?:$|[^a-z])/i },
  { code: "ar", pattern: /(?:^|[^a-z])(?:ar|ara|arabic|arabe)(?:$|[^a-z])/i },
  { code: "tr", pattern: /(?:^|[^a-z])(?:tr|tur|turkish|turc)(?:$|[^a-z])/i },
  { code: "th", pattern: /(?:^|[^a-z])(?:th|tha|thai)(?:$|[^a-z])/i },
  { code: "vi", pattern: /(?:^|[^a-z])(?:vi|vie|vietnamese)(?:$|[^a-z])/i },
  { code: "id", pattern: /(?:^|[^a-z])(?:id|ind|indonesian|bahasa)(?:$|[^a-z])/i },
  { code: "tl", pattern: /(?:^|[^a-z])(?:tl|tgl|tagalog|filipino)(?:$|[^a-z])/i },
  { code: "ms", pattern: /(?:^|[^a-z])(?:ms|msa|may|malay)(?:$|[^a-z])/i },
  {
    code: "zh",
    pattern: /(?:^|[^a-z])(?:zh|chi|zho|chinese|mandarin|cantonese|chinois)(?:$|[^a-z])/i,
  },
  { code: "multi", pattern: /(?:^|[^a-z])(?:multi|dual|dual[\s_-]?audio)(?:$|[^a-z])/i },
];

function matchExplicitLangField(raw: string): string | null {
  const sanitized = raw.replace(/\bmulti[\s_-]?subs?(?:titles)?\b/gi, " ").trim();
  if (!sanitized) return null;
  for (const entry of EXPLICIT_LANG_PATTERNS) {
    if (entry.pattern.test(sanitized)) return entry.code;
  }
  return null;
}

function detectLanguageFromUrl(rawUrl: string): string | null {
  let pathname = rawUrl;
  try {
    pathname = new URL(rawUrl, "https://example.invalid").pathname;
  } catch {
    /* use raw string */
  }
  const explicitWordMatch =
    /(?:^|[^a-z])(french|francais|fran[cç]ais|vostfr|vff|vfq|truefrench|subfrench|english|anglais|hindi|tamil|telugu|malayalam|kannada|bengali|marathi|punjabi|urdu|korean|japanese|spanish|espanol|espa[nñ]ol|latino|latam|german|deutsch|italian|portuguese|dublado|russian|polish|lektor|dutch|czech|hungarian|romanian|ukrainian|greek|hebrew|persian|farsi|arabic|turkish|thai|vietnamese|indonesian|tagalog|malay|chinese|mandarin|cantonese|multi)(?:$|[^a-z])/i.exec(
      pathname,
    );
  if (explicitWordMatch?.[1]) {
    return matchExplicitLangField(explicitWordMatch[1]);
  }
  return null;
}

export function detectExplicitServerLanguage(
  name: string | undefined,
  lang: string | null | undefined,
  url?: string | null,
): string | null {
  if (lang) {
    const fromLang = matchExplicitLangField(lang);
    if (fromLang) return fromLang;
  }
  if (name) {
    const fromName = matchExplicitLangField(name);
    if (fromName) return fromName;
  }
  if (url) {
    const fromUrl = detectLanguageFromUrl(url);
    if (fromUrl) return fromUrl;
  }
  return null;
}

export function extractHlsAudioLanguages(m3u8Text: string): string[] {
  const langs: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of m3u8Text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("#EXT-X-MEDIA:") || !/\bTYPE=AUDIO\b/i.test(line)) continue;
    const langAttr = /\bLANGUAGE="([^"]+)"/i.exec(line)?.[1] ?? "";
    const nameAttr = /\bNAME="([^"]+)"/i.exec(line)?.[1] ?? "";
    const code = detectExplicitServerLanguage(nameAttr, langAttr);
    if (code && code !== "multi" && !seen.has(code)) {
      seen.add(code);
      langs.push(code);
    }
  }
  return langs;
}

export function inspectManifestAudioLanguages(m3u8Text: string): {
  languages: string[];
  isAllowedFor: (prefLang: "en" | "fr", section?: string | null) => boolean;
} {
  const languages = extractHlsAudioLanguages(m3u8Text);
  return {
    languages,
    isAllowedFor(prefLang: "en" | "fr", section?: string | null) {
      if (languages.length === 0) return true;
      const allowed = allowedExplicitLangs(section, prefLang);
      return languages.some((code) => allowed.has(code));
    },
  };
}

export function allowedExplicitLangs(
  section: string | null | undefined,
  prefLang: "en" | "fr",
): Set<string> {
  const allowed = new Set<string>(prefLang === "fr" ? ["fr", "en", "multi"] : ["en", "multi"]);
  if (section === "bollywood" || section === "tollywood") {
    for (const c of ["hi", "ta", "te", "ml", "kn", "bn", "mr"]) allowed.add(c);
  } else if (section === "k-dramas") {
    allowed.add("ko");
  } else if (section === "anime") {
    allowed.add("ja");
  }
  return allowed;
}

export function filterServersByLanguage<T extends { name?: string; lang?: string | null }>(
  servers: T[],
  prefLang: "en" | "fr",
  section?: string | null,
): T[] {
  const allowed = allowedExplicitLangs(section, prefLang);
  return servers.filter((s) => {
    const explicit = detectExplicitServerLanguage(s.name, s.lang);
    return explicit === null || allowed.has(explicit);
  });
}

function scoreServer(
  name: string | undefined,
  lang: string | null | undefined,
  prefLang: "en" | "fr",
  section?: string | null,
): number {
  const n = (name ?? "").toLowerCase();
  const explicit = detectExplicitServerLanguage(name, lang);
  const allowed = allowedExplicitLangs(section, prefLang);
  const isMkvOrMp4 = n.includes("mp4") || n.includes("vnz");
  let score = 0;

  if (prefLang === "fr") {
    if (explicit === "fr") score += 300;
    else if (explicit === "multi") score += 140;
    else if (explicit === "en") score += 90;
    else if (explicit === null) score += 40;
    else if (allowed.has(explicit)) score += 30;
    else score -= 600;
  } else {
    if (explicit === "en" || explicit === "multi") score += 300;
    else if (explicit === null) score += 80;
    else if (allowed.has(explicit)) score += 120;
    else score -= 600;
  }

  // Prefer HLS streams (VRH1, VRS2, VRS1, XPK) over MP4/MKV so hls.js and offline downloader succeed everywhere.
  if (n.includes("vrh1")) score += 40;
  else if (n.includes("vrs2")) score += 35;
  else if (n.includes("vrs1")) score += 30;
  else if (n.includes("xpk")) score += 25;
  else if (n.includes("swm1")) score += 18;
  else if (n.includes("vnr")) score += 12;
  else if (n.includes("vny")) score += 8;
  else if (isMkvOrMp4) score += 4;

  return score;
}

function formatServerLabel(
  index: number,
  rawLang: string | null | undefined,
  rawName: string | undefined,
): string {
  const cleaned = (rawLang || "").replace(/[-_]/g, " ").trim();
  const extractedLang =
    cleaned ||
    (rawName &&
      /-(hindi|english|french|telugu|tamil|korean|spanish|espa[nñ]ol)/i.exec(rawName)?.[1]) ||
    "";
  const langTag = extractedLang
    ? extractedLang.charAt(0).toUpperCase() + extractedLang.slice(1).toLowerCase()
    : "";
  return langTag ? `Server ${index + 1} · ${langTag}` : `Server ${index + 1}`;
}

function isPreferredSub(
  track: { label?: string; lang?: string; cc?: string },
  prefLang: "en" | "fr",
): number {
  const s = `${track.label ?? ""} ${track.lang ?? ""} ${track.cc ?? ""}`.toLowerCase();
  const cc = (track.cc ?? "").trim().toLowerCase();
  const lang = (track.lang ?? "").trim().toLowerCase();
  const isFr =
    cc === "fr" || /^(fr|fre|fra)\b/.test(lang) || /\b(french|fran[cç]ais|vostfr|vf)\b/.test(s);
  const isEn =
    cc === "en" || /^(en|eng)\b/.test(lang) || /\b(english|anglais)\b/.test(s) || s.includes(" us");
  if (prefLang === "fr") {
    if (isFr) return 3;
    if (isEn) return 2;
    return 0;
  }
  if (isEn) return 3;
  if (isFr) return 1;
  return 0;
}

async function verifyPlayableStream(
  rawUrl: string,
  hintType?: string,
  refererOrigin: string = STREAM_ORIGIN,
): Promise<{ proxiedUrl: string; streamType: StreamType; audioLangs: string[] } | null> {
  const streamMatch = /_stream\?id=([a-zA-Z0-9_-]{8,128})/.exec(rawUrl);
  if (streamMatch?.[1]) {
    const checkUrl = `${STREAM_ORIGIN}/_stream?id=${encodeURIComponent(streamMatch[1])}`;
    try {
      const check = await fetch(checkUrl, {
        headers: {
          "User-Agent": STREAM_HEADERS["User-Agent"],
          Referer: `${STREAM_ORIGIN}/`,
          Origin: STREAM_ORIGIN,
          Accept: "application/vnd.apple.mpegurl,application/x-mpegurl,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
        },
        signal: AbortSignal.timeout(4000),
      });
      if (!check.ok) return null;
      const preview = await check.text();
      if (!preview.includes("#EXTM3U")) return null;
      return {
        proxiedUrl: `/api/media/hls?id=${encodeURIComponent(streamMatch[1])}`,
        streamType: "hls",
        audioLangs: extractHlsAudioLanguages(preview),
      };
    } catch {
      return null;
    }
  }

  let absUrl: string;
  try {
    absUrl = new URL(rawUrl, refererOrigin).toString();
  } catch {
    return null;
  }
  if (!/^https?:\/\//i.test(absUrl)) return null;

  const cleanRefOrigin = refererOrigin.replace(/\/+$/, "");
  const isMp4Hint = hintType?.toLowerCase() === "mp4" || /\.(mp4|mkv|webm)(\?|$)/i.test(absUrl);
  try {
    const check = await fetch(absUrl, {
      method: isMp4Hint ? "HEAD" : "GET",
      headers: {
        "User-Agent": STREAM_HEADERS["User-Agent"],
        Referer: `${cleanRefOrigin}/`,
        Origin: cleanRefOrigin,
        Accept: "*/*",
        "Accept-Language": "en-US,en;q=0.9",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(4500),
    });
    if (!check.ok) return null;

    if (!isMp4Hint) {
      const text = await check.text();
      if (!text.includes("#EXTM3U")) return null;
      return {
        proxiedUrl: signMediaProxyUrl(absUrl, `${cleanRefOrigin}/`),
        streamType: "hls",
        audioLangs: extractHlsAudioLanguages(text),
      };
    }

    // Avoid .mkv when possible because Chromium cannot play some MKV audio codecs natively.
    if (/\.mkv(\?|$)/i.test(absUrl)) return null;
    return {
      proxiedUrl: signMediaProxyUrl(absUrl, `${cleanRefOrigin}/`),
      streamType: "mp4",
      audioLangs: [],
    };
  } catch {
    return null;
  }
}

function isFrenchOrMultiSource(src: {
  lang?: string | null | undefined;
  label?: string | undefined;
}): boolean {
  const hay = `${src.lang ?? ""} ${src.label ?? ""}`.toLowerCase();
  return /(?:^|[^a-z])(?:fr|fre|fra|french|fran[cç]ais|vostfr|vf|vff|vfq|multi)(?:$|[^a-z])/i.test(
    hay,
  );
}

async function resolveFromLookupId(
  lookupId: string,
  data: z.infer<typeof MediaStreamInputSchema>,
): Promise<{
  sources: StreamSource[];
  subtitles: SubtitleTrack[];
} | null> {
  const pageUrl =
    data.mediaType === "movie"
      ? `${STREAM_ORIGIN}/embed/movie/${lookupId}`
      : `${STREAM_ORIGIN}/embed/tv/${lookupId}/${data.season}/${data.episode}`;

  const htmlRes = await fetch(pageUrl, {
    headers: STREAM_HEADERS,
    signal: AbortSignal.timeout(4500),
  });
  if (!htmlRes.ok) return null;

  const html = await htmlRes.text();
  const qMatch = /var Q = (\{.*?\});\s*var \$=/s.exec(html);
  if (!qMatch) return null;

  const q = JSON.parse(qMatch[1]!) as EmbeddedQ;
  let servers = (q.ssr?.servers ?? []).filter(
    (s): s is { ref: string; name?: string; lang?: string | null } => Boolean(s.ref),
  );

  if (!servers.length && q.t) {
    const srcUrl =
      data.mediaType === "movie"
        ? `${STREAM_ORIGIN}/pl/api.php?a=sources&type=movie&id=${encodeURIComponent(lookupId)}&t=${encodeURIComponent(q.t)}`
        : `${STREAM_ORIGIN}/pl/api.php?a=sources&type=tv&id=${encodeURIComponent(lookupId)}&s=${data.season}&e=${data.episode}&t=${encodeURIComponent(q.t)}`;
    const srcRes = await fetch(srcUrl, {
      headers: { ...STREAM_HEADERS, Referer: pageUrl, Accept: "application/json,*/*;q=0.8" },
      signal: AbortSignal.timeout(2500),
    });
    if (srcRes.ok) {
      const srcJson = (await srcRes.json()) as {
        servers?: { ref?: string; name?: string; lang?: string | null }[];
      };
      servers = (srcJson.servers ?? []).filter(
        (s): s is { ref: string; name?: string; lang?: string | null } => Boolean(s.ref),
      );
    }
  }

  const compatibleServers = filterServersByLanguage(servers, data.lang, data.section);
  if (compatibleServers.length === 0) return null;

  compatibleServers.sort(
    (a, b) =>
      scoreServer(b.name, b.lang, data.lang, data.section) -
      scoreServer(a.name, a.lang, data.lang, data.section),
  );

  const allowedLangs = allowedExplicitLangs(data.section, data.lang);
  const candidates = compatibleServers.slice(0, 8);
  const settled = await Promise.allSettled(
    candidates.map(async (srv) => {
      const playRes = await fetch(
        `${STREAM_ORIGIN}/pl/api.php?a=play&ref=${encodeURIComponent(srv.ref)}`,
        {
          headers: { ...STREAM_HEADERS, Referer: pageUrl, Accept: "application/json,*/*;q=0.8" },
          signal: AbortSignal.timeout(2500),
        },
      );
      if (!playRes.ok) return null;
      const play = (await playRes.json()) as { url?: string; type?: string };
      if (!play.url) return null;
      const urlExplicitLang = detectExplicitServerLanguage(srv.name, srv.lang, play.url);
      if (urlExplicitLang && !allowedLangs.has(urlExplicitLang)) {
        return null;
      }
      const verified = await verifyPlayableStream(play.url, play.type);
      if (!verified) return null;
      if (
        verified.audioLangs.length > 0 &&
        !verified.audioLangs.some((code) => allowedLangs.has(code))
      ) {
        return null;
      }
      let resolvedLang = srv.lang ?? null;
      if (verified.audioLangs.includes("fr")) {
        resolvedLang = verified.audioLangs.includes("en") ? "Multi" : "French";
      } else if (!resolvedLang && verified.audioLangs.includes("en")) {
        resolvedLang = "English";
      }
      return {
        url: verified.proxiedUrl,
        type: verified.streamType,
        lang: resolvedLang,
        name: srv.name,
      };
    }),
  );

  const seenUrls = new Set<string>();
  const collected: {
    url: string;
    type: StreamType;
    lang: string | null;
    name?: string | undefined;
  }[] = [];
  for (const res of settled) {
    if (res.status !== "fulfilled" || !res.value) continue;
    if (seenUrls.has(res.value.url)) continue;
    seenUrls.add(res.value.url);
    collected.push(res.value);
  }

  if (data.lang === "fr" && collected.length > 1) {
    collected.sort((a, b) => {
      const aFr = isFrenchOrMultiSource({ lang: a.lang, label: a.name }) ? 1 : 0;
      const bFr = isFrenchOrMultiSource({ lang: b.lang, label: b.name }) ? 1 : 0;
      return bFr - aFr;
    });
  }

  const sources: StreamSource[] = collected.map((entry, idx) => ({
    url: entry.url,
    type: entry.type,
    label: formatServerLabel(idx, entry.lang, entry.name),
    lang: entry.lang,
  }));

  if (!sources.length) return null;

  let subtitles: SubtitleTrack[] = [];
  if (q.t) {
    try {
      const subQuery =
        data.mediaType === "movie"
          ? `type=movie&id=${encodeURIComponent(lookupId)}&t=${encodeURIComponent(q.t)}`
          : `type=tv&id=${encodeURIComponent(lookupId)}&s=${data.season}&e=${data.episode}&t=${encodeURIComponent(q.t)}`;
      const subRes = await fetch(`${STREAM_ORIGIN}/pl/api.php?a=subs&${subQuery}`, {
        headers: { ...STREAM_HEADERS, Referer: pageUrl },
        signal: AbortSignal.timeout(2500),
      });
      if (subRes.ok) {
        const subJson = (await subRes.json()) as {
          subs?: { label?: string; lang?: string; cc?: string; ref?: string }[];
        };
        subtitles = (subJson.subs ?? [])
          .filter((s): s is { label?: string; lang?: string; cc?: string; ref: string } =>
            Boolean(s.ref && /^[A-Za-z0-9._~=-]{10,1024}$/.test(s.ref)),
          )
          .sort((a, b) => isPreferredSub(b, data.lang) - isPreferredSub(a, data.lang))
          .slice(0, 12)
          .map((s) => ({
            url: `/api/media/sub?ref=${encodeURIComponent(s.ref)}`,
            lang: s.cc || s.lang || "en",
            label: s.label || s.lang || "Subtitles",
          }));
      }
    } catch {
      /* subtitles optional */
    }
  }

  return { sources, subtitles };
}

async function resolveTmdbIdFromImdb(
  imdbId: string,
  mediaType: "movie" | "tv",
  titleHint?: string | null,
): Promise<string | null> {
  const key = (process.env["TMDB_API_KEY"] || process.env["VITE_TMDB_API_KEY"])?.trim();
  if (key) {
    try {
      const isBearer = key.startsWith("eyJ");
      const url = isBearer
        ? `https://api.themoviedb.org/3/find/${encodeURIComponent(imdbId)}?external_source=imdb_id`
        : `https://api.themoviedb.org/3/find/${encodeURIComponent(imdbId)}?external_source=imdb_id&api_key=${encodeURIComponent(key)}`;
      const res = await fetch(url, {
        headers: isBearer
          ? { Authorization: `Bearer ${key}`, Accept: "application/json" }
          : { Accept: "application/json" },
        signal: AbortSignal.timeout(2500),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          movie_results?: { id?: number }[];
          tv_results?: { id?: number }[];
        };
        const hit = mediaType === "movie" ? json.movie_results?.[0]?.id : json.tv_results?.[0]?.id;
        if (hit) return String(hit);
      }
    } catch {
      /* fall through to keyless Cinemeta metadata lookup */
    }
  }

  const cmTypes = mediaType === "movie" ? ["movie", "series"] : ["series", "movie"];
  for (const cmType of cmTypes) {
    try {
      const cmRes = await fetch(
        `https://v3-cinemeta.strem.io/meta/${cmType}/${encodeURIComponent(imdbId)}.json`,
        { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(3000) },
      );
      if (cmRes.ok) {
        const cmJson = (await cmRes.json()) as {
          meta?: { moviedb_id?: number | string | null; name?: string | null };
        };
        if (cmJson.meta?.moviedb_id != null) {
          return String(cmJson.meta.moviedb_id);
        }
        if (!titleHint && cmJson.meta?.name) {
          titleHint = cmJson.meta.name;
        }
      }
    } catch {
      /* try alternate Cinemeta type or Wikidata */
    }
  }

  const prop = mediaType === "movie" ? "wdt:P4947" : "wdt:P4983";
  try {
    const sparql = `SELECT ?tmdb WHERE { ?item wdt:P345 "${imdbId}"; ${prop} ?tmdb. } LIMIT 1`;
    const wdRes = await fetch(
      `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(sparql)}`,
      {
        headers: {
          "User-Agent": "ShadowStreamingCatalog/1.0 (https://shadow.app)",
          Accept: "application/sparql-results+json",
        },
        signal: AbortSignal.timeout(3000),
      },
    );
    if (wdRes.ok) {
      const wdJson = (await wdRes.json()) as {
        results?: { bindings?: { tmdb?: { value?: string } }[] };
      };
      const tmdbVal = wdJson.results?.bindings?.[0]?.tmdb?.value;
      if (tmdbVal && /^\d+$/.test(tmdbVal)) return tmdbVal;
    }
  } catch {
    /* try Wikidata wbsearchentities fallback when SPARQL times out */
  }

  if (titleHint && titleHint.trim().length >= 2) {
    try {
      const claimProp = mediaType === "movie" ? "P4947" : "P4983";
      for (const wdLang of ["fr", "en"]) {
        const srRes = await fetch(
          `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(titleHint.trim())}&language=${wdLang}&limit=5&format=json&origin=*`,
          { signal: AbortSignal.timeout(2500) },
        );
        if (!srRes.ok) continue;
        const srJson = (await srRes.json()) as { search?: { id?: string }[] };
        const qids = (srJson.search ?? [])
          .map((s) => s.id)
          .filter((x): x is string => Boolean(x && /^Q\d+$/.test(x)));
        if (!qids.length) continue;
        const entRes = await fetch(
          `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qids.join("|")}&props=claims&format=json&origin=*`,
          { signal: AbortSignal.timeout(2500) },
        );
        if (!entRes.ok) continue;
        const entJson = (await entRes.json()) as {
          entities?: Record<
            string,
            {
              claims?: Record<string, { mainsnak?: { datavalue?: { value?: unknown } } }[]>;
            }
          >;
        };
        for (const qid of qids) {
          const claims = entJson.entities?.[qid]?.claims;
          const p345 = String(claims?.["P345"]?.[0]?.mainsnak?.datavalue?.value ?? "").trim();
          const tmdbClaim = String(
            claims?.[claimProp]?.[0]?.mainsnak?.datavalue?.value ?? "",
          ).trim();
          if (p345 === imdbId && /^\d+$/.test(tmdbClaim)) {
            return tmdbClaim;
          }
        }
      }
    } catch {
      /* TMDB lookup optional */
    }
  }
  return null;
}

async function resolveFromTvmaze(
  tvmazeId: string,
): Promise<{ imdbId: string | null; title: string | null; year: number | null }> {
  try {
    const res = await fetch(`https://api.tvmaze.com/shows/${encodeURIComponent(tvmazeId)}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return { imdbId: null, title: null, year: null };
    const show = (await res.json()) as {
      name?: string;
      premiered?: string | null;
      externals?: { imdb?: string | null } | null;
    };
    const imdbId =
      show.externals?.imdb && /^tt\d{5,10}$/.test(show.externals.imdb) ? show.externals.imdb : null;
    const year = show.premiered ? Number(show.premiered.slice(0, 4)) || null : null;
    return { imdbId, title: show.name ?? null, year };
  } catch {
    return { imdbId: null, title: null, year: null };
  }
}

async function resolveImdbFromTmdb(
  tmdbId: string,
  mediaType: "movie" | "tv",
): Promise<string | null> {
  const key = (process.env["TMDB_API_KEY"] || process.env["VITE_TMDB_API_KEY"])?.trim();
  if (key) {
    try {
      const isBearer = key.startsWith("eyJ");
      const url = isBearer
        ? `https://api.themoviedb.org/3/${mediaType}/${encodeURIComponent(tmdbId)}/external_ids`
        : `https://api.themoviedb.org/3/${mediaType}/${encodeURIComponent(tmdbId)}/external_ids?api_key=${encodeURIComponent(key)}`;
      const res = await fetch(url, {
        headers: isBearer
          ? { Authorization: `Bearer ${key}`, Accept: "application/json" }
          : { Accept: "application/json" },
        signal: AbortSignal.timeout(2500),
      });
      if (res.ok) {
        const json = (await res.json()) as { imdb_id?: string | null };
        if (json.imdb_id && /^tt\d{5,10}$/.test(json.imdb_id)) return json.imdb_id;
      }
    } catch {
      /* fall through to Wikidata */
    }
  }

  try {
    const prop = mediaType === "movie" ? "wdt:P4947" : "wdt:P4983";
    const sparql = `SELECT ?imdb WHERE { ?item ${prop} "${tmdbId}"; wdt:P345 ?imdb. } LIMIT 1`;
    const wdRes = await fetch(
      `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(sparql)}`,
      {
        headers: {
          "User-Agent": "ShadowStreamingCatalog/1.0 (https://shadow.app)",
          Accept: "application/sparql-results+json",
        },
        signal: AbortSignal.timeout(2500),
      },
    );
    if (wdRes.ok) {
      const wdJson = (await wdRes.json()) as {
        results?: { bindings?: { imdb?: { value?: string } }[] };
      };
      const imdbVal = wdJson.results?.bindings?.[0]?.imdb?.value;
      if (imdbVal && /^tt\d{5,10}$/.test(imdbVal)) return imdbVal;
    }
  } catch {
    /* IMDb lookup optional */
  }
  return null;
}

export async function extractDirectMediaFromEmbeds(
  embeds: EmbedFallback[],
  prefLang: "en" | "fr" = "en",
  section?: string | null,
): Promise<StreamSource[]> {
  const candidates = embeds
    .filter(
      (e) =>
        e.available !== false &&
        /(vidcore\.io|bingeapi\.st|primesrc\.me|vidsrc\.pm|vidsrc\.su|vidnest\.fun|vidlink\.pro|ansembed\.net|frembed\.)/i.test(
          e.url,
        ),
    )
    .slice(0, 5);
  if (!candidates.length) return [];

  const allowedLangs = allowedExplicitLangs(section, prefLang);
  const seen = new Set<string>();
  const slots: (StreamSource | null)[] = new Array<StreamSource | null>(candidates.length).fill(
    null,
  );

  await Promise.allSettled(
    candidates.map(async (emb, idx) => {
      try {
        const origin = new URL(emb.url).origin;
        const res = await fetch(emb.url, {
          headers: { ...STREAM_HEADERS, Referer: `${origin}/` },
          redirect: "follow",
          signal: AbortSignal.timeout(3000),
        });
        if (!res.ok) return;
        const body = await res.text();
        const matches =
          body.match(/https?:\/\/[^"'\\\s<>]+?\.(?:m3u8|mp4)(?:\?[^"'\\\s<>]*)?/gi) ?? [];
        for (const rawUrl of matches.slice(0, 3)) {
          const clean = rawUrl.replace(/\\u002F/g, "/").replace(/\\\//g, "/");
          if (seen.has(clean) || isDecoyOrSampleMediaUrl(clean)) continue;
          seen.add(clean);
          const urlExplicitLang = detectExplicitServerLanguage(emb.label, undefined, clean);
          if (urlExplicitLang && !allowedLangs.has(urlExplicitLang)) continue;
          const verified = await verifyPlayableStream(clean, undefined, origin);
          if (!verified) continue;
          if (
            verified.audioLangs.length > 0 &&
            !verified.audioLangs.some((code) => allowedLangs.has(code))
          ) {
            continue;
          }
          const isFrenchHost = FRENCH_EMBED_HOST_OR_LABEL_RE.test(`${emb.label} ${emb.url}`);
          const srcLang = verified.audioLangs.includes("fr")
            ? verified.audioLangs.includes("en")
              ? "multi"
              : "fr"
            : prefLang === "fr" && isFrenchHost
              ? "fr"
              : verified.audioLangs.includes("en")
                ? "en"
                : (verified.audioLangs[0] ?? "en");
          slots[idx] = {
            url: verified.proxiedUrl,
            type: verified.streamType,
            label: emb.label,
            lang: srcLang,
          };
          return;
        }
      } catch {
        /* ignore blocked embed extraction */
      }
    }),
  );

  const ordered = slots.filter((s): s is StreamSource => s !== null);
  if (prefLang === "fr" && ordered.length > 1) {
    ordered.sort((a, b) => Number(isFrenchOrMultiSource(b)) - Number(isFrenchOrMultiSource(a)));
  }
  return ordered.map((s, idx) => ({
    ...s,
    label: `Server ${idx + 1} · ${s.label}`,
  }));
}

interface FrembedRestResolution {
  tmdbId: string | null;
  embeds: EmbedFallback[];
  directSources: StreamSource[];
}

async function resolveFrembedRestSources(params: {
  mediaType: "movie" | "tv";
  imdbId?: string | null;
  tmdbId?: string | null;
  season: number;
  episode: number;
}): Promise<FrembedRestResolution> {
  const idType = params.tmdbId ? "tmdb" : params.imdbId ? "imdb" : null;
  const idVal = params.tmdbId || params.imdbId || null;
  if (!idType || !idVal) {
    return { tmdbId: null, embeds: [], directSources: [] };
  }

  const endpoint = params.mediaType === "movie" ? "films" : "series";
  const pageReferer =
    params.mediaType === "movie"
      ? `${FREMBED_REST_ORIGIN}/films?id=${encodeURIComponent(idVal)}`
      : `${FREMBED_REST_ORIGIN}/series?id=${encodeURIComponent(idVal)}`;
  const apiUrl =
    params.mediaType === "movie"
      ? `${FREMBED_REST_ORIGIN}/api/films?id=${encodeURIComponent(idVal)}&idType=${idType}`
      : `${FREMBED_REST_ORIGIN}/api/series?id=${encodeURIComponent(idVal)}&idType=${idType}&sa=${params.season}&epi=${params.episode}`;

  try {
    const res = await fetch(apiUrl, {
      headers: {
        "User-Agent": STREAM_HEADERS["User-Agent"],
        Accept: "application/json",
        Referer: pageReferer,
        Origin: FREMBED_REST_ORIGIN,
      },
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return { tmdbId: null, embeds: [], directSources: [] };

    const ct = (res.headers.get("content-type") ?? "").toLowerCase();
    let json: Record<string, unknown> | null = null;
    if (ct && !ct.includes("json") && !ct.includes("javascript")) {
      const text = await res.text();
      if (!text.trim().startsWith("{")) {
        return { tmdbId: null, embeds: [], directSources: [] };
      }
      json = JSON.parse(text) as Record<string, unknown>;
    } else {
      json = (await res.json()) as Record<string, unknown>;
    }
    if (!json || typeof json !== "object") {
      return { tmdbId: null, embeds: [], directSources: [] };
    }

    const tmdbVal = json["tmdb"];
    const tmdbStr = tmdbVal != null && /^\d{1,10}$/.test(String(tmdbVal)) ? String(tmdbVal) : null;

    const linkEntries: { rel: string; variant: "VF" | "VOSTFR"; hostHint?: string }[] = [];
    const seenRel = new Set<string>();
    const inferLinkVariant = (
      rawLang: unknown,
      fallback: "VF" | "VOSTFR",
    ): "VF" | "VOSTFR" | null => {
      if (typeof rawLang !== "string") return fallback;
      const lower = rawLang.trim().toLowerCase();
      if (!lower) return fallback;
      if (lower.includes("vostfr")) return "VOSTFR";
      if (/^(?:vf|vff|vfq|truefrench|french|fr)\b/i.test(lower)) return "VF";
      if (/^vo$/i.test(lower)) return null;
      return fallback;
    };
    const addRel = (raw: unknown, variant: "VF" | "VOSTFR") => {
      let urlStr: string | null = null;
      let resolvedVariant: "VF" | "VOSTFR" | null = variant;
      let hostHint: string | undefined;
      if (typeof raw === "string") {
        urlStr = raw.trim();
      } else if (raw && typeof raw === "object") {
        const obj = raw as { url?: unknown; lang?: unknown; label?: unknown; host?: unknown };
        if (typeof obj.url === "string") urlStr = obj.url.trim();
        resolvedVariant = inferLinkVariant(obj.lang, variant);
        if (typeof obj.label === "string" && obj.label.trim()) hostHint = obj.label.trim();
        else if (typeof obj.host === "string" && obj.host.trim()) hostHint = obj.host.trim();
      }
      if (!urlStr || !resolvedVariant || seenRel.has(urlStr)) return;
      if (!urlStr.startsWith("/api/stream") && !/^https?:\/\//i.test(urlStr)) return;
      seenRel.add(urlStr);
      linkEntries.push({
        rel: urlStr,
        variant: resolvedVariant,
        ...(hostHint ? { hostHint } : {}),
      });
    };

    for (const k of ["link", "link1", "link2", "link3", "link4", "link5", "link6", "link7"]) {
      addRel(json[k], "VF");
    }
    const extraLinks = json["links"];
    if (Array.isArray(extraLinks)) {
      for (const l of extraLinks) addRel(l, "VF");
    }
    for (const k of [
      "link_vostfr",
      "link1vostfr",
      "link2vostfr",
      "link3vostfr",
      "link4vostfr",
      "link5vostfr",
      "link6vostfr",
      "link7vostfr",
    ]) {
      addRel(json[k], "VOSTFR");
    }

    if (!linkEntries.length) {
      return { tmdbId: tmdbStr, embeds: [], directSources: [] };
    }

    const scoreFrenchHostHint = (hint: string): number => {
      if (
        /voe|loritrainingstate|teresapoliticallearn|caseyseemavoid|derricknationtop|sibnet|sendvid|vidmoly|vidara|filemoon|streamwish|vidhide|callistanise|minochinos/i.test(
          hint,
        )
      ) {
        return 30;
      }
      if (/netu|frembed/i.test(hint)) return 20;
      if (/uqload/i.test(hint)) return 10;
      if (/dood|do0od|playmogo|streamtales/i.test(hint)) return 0;
      return 15;
    };

    linkEntries.sort((a, b) => {
      const vDiff = (a.variant === "VF" ? 0 : 1) - (b.variant === "VF" ? 0 : 1);
      if (vDiff !== 0) return vDiff;
      return (
        scoreFrenchHostHint(`${b.hostHint ?? ""} ${b.rel}`) -
        scoreFrenchHostHint(`${a.hostHint ?? ""} ${a.rel}`)
      );
    });

    const numericTmdbForStream =
      tmdbStr ?? (params.tmdbId && /^\d+$/.test(params.tmdbId) ? params.tmdbId : null);

    const resolvedEmbedsRaw = await Promise.all(
      linkEntries.slice(0, 12).map(async (entry): Promise<EmbedFallback | null> => {
        if (/^https?:\/\//i.test(entry.rel)) {
          let directHost = "frembed.rest";
          try {
            directHost = new URL(entry.rel).hostname.replace(/^www\./i, "");
          } catch {
            /* keep default */
          }
          return {
            label: `${/\.frembed\.|netu\./i.test(entry.rel) ? "frembed.rest" : directHost} · ${entry.variant}`,
            url: entry.rel,
            available: true,
          };
        }
        try {
          const normalizedRel = numericTmdbForStream
            ? entry.rel.replace(/([?&]tmdb=)tt\d+/i, `$1${numericTmdbForStream}`)
            : entry.rel;
          const streamRedirectUrl = `${FREMBED_REST_ORIGIN}${normalizedRel}`;
          const r = await fetch(streamRedirectUrl, {
            method: "GET",
            redirect: "manual",
            headers: {
              "User-Agent": STREAM_HEADERS["User-Agent"],
              Referer: numericTmdbForStream
                ? `${FREMBED_REST_ORIGIN}/${endpoint}?id=${numericTmdbForStream}`
                : pageReferer,
            },
            signal: AbortSignal.timeout(2800),
          });
          const loc = r.headers.get("location");
          if (!loc || !/^https?:\/\//i.test(loc)) return null;
          if (/\/player\/frvod\.php\/?$/i.test(loc) || /[?&]url=(?:&|$)/i.test(loc)) {
            return null;
          }
          if (!/\.frembed\.|netu\./i.test(loc)) {
            let host = "frembed.rest";
            try {
              host = new URL(loc).hostname.replace(/^www\./i, "");
            } catch {
              /* keep fallback host label */
            }
            return {
              label: `${host} · ${entry.variant}`,
              url: loc,
              available: true,
            };
          }
          return {
            label: `frembed.rest · ${entry.variant}`,
            url: loc,
            available: true,
          };
        } catch {
          return null;
        }
      }),
    );

    const seenUrls = new Set<string>();
    const rawEmbeds: EmbedFallback[] = [];
    for (const emb of resolvedEmbedsRaw) {
      if (!emb || seenUrls.has(emb.url)) continue;
      seenUrls.add(emb.url);
      rawEmbeds.push(emb);
    }

    // Probe resolved Frembed player hosts to drop X-Frame-Options: SAMEORIGIN (playmogo, do0od),
    // deleted embeds, or unreachable ports before extracting direct streams or presenting embed pills.
    const probedEmbeds = rawEmbeds.length > 0 ? await filterAndRankEmbeds(rawEmbeds, 10) : [];
    const embeds = [...probedEmbeds].sort((a, b) => {
      const availDiff = Number(b.available !== false) - Number(a.available !== false);
      if (availDiff !== 0) return availDiff;
      const aVf = a.label.includes("VF") && !a.label.includes("VOSTFR") ? 1 : 0;
      const bVf = b.label.includes("VF") && !b.label.includes("VOSTFR") ? 1 : 0;
      if (bVf !== aVf) return bVf - aVf;
      return scoreFrenchHostHint(b.url) - scoreFrenchHostHint(a.url);
    });

    const vfEmbeds = embeds.filter((e) => e.label.includes("VF") && !e.label.includes("VOSTFR"));
    const vostEmbeds = embeds.filter((e) => e.label.includes("VOSTFR"));
    const [vfDirect, vostDirect] = await Promise.all([
      vfEmbeds.length > 0
        ? extractDirectStreamsFromEmbeds(vfEmbeds, {
            langLabel: "VF",
            streamLang: "fr",
            maxCandidates: 5,
          }).catch(() => [])
        : Promise.resolve([]),
      vostEmbeds.length > 0
        ? extractDirectStreamsFromEmbeds(vostEmbeds, {
            langLabel: "VOSTFR",
            streamLang: "multi",
            maxCandidates: 3,
          }).catch(() => [])
        : Promise.resolve([]),
    ]);

    return {
      tmdbId: tmdbStr,
      embeds,
      directSources: [...vfDirect, ...vostDirect],
    };
  } catch {
    return { tmdbId: null, embeds: [], directSources: [] };
  }
}

export async function resolveMediaStream(
  rawData: z.input<typeof MediaStreamInputSchema>,
): Promise<MediaStreamResult> {
  const data = MediaStreamInputSchema.parse(rawData);
  let resolvedImdb = data.imdbId ?? null;
  let lookupTitle = data.title ?? null;
  let lookupYear = data.year ?? null;

  if (!resolvedImdb && !data.tmdbId && data.tvmazeId) {
    const tvm = await resolveFromTvmaze(data.tvmazeId);
    resolvedImdb = tvm.imdbId;
    lookupTitle ??= tvm.title;
    lookupYear ??= tvm.year;
  }

  if (!resolvedImdb && data.tmdbId) {
    resolvedImdb = await resolveImdbFromTmdb(data.tmdbId, data.mediaType);
  }

  if (!resolvedImdb && !data.tmdbId && lookupTitle) {
    resolvedImdb = await resolveImdbByTitle(lookupTitle, data.mediaType, lookupYear);
  }

  let resolvedTmdb = data.tmdbId ?? null;
  let frembedRestPromise: Promise<FrembedRestResolution> =
    data.lang === "fr" && (resolvedTmdb || resolvedImdb)
      ? resolveFrembedRestSources({
          mediaType: data.mediaType,
          imdbId: resolvedImdb,
          tmdbId: resolvedTmdb,
          season: data.season,
          episode: data.episode,
        })
      : Promise.resolve({ tmdbId: null, embeds: [], directSources: [] });

  if (!resolvedTmdb && resolvedImdb) {
    const [tmdbFromImdb, frRestEarly] = await Promise.all([
      resolveTmdbIdFromImdb(resolvedImdb, data.mediaType, lookupTitle),
      frembedRestPromise,
    ]);
    resolvedTmdb = tmdbFromImdb ?? frRestEarly.tmdbId;
    if (
      data.lang === "fr" &&
      tmdbFromImdb &&
      frRestEarly.embeds.length === 0 &&
      frRestEarly.directSources.length === 0
    ) {
      frembedRestPromise = resolveFrembedRestSources({
        mediaType: data.mediaType,
        imdbId: resolvedImdb,
        tmdbId: tmdbFromImdb,
        season: data.season,
        episode: data.episode,
      });
    }
  }

  const rawEmbedFallbacks = prioritizeEmbedsForLanguage(
    buildMediaEmbedFallbacks({
      mediaType: data.mediaType,
      imdbId: resolvedImdb,
      tmdbId: resolvedTmdb,
      season: data.season,
      episode: data.episode,
      lang: data.lang,
    }),
    data.lang,
  );

  const lookupIds = [resolvedTmdb, resolvedImdb].filter((x): x is string => Boolean(x));
  if (!lookupIds.length) {
    return {
      ok: false,
      streamUrl: null,
      type: "hls",
      provider: "SHADOW Stream",
      subtitles: [],
      embedUrl: null,
      embedFallbacks: [],
      titleUnavailable: true,
      error: "This title/movie is not available to stream yet",
    };
  }

  const vidsrcToKey = resolvedTmdb || resolvedImdb;
  const probeEmbedInputs: EmbedFallback[] = [
    ...rawEmbedFallbacks,
    ...(vidsrcToKey
      ? [
          {
            label: "vidsrc.to",
            url:
              data.mediaType === "movie"
                ? `https://vidsrc.to/embed/movie/${vidsrcToKey}`
                : `https://vidsrc.to/embed/tv/${vidsrcToKey}/${data.season}/${data.episode}`,
          },
        ]
      : []),
  ];

  const embedProbePromise = filterAndRankEmbeds(probeEmbedInputs).then((ranked) =>
    prioritizeEmbedsForLanguage(ranked, data.lang),
  );
  const nativePromise = (async () => {
    for (const lookupId of lookupIds) {
      try {
        const hit = await resolveFromLookupId(lookupId, data);
        if (hit && hit.sources.length > 0) return hit;
      } catch {
        /* try secondary ID */
      }
    }
    return null;
  })();

  try {
    const [probedEmbedFallbacks, initialNativeHit, frembedRest] = await Promise.all([
      embedProbePromise,
      nativePromise,
      frembedRestPromise,
    ]);

    const mergedEmbedList: EmbedFallback[] = [...probedEmbedFallbacks];
    const seenEmbedUrls = new Set(mergedEmbedList.map((e) => e.url));
    for (const frEmb of frembedRest.embeds) {
      if (!seenEmbedUrls.has(frEmb.url)) {
        seenEmbedUrls.add(frEmb.url);
        mergedEmbedList.push(frEmb);
      }
    }
    const langRankedEmbeds = prioritizeEmbedsForLanguage(mergedEmbedList, data.lang);
    const cleanedLangEmbeds =
      data.lang === "fr"
        ? langRankedEmbeds.filter(
            (e) => e.available !== false || !/frembed\.(?:com|pics)\//i.test(e.url),
          )
        : langRankedEmbeds;
    const rankFrEmbedItem = (emb: EmbedFallback): number => {
      if (data.lang !== "fr") return 0;
      const isAvail = emb.available !== false;
      const isLegacyWrapper = /frembed\.(?:one|com|pics)\//i.test(emb.url);
      const isDirectFr =
        FRENCH_EMBED_HOST_OR_LABEL_RE.test(`${emb.label} ${emb.url}`) && !isLegacyWrapper;
      const isVf = /\bvf\b/i.test(emb.label) && !/vostfr/i.test(emb.label);
      const isUqload = /uqload\./i.test(emb.url);
      if (isAvail && isDirectFr && isVf && !isUqload) return 60;
      if (isAvail && isDirectFr && isVf && isUqload) return 55;
      if (isAvail && isDirectFr && !isUqload) return 50;
      if (isAvail && isDirectFr && isUqload) return 45;
      if (isAvail && /frembed\.one\//i.test(emb.url)) return 35;
      if (isAvail && FRENCH_EMBED_HOST_OR_LABEL_RE.test(`${emb.label} ${emb.url}`)) return 30;
      if (isAvail) return 20;
      return isDirectFr ? 10 : 0;
    };
    const embedFallbacks =
      data.lang === "fr"
        ? [...cleanedLangEmbeds].sort((a, b) => rankFrEmbedItem(b) - rankFrEmbedItem(a))
        : [
            ...cleanedLangEmbeds.filter((e) => e.available !== false),
            ...cleanedLangEmbeds.filter((e) => e.available === false),
          ];
    const embedUrl = embedFallbacks[0]?.url ?? null;

    let nativeHit = initialNativeHit;
    if (frembedRest.directSources.length > 0) {
      const existingUrls = new Set((nativeHit?.sources ?? []).map((s) => s.url));
      const newFrSources = frembedRest.directSources.filter((s) => !existingUrls.has(s.url));
      if (newFrSources.length > 0) {
        nativeHit = {
          sources: [...newFrSources, ...(nativeHit?.sources ?? [])],
          subtitles: nativeHit?.subtitles ?? [],
        };
      }
    }
    if (!nativeHit && embedFallbacks.length > 0) {
      const directFromEmbeds = await extractDirectMediaFromEmbeds(
        embedFallbacks,
        data.lang,
        data.section,
      );
      if (directFromEmbeds.length > 0) {
        nativeHit = { sources: directFromEmbeds, subtitles: [] };
      }
    }

    if (nativeHit) {
      if (data.lang === "fr" && nativeHit.sources.length > 1) {
        nativeHit.sources.sort(
          (a, b) => Number(isFrenchOrMultiSource(b)) - Number(isFrenchOrMultiSource(a)),
        );
      }
      let subtitles = [...nativeHit.subtitles];
      const hasFrenchSub = subtitles.some(
        (s) =>
          /^(fr|fre|fra)\b/i.test(s.lang.trim()) ||
          /\b(french|fran[cç]ais|vostfr)\b/i.test(`${s.lang} ${s.label}`),
      );
      if (data.lang === "fr" && !hasFrenchSub && resolvedImdb) {
        const frSubs = await fetchFrenchOpenSubtitles({
          imdbId: resolvedImdb,
          season: data.season,
          episode: data.episode,
          isMovie: data.mediaType === "movie",
        });
        subtitles = [...frSubs, ...subtitles];
      }
      const primarySource = nativeHit.sources[0]!;
      const hasFrenchNativeSource = isFrenchOrMultiSource(primarySource);
      return {
        ok: true,
        streamUrl: primarySource.url,
        type: primarySource.type,
        provider: "SHADOW Stream",
        subtitles,
        embedUrl,
        sources: nativeHit.sources,
        embedFallbacks,
        hasFrenchAudio: hasFrenchNativeSource,
      };
    }

    const hasReachableEmbed = embedFallbacks.some((e) => e.available !== false);
    return {
      ok: false,
      streamUrl: null,
      type: "hls",
      provider: "SHADOW Stream",
      subtitles: [],
      embedUrl: hasReachableEmbed ? embedUrl : null,
      embedFallbacks: hasReachableEmbed ? embedFallbacks : [],
      hasFrenchAudio:
        data.lang === "fr" &&
        embedFallbacks.some((e) => e.available !== false && e.label.includes("VF")),
      titleUnavailable: !hasReachableEmbed,
      error: hasReachableEmbed
        ? "Using alternate player for this title."
        : "This title/movie is not available to stream yet",
    };
  } catch (error) {
    console.error("Media stream resolution failed", error);
    const embedFallbacks = await embedProbePromise.catch(() => []);
    const hasReachableEmbed = embedFallbacks.some((e) => e.available !== false);
    return {
      ok: false,
      streamUrl: null,
      type: "hls",
      provider: "SHADOW Stream",
      subtitles: [],
      embedUrl: hasReachableEmbed ? (embedFallbacks[0]?.url ?? null) : null,
      embedFallbacks: hasReachableEmbed ? embedFallbacks : [],
      titleUnavailable: !hasReachableEmbed,
      error: hasReachableEmbed
        ? "Stream temporarily unavailable."
        : "This title/movie is not available to stream yet",
    };
  }
}

export const getMediaStream = createServerFn({ method: "GET" })
  .inputValidator((input) => MediaStreamInputSchema.parse(input))
  .handler(async ({ data }): Promise<MediaStreamResult> => {
    try {
      setResponseHeader("Cache-Control", "no-store");
    } catch {
      /* ignore when invoked outside HTTP request context */
    }
    return resolveMediaStream(data);
  });
