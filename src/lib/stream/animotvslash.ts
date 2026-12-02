import { probeSingleEmbed, type ProbeableEmbed } from "./embed-probe";
import { isDisallowedUpstreamHost, signMediaProxyUrl, signSubtitleProxyUrl } from "./media-proxy";
import { inferStreamType, type StreamSource, type SubtitleTrack } from "./resolver";

const ANIMOTVSLASH_RU_ORIGIN = "https://animotvslash.ru";
const ANIMOTVSLASH_ORG_ORIGIN = "https://animotvslash.org";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const FAST_API_SERVERS = ["animo-ss", "koto", "apm", "kaa"] as const;

interface AnimoApiSourceItem {
  name?: string;
  url?: string;
  quality?: string;
}

interface AnimoApiSubItem {
  url?: string;
  file?: string;
  label?: string;
  language?: string;
  lang?: string;
  format?: string;
  kind?: string;
  default?: boolean;
}

interface AnimoApiResponse {
  server?: string;
  provider?: string;
  lang?: string;
  url?: string;
  sources?: AnimoApiSourceItem[];
  subtitles?: AnimoApiSubItem[];
  tracks?: AnimoApiSubItem[];
}

function isSafeHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    return !isDisallowedUpstreamHost(parsed.hostname);
  } catch {
    return false;
  }
}

function normalizeSubtitleLang(rawLang: string, label: string): { lang: string; label: string } {
  const cleanLabel = label.replace(/\s+/g, " ").trim() || "Subtitles";
  const hay = `${rawLang} ${cleanLabel}`.toLowerCase();
  if (/\b(french|fran[cç]ais|fre|fra|vostfr)\b/.test(hay) || /^fr\b/.test(hay)) {
    return { lang: "fr", label: cleanLabel };
  }
  if (/\b(english|anglais|eng)\b/.test(hay) || /^en\b/.test(hay)) {
    return { lang: "en", label: cleanLabel };
  }
  if (/\b(spanish|espa[nñ]ol|spa)\b/.test(hay) || /^es\b/.test(hay)) {
    return { lang: "es", label: cleanLabel };
  }
  if (/\b(portuguese|portugu[eê]s|por)\b/.test(hay) || /^pt\b/.test(hay)) {
    return { lang: "pt", label: cleanLabel };
  }
  if (/\b(german|deutsch|ger)\b/.test(hay) || /^de\b/.test(hay)) {
    return { lang: "de", label: cleanLabel };
  }
  if (/\b(arabic|ara)\b/.test(hay) || /^ar\b/.test(hay)) {
    return { lang: "ar", label: cleanLabel };
  }
  if (/\b(japanese|jpn)\b/.test(hay) || /^ja\b/.test(hay)) {
    return { lang: "ja", label: cleanLabel };
  }
  return { lang: rawLang.trim().slice(0, 8) || "en", label: cleanLabel };
}

function isUnsupportedBinaryOrThumbnailSub(sub: AnimoApiSubItem, url: string): boolean {
  const fmt = (sub.format ?? "").toLowerCase();
  const kind = (sub.kind ?? "").toLowerCase();
  const label = (sub.label ?? "").toLowerCase();
  if (fmt === "sup" || kind === "thumbnails") return true;
  if (/\.sup(?:\?|#|$)/i.test(url)) return true;
  if (/\bthumb(nail)?s?\b/.test(label) || /(?:sprite|thumbnails)\.vtt/i.test(url)) return true;
  return false;
}

async function verifyStreamPlayable(
  url: string,
  refererOrigin: string,
): Promise<"hls" | "mp4" | null> {
  const isMp4 = /\.mp4(?:\?|#|$)/i.test(url);
  try {
    const res = await fetch(url, {
      method: isMp4 ? "HEAD" : "GET",
      headers: {
        "User-Agent": BROWSER_UA,
        Referer: `${refererOrigin}/`,
        Origin: refererOrigin,
        Accept: "*/*",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return null;
    const ct = (res.headers.get("content-type") ?? "").toLowerCase();
    if (ct.includes("text/html")) return null;
    if (isMp4) return "mp4";
    const text = await res.text();
    if (!text.includes("#EXTM3U")) return null;
    return "hls";
  } catch {
    return null;
  }
}

export interface AnimoTvSlashResult {
  sources: { source: StreamSource; upstreamUrl: string; quality: string | null }[];
  subtitles: SubtitleTrack[];
}

export async function fetchAnimoTvSlashSources(params: {
  anilistId: string;
  episode: number;
  audio: "sub" | "dub";
}): Promise<AnimoTvSlashResult> {
  if (!/^\d+$/.test(params.anilistId)) {
    return { sources: [], subtitles: [] };
  }

  const sources: { source: StreamSource; upstreamUrl: string; quality: string | null }[] = [];
  const subtitles: SubtitleTrack[] = [];
  const seenStreams = new Set<string>();
  const seenSubs = new Set<string>();

  await Promise.allSettled(
    FAST_API_SERVERS.map(async (srv) => {
      const endpoint =
        `${ANIMOTVSLASH_RU_ORIGIN}/api/stream/sources/${srv}` +
        `?anilistId=${encodeURIComponent(params.anilistId)}` +
        `&episode=${params.episode}` +
        `&lang=${params.audio}`;
      try {
        const res = await fetch(endpoint, {
          headers: {
            "User-Agent": BROWSER_UA,
            Referer: `${ANIMOTVSLASH_RU_ORIGIN}/`,
            Origin: ANIMOTVSLASH_RU_ORIGIN,
            Accept: "application/json",
            "Accept-Language": "en-US,en;q=0.9",
          },
          signal: AbortSignal.timeout(4000),
        });
        if (!res.ok) return;
        const json = (await res.json()) as AnimoApiResponse | null;
        if (!json) return;

        // Guard against any explicit sub-only mismatch when DUB was requested.
        if (json.lang && params.audio === "dub" && json.lang.toLowerCase() === "sub") {
          return;
        }

        const rawCandidates: { url: string; quality?: string | null }[] = [];
        if (Array.isArray(json.sources)) {
          for (const item of json.sources) {
            if (isSafeHttpUrl(item?.url)) {
              rawCandidates.push({
                url: item.url,
                quality: item.quality ?? item.name ?? null,
              });
            }
          }
        }
        if (isSafeHttpUrl(json.url)) {
          rawCandidates.push({ url: json.url, quality: null });
        }

        const rawSubs = [...(json.subtitles ?? []), ...(json.tracks ?? [])];
        const srvSubs: SubtitleTrack[] = [];
        const seenSrvSubs = new Set<string>();
        for (const s of rawSubs) {
          const subUrl = s.url ?? s.file;
          if (!isSafeHttpUrl(subUrl) || isUnsupportedBinaryOrThumbnailSub(s, subUrl)) continue;
          if (seenSrvSubs.has(subUrl)) continue;
          seenSrvSubs.add(subUrl);
          const meta = normalizeSubtitleLang(s.language ?? s.lang ?? "", s.label ?? "");
          const signedTrack: SubtitleTrack = {
            url: signSubtitleProxyUrl(subUrl, `${ANIMOTVSLASH_RU_ORIGIN}/`),
            lang: meta.lang,
            label: meta.label,
          };
          srvSubs.push(signedTrack);
          if (!seenSubs.has(subUrl)) {
            seenSubs.add(subUrl);
            subtitles.push(signedTrack);
          }
        }
        srvSubs.sort((a, b) => {
          const aSigns = /\bsigns?\b|\bsongs?\b/i.test(a.label) ? 1 : 0;
          const bSigns = /\bsigns?\b|\bsongs?\b/i.test(b.label) ? 1 : 0;
          return aSigns - bSigns;
        });

        for (const cand of rawCandidates.slice(0, 3)) {
          if (seenStreams.has(cand.url)) continue;
          const verifiedKind = await verifyStreamPlayable(cand.url, ANIMOTVSLASH_RU_ORIGIN);
          if (!verifiedKind) continue;
          seenStreams.add(cand.url);
          sources.push({
            source: {
              url: signMediaProxyUrl(cand.url, `${ANIMOTVSLASH_RU_ORIGIN}/`),
              type: inferStreamType(cand.url, verifiedKind),
              label: `Backup (${srv}) · ${params.audio.toUpperCase()}`,
              lang: params.audio === "dub" ? "en" : "ja",
              ...(srvSubs.length > 0 ? { subtitles: srvSubs } : {}),
            },
            upstreamUrl: cand.url,
            quality: cand.quality ?? null,
          });
          break;
        }
      } catch {
        /* try other servers cleanly */
      }
    }),
  );

  // Order full dialogue tracks ahead of "Signs / Songs" tracks
  subtitles.sort((a, b) => {
    const aSigns = /\bsigns?\b|\bsongs?\b/i.test(a.label) ? 1 : 0;
    const bSigns = /\bsigns?\b|\bsongs?\b/i.test(b.label) ? 1 : 0;
    return aSigns - bSigns;
  });

  return { sources, subtitles };
}

function normalizeTitle(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeBase64IframeSrc(rawOptionVal: string): string | null {
  try {
    const trimmed = rawOptionVal.trim();
    if (!trimmed) return null;
    const html = Buffer.from(trimmed, "base64").toString("utf8");
    const m = /<iframe[^>]+src=["']([^"']+)["']/i.exec(html);
    if (!m?.[1]) return null;
    const candidate = m[1].startsWith("//") ? `https:${m[1]}` : m[1];
    return isSafeHttpUrl(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

/**
 * Fallback lookup via animotvslash.org title search + episode page base64 embed mirrors.
 * Invoked only when primary AniList/stream APIs return zero direct sources.
 */
export async function resolveAnimoTvSlashOrgMirrors(params: {
  titles: (string | null | undefined)[];
  episode: number;
  audio: "sub" | "dub";
  isMovie?: boolean;
}): Promise<ProbeableEmbed[]> {
  const cleanTitles = params.titles.map((t) => t?.trim() ?? "").filter((t) => t.length >= 2);
  if (cleanTitles.length === 0) return [];

  try {
    const primaryQuery = cleanTitles[0]!;
    const colonBase = primaryQuery.split(/[:\-–—]/)[0]?.trim() ?? "";
    const queriesToTry = Array.from(
      new Set([
        primaryQuery,
        ...(colonBase.length >= 3 && colonBase !== primaryQuery ? [colonBase] : []),
      ]),
    );

    let hits: RegExpMatchArray[] = [];
    let matchedQuery = primaryQuery;
    for (const q of queriesToTry) {
      const searchRes = await fetch(`${ANIMOTVSLASH_ORG_ORIGIN}/?s=${encodeURIComponent(q)}`, {
        headers: { "User-Agent": BROWSER_UA, Referer: `${ANIMOTVSLASH_ORG_ORIGIN}/` },
        signal: AbortSignal.timeout(3500),
      });
      if (!searchRes.ok) continue;
      const searchHtml = await searchRes.text();
      const found = [
        ...searchHtml.matchAll(
          /<a[^>]+href="(https:\/\/animotvslash\.org\/anime\/[^"/]+\/?)"[^>]*title="([^"]*)"/gi,
        ),
      ];
      if (found.length > 0) {
        hits = found;
        matchedQuery = q;
        break;
      }
    }
    if (hits.length === 0) return [];

    const normQuery = normalizeTitle(matchedQuery);
    let bestUrl: string | null = null;
    let bestScore = -1;
    for (const h of hits) {
      const url = h[1]!;
      const normTitle = normalizeTitle(h[2] ?? "");
      if (!normTitle) continue;
      const qWords = normQuery.split(" ").filter((w) => w.length > 1);
      const tWords = normTitle.split(" ").filter((w) => w.length > 1);
      let score = 0;
      if (normTitle === normQuery) {
        score = 100;
      } else if (
        normQuery.length >= 4 &&
        (normTitle.startsWith(`${normQuery} `) ||
          normTitle === normQuery ||
          (qWords.length >= 2 && qWords.every((w) => tWords.includes(w))))
      ) {
        score = 70;
      } else if (
        normTitle.length >= 4 &&
        tWords.length >= Math.min(2, qWords.length) &&
        normQuery.includes(normTitle) &&
        normTitle.length / normQuery.length >= 0.65 &&
        tWords.every((w) => qWords.includes(w))
      ) {
        score = 60;
      }
      if (score < 50) continue;
      const isMovieHit = /\b(movie|film)\b/i.test(`${h[2] ?? ""} ${url}`);
      if (params.isMovie && isMovieHit) score += 25;
      if (!params.isMovie && isMovieHit) score -= 40;
      if (score > bestScore) {
        bestScore = score;
        bestUrl = url.replace(/\/+$/, "");
      }
    }
    if (!bestUrl || bestScore < 50) return [];

    const slug = bestUrl.split("/anime/")[1]?.replace(/\/+$/, "");
    if (!slug) return [];

    const epUrls = [
      ...(params.isMovie
        ? [
            `${bestUrl}/`,
            `${ANIMOTVSLASH_ORG_ORIGIN}/${slug}-movie/`,
            `${ANIMOTVSLASH_ORG_ORIGIN}/${slug}-the-movie/`,
            ...(params.audio === "dub" ? [`${ANIMOTVSLASH_ORG_ORIGIN}/${slug}-dub-movie/`] : []),
          ]
        : []),
      `${ANIMOTVSLASH_ORG_ORIGIN}/${slug}-episode-${params.episode}/`,
      ...(params.audio === "dub"
        ? [`${ANIMOTVSLASH_ORG_ORIGIN}/${slug}-dub-episode-${params.episode}/`]
        : []),
    ];

    for (const epUrl of epUrls) {
      try {
        const epRes = await fetch(epUrl, {
          headers: { "User-Agent": BROWSER_UA, Referer: `${bestUrl}/` },
          signal: AbortSignal.timeout(3500),
        });
        if (!epRes.ok) continue;
        const epHtml = await epRes.text();
        const optionMatches = [
          ...epHtml.matchAll(/<option[^>]+value="([^"]+)"[^>]*>([\s\S]*?)<\/option>/gi),
        ];

        const rawEmbeds: { label: string; url: string }[] = [];
        const seen = new Set<string>();
        for (const opt of optionMatches) {
          const val = opt[1] ?? "";
          const labelText = (opt[2] ?? "").replace(/<[^>]+>/g, "").trim();
          const url = decodeBase64IframeSrc(val);
          if (!url || seen.has(url)) continue;
          const hay = `${labelText} ${url}`.toLowerCase();
          if (params.audio === "dub" && /\bsub\b/.test(hay) && !/\bdub\b/.test(hay)) continue;
          seen.add(url);
          rawEmbeds.push({
            label: labelText || `AnimoTV ${rawEmbeds.length + 1}`,
            url,
          });
        }

        if (rawEmbeds.length > 0) {
          const checked = await Promise.all(
            rawEmbeds.slice(0, 4).map(async (item) => ({
              ...item,
              available: await probeSingleEmbed(item.url, 2200),
            })),
          );
          const working = checked.filter((c) => c.available);
          if (working.length > 0) return working;
          return checked;
        }
      } catch {
        /* try next candidate URL */
      }
    }
    return [];
  } catch {
    return [];
  }
}
