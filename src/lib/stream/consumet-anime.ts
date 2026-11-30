import AnimePahe from "@consumet/extensions/dist/providers/anime/animepahe";
import Hianime from "@consumet/extensions/dist/providers/anime/hianime";
import { StreamingServers, SubOrSub } from "@consumet/extensions/dist/models/types";
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from "axios";
import { isDisallowedUpstreamHost, signMediaProxyUrl, signSubtitleProxyUrl } from "./media-proxy";
import type { StreamSubtitle } from "./anilast.functions";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export interface ConsumetResolvedServer {
  ok: boolean;
  provider: "AnimePahe" | "HiAnime" | "AllAnime";
  streamUrl?: string | null;
  streamType?: "hls" | "mp4" | null;
  embedUrl?: string | null;
  downloadUrl?: string | null;
  downloadType?: "mp4" | "hls" | null;
  subtitles: StreamSubtitle[];
  reason?: string;
}

export interface ConsumetLookupParams {
  titles: string[];
  episode: number;
  audio: "sub" | "dub";
  timeoutMs?: number;
}

function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildAnimeTitleQueries(rawTitles: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (t: string | undefined | null) => {
    const clean = t?.trim();
    if (!clean) return;
    const key = normalizeTitle(clean);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };

  for (const t of rawTitles) {
    push(t);
    // Strip trailing season/part qualifiers so searches still match series roots
    const stripped = t
      .replace(/\s*(?:\(|:|-)?\s*(?:season|part|cour|saison|partie)\s*\d+\b.*$/i, "")
      .replace(/\s+\d+(?:st|nd|rd|th)\s+season\b.*$/i, "")
      .trim();
    if (stripped.length >= 2) push(stripped);
  }
  return out.slice(0, 5);
}

function scoreTitleMatch(candidateTitle: string, targetTitles: string[]): number {
  const normCand = normalizeTitle(candidateTitle);
  if (!normCand) return 0;
  let best = 0;
  for (const raw of targetTitles) {
    const normTarget = normalizeTitle(raw);
    if (!normTarget) continue;
    if (normCand === normTarget) return 1000;
    if (normCand.includes(normTarget) || normTarget.includes(normCand)) {
      const lenRatio =
        Math.min(normCand.length, normTarget.length) / Math.max(normCand.length, normTarget.length);
      best = Math.max(best, 500 + Math.round(lenRatio * 300));
    }
    const candTokens = new Set(normCand.split(" ").filter((w) => w.length > 1));
    const targetTokens = normTarget.split(" ").filter((w) => w.length > 1);
    if (targetTokens.length > 0) {
      let overlap = 0;
      for (const tok of targetTokens) {
        if (candTokens.has(tok)) overlap++;
      }
      if (overlap > 0) {
        best = Math.max(best, Math.round((overlap / targetTokens.length) * 400));
      }
    }
  }
  return best;
}

function isSafeExternalHttpUrl(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (isDisallowedUpstreamHost(parsed.hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function shouldSignWithMediaProxy(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.pathname.startsWith("/api/")) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Fetch-backed Axios adapter so @consumet/extensions providers run cleanly
 * inside Cloudflare Workers / browserless SSR runtimes without Node HTTP sockets.
 */
export function createFetchAxiosAdapter(defaultTimeoutMs = 4500): AxiosAdapter {
  return async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
    const rawUrl = config.baseURL
      ? new URL(config.url ?? "", config.baseURL).toString()
      : (config.url ?? "");
    const safeUrl = isSafeExternalHttpUrl(rawUrl);
    if (!safeUrl) {
      throw new Error(`Blocked or invalid upstream URL: ${rawUrl}`);
    }

    const reqUrl = new URL(safeUrl);
    if (config.params && typeof config.params === "object") {
      for (const [k, v] of Object.entries(config.params as Record<string, unknown>)) {
        if (v != null) reqUrl.searchParams.set(k, String(v));
      }
    }

    const headers: Record<string, string> = {
      "User-Agent": BROWSER_UA,
      Accept: "*/*",
    };
    const rawHeaders = config.headers as Record<string, unknown> | undefined;
    if (rawHeaders) {
      for (const [k, v] of Object.entries(rawHeaders)) {
        if (v == null || typeof v === "object") continue;
        const lower = k.toLowerCase();
        // Strip sensitive forwarding headers if any ever appear
        if (lower === "cookie" || lower === "authorization" || lower.startsWith("cf-")) {
          continue;
        }
        headers[k] = String(v);
      }
    }

    const timeout =
      typeof config.timeout === "number" && config.timeout > 0 ? config.timeout : defaultTimeoutMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    try {
      const method = (config.method ?? "GET").toUpperCase();
      const body =
        method === "GET" || method === "HEAD"
          ? undefined
          : typeof config.data === "string"
            ? config.data
            : config.data != null
              ? JSON.stringify(config.data)
              : undefined;

      const res = await fetch(reqUrl.toString(), {
        method,
        headers,
        ...(body !== undefined ? { body } : {}),
        redirect: "follow",
        signal: controller.signal,
      });

      const contentType = res.headers.get("content-type") ?? "";
      const text = await res.text();
      let parsedData: unknown = text;
      if (
        config.responseType === "json" ||
        contentType.includes("application/json") ||
        (text.trimStart().startsWith("{") && text.trimEnd().endsWith("}")) ||
        (text.trimStart().startsWith("[") && text.trimEnd().endsWith("]"))
      ) {
        try {
          parsedData = JSON.parse(text);
        } catch {
          parsedData = text;
        }
      }

      const responseHeaders: Record<string, string> = {};
      res.headers.forEach((value, key) => {
        responseHeaders[key] = value;
      });

      if (!res.ok) {
        const err = new Error(`Request failed with status code ${res.status}`) as Error & {
          response?: AxiosResponse;
        };
        err.response = {
          data: parsedData,
          status: res.status,
          statusText: res.statusText,
          headers: responseHeaders,
          config,
        };
        throw err;
      }

      return {
        data: parsedData,
        status: res.status,
        statusText: res.statusText,
        headers: responseHeaders,
        config,
      };
    } finally {
      clearTimeout(timer);
    }
  };
}

function extractQualityRank(quality?: string): number {
  const m = /(\d{3,4})p?/i.exec(quality ?? "");
  return m ? Number(m[1]) : 0;
}

function inferStreamType(url: string, isM3U8?: boolean): "hls" | "mp4" {
  if (isM3U8 || /\.m3u8(?:$|[?#])/i.test(url)) return "hls";
  if (/\.mp4(?:$|[?#])/i.test(url)) return "mp4";
  return "hls";
}

function inferDownloadType(url: string): "mp4" | "hls" {
  if (/\.m3u8(?:$|[?#])/i.test(url)) return "hls";
  return "mp4";
}

function normalizeTrackLang(raw?: string): string {
  const l = (raw ?? "").toLowerCase();
  if (l.includes("fr") || l.includes("french")) return "fr";
  if (l.includes("en") || l.includes("eng")) return "en";
  if (l.includes("es") || l.includes("span")) return "es";
  if (l.includes("ar")) return "ar";
  return (raw ?? "en").slice(0, 12) || "en";
}

/**
 * Resolve stream & direct `.mp4` download via `@consumet/extensions` AnimePahe provider.
 */
export async function resolveAnimePaheServer(
  params: ConsumetLookupParams,
): Promise<ConsumetResolvedServer> {
  const queries = buildAnimeTitleQueries(params.titles);
  if (queries.length === 0) {
    return { ok: false, provider: "AnimePahe", subtitles: [], reason: "no_title" };
  }

  const adapter = createFetchAxiosAdapter(params.timeoutMs ?? 4500);
  const pahe = new AnimePahe(undefined, adapter);

  let bestHit: { id: string; title: string; score: number } | null = null;
  for (const q of queries) {
    try {
      const searchRes = await pahe.search(q);
      for (const item of searchRes.results ?? []) {
        const titleStr = typeof item.title === "string" ? item.title : String(item.title ?? "");
        const score = scoreTitleMatch(titleStr, params.titles);
        if (score >= 220 && (!bestHit || score > bestHit.score)) {
          bestHit = { id: item.id, title: titleStr, score };
        }
      }
      if (bestHit && bestHit.score >= 850) break;
    } catch {
      /* try next title variant */
    }
  }

  if (!bestHit) {
    return { ok: false, provider: "AnimePahe", subtitles: [], reason: "not_found" };
  }

  try {
    // Page calculation helps long-running shows without fetching every page blindly
    const estimatedPage = Math.max(1, Math.ceil(params.episode / 30));
    const info = await pahe.fetchAnimeInfo(bestHit.id, estimatedPage);
    let ep = (info.episodes ?? []).find((e) => Number(e.number) === Number(params.episode));
    if (!ep && estimatedPage !== 1) {
      const page1 = await pahe.fetchAnimeInfo(bestHit.id, 1);
      ep = (page1.episodes ?? []).find((e) => Number(e.number) === Number(params.episode));
    }
    if (!ep?.id) {
      return { ok: false, provider: "AnimePahe", subtitles: [], reason: "episode_not_found" };
    }

    const sourceData = await pahe.fetchEpisodeSources(ep.id);
    const referer =
      typeof sourceData.headers?.["Referer"] === "string"
        ? sourceData.headers["Referer"]
        : "https://kwik.cx/";

    const allSources = (sourceData.sources ?? []).filter((s) => isSafeExternalHttpUrl(s.url));
    const audioMatched =
      params.audio === "dub"
        ? allSources.filter((s) => Boolean(s["isDub"]))
        : allSources.filter((s) => !s["isDub"]);
    const candidateSources =
      audioMatched.length > 0 ? audioMatched : params.audio === "dub" ? [] : allSources;

    candidateSources.sort((a, b) => extractQualityRank(b.quality) - extractQualityRank(a.quality));
    const pickedSource = candidateSources[0];

    const rawDownloads: Array<{ url?: string; quality?: string }> = Array.isArray(
      sourceData.download,
    )
      ? sourceData.download
      : typeof sourceData.download === "string"
        ? [{ url: sourceData.download }]
        : [];
    const downloads = rawDownloads
      .filter((d) => isSafeExternalHttpUrl(d.url))
      .sort((a, b) => extractQualityRank(b.quality) - extractQualityRank(a.quality));
    const pickedDownload = downloads[0];

    const safeStream = pickedSource ? isSafeExternalHttpUrl(pickedSource.url) : null;
    const safeDownload = pickedDownload ? isSafeExternalHttpUrl(pickedDownload.url) : null;

    if (!safeStream && !safeDownload) {
      return {
        ok: false,
        provider: "AnimePahe",
        subtitles: [],
        reason: params.audio === "dub" ? "dub_unavailable" : "no_sources",
      };
    }

    const signedStream = safeStream
      ? shouldSignWithMediaProxy(safeStream)
        ? signMediaProxyUrl(safeStream, referer)
        : safeStream
      : null;
    const signedDownload = safeDownload
      ? shouldSignWithMediaProxy(safeDownload)
        ? signMediaProxyUrl(safeDownload, referer)
        : safeDownload
      : signedStream;

    return {
      ok: true,
      provider: "AnimePahe",
      streamUrl: signedStream ?? signedDownload,
      streamType: signedStream ? inferStreamType(safeStream!, pickedSource?.isM3U8) : "mp4",
      downloadUrl: signedDownload,
      downloadType: safeDownload ? inferDownloadType(safeDownload) : "hls",
      subtitles: [],
    };
  } catch {
    return { ok: false, provider: "AnimePahe", subtitles: [], reason: "fetch_failed" };
  }
}

async function resolveAllAnimeFallback(
  params: ConsumetLookupParams,
): Promise<ConsumetResolvedServer> {
  const queries = buildAnimeTitleQueries(params.titles);
  if (queries.length === 0) {
    return { ok: false, provider: "AllAnime", subtitles: [], reason: "no_title" };
  }

  const endpoint = "https://api.allanime.day/api";
  const timeout = params.timeoutMs ?? 4500;
  let showId: string | null = null;
  let bestScore = 0;

  const searchGql = `query ($search: SearchInput, $limit: Int, $page: Int, $translationType: VaildTranslationTypeEnumType, $countryOrigin: VaildCountryOriginEnumType) {
    shows(search: $search, limit: $limit, page: $page, translationType: $translationType, countryOrigin: $countryOrigin) {
      edges { _id name englishName nativeName availableEpisodes }
    }
  }`;

  for (const q of queries.slice(0, 3)) {
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": BROWSER_UA,
          Referer: "https://allmanga.to/",
        },
        body: JSON.stringify({
          query: searchGql,
          variables: {
            search: { allowAdult: false, allowUnknown: false, query: q },
            limit: 10,
            page: 1,
            translationType: params.audio,
            countryOrigin: "ALL",
          },
        }),
        signal: AbortSignal.timeout(timeout),
      });
      if (!res.ok) continue;
      const json = (await res.json()) as {
        data?: {
          shows?: {
            edges?: Array<{
              _id?: string;
              name?: string;
              englishName?: string | null;
              nativeName?: string | null;
              availableEpisodes?: { sub?: number; dub?: number };
            }>;
          };
        };
      };
      for (const edge of json.data?.shows?.edges ?? []) {
        if (!edge._id) continue;
        const avail =
          params.audio === "dub"
            ? (edge.availableEpisodes?.dub ?? 0)
            : (edge.availableEpisodes?.sub ?? 0);
        if (avail < params.episode) continue;
        const s = Math.max(
          scoreTitleMatch(edge.name ?? "", params.titles),
          scoreTitleMatch(edge.englishName ?? "", params.titles),
        );
        if (s >= 220 && s > bestScore) {
          bestScore = s;
          showId = edge._id;
        }
      }
      if (bestScore >= 850) break;
    } catch {
      /* continue */
    }
  }

  if (!showId) {
    return { ok: false, provider: "AllAnime", subtitles: [], reason: "not_found" };
  }

  const epGql = `query ($showId: String!, $translationType: VaildTranslationTypeEnumType!, $episodeString: String!) {
    episode(showId: $showId, translationType: $translationType, episodeString: $episodeString) {
      sourceUrls
    }
  }`;

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": BROWSER_UA,
        Referer: "https://allmanga.to/",
      },
      body: JSON.stringify({
        query: epGql,
        variables: {
          showId,
          translationType: params.audio,
          episodeString: String(params.episode),
        },
      }),
      signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok) {
      return { ok: false, provider: "AllAnime", subtitles: [], reason: "ep_http_error" };
    }
    const json = (await res.json()) as {
      data?: {
        episode?: {
          sourceUrls?: Array<{ sourceUrl?: string; priority?: number; sourceName?: string }>;
        } | null;
      };
    };

    const rawSources = [...(json.data?.episode?.sourceUrls ?? [])].sort(
      (a, b) => (b.priority ?? 0) - (a.priority ?? 0),
    );

    const decodeAllAnimeUrl = (encoded: string): string => {
      if (!encoded.startsWith("--")) return encoded;
      const hex = encoded.slice(2);
      let out = "";
      for (let i = 0; i < hex.length; i += 2) {
        const byte = parseInt(hex.slice(i, i + 2), 16);
        if (!Number.isNaN(byte)) {
          out += String.fromCharCode(byte ^ 56);
        }
      }
      return out;
    };

    for (const item of rawSources) {
      if (!item.sourceUrl) continue;
      const decoded = decodeAllAnimeUrl(item.sourceUrl);
      if (decoded.startsWith("/apivtwo/")) {
        // Resolve AllAnime clock.json JSON endpoint into direct MP4 / M3U8 links
        const clockUrl = `https://allanime.day${decoded.replace("/clock?", "/clock.json?")}`;
        try {
          const clockRes = await fetch(clockUrl, {
            headers: { "User-Agent": BROWSER_UA, Referer: "https://allmanga.to/" },
            signal: AbortSignal.timeout(3500),
          });
          if (clockRes.ok) {
            const clockJson = (await clockRes.json()) as {
              links?: Array<{
                link?: string;
                hls?: boolean;
                mp4?: boolean;
                resolutionStr?: string;
              }>;
            };
            const first = (clockJson.links ?? []).find((l) => isSafeExternalHttpUrl(l.link));
            const safeDirect = isSafeExternalHttpUrl(first?.link);
            if (safeDirect) {
              const signed = signMediaProxyUrl(safeDirect, "https://allmanga.to/");
              const isMp4 = Boolean(first?.mp4) || /\.mp4(?:$|[?#])/i.test(safeDirect);
              return {
                ok: true,
                provider: "AllAnime",
                streamUrl: signed,
                streamType: isMp4 ? "mp4" : "hls",
                downloadUrl: isMp4 ? signed : null,
                downloadType: isMp4 ? "mp4" : null,
                subtitles: [],
              };
            }
          }
        } catch {
          /* continue */
        }
      } else {
        const safeUrl = isSafeExternalHttpUrl(decoded);
        if (!safeUrl) continue;
        if (/\.(m3u8|mp4)(?:$|[?#])/i.test(safeUrl)) {
          const signed = signMediaProxyUrl(safeUrl, "https://allmanga.to/");
          const type = /\.mp4(?:$|[?#])/i.test(safeUrl) ? "mp4" : "hls";
          return {
            ok: true,
            provider: "AllAnime",
            streamUrl: signed,
            streamType: type,
            downloadUrl: type === "mp4" ? signed : null,
            downloadType: type === "mp4" ? "mp4" : null,
            subtitles: [],
          };
        }
        return {
          ok: true,
          provider: "AllAnime",
          embedUrl: safeUrl,
          subtitles: [],
        };
      }
    }
    return { ok: false, provider: "AllAnime", subtitles: [], reason: "no_sources" };
  } catch {
    return { ok: false, provider: "AllAnime", subtitles: [], reason: "fetch_failed" };
  }
}

/**
 * Resolve English Sub/Dub backup via `@consumet/extensions` HiAnime first,
 * falling back transparently to AllAnime GraphQL if HiAnime has no match/stream.
 */
export async function resolveHianimeOrAllAnimeServer(
  params: ConsumetLookupParams,
): Promise<ConsumetResolvedServer> {
  const queries = buildAnimeTitleQueries(params.titles);
  if (queries.length === 0) {
    return { ok: false, provider: "HiAnime", subtitles: [], reason: "no_title" };
  }

  const adapter = createFetchAxiosAdapter(params.timeoutMs ?? 4500);
  const hianime = new Hianime(undefined, adapter);

  try {
    let bestHit: { id: string; title: string; score: number } | null = null;
    for (const q of queries) {
      try {
        const searchRes = await hianime.search(q);
        for (const item of searchRes.results ?? []) {
          const titleStr = typeof item.title === "string" ? item.title : String(item.title ?? "");
          const score = scoreTitleMatch(titleStr, params.titles);
          if (score >= 220 && (!bestHit || score > bestHit.score)) {
            bestHit = { id: item.id, title: titleStr, score };
          }
        }
        if (bestHit && bestHit.score >= 850) break;
      } catch {
        /* continue */
      }
    }

    if (bestHit) {
      const info = await hianime.fetchAnimeInfo(bestHit.id);
      const ep = (info.episodes ?? []).find((e) => Number(e.number) === Number(params.episode));
      const canPlayRequestedAudio =
        params.audio === "dub" ? ep?.isDubbed !== false : ep?.isSubbed !== false;

      if (ep?.id && canPlayRequestedAudio) {
        const subOrDub = params.audio === "dub" ? SubOrSub.DUB : SubOrSub.SUB;
        const serverOrder = [StreamingServers.VidCloud, StreamingServers.VidStreaming];
        for (const server of serverOrder) {
          try {
            const sourceData = await hianime.fetchEpisodeSources(ep.id, server, subOrDub);
            const referer =
              typeof sourceData.headers?.["Referer"] === "string"
                ? sourceData.headers["Referer"]
                : "https://megacloud.blog/";

            const validSources = (sourceData.sources ?? []).filter((s) =>
              isSafeExternalHttpUrl(s.url),
            );
            validSources.sort(
              (a, b) => extractQualityRank(b.quality) - extractQualityRank(a.quality),
            );
            const picked = validSources[0];
            const safeStream = picked ? isSafeExternalHttpUrl(picked.url) : null;
            if (!safeStream) continue;

            const signedStream = shouldSignWithMediaProxy(safeStream)
              ? signMediaProxyUrl(safeStream, referer)
              : safeStream;

            const subtitles: StreamSubtitle[] = [];
            for (const sub of sourceData.subtitles ?? []) {
              const safeSub = isSafeExternalHttpUrl(sub.url);
              if (!safeSub) continue;
              const langCode = normalizeTrackLang(sub.lang);
              if (langCode === "th" && /thumbnail/i.test(sub.lang ?? "")) continue;
              subtitles.push({
                url: shouldSignWithMediaProxy(safeSub)
                  ? signSubtitleProxyUrl(safeSub, referer)
                  : safeSub,
                lang: langCode,
                label: sub.lang || (langCode === "fr" ? "French" : "English"),
              });
            }

            const streamType = inferStreamType(safeStream, picked?.isM3U8);
            const rawDownloadUrl =
              typeof sourceData.download === "string"
                ? sourceData.download
                : Array.isArray(sourceData.download)
                  ? sourceData.download[0]?.url
                  : undefined;
            const safeDownload = isSafeExternalHttpUrl(rawDownloadUrl);
            const signedDownload = safeDownload
              ? shouldSignWithMediaProxy(safeDownload)
                ? signMediaProxyUrl(safeDownload, referer)
                : safeDownload
              : signedStream;

            return {
              ok: true,
              provider: "HiAnime",
              streamUrl: signedStream,
              streamType,
              downloadUrl: signedDownload,
              downloadType: safeDownload ? inferDownloadType(safeDownload) : streamType,
              subtitles,
            };
          } catch {
            /* try next HiAnime server */
          }
        }
      }
    }
  } catch {
    /* fallback to AllAnime */
  }

  return resolveAllAnimeFallback(params);
}
