import { extractMegaplayDirectStream } from "./anime-fr";
import { probeSingleEmbed } from "./embed-probe";
import { signMediaProxyUrl, signSubtitleProxyUrl } from "./media-proxy";
import {
  inferStreamType,
  type StreamSource,
  type StreamType,
  type SubtitleTrack,
} from "./resolver";
import { normalizeSkipInterval, type SkipSegments } from "./skip-times";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const ALLANIME_API = "https://api.allanime.day/api";
const ALLANIME_REFERER = "https://allmanga.to";

export interface AnimeEnServerResolution {
  source: StreamSource;
  subtitles: SubtitleTrack[];
  upstreamUrl: string;
  downloadUrl?: string | null;
  downloadType?: StreamType;
  provider: string;
  embedUrl?: string | null;
}

export interface AnimeEnOnyxResolution {
  source: StreamSource | null;
  subtitles: SubtitleTrack[];
  upstreamUrl: string;
  downloadUrl?: string | null;
  downloadType?: StreamType;
  provider: string;
  embedUrl: string | null;
  embedAvailable: boolean;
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

function stripSeasonSuffix(raw: string): string {
  return raw
    .replace(/\s*\([^)]*\)\s*/g, " ")
    .replace(/[:\-–]\s*(season|saison|part|cour|arc)\s*\d+.*$/i, "")
    .replace(/\s+(season|saison)\s*\d+.*$/i, "")
    .replace(/\s+\d+(st|nd|rd|th)\s+season.*$/i, "")
    .replace(/\s+(the\s+final\s+season|final\s+season).*$/i, "")
    .replace(/\s+(ii|iii|iv|v)\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildUniqueTitleQueries(titles: (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of titles) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length < 2) continue;
    const clean = stripSeasonSuffix(trimmed);
    const colonBase = clean.split(/[:\-–—]/)[0]?.trim() ?? "";
    const collapsed = clean.replace(/\s+/g, "");
    const spaced = clean.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\bDandadan\b/i, "Dan Da Dan");
    const variants = [
      trimmed,
      clean,
      ...(colonBase.length >= 3 && colonBase !== clean ? [colonBase] : []),
      ...(spaced !== clean ? [spaced] : []),
      ...(collapsed.length >= 4 && collapsed !== clean ? [collapsed] : []),
    ];
    for (const candidate of variants) {
      const k = normalizeTitle(candidate);
      if (k.length >= 2 && !seen.has(k)) {
        seen.add(k);
        out.push(candidate.trim());
      }
    }
  }
  return out;
}

const EN_TITLE_STOP_WORDS = new Set([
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
  "la",
  "le",
  "les",
  "du",
  "des",
]);

function scoreTitleMatch(
  candidateTitles: (string | null | undefined)[],
  queries: string[],
): number {
  let best = 0;
  for (const rawCand of candidateTitles) {
    if (!rawCand) continue;
    const normCand = normalizeTitle(rawCand);
    if (!normCand) continue;
    const cFlat = normCand.replace(/\s+/g, "");
    for (const q of queries) {
      const normQ = normalizeTitle(q);
      if (!normQ) continue;
      if (normCand === normQ) return 1000;
      const qFlat = normQ.replace(/\s+/g, "");
      if (cFlat === qFlat && cFlat.length >= 3) return 950;
      const rawQWords = normQ.split(" ").filter((w) => w.length > 1);
      const rawCWords = normCand.split(" ").filter((w) => w.length > 1);
      if (rawQWords.length === 0 || rawCWords.length === 0) continue;
      const qMeaningful = rawQWords.filter((w) => !EN_TITLE_STOP_WORDS.has(w));
      const cMeaningful = rawCWords.filter((w) => !EN_TITLE_STOP_WORDS.has(w));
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
      const spinOffPenalty =
        /\b(chuugakkou|junior high|sd|chibi|recap|special|spin)\b/i.test(normCand) &&
        !/\b(chuugakkou|junior high|sd|chibi)\b/i.test(normQ)
          ? -250
          : 0;
      const score = Math.round(ratio * 500) + prefixBonus + flatBonus + spinOffPenalty;
      if (score > best) best = score;
    }
  }
  return best;
}

function parseQualityScore(quality?: string | null): number {
  if (!quality) return 0;
  const m = /(\d{3,4})p?/i.exec(quality);
  return m?.[1] ? Number(m[1]) : 0;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function unwrapCtor<T>(mod: unknown): T | null {
  if (!mod) return null;
  if (typeof mod === "function") return mod as T;
  const obj = mod as { default?: unknown };
  if (typeof obj.default === "function") return obj.default as T;
  const inner = obj.default as { default?: unknown } | undefined;
  if (inner && typeof inner.default === "function") return inner.default as T;
  return null;
}

interface ConsumetSourceItem {
  url?: string;
  quality?: string;
  isM3U8?: boolean;
  isDub?: boolean;
}

interface ConsumetDownloadItem {
  url?: string;
  quality?: string;
}

interface ConsumetSubtitleItem {
  url?: string;
  lang?: string;
  label?: string;
}

interface ConsumetEpisodeResult {
  headers?: Record<string, string>;
  sources?: ConsumetSourceItem[];
  download?: ConsumetDownloadItem[];
  subtitles?: ConsumetSubtitleItem[];
  intro?: { start?: number | null; end?: number | null } | null;
  outro?: { start?: number | null; end?: number | null } | null;
}

function extractConsumetSkipSegments(
  epData?: ConsumetEpisodeResult | null,
): SkipSegments | undefined {
  if (!epData) return undefined;
  const intro = normalizeSkipInterval(epData.intro, { minDuration: 10, maxDuration: 240 });
  const outro = normalizeSkipInterval(epData.outro, { minDuration: 10, maxDuration: 240 });
  if (!intro && !outro) return undefined;
  return {
    intro: intro ?? null,
    outro: outro ?? null,
  };
}

interface ConsumetAnimePaheLike {
  search(query: string): Promise<{ results?: { id: string; title: string; type?: string }[] }>;
  fetchAnimeInfo(
    id: string,
    episodePage?: number,
  ): Promise<{ episodes?: { id: string; number: number; title?: string }[] }>;
  fetchEpisodeSources(episodeId: string): Promise<ConsumetEpisodeResult>;
}

interface ConsumetHianimeSearchItem {
  id: string;
  title: string;
  japaneseTitle?: string;
  aliasTitle?: string;
  dub?: number;
  sub?: number;
}

interface ConsumetHianimeLike {
  search(query: string): Promise<{
    results?: ConsumetHianimeSearchItem[];
  }>;
  fetchSearchSuggestions?(query: string): Promise<{
    results?: ConsumetHianimeSearchItem[];
  }>;
  fetchAnimeInfo(id: string): Promise<{
    episodes?: { id: string; number: number; isSubbed?: boolean; isDubbed?: boolean }[];
  }>;
  fetchEpisodeSources(
    episodeId: string,
    server?: string,
    subOrDub?: string,
  ): Promise<ConsumetEpisodeResult>;
}

interface ConsumetProxyClient {
  setAxiosAdapter?: (adapter: string) => void;
  client?: {
    defaults?: {
      adapter?: unknown;
      timeout?: number;
      headers?: {
        common?: Record<string, string>;
      };
    };
    get?: (url: string, config?: unknown) => Promise<{ data?: unknown }>;
  };
}

async function applyFetchAdapter(instance: unknown): Promise<void> {
  try {
    const inst = instance as ConsumetProxyClient | null;
    inst?.setAxiosAdapter?.("fetch");
    if (inst?.client?.defaults) {
      inst.client.defaults.adapter = "fetch";
      inst.client.defaults.timeout = 6500;
      if (inst.client.defaults.headers?.common) {
        inst.client.defaults.headers.common["User-Agent"] ??= BROWSER_UA;
      }
    }
    const axiosMod = await import("axios").catch(() => null);
    const axiosDefault = (axiosMod as { default?: { defaults?: { adapter?: unknown } } } | null)
      ?.default;
    if (axiosDefault?.defaults) {
      axiosDefault.defaults.adapter = "fetch";
    }
  } catch {
    /* ignore adapter setup failure */
  }
}

async function createAnimePaheClient(): Promise<ConsumetAnimePaheLike | null> {
  try {
    const mod = await import("@consumet/extensions/dist/providers/anime/animepahe.js");
    const Ctor = unwrapCtor<new (proxy?: unknown, adapter?: unknown) => ConsumetAnimePaheLike>(mod);
    if (Ctor) {
      const client = new Ctor(undefined, "fetch");
      await applyFetchAdapter(client);
      return client;
    }
  } catch {
    /* unavailable */
  }
  return null;
}

async function createHianimeClient(): Promise<{
  client: ConsumetHianimeLike;
  StreamingServers: Record<string, string>;
  SubOrSub: Record<string, string>;
} | null> {
  try {
    const [hiMod, typesMod] = await Promise.all([
      import("@consumet/extensions/dist/providers/anime/hianime.js"),
      import("@consumet/extensions/dist/models/types.js"),
    ]);
    const Ctor = unwrapCtor<new (proxy?: unknown, adapter?: unknown) => ConsumetHianimeLike>(hiMod);
    const typesObj = ((typesMod as { default?: unknown }).default ?? typesMod) as {
      StreamingServers?: Record<string, string>;
      SubOrSub?: Record<string, string>;
    };
    if (Ctor && typesObj.StreamingServers && typesObj.SubOrSub) {
      const client = new Ctor(undefined, "fetch");
      await applyFetchAdapter(client);
      const axiosClient = (client as unknown as ConsumetProxyClient).client;
      if (axiosClient?.defaults?.headers?.common) {
        axiosClient.defaults.headers.common["Referer"] ??= "https://hianime.to/";
      }
      // Consumet's Hianime.scrapeCardPage logs `console.error('Hianime scrapeCardPage error:', ...)`
      // whenever /search times out or returns 4xx/5xx. Intercept /search GET failures on this
      // client instance so failed searches resolve as empty HTML instead of spamming stderr.
      if (typeof axiosClient?.get === "function") {
        const origGet = axiosClient.get.bind(axiosClient);
        axiosClient.get = async (url: string, config?: unknown) => {
          const isSearchPageUrl =
            typeof url === "string" && url.includes("/search") && !url.includes("/ajax/");
          try {
            const res = await origGet(url, config);
            if (isSearchPageUrl && typeof res?.data !== "string") {
              return { ...res, data: "" };
            }
            return res;
          } catch (err) {
            if (isSearchPageUrl) {
              return { data: "" };
            }
            throw err;
          }
        };
      }
      return {
        client,
        StreamingServers: typesObj.StreamingServers,
        SubOrSub: typesObj.SubOrSub,
      };
    }
  } catch {
    /* unavailable */
  }
  return null;
}

async function createAnimeKaiClient(): Promise<{
  client: ConsumetHianimeLike;
  StreamingServers: Record<string, string>;
  SubOrSub: Record<string, string>;
} | null> {
  try {
    const [kaiMod, typesMod] = await Promise.all([
      import("@consumet/extensions/dist/providers/anime/animekai.js"),
      import("@consumet/extensions/dist/models/types.js"),
    ]);
    const Ctor =
      unwrapCtor<new (proxy?: unknown, adapter?: unknown) => ConsumetHianimeLike>(kaiMod);
    const typesObj = ((typesMod as { default?: unknown }).default ?? typesMod) as {
      StreamingServers?: Record<string, string>;
      SubOrSub?: Record<string, string>;
    };
    if (Ctor && typesObj.StreamingServers && typesObj.SubOrSub) {
      const client = new Ctor(undefined, "fetch");
      await applyFetchAdapter(client);
      const axiosClient = (client as unknown as ConsumetProxyClient).client;
      if (typeof axiosClient?.get === "function") {
        const origGet = axiosClient.get.bind(axiosClient);
        axiosClient.get = async (url: string, config?: unknown) => {
          const isSearchPageUrl = typeof url === "string" && url.includes("keyword=");
          try {
            const res = await origGet(url, config);
            if (isSearchPageUrl && typeof res?.data !== "string") {
              return { ...res, data: "" };
            }
            return res;
          } catch (err) {
            if (isSearchPageUrl) {
              return { data: "" };
            }
            throw err;
          }
        };
      }
      return {
        client,
        StreamingServers: typesObj.StreamingServers,
        SubOrSub: typesObj.SubOrSub,
      };
    }
  } catch {
    /* unavailable */
  }
  return null;
}

interface ConsumetKickAssLike {
  search(query: string): Promise<{ results?: { id: string; title: string; type?: string }[] }>;
  fetchAnimeInfo(id: string): Promise<{
    episodes?: { id: string; number: number; isSubbed?: boolean; isDubbed?: boolean }[];
  }>;
  fetchEpisodeSources(episodeId: string, server?: string): Promise<ConsumetEpisodeResult>;
}

async function createKickAssAnimeClient(): Promise<ConsumetKickAssLike | null> {
  try {
    const mod = await import("@consumet/extensions/dist/providers/anime/kickassanime.js");
    const Ctor = unwrapCtor<new (proxy?: unknown, adapter?: unknown) => ConsumetKickAssLike>(mod);
    if (Ctor) {
      const client = new Ctor(undefined, "fetch");
      await applyFetchAdapter(client);
      return client;
    }
  } catch {
    /* unavailable */
  }
  return null;
}

export async function resolveAnimePaheServer(params: {
  titles: (string | null | undefined)[];
  episode: number;
  audio: "sub" | "dub";
  isMovie?: boolean;
}): Promise<AnimeEnServerResolution | null> {
  const queries = buildUniqueTitleQueries(params.titles);
  if (queries.length === 0) return null;

  const client = await createAnimePaheClient();
  if (!client) return null;

  try {
    const searchHits: { id: string; title: string; score: number }[] = [];
    const seenIds = new Set<string>();
    const settled = await Promise.allSettled(
      queries.slice(0, 3).map((q) => withTimeout(client.search(q), 4200)),
    );
    for (const res of settled) {
      if (res.status !== "fulfilled") continue;
      for (const item of res.value?.results ?? []) {
        if (!item.id || !item.title || seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        let score = scoreTitleMatch([item.title], queries);
        const isMovieHit = /\bmovie\b/i.test(item.type ?? item.title);
        if (params.isMovie && isMovieHit) score += 80;
        if (!params.isMovie && isMovieHit) score -= 180;
        searchHits.push({ id: item.id, title: item.title, score });
      }
    }
    searchHits.sort((a, b) => b.score - a.score);
    const best = searchHits[0];
    if (!best || best.score < 160) return null;

    const findMatchingEp = (eps: { id: string; number: number; title?: string }[] | undefined) => {
      if (!eps?.length) return undefined;
      return (
        eps.find((e) => Number(e.number) === params.episode) ??
        (params.isMovie && params.episode === 1 && eps.length === 1 ? eps[0] : undefined)
      );
    };
    const estimatedPage = params.isMovie ? 1 : Math.max(1, Math.ceil(params.episode / 30));
    let info = await withTimeout(client.fetchAnimeInfo(best.id, estimatedPage), 4500);
    let epMatch = findMatchingEp(info?.episodes);
    if (!epMatch && estimatedPage !== 1) {
      info = await withTimeout(client.fetchAnimeInfo(best.id, 1), 4500);
      epMatch = findMatchingEp(info?.episodes);
    }
    if (!epMatch) {
      info = await withTimeout(client.fetchAnimeInfo(best.id, -1), 5000);
      epMatch = findMatchingEp(info?.episodes);
    }
    if (!epMatch?.id) return null;

    const epData = await withTimeout(client.fetchEpisodeSources(epMatch.id), 6500);
    const rawSources = (epData?.sources ?? []).filter((s) => Boolean(s.url));
    if (rawSources.length === 0) return null;

    // Strictly respect sub vs dub: never return Japanese sub on a Dub request.
    const audioMatched = rawSources.filter((s) =>
      params.audio === "dub" ? s.isDub === true : s.isDub !== true,
    );
    if (audioMatched.length === 0) return null;

    audioMatched.sort((a, b) => parseQualityScore(b.quality) - parseQualityScore(a.quality));
    const chosen = audioMatched[0]!;
    if (!chosen.url) return null;

    const referer =
      epData.headers?.["Referer"] || epData.headers?.["referer"] || "https://kwik.cx/";
    const proxiedStreamUrl = signMediaProxyUrl(chosen.url, referer);
    const streamType = chosen.isM3U8 ? "hls" : inferStreamType(chosen.url);

    // Match direct .mp4 downloads from AnimePahe's Kwik extractor while rejecting HTML wrapper pages (e.g. pahe.win).
    const isDirectMediaDownload = (raw: string | undefined): boolean => {
      if (!raw || !/^https?:\/\//i.test(raw)) return false;
      if (/(?:^|\.)pahe\.win\b/i.test(raw)) return false;
      if (/\/f\/[a-z0-9]+/i.test(raw) && !/\.(?:mp4|m3u8)(?:\?|$)/i.test(raw)) return false;
      return true;
    };
    const rawDownloads = (epData.download ?? []).filter((d) => isDirectMediaDownload(d.url));
    const audioDownloads = rawDownloads.filter((d) => {
      const q = (d.quality ?? "").toLowerCase();
      const looksEng = /\beng\b|\bdub\b|\benglish\b/.test(q);
      return params.audio === "dub" ? looksEng : !looksEng;
    });
    const bestDownload =
      (audioDownloads.length > 0
        ? audioDownloads
        : params.audio === "sub"
          ? rawDownloads
          : []
      ).sort((a, b) => parseQualityScore(b.quality) - parseQualityScore(a.quality))[0] ?? null;

    const downloadUrl = bestDownload?.url
      ? signMediaProxyUrl(bestDownload.url, referer)
      : proxiedStreamUrl;
    const downloadType: StreamType = bestDownload?.url ? "mp4" : streamType;

    const source: StreamSource = {
      url: proxiedStreamUrl,
      type: streamType,
      label: `Server 2 · Nova (${params.audio.toUpperCase()})`,
      lang: params.audio === "dub" ? "en" : "ja",
      serverId: "animepahe",
      provider: "SHADOW Nova",
      downloadUrl,
      downloadType,
    };

    return {
      source,
      subtitles: [],
      upstreamUrl: chosen.url,
      downloadUrl,
      downloadType,
      provider: "SHADOW Nova",
    };
  } catch {
    return null;
  }
}

const HIANIME_MIRRORS = [
  "https://aniwatch.ch",
  "https://anikototv.bz",
  "https://hianime.fm",
] as const;

function parseHianimeMirrorSearchHtml(
  html: string,
  queries: string[],
  isMovie?: boolean,
): { slug: string; title: string; score: number }[] {
  const hits: { slug: string; title: string; score: number }[] = [];
  const seen = new Set<string>();
  const anchorMatches = html.matchAll(
    /<a\b([^>]*href=["'](?:https?:\/\/[^"']*)?\/watch\/([^"'?#/]+)(?:\/[^"'?#]*)?["'][^>]*)>([\s\S]*?)<\/a>/gi,
  );
  for (const m of anchorMatches) {
    const attrs = m[1] ?? "";
    const slug = (m[2] ?? "").replace(/\/+$/, "");
    const inner = m[3] ?? "";
    if (!slug || seen.has(slug)) continue;
    const titleAttr = /\btitle=["']([^"']+)["']/i.exec(attrs)?.[1];
    const jname = /\bdata-jname=["']([^"']+)["']/i.exec(inner)?.[1];
    const filmName = /class=["'][^"']*(?:film-name|d-title)[^"']*["'][^>]*>([\s\S]*?)<\//i
      .exec(inner)?.[1]
      ?.replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const innerText = inner
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const slugTitle = slug.replace(/[-_]+/g, " ");
    const displayTitle = filmName || titleAttr || innerText || slugTitle;
    if (!displayTitle || displayTitle.length < 2) continue;
    seen.add(slug);
    let score = scoreTitleMatch([displayTitle, jname, slugTitle], queries);
    const isMovieHit = /\b(movie|film|encounter|evil eye)\b/i.test(`${displayTitle} ${slug}`);
    if (isMovie && isMovieHit) score += 90;
    if (!isMovie && isMovieHit) score -= 180;
    hits.push({ slug, title: displayTitle, score });
  }
  return hits;
}

async function resolveHianimeMirrorOrigin(
  origin: string,
  queries: string[],
  params: { episode: number; audio: "sub" | "dub"; isMovie?: boolean },
): Promise<AnimeEnServerResolution | null> {
  try {
    const searchHits: { slug: string; title: string; score: number }[] = [];
    for (const q of queries.slice(0, 2)) {
      const res = await fetch(`${origin}/search?keyword=${encodeURIComponent(q)}`, {
        headers: {
          "User-Agent": BROWSER_UA,
          Referer: `${origin}/`,
          Accept: "text/html",
        },
        signal: AbortSignal.timeout(4000),
      }).catch(() => null);
      if (!res?.ok) continue;
      searchHits.push(...parseHianimeMirrorSearchHtml(await res.text(), queries, params.isMovie));
      if (searchHits.some((h) => h.score >= 850)) break;
    }

    searchHits.sort((a, b) => b.score - a.score);
    const best = searchHits[0];
    if (!best || best.score < 160) return null;

    const watchUrl = `${origin}/watch/${best.slug}/ep-${params.episode}`;
    const watchRes = await fetch(watchUrl, {
      headers: { "User-Agent": BROWSER_UA, Referer: `${origin}/`, Accept: "text/html" },
      signal: AbortSignal.timeout(4000),
    }).catch(() => null);
    if (!watchRes?.ok) return null;
    const watchHtml = await watchRes.text();

    const dataId =
      /id=["']watch-main["'][^>]*\bdata-id=["'](\d+)["']/i.exec(watchHtml)?.[1] ??
      /\bdata-id=["'](\d+)["'][^>]*id=["']watch-main["']/i.exec(watchHtml)?.[1] ??
      /\bdata-anime-id=["'](\d+)["']/i.exec(watchHtml)?.[1];
    if (!dataId) return null;

    const epListRes = await fetch(`${origin}/ajax/episode/list/${dataId}`, {
      headers: {
        "User-Agent": BROWSER_UA,
        Referer: watchUrl,
        "X-Requested-With": "XMLHttpRequest",
        Accept: "application/json, text/html",
      },
      signal: AbortSignal.timeout(4000),
    }).catch(() => null);
    if (!epListRes?.ok) return null;
    const epListCt = (epListRes.headers.get("content-type") ?? "").toLowerCase();
    const epListHtml = epListCt.includes("json")
      ? (((await epListRes.json()) as { result?: string; html?: string }).result ??
        (
          (await epListRes
            .clone()
            .json()
            .catch(() => ({}))) as { html?: string }
        ).html ??
        "")
      : await epListRes.text();
    if (!epListHtml) return null;

    let serverIdsToken: string | null = null;
    let firstMovieToken: string | null = null;
    let epAnchorCount = 0;
    for (const tag of epListHtml.matchAll(/<a\b([^>]+)>([\s\S]*?)<\/a>/gi)) {
      const attrs = tag[1] ?? "";
      const inner = (tag[2] ?? "").replace(/<[^>]+>/g, " ").trim();
      const idsAttr =
        /\bdata-ids=["']([^"']+)["']/i.exec(attrs)?.[1] ??
        /\bdata-id=["']([^"']+)["']/i.exec(attrs)?.[1];
      const hrefAttr = /\bhref=["']([^"']+)["']/i.exec(attrs)?.[1] ?? "";
      const numRaw =
        /\bdata-num(?:ber)?=["'](\d+)["']/i.exec(attrs)?.[1] ??
        /ep-(\d+)/i.exec(hrefAttr)?.[1] ??
        /^\d+$/.exec(inner)?.[0];
      if (idsAttr) {
        epAnchorCount += 1;
        firstMovieToken ??= idsAttr;
      }
      if (idsAttr && numRaw && Number(numRaw) === params.episode) {
        serverIdsToken = idsAttr;
        break;
      }
    }
    if (!serverIdsToken && params.isMovie && params.episode === 1 && epAnchorCount === 1) {
      serverIdsToken = firstMovieToken;
    }
    if (!serverIdsToken) return null;

    const srvListRes = await fetch(
      `${origin}/ajax/server/list?servers=${encodeURIComponent(serverIdsToken)}`,
      {
        headers: {
          "User-Agent": BROWSER_UA,
          Referer: watchUrl,
          "X-Requested-With": "XMLHttpRequest",
          Accept: "application/json, text/html",
        },
        signal: AbortSignal.timeout(4000),
      },
    ).catch(() => null);
    if (!srvListRes?.ok) return null;
    const srvListCt = (srvListRes.headers.get("content-type") ?? "").toLowerCase();
    const srvListHtml = srvListCt.includes("json")
      ? (((await srvListRes.json()) as { result?: string; html?: string }).result ?? "")
      : await srvListRes.text();
    if (!srvListHtml) return null;

    const linkIds: string[] = [];
    const wantedType = params.audio === "dub" ? "dub" : "sub";
    // Match anikototv.bz (`data-type="sub|dub"`) or aniwatch.ch (`ps_-block-sub|ps_-block-dub`) sections cleanly.
    const sectionMatches = [
      ...srvListHtml.matchAll(
        /(?:class=["'][^"']*ps_-block-(sub|dub)[^"']*["']|data-type=["'](sub|dub)["'])[\s\S]*?(?=(?:class=["'][^"']*ps_-block-(?:sub|dub)|data-type=["'](?:sub|dub)["']|$))/gi,
      ),
    ];
    for (const sec of sectionMatches) {
      const secType = (sec[1] ?? sec[2] ?? "").toLowerCase();
      if (secType !== wantedType) continue;
      for (const m of sec[0].matchAll(/\bdata-link-id=["']([^"']+)["']/gi)) {
        if (m[1] && !linkIds.includes(m[1])) linkIds.push(m[1]);
      }
    }
    if (linkIds.length === 0) {
      for (const tag of srvListHtml.matchAll(/<[^>]*\bdata-link-id=["']([^"']+)["'][^>]*>/gi)) {
        const block = tag[0] ?? "";
        const dataType = /\bdata-type=["']([^"']+)["']/i.exec(block)?.[1]?.toLowerCase();
        if (dataType && dataType !== wantedType) continue;
        if (!dataType && params.audio === "dub") continue;
        if (tag[1] && !linkIds.includes(tag[1])) linkIds.push(tag[1]);
      }
    }
    if (linkIds.length === 0) return null;

    for (const linkId of linkIds.slice(0, 3)) {
      const srcRes = await fetch(`${origin}/ajax/server?get=${encodeURIComponent(linkId)}`, {
        headers: {
          "User-Agent": BROWSER_UA,
          Referer: watchUrl,
          "X-Requested-With": "XMLHttpRequest",
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(4000),
      }).catch(() => null);
      if (!srcRes?.ok) continue;
      const srcJson = (await srcRes.json().catch(() => null)) as {
        result?: {
          url?: string;
          skip_data?: { intro?: [number, number]; outro?: [number, number] };
        };
      } | null;
      const embedUrl = srcJson?.result?.url;
      if (!embedUrl || !/^https?:\/\//i.test(embedUrl)) continue;

      let resolvedSource: StreamSource | null = null;
      let resolvedSubs: SubtitleTrack[] = [];
      let rawUpstream: string | null = null;

      if (/megaplay\.buzz|vidtube\.site/i.test(embedUrl)) {
        const mp = await extractMegaplayDirectStream(embedUrl, {
          requestedAudio: params.audio,
          label: `Server 3 · Pulse (${params.audio.toUpperCase()})`,
          langLabel: params.audio.toUpperCase(),
          streamLang: params.audio === "dub" ? "en" : "ja",
        }).catch(() => null);
        if (mp?.source?.url) {
          resolvedSource = mp.source;
          resolvedSubs = mp.subtitles;
          rawUpstream = mp.rawUpstreamUrl ?? mp.source.url;
        }
      }

      if (!resolvedSource) {
        const onyxExt = await extractOnyxEmbedMedia(embedUrl).catch(() => null);
        const bestStream = onyxExt?.sources
          .filter((s) => Boolean(s.url))
          .sort((a, b) => parseQualityScore(b.quality) - parseQualityScore(a.quality))[0];
        if (bestStream?.url) {
          const proxiedUrl = signMediaProxyUrl(bestStream.url, onyxExt!.referer);
          const streamType = bestStream.isM3U8 ? "hls" : inferStreamType(bestStream.url);
          resolvedSource = {
            url: proxiedUrl,
            type: streamType,
            label: `Server 3 · Pulse (${params.audio.toUpperCase()})`,
            lang: params.audio === "dub" ? "en" : "ja",
          };
          rawUpstream = bestStream.url;
        }
      }

      if (!resolvedSource?.url) continue;

      const skipIntro = Array.isArray(srcJson?.result?.skip_data?.intro)
        ? normalizeSkipInterval(
            {
              start: srcJson.result.skip_data.intro[0],
              end: srcJson.result.skip_data.intro[1],
            },
            { minDuration: 10, maxDuration: 240 },
          )
        : null;
      const skipOutro = Array.isArray(srcJson?.result?.skip_data?.outro)
        ? normalizeSkipInterval(
            {
              start: srcJson.result.skip_data.outro[0],
              end: srcJson.result.skip_data.outro[1],
            },
            { minDuration: 10, maxDuration: 240 },
          )
        : null;
      const mirrorSkip: SkipSegments | undefined =
        skipIntro || skipOutro ? { intro: skipIntro ?? null, outro: skipOutro ?? null } : undefined;

      return {
        source: {
          ...resolvedSource,
          label: `Server 3 · Pulse (${params.audio.toUpperCase()})`,
          lang: params.audio === "dub" ? "en" : "ja",
          serverId: "hianime-allanime",
          provider: "SHADOW Pulse",
          ...(resolvedSubs.length > 0 ? { subtitles: resolvedSubs } : {}),
          downloadUrl: resolvedSource.url,
          downloadType: resolvedSource.type,
          ...(mirrorSkip ? { skipSegments: mirrorSkip } : {}),
        },
        subtitles: resolvedSubs,
        upstreamUrl: rawUpstream ?? resolvedSource.url,
        downloadUrl: resolvedSource.url,
        downloadType: resolvedSource.type,
        provider: "SHADOW Pulse",
        embedUrl,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function resolveHianimeServer(params: {
  titles: (string | null | undefined)[];
  episode: number;
  audio: "sub" | "dub";
  isMovie?: boolean;
}): Promise<AnimeEnServerResolution | null> {
  const queries = buildUniqueTitleQueries(params.titles);
  if (queries.length === 0) return null;

  const loaded = await createHianimeClient();
  if (loaded) {
    const { client, StreamingServers, SubOrSub } = loaded;
    try {
      const hits: {
        id: string;
        title: string;
        japaneseTitle?: string | undefined;
        score: number;
      }[] = [];
      const seen = new Set<string>();
      const collectResults = (items: ConsumetHianimeSearchItem[] | undefined) => {
        for (const item of items ?? []) {
          if (!item.id || seen.has(item.id)) continue;
          seen.add(item.id);
          const score = scoreTitleMatch([item.title, item.japaneseTitle, item.aliasTitle], queries);
          hits.push({ id: item.id, title: item.title, japaneseTitle: item.japaneseTitle, score });
        }
      };

      const settled = await Promise.allSettled(
        queries.slice(0, 2).map((q) => {
          const safeQuery = q.includes("%") ? encodeURIComponent(q) : q;
          return withTimeout(client.search(safeQuery), 5500);
        }),
      );
      for (const r of settled) {
        if (r.status === "fulfilled") {
          collectResults(r.value?.results);
        }
      }

      if (params.isMovie) {
        for (const h of hits) {
          const isMovieHit = /\b(movie|film|encounter|the movie)\b/i.test(
            `${h.title} ${h.japaneseTitle ?? ""}`,
          );
          if (isMovieHit) h.score += 90;
        }
      }

      if (hits.length === 0 && typeof client.fetchSearchSuggestions === "function") {
        try {
          const suggest = await withTimeout(client.fetchSearchSuggestions(queries[0]!), 4500);
          collectResults(suggest?.results);
        } catch {
          /* ignore suggestion fallback failure */
        }
      }

      hits.sort((a, b) => b.score - a.score);
      const best = hits[0];
      if (best && best.score >= 160) {
        const info = await withTimeout(client.fetchAnimeInfo(best.id), 5500);
        const epMatch =
          info?.episodes?.find((e) => Number(e.number) === params.episode) ??
          (params.isMovie && params.episode === 1 && info?.episodes?.length === 1
            ? info.episodes[0]
            : undefined);
        if (
          epMatch?.id &&
          !(params.audio === "dub" && epMatch.isDubbed === false) &&
          !(params.audio === "sub" && epMatch.isSubbed === false)
        ) {
          const mode = params.audio === "dub" ? SubOrSub["DUB"] : SubOrSub["SUB"];
          const serversToTry = [
            StreamingServers["VidCloud"],
            StreamingServers["VidStreaming"],
          ].filter((v): v is string => Boolean(v));

          let epData: ConsumetEpisodeResult | null = null;
          for (const srv of serversToTry) {
            try {
              const res = await withTimeout(
                client.fetchEpisodeSources(epMatch.id, srv, mode),
                5500,
              );
              if (res?.sources?.some((s) => Boolean(s.url))) {
                epData = res;
                break;
              }
            } catch {
              /* try next server */
            }
          }
          if (epData?.sources?.length) {
            const sorted = [...epData.sources]
              .filter((s) => Boolean(s.url))
              .sort((a, b) => parseQualityScore(b.quality) - parseQualityScore(a.quality));
            const chosen = sorted[0];
            if (chosen?.url) {
              const referer =
                epData.headers?.["Referer"] || epData.headers?.["referer"] || "https://hianime.to/";
              const proxiedUrl = signMediaProxyUrl(chosen.url, referer);
              const streamType = chosen.isM3U8 ? "hls" : inferStreamType(chosen.url);

              const subtitles: SubtitleTrack[] = [];
              const seenSub = new Set<string>();
              for (const tr of epData.subtitles ?? []) {
                if (!tr.url || !/^https?:\/\//i.test(tr.url)) continue;
                if (
                  /\bthumb(nail)?s?\b/i.test(tr.label ?? tr.lang ?? "") ||
                  /thumbnails\.vtt/i.test(tr.url)
                ) {
                  continue;
                }
                const signedSub = signSubtitleProxyUrl(tr.url, referer);
                if (seenSub.has(signedSub)) continue;
                seenSub.add(signedSub);
                const rawLang = (tr.lang ?? tr.label ?? "en").toLowerCase();
                const langCode = /\bfrench|fran[cç]ais|fr\b/i.test(rawLang)
                  ? "fr"
                  : /\bspanish|es\b/i.test(rawLang)
                    ? "es"
                    : "en";
                subtitles.push({
                  url: signedSub,
                  lang: langCode,
                  label: tr.label || tr.lang || "English",
                });
              }

              const hiSkipSegments = extractConsumetSkipSegments(epData);
              return {
                source: {
                  url: proxiedUrl,
                  type: streamType,
                  label: `Server 3 · Pulse (${params.audio.toUpperCase()})`,
                  lang: params.audio === "dub" ? "en" : "ja",
                  serverId: "hianime-allanime",
                  provider: "SHADOW Pulse",
                  ...(subtitles.length > 0 ? { subtitles } : {}),
                  downloadUrl: proxiedUrl,
                  downloadType: streamType,
                  ...(hiSkipSegments ? { skipSegments: hiSkipSegments } : {}),
                },
                subtitles,
                upstreamUrl: chosen.url,
                downloadUrl: proxiedUrl,
                downloadType: streamType,
                provider: "SHADOW Pulse",
              };
            }
          }
        }
      }
    } catch {
      /* fall through to live mirror sites cleanly */
    }
  }

  for (const mirrorOrigin of HIANIME_MIRRORS) {
    const mirrorHit = await resolveHianimeMirrorOrigin(mirrorOrigin, queries, params);
    if (mirrorHit) return mirrorHit;
  }
  return null;
}

export function decodeAllAnimeClockPath(encoded: string): string {
  if (!encoded.startsWith("--")) return encoded;
  const hex = encoded.slice(2);
  let out = "";
  for (let i = 0; i + 1 < hex.length; i += 2) {
    const byte = Number.parseInt(hex.slice(i, i + 2), 16);
    if (Number.isNaN(byte)) continue;
    out += String.fromCharCode(byte ^ 0x38);
  }
  return out;
}

export async function resolveAllAnimeServer(params: {
  titles: (string | null | undefined)[];
  episode: number;
  audio: "sub" | "dub";
  isMovie?: boolean;
}): Promise<AnimeEnServerResolution | null> {
  const queries = buildUniqueTitleQueries(params.titles);
  if (queries.length === 0) return null;

  try {
    const mode = params.audio === "dub" ? "dub" : "sub";
    const searchQuery = `query($search: SearchInput, $limit: Int, $page: Int, $translationType: VaildTranslationTypeEnumType, $countryOrigin: VaildCountryOriginEnumType) {
      shows(search: $search, limit: $limit, page: $page, translationType: $translationType, countryOrigin: $countryOrigin) {
        edges {
          _id
          name
          englishName
          nativeName
          __typename
          availableEpisodes
        }
      }
    }`;

    const searchCandidates: { id: string; score: number }[] = [];
    const seenShows = new Set<string>();

    const settled = await Promise.allSettled(
      queries.slice(0, 2).map(async (q) => {
        const res = await fetch(ALLANIME_API, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": BROWSER_UA,
            Referer: `${ALLANIME_REFERER}/`,
          },
          body: JSON.stringify({
            query: searchQuery,
            variables: {
              search: { allowAdult: false, allowUnknown: false, query: q },
              limit: 8,
              page: 1,
              translationType: mode,
              countryOrigin: "ALL",
            },
          }),
          signal: AbortSignal.timeout(3800),
        });
        if (!res.ok) return [];
        const json = (await res.json()) as {
          data?: {
            shows?: {
              edges?: {
                _id: string;
                name?: string | null;
                englishName?: string | null;
                nativeName?: string | null;
                availableEpisodes?: { sub?: number; dub?: number } | null;
              }[];
            };
          };
        };
        return json.data?.shows?.edges ?? [];
      }),
    );

    for (const r of settled) {
      if (r.status !== "fulfilled") continue;
      for (const show of r.value) {
        if (!show._id || seenShows.has(show._id)) continue;
        seenShows.add(show._id);
        const availCount = show.availableEpisodes?.[mode] ?? 0;
        if (availCount + 1 < (params.isMovie ? 1 : params.episode)) continue;
        let score = scoreTitleMatch([show.name, show.englishName, show.nativeName], queries);
        const isMovieHit = /\b(movie|film|encounter)\b/i.test(
          `${show.name ?? ""} ${show.englishName ?? ""}`,
        );
        if (params.isMovie && isMovieHit) score += 80;
        if (!params.isMovie && isMovieHit) score -= 180;
        searchCandidates.push({ id: show._id, score });
      }
    }

    searchCandidates.sort((a, b) => b.score - a.score);
    const best = searchCandidates[0];
    if (!best || best.score < 160) return null;

    const epQuery = `query($showId: String!, $translationType: VaildTranslationTypeEnumType!, $episodeString: String!) {
      episode(showId: $showId, translationType: $translationType, episodeString: $episodeString) {
        episodeString
        sourceUrls
      }
    }`;

    const fetchAllAnimeEp = async (epStr: string) => {
      const epRes = await fetch(ALLANIME_API, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": BROWSER_UA,
          Referer: `${ALLANIME_REFERER}/`,
        },
        body: JSON.stringify({
          query: epQuery,
          variables: {
            showId: best.id,
            translationType: mode,
            episodeString: epStr,
          },
        }),
        signal: AbortSignal.timeout(4000),
      });
      if (!epRes.ok) return [];
      const epJson = (await epRes.json()) as {
        data?: {
          episode?: {
            sourceUrls?: {
              sourceUrl?: string;
              sourceName?: string;
              priority?: number;
              type?: string;
            }[];
          };
        };
      };
      return [...(epJson.data?.episode?.sourceUrls ?? [])];
    };

    let rawSourceUrls = await fetchAllAnimeEp(String(params.episode));
    if (rawSourceUrls.length === 0 && params.episode < 10) {
      rawSourceUrls = await fetchAllAnimeEp(String(params.episode).padStart(2, "0"));
    }
    const sourceUrls = rawSourceUrls.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));

    for (const item of sourceUrls) {
      if (!item.sourceUrl) continue;
      const decoded = decodeAllAnimeClockPath(item.sourceUrl);
      if (decoded.startsWith("/apivone/clock") || decoded.includes("clock")) {
        const clockUrl = decoded.startsWith("http")
          ? decoded.replace("/clock?", "/clock.json?")
          : `https://allanime.day${decoded.replace("/clock?", "/clock.json?")}`;
        try {
          const cr = await fetch(clockUrl, {
            headers: { "User-Agent": BROWSER_UA, Referer: `${ALLANIME_REFERER}/` },
            signal: AbortSignal.timeout(3500),
          });
          if (!cr.ok) continue;
          const clockData = (await cr.json()) as {
            links?: { link?: string; hls?: boolean; mp4?: boolean; resolutionStr?: string }[];
          };
          const validLinks = (clockData.links ?? []).filter(
            (l) => l.link && /^https?:\/\//i.test(l.link),
          );
          if (validLinks.length === 0) continue;
          const chosen = validLinks[0]!;
          const targetUrl = chosen.link!;
          const proxiedUrl = signMediaProxyUrl(targetUrl, `${ALLANIME_REFERER}/`);
          const streamType = chosen.hls ? "hls" : chosen.mp4 ? "mp4" : inferStreamType(targetUrl);
          return {
            source: {
              url: proxiedUrl,
              type: streamType,
              label: `Server 3 · Pulse (${params.audio.toUpperCase()})`,
              lang: params.audio === "dub" ? "en" : "ja",
              serverId: "hianime-allanime",
              provider: "SHADOW Pulse",
              ...(streamType === "mp4"
                ? { downloadUrl: proxiedUrl, downloadType: "mp4" as const }
                : {}),
            },
            subtitles: [],
            upstreamUrl: targetUrl,
            downloadUrl: streamType === "mp4" ? proxiedUrl : null,
            downloadType: streamType,
            provider: "SHADOW Pulse",
          };
        } catch {
          /* try next sourceUrl */
        }
      } else if (/^https?:\/\/[^"'\\\s]+\.(?:m3u8|mp4)(?:\?|$)/i.test(decoded)) {
        const proxiedUrl = signMediaProxyUrl(decoded, `${ALLANIME_REFERER}/`);
        const streamType = inferStreamType(decoded);
        return {
          source: {
            url: proxiedUrl,
            type: streamType,
            label: `Server 3 · Pulse (${params.audio.toUpperCase()})`,
            lang: params.audio === "dub" ? "en" : "ja",
            serverId: "hianime-allanime",
            provider: "SHADOW Pulse",
            ...(streamType === "mp4"
              ? { downloadUrl: proxiedUrl, downloadType: "mp4" as const }
              : {}),
          },
          subtitles: [],
          upstreamUrl: decoded,
          downloadUrl: streamType === "mp4" ? proxiedUrl : null,
          downloadType: streamType,
          provider: "SHADOW Pulse",
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

export async function resolveAnimeKaiServer(params: {
  titles: (string | null | undefined)[];
  episode: number;
  audio: "sub" | "dub";
  isMovie?: boolean;
}): Promise<AnimeEnServerResolution | null> {
  const queries = buildUniqueTitleQueries(params.titles);
  if (queries.length === 0) return null;

  const loaded = await createAnimeKaiClient();
  if (!loaded) return null;
  const { client, StreamingServers, SubOrSub } = loaded;

  try {
    const hits: { id: string; title: string; score: number }[] = [];
    const seen = new Set<string>();
    const settled = await Promise.allSettled(
      queries.slice(0, 2).map((q) => withTimeout(client.search(q), 5000)),
    );
    for (const r of settled) {
      if (r.status !== "fulfilled") continue;
      for (const item of r.value?.results ?? []) {
        if (!item.id || seen.has(item.id)) continue;
        seen.add(item.id);
        let score = scoreTitleMatch([item.title, item.japaneseTitle, item.aliasTitle], queries);
        const isMovieHit = /\b(movie|film)\b/i.test(item.title);
        if (params.isMovie && isMovieHit) score += 80;
        if (!params.isMovie && isMovieHit) score -= 180;
        hits.push({ id: item.id, title: item.title, score });
      }
    }
    hits.sort((a, b) => b.score - a.score);
    const best = hits[0];
    if (!best || best.score < 160) return null;

    const info = await withTimeout(client.fetchAnimeInfo(best.id), 5000);
    const epMatch =
      info?.episodes?.find((e) => Number(e.number) === params.episode) ??
      (params.isMovie && params.episode === 1 && info?.episodes?.length === 1
        ? info.episodes[0]
        : undefined);
    if (!epMatch?.id) return null;
    if (params.audio === "dub" && epMatch.isDubbed === false) return null;
    if (params.audio === "sub" && epMatch.isSubbed === false) return null;

    const mode = params.audio === "dub" ? SubOrSub["DUB"] : SubOrSub["SUB"];
    const serversToTry = [StreamingServers["VidCloud"], StreamingServers["VidStreaming"]].filter(
      (v): v is string => Boolean(v),
    );
    let epData: ConsumetEpisodeResult | null = null;
    for (const srv of serversToTry.length ? serversToTry : [undefined]) {
      try {
        const res = await withTimeout(client.fetchEpisodeSources(epMatch.id, srv, mode), 5000);
        if (res?.sources?.some((s) => Boolean(s.url))) {
          epData = res;
          break;
        }
      } catch {
        /* try next server */
      }
    }
    if (!epData?.sources?.length) return null;

    const sorted = [...epData.sources]
      .filter((s) => Boolean(s.url))
      .sort((a, b) => parseQualityScore(b.quality) - parseQualityScore(a.quality));
    const chosen = sorted[0];
    if (!chosen?.url) return null;

    const referer =
      epData.headers?.["Referer"] || epData.headers?.["referer"] || "https://animekai.to/";
    const proxiedUrl = signMediaProxyUrl(chosen.url, referer);
    const streamType = chosen.isM3U8 ? "hls" : inferStreamType(chosen.url);

    const subtitles: SubtitleTrack[] = [];
    const seenSub = new Set<string>();
    for (const tr of epData.subtitles ?? []) {
      if (!tr.url || !/^https?:\/\//i.test(tr.url)) continue;
      if (/\bthumb(nail)?s?\b/i.test(tr.label ?? tr.lang ?? "")) continue;
      const signedSub = signSubtitleProxyUrl(tr.url, referer);
      if (seenSub.has(signedSub)) continue;
      seenSub.add(signedSub);
      const rawLang = (tr.lang ?? tr.label ?? "en").toLowerCase();
      const langCode = /\bfrench|fran[cç]ais|fr\b/i.test(rawLang) ? "fr" : "en";
      subtitles.push({ url: signedSub, lang: langCode, label: tr.label || tr.lang || "English" });
    }

    const kaiSkipSegments = extractConsumetSkipSegments(epData);
    return {
      source: {
        url: proxiedUrl,
        type: streamType,
        label: `Server 4 · Kai (${params.audio.toUpperCase()})`,
        lang: params.audio === "dub" ? "en" : "ja",
        serverId: "animekai",
        provider: "SHADOW Kai",
        ...(subtitles.length > 0 ? { subtitles } : {}),
        ...(streamType === "mp4" ? { downloadUrl: proxiedUrl, downloadType: "mp4" as const } : {}),
        ...(kaiSkipSegments ? { skipSegments: kaiSkipSegments } : {}),
      },
      subtitles,
      upstreamUrl: chosen.url,
      downloadUrl: streamType === "mp4" ? proxiedUrl : null,
      downloadType: streamType,
      provider: "SHADOW Kai",
    };
  } catch {
    return null;
  }
}

export async function resolveKickAssAnimeServer(params: {
  titles: (string | null | undefined)[];
  episode: number;
  audio: "sub" | "dub";
  isMovie?: boolean;
}): Promise<AnimeEnServerResolution | null> {
  // KickAssAnime predominantly indexes subbed releases reliably; avoid mis-serving sub on dub requests.
  if (params.audio === "dub") return null;
  const queries = buildUniqueTitleQueries(params.titles);
  if (queries.length === 0) return null;

  const client = await createKickAssAnimeClient();
  if (!client) return null;

  try {
    const settled = await Promise.allSettled(
      queries.slice(0, 2).map((q) => withTimeout(client.search(q), 4500)),
    );
    const hits: { id: string; title: string; score: number }[] = [];
    const seen = new Set<string>();
    for (const r of settled) {
      if (r.status !== "fulfilled") continue;
      for (const item of r.value?.results ?? []) {
        if (!item.id || seen.has(item.id)) continue;
        seen.add(item.id);
        let score = scoreTitleMatch([item.title], queries);
        const isMovieHit = /\b(movie|film)\b/i.test(item.type ?? item.title);
        if (params.isMovie && isMovieHit) score += 80;
        if (!params.isMovie && isMovieHit) score -= 180;
        hits.push({
          id: item.id,
          title: item.title,
          score,
        });
      }
    }
    hits.sort((a, b) => b.score - a.score);
    const best = hits[0];
    if (!best || best.score < 160) return null;

    const info = await withTimeout(client.fetchAnimeInfo(best.id), 4500);
    const epMatch =
      info?.episodes?.find((e) => Number(e.number) === params.episode) ??
      (params.isMovie && params.episode === 1 && info?.episodes?.length === 1
        ? info.episodes[0]
        : undefined);
    if (!epMatch?.id) return null;

    const epData = await withTimeout(client.fetchEpisodeSources(epMatch.id), 5000);
    const chosen = (epData?.sources ?? []).find((s) => Boolean(s.url));
    if (!chosen?.url) return null;

    const referer = epData.headers?.["Referer"] || "https://kickassanime.mx/";
    const proxiedUrl = signMediaProxyUrl(chosen.url, referer);
    const streamType = chosen.isM3U8 ? "hls" : inferStreamType(chosen.url);
    return {
      source: {
        url: proxiedUrl,
        type: streamType,
        label: `Server 5 · Aurora (${params.audio.toUpperCase()})`,
        lang: "ja",
        serverId: "aurora",
        provider: "SHADOW Aurora",
        ...(streamType === "mp4" ? { downloadUrl: proxiedUrl, downloadType: "mp4" as const } : {}),
      },
      subtitles: [],
      upstreamUrl: chosen.url,
      downloadUrl: streamType === "mp4" ? proxiedUrl : null,
      downloadType: streamType,
      provider: "SHADOW Aurora",
    };
  } catch {
    return null;
  }
}

export async function resolveHianimeOrAllAnimeServer(params: {
  titles: (string | null | undefined)[];
  episode: number;
  audio: "sub" | "dub";
  isMovie?: boolean;
}): Promise<AnimeEnServerResolution | null> {
  const [hiRes, allRes] = await Promise.allSettled([
    resolveHianimeServer(params),
    resolveAllAnimeServer(params),
  ]);
  const hi = hiRes.status === "fulfilled" ? hiRes.value : null;
  if (hi) return hi;
  const all = allRes.status === "fulfilled" ? allRes.value : null;
  return all;
}

const ONYX_ORIGINS = ["https://9animetv.to", "https://aniwave.se", "https://9anime.pe"] as const;

async function extractOnyxEmbedMedia(embedLink: string): Promise<{
  sources: ConsumetSourceItem[];
  subtitles: ConsumetSubtitleItem[];
  referer: string;
} | null> {
  const urlObj = new URL(embedLink);
  const host = urlObj.hostname.toLowerCase();
  try {
    const mod = host.includes("rapid")
      ? await import("@consumet/extensions/dist/extractors/rapidcloud.js")
      : await import("@consumet/extensions/dist/extractors/megacloud.js");
    const Ctor = unwrapCtor<
      new (
        proxy?: unknown,
        adapter?: unknown,
      ) => {
        extract(url: URL): Promise<ConsumetEpisodeResult | ConsumetSourceItem[]>;
      }
    >(mod);
    if (!Ctor) return null;
    const inst = new Ctor(undefined, "fetch");
    await applyFetchAdapter(inst);
    const extracted = await withTimeout(inst.extract(urlObj), 4800);
    if (Array.isArray(extracted)) {
      const valid = extracted.filter((s) => Boolean(s.url));
      return valid.length ? { sources: valid, subtitles: [], referer: `${urlObj.origin}/` } : null;
    }
    const valid = (extracted?.sources ?? []).filter((s) => Boolean(s.url));
    if (valid.length > 0) {
      return {
        sources: valid,
        subtitles: extracted.subtitles ?? [],
        referer: extracted.headers?.["Referer"] || `${urlObj.origin}/`,
      };
    }
  } catch {
    /* ignore extractor failure and allow embed fallback */
  }
  return null;
}

function parseOnyxSearchHtml(
  html: string,
  queries: string[],
  isMovie?: boolean,
): { slug: string; numId: string; title: string; score: number }[] {
  const hits: { slug: string; numId: string; title: string; score: number }[] = [];
  const seen = new Set<string>();
  const anchorMatches = html.matchAll(
    /<a\b([^>]*href=["'](?:https?:\/\/[^"']*)?\/watch\/([^"'?#]+)[^"']*["'][^>]*)>([\s\S]*?)<\/a>/gi,
  );
  for (const m of anchorMatches) {
    const attrs = m[1] ?? "";
    const slug = (m[2] ?? "").replace(/\/+$/, "");
    const inner = m[3] ?? "";
    if (!slug || seen.has(slug)) continue;
    const numId = /-(\d+)$/.exec(slug)?.[1] ?? slug.split("-").pop() ?? "";
    if (!/^\d+$/.test(numId)) continue;
    const titleAttr = /\btitle=["']([^"']+)["']/i.exec(attrs)?.[1];
    const jname = /\bdata-jname=["']([^"']+)["']/i.exec(inner)?.[1];
    const filmName = /class=["'][^"']*film-name[^"']*["'][^>]*>([\s\S]*?)<\//i
      .exec(inner)?.[1]
      ?.replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const innerText = inner
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const displayTitle = filmName || titleAttr || innerText;
    if (!displayTitle || displayTitle.length < 2) continue;
    seen.add(slug);
    let score = scoreTitleMatch([displayTitle, jname], queries);
    const isMovieHit = /\bmovie\b/i.test(`${displayTitle} ${slug}`);
    if (isMovie && isMovieHit) score += 80;
    if (!isMovie && isMovieHit) score -= 180;
    hits.push({ slug, numId, title: displayTitle, score });
  }
  return hits;
}

/**
 * Resolves high-speed anime stream/embed sources using white-labeled codename "SHADOW Onyx"
 * without exposing upstream provider branding in any user-facing label or metadata.
 */
export async function resolveOnyxServer(params: {
  titles: (string | null | undefined)[];
  episode: number;
  audio: "sub" | "dub";
  isMovie?: boolean;
}): Promise<AnimeEnOnyxResolution | null> {
  const queries = buildUniqueTitleQueries(params.titles);
  if (queries.length === 0) return null;

  for (const origin of ONYX_ORIGINS) {
    try {
      const searchHits: { slug: string; numId: string; title: string; score: number }[] = [];
      const suggestRes = await Promise.allSettled(
        queries.slice(0, 2).map(async (q) => {
          const r = await fetch(`${origin}/ajax/search/suggest?keyword=${encodeURIComponent(q)}`, {
            headers: {
              "User-Agent": BROWSER_UA,
              Referer: `${origin}/`,
              "X-Requested-With": "XMLHttpRequest",
              Accept: "application/json, text/html",
            },
            signal: AbortSignal.timeout(3200),
          });
          if (!r.ok) return "";
          const ct = (r.headers.get("content-type") ?? "").toLowerCase();
          if (ct.includes("json")) {
            const json = (await r.json()) as { html?: string };
            return json.html ?? "";
          }
          return r.text();
        }),
      );
      for (const s of suggestRes) {
        if (s.status === "fulfilled" && s.value) {
          searchHits.push(...parseOnyxSearchHtml(s.value, queries, params.isMovie));
        }
      }

      if (searchHits.length === 0) {
        const pageRes = await fetch(`${origin}/search?keyword=${encodeURIComponent(queries[0]!)}`, {
          headers: {
            "User-Agent": BROWSER_UA,
            Referer: `${origin}/`,
            Accept: "text/html",
          },
          signal: AbortSignal.timeout(3400),
        }).catch(() => null);
        if (pageRes?.ok) {
          searchHits.push(...parseOnyxSearchHtml(await pageRes.text(), queries, params.isMovie));
        }
      }

      searchHits.sort((a, b) => b.score - a.score);
      const best = searchHits[0];
      if (!best || best.score < 160) continue;

      const watchReferer = `${origin}/watch/${best.slug}`;
      const epListRes = await fetch(`${origin}/ajax/episode/list/${best.numId}`, {
        headers: {
          "User-Agent": BROWSER_UA,
          Referer: watchReferer,
          "X-Requested-With": "XMLHttpRequest",
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(3400),
      });
      if (!epListRes.ok) continue;
      const epListJson = (await epListRes.json()) as { html?: string };
      const epListHtml = epListJson.html ?? "";
      if (!epListHtml) continue;

      let matchedEpDataId: string | null = null;
      let singleMovieDataId: string | null = null;
      let epAnchorCount = 0;
      for (const tag of epListHtml.matchAll(/<a\b([^>]+)>/gi)) {
        const attrs = tag[1] ?? "";
        const numRaw = /\bdata-number=["'](\d+)["']/i.exec(attrs)?.[1];
        const dataId = /\bdata-id=["']([^"']+)["']/i.exec(attrs)?.[1];
        if (dataId) {
          epAnchorCount += 1;
          singleMovieDataId = dataId;
        }
        if (numRaw && dataId && Number(numRaw) === params.episode) {
          matchedEpDataId = dataId;
          break;
        }
      }
      if (!matchedEpDataId && params.isMovie && params.episode === 1 && epAnchorCount === 1) {
        matchedEpDataId = singleMovieDataId;
      }
      if (!matchedEpDataId) continue;

      const srvRes = await fetch(
        `${origin}/ajax/episode/servers?episodeId=${encodeURIComponent(matchedEpDataId)}`,
        {
          headers: {
            "User-Agent": BROWSER_UA,
            Referer: watchReferer,
            "X-Requested-With": "XMLHttpRequest",
            Accept: "application/json",
          },
          signal: AbortSignal.timeout(3400),
        },
      );
      if (!srvRes.ok) continue;
      const srvJson = (await srvRes.json()) as { html?: string };
      const srvHtml = srvJson.html ?? "";
      if (!srvHtml) continue;

      const wantedType = params.audio === "dub" ? "dub" : "sub";
      const matchingServerIds: string[] = [];
      for (const tag of srvHtml.matchAll(/<div\b([^>]*server-item[^>]*)>/gi)) {
        const attrs = tag[1] ?? "";
        const dataType = /\bdata-type=["']([^"']+)["']/i.exec(attrs)?.[1]?.toLowerCase();
        const dataId = /\bdata-id=["']([^"']+)["']/i.exec(attrs)?.[1];
        if (dataId && dataType === wantedType) {
          matchingServerIds.push(dataId);
        }
      }
      if (matchingServerIds.length === 0) continue;

      let chosenLink: string | null = null;
      for (const srvId of matchingServerIds.slice(0, 2)) {
        const srcRes = await fetch(
          `${origin}/ajax/episode/sources?id=${encodeURIComponent(srvId)}`,
          {
            headers: {
              "User-Agent": BROWSER_UA,
              Referer: watchReferer,
              "X-Requested-With": "XMLHttpRequest",
              Accept: "application/json",
            },
            signal: AbortSignal.timeout(3400),
          },
        ).catch(() => null);
        if (!srcRes?.ok) continue;
        const srcJson = (await srcRes.json()) as { link?: string };
        if (srcJson.link && /^https?:\/\//i.test(srcJson.link)) {
          chosenLink = srcJson.link;
          const extracted = await extractOnyxEmbedMedia(srcJson.link);
          if (extracted && extracted.sources.length > 0) {
            const sorted = [...extracted.sources]
              .filter((s) => Boolean(s.url))
              .sort((a, b) => parseQualityScore(b.quality) - parseQualityScore(a.quality));
            const bestStream = sorted[0];
            if (bestStream?.url) {
              const proxiedUrl = signMediaProxyUrl(bestStream.url, extracted.referer);
              const streamType = bestStream.isM3U8 ? "hls" : inferStreamType(bestStream.url);
              const subtitles: SubtitleTrack[] = [];
              const seenSub = new Set<string>();
              for (const tr of extracted.subtitles) {
                if (!tr.url || !/^https?:\/\//i.test(tr.url)) continue;
                if (/\bthumb(nail)?s?\b/i.test(tr.label ?? tr.lang ?? "")) continue;
                const signedSub = signSubtitleProxyUrl(tr.url, extracted.referer);
                if (seenSub.has(signedSub)) continue;
                seenSub.add(signedSub);
                const rawLang = (tr.lang ?? tr.label ?? "en").toLowerCase();
                const langCode = /\bfrench|fran[cç]ais|fr\b/i.test(rawLang) ? "fr" : "en";
                subtitles.push({
                  url: signedSub,
                  lang: langCode,
                  label: tr.label || tr.lang || "English",
                });
              }
              return {
                source: {
                  url: proxiedUrl,
                  type: streamType,
                  label: `Server 7 · Onyx (${params.audio.toUpperCase()})`,
                  lang: params.audio === "dub" ? "en" : "ja",
                  serverId: "onyx",
                  provider: "SHADOW Onyx",
                  ...(subtitles.length > 0 ? { subtitles } : {}),
                  downloadUrl: proxiedUrl,
                  downloadType: streamType,
                },
                subtitles,
                upstreamUrl: bestStream.url,
                downloadUrl: proxiedUrl,
                downloadType: streamType,
                provider: "SHADOW Onyx",
                embedUrl: srcJson.link,
                embedAvailable: true,
              };
            }
          }
        }
      }

      if (chosenLink) {
        const alive = await probeSingleEmbed(chosenLink, 2200).catch(() => false);
        return {
          source: null,
          subtitles: [],
          upstreamUrl: chosenLink,
          provider: "SHADOW Onyx",
          embedUrl: chosenLink,
          embedAvailable: alive,
        };
      }
    } catch {
      /* try next Onyx mirror origin cleanly */
    }
  }

  // Fallback to live 9anime.org.lv WordPress/gogoanime -> MegaPlay resolver
  try {
    const origin9 = "https://9anime.org.lv";
    const hits9: { slug: string; url: string; title: string; isDubSlug: boolean; score: number }[] =
      [];
    const seen9 = new Set<string>();
    for (const q of queries.slice(0, 2)) {
      const res = await fetch(`${origin9}/?s=${encodeURIComponent(q)}`, {
        headers: { "User-Agent": BROWSER_UA, Referer: `${origin9}/`, Accept: "text/html" },
        signal: AbortSignal.timeout(4000),
      }).catch(() => null);
      if (!res?.ok) continue;
      const html = await res.text();
      for (const m of html.matchAll(
        /<a\b([^>]*href=["'](https:\/\/9anime\.org\.lv\/anime\/([^"'/]+)\/?)["'][^>]*)>([\s\S]*?)<\/a>/gi,
      )) {
        const attrs = m[1] ?? "";
        const cardUrl = m[2]!;
        const slug = m[3]!.replace(/\/+$/, "");
        const inner = m[4] ?? "";
        if (!slug || seen9.has(slug)) continue;
        seen9.add(slug);
        const titleAttr = /\btitle=["']([^"']+)["']/i.exec(attrs)?.[1];
        const innerTitle = inner
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        const displayTitle = titleAttr || innerTitle || slug.replace(/-/g, " ");
        const isDubSlug = /-dub$/i.test(slug) || /\bdub\b/i.test(displayTitle);
        let score = scoreTitleMatch(
          [displayTitle, slug.replace(/-dub$/i, "").replace(/-/g, " ")],
          queries,
        );
        if (params.audio === "dub") {
          score += isDubSlug ? 120 : -220;
        } else if (isDubSlug) {
          score -= 220;
        }
        const isMovieHit = /\b(movie|film|encounter|evil eye)\b/i.test(`${displayTitle} ${slug}`);
        if (params.isMovie && isMovieHit) score += 90;
        if (!params.isMovie && isMovieHit) score -= 180;
        hits9.push({ slug, url: cardUrl, title: displayTitle, isDubSlug, score });
      }
      if (hits9.some((h) => h.score >= 850)) break;
    }

    hits9.sort((a, b) => b.score - a.score);
    const best9 = hits9[0];
    if (best9 && best9.score >= 160) {
      const epUrls9 = [
        `${origin9}/${best9.slug}-episode-${params.episode}/`,
        `${origin9}/${best9.slug}-ep-${params.episode}/`,
        ...(params.isMovie ? [`${origin9}/${best9.slug}/`, `${origin9}/${best9.slug}-movie/`] : []),
      ];
      try {
        const showPageRes = await fetch(`${origin9}/anime/${best9.slug}/`, {
          headers: { "User-Agent": BROWSER_UA, Referer: `${origin9}/` },
          signal: AbortSignal.timeout(3500),
        }).catch(() => null);
        if (showPageRes?.ok) {
          const showHtml = await showPageRes.text();
          const epLinkRe = new RegExp(
            `href=["'](https://9anime\\.org\\.lv/[^"']*?(?:episode|ep)[-_]?0*${params.episode}(?:[-_/]|$)[^"']*)["']`,
            "gi",
          );
          for (const lm of showHtml.matchAll(epLinkRe)) {
            const href = lm[1];
            if (href && !epUrls9.includes(href)) epUrls9.push(href);
          }
        }
      } catch {
        /* continue with guessed episode URLs */
      }
      for (const epUrl9 of epUrls9.slice(0, 6)) {
        const epRes = await fetch(epUrl9, {
          headers: { "User-Agent": BROWSER_UA, Referer: `${origin9}/anime/${best9.slug}/` },
          signal: AbortSignal.timeout(4000),
        }).catch(() => null);
        if (!epRes?.ok) continue;
        const epHtml = await epRes.text();
        const options = [...epHtml.matchAll(/<option[^>]+value=["']([^"']+)["'][^>]*>/gi)];
        for (const opt of options.slice(0, 6)) {
          const val = opt[1]?.trim();
          if (!val) continue;
          let iframeSrc: string | null = null;
          try {
            const decodedHtml = Buffer.from(val, "base64").toString("utf8");
            iframeSrc = /<iframe[^>]+src=["']([^"']+)["']/i.exec(decodedHtml)?.[1] ?? null;
          } catch {
            /* ignore invalid base64 option */
          }
          if (!iframeSrc) continue;
          if (iframeSrc.startsWith("//")) iframeSrc = `https:${iframeSrc}`;
          if (!/^https?:\/\//i.test(iframeSrc)) continue;
          if (params.audio === "sub" && /\/dub(?:\?|$)/i.test(iframeSrc)) continue;
          if (params.audio === "dub" && /\/sub(?:\?|$)/i.test(iframeSrc)) continue;

          if (/gogoanime\.me\.uk\/newplayer\.php/i.test(iframeSrc)) {
            const innerRes = await fetch(iframeSrc, {
              headers: { "User-Agent": BROWSER_UA, Referer: `${origin9}/` },
              signal: AbortSignal.timeout(4000),
            }).catch(() => null);
            if (innerRes?.ok) {
              const innerHtml = await innerRes.text();
              const nestedSrc = /<iframe[^>]+src=["']([^"']+)["']/i.exec(innerHtml)?.[1];
              if (nestedSrc) {
                iframeSrc = nestedSrc.startsWith("//") ? `https:${nestedSrc}` : nestedSrc;
              }
            }
          }
          if (params.audio === "sub" && /\/dub(?:\?|$)/i.test(iframeSrc)) continue;
          if (params.audio === "dub" && /\/sub(?:\?|$)/i.test(iframeSrc)) continue;

          if (/megaplay\.buzz|vidtube\.site/i.test(iframeSrc)) {
            const mp = await extractMegaplayDirectStream(iframeSrc, {
              requestedAudio: params.audio,
              label: `Server 7 · Onyx (${params.audio.toUpperCase()})`,
              langLabel: params.audio.toUpperCase(),
              streamLang: params.audio === "dub" ? "en" : "ja",
            }).catch(() => null);
            if (mp?.source?.url) {
              return {
                source: {
                  ...mp.source,
                  label: `Server 7 · Onyx (${params.audio.toUpperCase()})`,
                  lang: params.audio === "dub" ? "en" : "ja",
                  serverId: "onyx",
                  provider: "SHADOW Onyx",
                  downloadUrl: mp.source.url,
                  downloadType: mp.source.type,
                },
                subtitles: mp.subtitles,
                upstreamUrl: mp.rawUpstreamUrl ?? mp.source.url,
                downloadUrl: mp.source.url,
                downloadType: mp.source.type,
                provider: "SHADOW Onyx",
                embedUrl: iframeSrc,
                embedAvailable: true,
              };
            }
          }
        }
      }
    }
  } catch {
    /* ignore 9anime.org.lv fallback error */
  }
  return null;
}
