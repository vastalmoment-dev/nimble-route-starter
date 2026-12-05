import crypto from "node:crypto";
import { classifyEmbedProbe, type ProbeableEmbed } from "./embed-probe";
import { signMediaProxyUrl, signSubtitleProxyUrl } from "./media-proxy";
import { inferStreamType, type StreamSource, type SubtitleTrack } from "./resolver";
import { normalizeSkipInterval, type SkipSegments } from "./skip-times";

const ANIME_SAMA_ORIGIN = "https://anime-sama.to";
const ANIME_SAMA_MIRROR = "https://anime-sama.org";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export interface AnimeExternalIds {
  imdbId: string | null;
  tmdbId: string | null;
  malId: number | null;
  frTitle: string | null;
  enTitle: string | null;
  romajiTitle: string | null;
  isMovie: boolean;
}

export async function fetchAnimeExternalIds(anilistId: string): Promise<AnimeExternalIds> {
  try {
    const res = await fetch(
      `https://api.ani.zip/mappings?anilist_id=${encodeURIComponent(anilistId)}`,
      {
        headers: { Accept: "application/json", "User-Agent": BROWSER_UA },
        signal: AbortSignal.timeout(3500),
      },
    );
    if (res.ok) {
      const json = (await res.json()) as {
        titles?: { fr?: string; en?: string; "x-jat"?: string };
        mappings?: {
          imdb_id?: string | null;
          themoviedb_id?: string | number | null;
          mal_id?: string | number | null;
          type?: string | null;
        };
      };
      const imdbId =
        json.mappings?.imdb_id && /^tt\d{5,10}$/.test(json.mappings.imdb_id)
          ? json.mappings.imdb_id
          : null;
      const tmdbRaw = json.mappings?.themoviedb_id ? String(json.mappings.themoviedb_id) : null;
      const tmdbId = tmdbRaw && /^\d+$/.test(tmdbRaw) ? tmdbRaw : null;
      const malNum = json.mappings?.mal_id ? Number(json.mappings.mal_id) : NaN;
      const malId = Number.isInteger(malNum) && malNum > 0 ? malNum : null;
      const frTitle = json.titles?.fr?.trim() || null;
      const enTitle = json.titles?.en?.trim() || null;
      const romajiTitle = json.titles?.["x-jat"]?.trim() || null;
      const isMovie = json.mappings?.type?.toUpperCase() === "MOVIE";
      if (imdbId || tmdbId || malId || frTitle || enTitle || romajiTitle) {
        return { imdbId, tmdbId, malId, frTitle, enTitle, romajiTitle, isMovie };
      }
    }
  } catch {
    /* fallback to arm.haglund.dev */
  }

  try {
    const res = await fetch(
      `https://arm.haglund.dev/api/v2/ids?source=anilist&id=${encodeURIComponent(anilistId)}`,
      {
        headers: { Accept: "application/json", "User-Agent": BROWSER_UA },
        signal: AbortSignal.timeout(3000),
      },
    );
    if (res.ok) {
      const json = (await res.json()) as {
        imdb?: string | null;
        themoviedb?: number | null;
        myanimelist?: number | null;
        media?: string | null;
      };
      const imdbId = json.imdb && /^tt\d{5,10}$/.test(json.imdb) ? json.imdb : null;
      const tmdbId = json.themoviedb ? String(json.themoviedb) : null;
      const malId =
        typeof json.myanimelist === "number" && json.myanimelist > 0 ? json.myanimelist : null;
      return {
        imdbId,
        tmdbId,
        malId,
        frTitle: null,
        enTitle: null,
        romajiTitle: null,
        isMovie: json.media?.toUpperCase() === "MOVIE",
      };
    }
  } catch {
    /* ignore */
  }

  return {
    imdbId: null,
    tmdbId: null,
    malId: null,
    frTitle: null,
    enTitle: null,
    romajiTitle: null,
    isMovie: false,
  };
}

async function fetchOpenSubtitlesByLang(params: {
  imdbId: string;
  episode: number;
  season?: number;
  isMovie?: boolean;
  targetLang: "fr" | "en";
}): Promise<SubtitleTrack[]> {
  const seasonsToTry =
    !params.isMovie && (params.season ?? 1) > 1 ? [params.season!, 1] : [params.season ?? 1];

  const langRegex = params.targetLang === "fr" ? /^(fre|fra|fr)$/i : /^(eng|en)$/i;
  const nameRegex =
    params.targetLang === "fr" ? /\b(french|fran[cç]ais|vostfr)\b/i : /\b(english|anglais)\b/i;

  for (const seasonNum of seasonsToTry) {
    try {
      const subPath = params.isMovie
        ? `movie/${params.imdbId}.json`
        : `series/${params.imdbId}:${seasonNum}:${params.episode}.json`;
      const res = await fetch(`https://opensubtitles-v3.strem.io/subtitles/${subPath}`, {
        headers: { Accept: "application/json", "User-Agent": BROWSER_UA },
        signal: AbortSignal.timeout(3500),
      });
      if (!res.ok) continue;
      const json = (await res.json()) as {
        subtitles?: { url?: string; lang?: string; subtitleFileName?: string }[];
      };
      const matches = (json.subtitles ?? []).filter(
        (s) =>
          s.url &&
          /^https?:\/\//i.test(s.url) &&
          (langRegex.test((s.lang ?? "").trim()) || nameRegex.test(s.subtitleFileName ?? "")),
      );
      if (matches.length === 0) continue;

      const seen = new Set<string>();
      const out: SubtitleTrack[] = [];
      for (const track of matches) {
        if (!track.url || seen.has(track.url)) continue;
        seen.add(track.url);
        const baseLabel = params.targetLang === "fr" ? "Français" : "English";
        out.push({
          url: signSubtitleProxyUrl(track.url),
          lang: params.targetLang,
          label: out.length === 0 ? baseLabel : `${baseLabel} ${out.length + 1}`,
        });
        if (out.length >= 2) break;
      }
      if (out.length > 0) return out;
    } catch {
      /* try next season or return empty */
    }
  }
  return [];
}

export function fetchFrenchOpenSubtitles(params: {
  imdbId: string;
  episode: number;
  season?: number;
  isMovie?: boolean;
}): Promise<SubtitleTrack[]> {
  return fetchOpenSubtitlesByLang({ ...params, targetLang: "fr" });
}

export function fetchEnglishOpenSubtitles(params: {
  imdbId: string;
  episode: number;
  season?: number;
  isMovie?: boolean;
}): Promise<SubtitleTrack[]> {
  return fetchOpenSubtitlesByLang({ ...params, targetLang: "en" });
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

export function detectAnimeSeasonFromTitles(titles: (string | null | undefined)[]): number {
  for (const t of titles) {
    if (!t) continue;
    const m1 = /\b(?:season|saison)\s*(\d+)\b/i.exec(t);
    if (m1?.[1]) return Number(m1[1]);
    const m2 = /\b(\d+)(?:st|nd|rd|th)\s+season\b/i.exec(t);
    if (m2?.[1]) return Number(m2[1]);
    if (/\b(?:final\s+season|the\s+final\s+chapters?)\b/i.test(t)) return 4;
    if (/\bIV\b/.test(t)) return 4;
    if (/\bIII\b/.test(t)) return 3;
    if (/\bII\b/.test(t)) return 2;
  }
  return 1;
}

const FR_TITLE_STOP_WORDS = new Set([
  "the",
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
  "un",
  "une",
]);

function scoreCatalogMatch(candidateTitle: string, queries: string[]): number {
  const normCand = normalizeTitle(candidateTitle);
  if (!normCand) return 0;
  const cFlat = normCand.replace(/\s+/g, "");
  let best = 0;
  for (const q of queries) {
    const normQ = normalizeTitle(q);
    if (!normQ) continue;
    if (normCand === normQ) return 1000;
    const qFlat = normQ.replace(/\s+/g, "");
    if (cFlat === qFlat && cFlat.length >= 3) return 950;
    const rawQWords = normQ.split(" ").filter((w) => w.length > 1);
    const rawCWords = normCand.split(" ").filter((w) => w.length > 1);
    if (rawQWords.length === 0 || rawCWords.length === 0) continue;
    const qMeaningful = rawQWords.filter((w) => !FR_TITLE_STOP_WORDS.has(w));
    const cMeaningful = rawCWords.filter((w) => !FR_TITLE_STOP_WORDS.has(w));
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
      /\b(chuugakkou|junior high|sd|chibi|ova|special|recap|spin)\b/i.test(normCand) &&
      !/\b(chuugakkou|junior high|sd|chibi)\b/i.test(normQ)
        ? -250
        : 0;
    const score = Math.round(ratio * 500) + prefixBonus + flatBonus + spinOffPenalty;
    if (score > best) best = score;
  }
  return best;
}

interface SearchHit {
  url: string;
  title: string;
  aliases?: string[];
}

interface PanelSelection {
  path: string;
  localEpisode: number;
}

const KNOWN_WORKING_EMBED_HOSTS_RE =
  /(ansembed\.net|voembed\.net|mfw09\.org|sibnet\.ru|sendvid\.com|vidmoly\.|uqload\.|ok\.ru|vk\.com|iframedream\.|mp4upload\.|oneupload\.|dingtezuni\.|caseyseemavoid\.|loritrainingstate\.|playmogo\.|lpayer\.|embed4me\.|smoothpre\.|movearnpre\.|filemoon\.|streamwish\.|luluvdo\.|vidhide\.|voe\.|vidara\.|streamtape\.|dood\.|savefiles\.|hgcloud\.|lplaygo\.|up4fun\.|vvide0\.|minochinos\.|callistanise\.|teresapoliticallearn\.|megankiddifference\.|claireguessthousand\.|derricknationtop\.|jeremyparticipantanything\.|ashleyhardat\.|arianathankspecial\.|shanelocaldog\.|jamespatterncamera\.|christopherneedleave\.|cherylway\.)/i;

async function verifyEmbedCandidates(
  urls: string[],
  maxVerify = 8,
): Promise<{ urls: string[]; workingSet: Set<string> }> {
  const slice = urls.slice(0, maxVerify);
  const classified = await Promise.all(
    slice.map(async (u) => ({
      url: u,
      status: await classifyEmbedProbe(u, 2500),
    })),
  );
  const nonDead = classified.filter((c) => c.status !== "unavailable");
  const liveSet = new Set(
    nonDead.filter((c) => c.status === "ok" || c.status === "cf_reachable").map((c) => c.url),
  );
  // Keep clean frameable streaming hosts (sibnet, sendvid, vidmoly, voe, vidara, callistanise, ansembed, etc.)
  // usable when server probes hit datacenter WAF/timeouts — especially ahead of uqload.*, which enforces domain Referer checks in browsers.
  const hasCleanLiveHost = nonDead.some((c) => liveSet.has(c.url) && !/uqload\./i.test(c.url));
  if (!hasCleanLiveHost) {
    for (const c of nonDead) {
      if (!/uqload\./i.test(c.url) && KNOWN_WORKING_EMBED_HOSTS_RE.test(c.url)) {
        liveSet.add(c.url);
      }
    }
  }
  if (liveSet.size === 0) {
    for (const c of nonDead) {
      if (KNOWN_WORKING_EMBED_HOSTS_RE.test(c.url)) {
        liveSet.add(c.url);
      }
    }
  }
  const cleanLive = nonDead.filter((c) => liveSet.has(c.url) && !/uqload\./i.test(c.url));
  const uqloadLive = nonDead.filter((c) => liveSet.has(c.url) && /uqload\./i.test(c.url));
  const otherNonDead = nonDead.filter((c) => !liveSet.has(c.url));
  const ordered = [
    ...cleanLive.map((c) => c.url),
    ...uqloadLive.map((c) => c.url),
    ...otherNonDead.map((c) => c.url),
  ];
  return {
    urls: ordered,
    workingSet: liveSet,
  };
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(Number.parseInt(h, 16)));
}

function hasSpinOffMarker(title: string, searchTerms: string[]): boolean {
  const normTitle = normalizeTitle(title);
  if (!/\b(chuugakkou|junior high|sd|chibi|ova|special|recap|spin)\b/i.test(normTitle)) {
    return false;
  }
  return !searchTerms.some((q) => /\b(chuugakkou|junior high|sd|chibi)\b/i.test(normalizeTitle(q)));
}

function scoreSearchHit(hit: SearchHit, searchTerms: string[]): number {
  let best = scoreCatalogMatch(hit.title, searchTerms);
  const mainIsSpinOff = hasSpinOffMarker(hit.title, searchTerms);
  for (const alias of hit.aliases ?? []) {
    let s = scoreCatalogMatch(alias, searchTerms);
    if (mainIsSpinOff && s > 0 && !hasSpinOffMarker(alias, searchTerms)) {
      s -= 250;
    }
    if (s > best) best = s;
  }
  return best;
}

export function buildFrenchSearchTerms(queries: (string | null | undefined)[]): string[] {
  const seenQueries = new Set<string>();
  const searchTerms: string[] = [];
  for (const rawInput of queries) {
    const raw = rawInput?.trim() ?? "";
    if (raw.length < 2) continue;
    const clean = stripSeasonSuffix(raw);
    const colonBase = clean.split(/[:\-–—]/)[0]?.trim() ?? "";
    const collapsed = clean.replace(/\s+/g, "");
    const variants = [
      clean,
      raw,
      ...(colonBase.length >= 3 && colonBase !== clean ? [colonBase] : []),
      ...(collapsed.length >= 4 && collapsed !== clean ? [collapsed] : []),
    ];
    for (const candidate of variants) {
      const k = normalizeTitle(candidate);
      if (k.length >= 2 && !seenQueries.has(k)) {
        seenQueries.add(k);
        searchTerms.push(candidate.trim());
      }
    }
  }
  return searchTerms;
}

async function searchAnimeSamaOrigin(origin: string, searchTerms: string[]): Promise<SearchHit[]> {
  const hits: SearchHit[] = [];
  const settled = await Promise.allSettled(
    searchTerms.slice(0, 6).map(async (term) => {
      const res = await fetch(`${origin}/template-php/defaut/fetch.php`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": BROWSER_UA,
          Origin: origin,
          Referer: `${origin}/`,
        },
        body: new URLSearchParams({ query: term }).toString(),
        signal: AbortSignal.timeout(3500),
      });
      if (!res.ok) return [];
      const html = await res.text();
      return [
        ...html.matchAll(
          /href="(https:\/\/anime-sama\.(?:to|org)\/catalogue\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/g,
        ),
      ]
        .map((m) => {
          const url = m[1]!.replace(/\/+$/, "");
          const inner = m[2] ?? "";
          const titleRaw = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(inner)?.[1] ?? "";
          const subtitleRaw =
            /<p[^>]*class=["'][^"']*subtitle[^"']*["'][^>]*>([\s\S]*?)<\/p>/i.exec(inner)?.[1] ??
            "";
          const title = decodeHtmlEntities(titleRaw.replace(/<[^>]+>/g, ""))
            .replace(/\s+/g, " ")
            .trim();
          const aliases = decodeHtmlEntities(subtitleRaw.replace(/<[^>]+>/g, ""))
            .split(",")
            .map((a) => a.replace(/\s+/g, " ").trim())
            .filter((a) => a.length >= 2);
          return { url, title, aliases };
        })
        .filter((h) => h.title.length > 0 || (h.aliases?.length ?? 0) > 0);
    }),
  );
  for (const s of settled) {
    if (s.status === "fulfilled") hits.push(...s.value);
  }
  return hits;
}

async function searchAnimeSamaCatalog(queries: string[]): Promise<SearchHit | null> {
  const searchTerms = buildFrenchSearchTerms(queries);
  if (searchTerms.length === 0) return null;

  let hits = await searchAnimeSamaOrigin(ANIME_SAMA_ORIGIN, searchTerms);
  if (hits.length === 0) {
    hits = await searchAnimeSamaOrigin(ANIME_SAMA_MIRROR, searchTerms);
  }
  if (hits.length === 0) return null;

  const dedup = new Map<string, SearchHit>();
  for (const h of hits) {
    const prev = dedup.get(h.url);
    if (!prev) {
      dedup.set(h.url, h);
    } else if ((h.aliases?.length ?? 0) > (prev.aliases?.length ?? 0)) {
      dedup.set(h.url, h);
    }
  }
  const scored = [...dedup.values()]
    .map((h) => ({ hit: h, score: scoreSearchHit(h, searchTerms) }))
    .sort((a, b) => b.score - a.score);

  return scored[0] && scored[0].score >= 260 ? scored[0].hit : null;
}

const HOST_PRIORITY_PATTERNS: RegExp[] = [
  /sibnet\.ru/i,
  /sendvid\.com/i,
  /vidmoly\./i,
  /ok\.ru/i,
  /vidara\./i,
  /lplaygo\./i,
  /callistanise\.|minochinos\.|vidhide\./i,
  /voe\.|loritrainingstate\.|caseyseemavoid\.|teresapoliticallearn\.|megankiddifference\.|derricknationtop\.|jeremyparticipantanything\.|claireguessthousand\.|ashleyhardat\.|arianathankspecial\.|shanelocaldog\.|jamespatterncamera\.|christopherneedleave\.|cherylway\./i,
  /filemoon\.|streamwish\.|luluvdo\.|smoothpre\.|movearnpre\.|dingtezuni\.|savefiles\.|hgcloud\./i,
  /vk\.com/i,
  /iframedream\./i,
  /mp4upload\./i,
  /oneupload\./i,
  /streamtape\./i,
  /ansembed\.net|voembed\.net|mfw09\.org/i,
  /uqload\./i,
  /myvi\./i,
];

function scoreEmbedHost(url: string): number {
  for (let i = 0; i < HOST_PRIORITY_PATTERNS.length; i++) {
    if (HOST_PRIORITY_PATTERNS[i]!.test(url)) return HOST_PRIORITY_PATTERNS.length - i;
  }
  return 0;
}

function expandPanelVariantPaths(rawPath: string, variant: "vf" | "vostfr"): string[] {
  const cleaned = rawPath.replace(/^\/+|\/+$/g, "");
  const stem = cleaned.replace(/\/(vostfr|vf)\d*$/i, "");
  const base = stem || cleaned;
  if (variant === "vf") {
    return [`${base}/vf`, `${base}/vf1`, `${base}/vf2`];
  }
  return [`${base}/vostfr`, `${base}/vostfr1`];
}

export function listCandidatePanels(
  catalogueHtml: string,
  seasonHint: number,
  episode: number,
  variant: "vf" | "vostfr",
  isMovie: boolean,
): PanelSelection[] {
  const panels = [...catalogueHtml.matchAll(/panneauAnime\("([^"]+)",\s*"([^"]+)"\)/g)]
    .map((m) => ({ label: m[1]!, path: m[2]! }))
    .filter((p) => p.path !== "url" && p.label.toLowerCase() !== "nom");

  if (panels.length === 0) return [];

  const ordered: PanelSelection[] = [];
  const seen = new Set<string>();
  const push = (path: string, localEpisode: number) => {
    for (const variantPath of expandPanelVariantPaths(path, variant)) {
      const k = `${variantPath}:${localEpisode}`;
      if (!seen.has(k)) {
        seen.add(k);
        ordered.push({ path: variantPath, localEpisode });
      }
    }
  };

  if (isMovie) {
    for (const p of panels) {
      if (/\bfilm\b/i.test(p.label) || /^film\//i.test(p.path)) push(p.path, episode);
    }
  }

  const hasMultiSeasonPanels = panels.some(
    (p) =>
      /^saison\d+(?:hs)?(?:\/|$)/i.test(p.path) ||
      /\b(?:saison|partie|part|cour)\s*\d+\b/i.test(p.label),
  );
  const seasonPatternPath = new RegExp(`^saison${seasonHint}(?:hs)?(?:/|$)`, "i");
  const seasonPatternLabel = new RegExp(`\\b(?:saison|partie|part|cour)\\s*${seasonHint}\\b`, "i");

  if (seasonHint > 1) {
    for (const p of panels) {
      if (seasonPatternPath.test(p.path) || seasonPatternLabel.test(p.label)) {
        push(p.path, episode);
      }
    }
  }

  // Handle long-running series split by episode ranges like "[Episode 62 à 143]" or "(62-143)"
  for (const p of panels) {
    const rangeMatch = /(?:[ée]pisode|ep\.?)\s*(\d+)\s*(?:à|a|-|–)\s*(\d+)/i.exec(p.label);
    if (rangeMatch?.[1] && rangeMatch?.[2]) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (episode >= start && episode <= end) {
        if (seasonHint > 1 && /^saison1(?:hs)?(?:\/|$)/i.test(p.path)) continue;
        push(p.path, episode - start + 1);
      }
    }
  }

  for (const p of panels) {
    if (seasonPatternPath.test(p.path) || seasonPatternLabel.test(p.label)) {
      push(p.path, episode);
    }
  }

  // If the caller specifically requested Season 2+ and this catalog has season panels,
  // never fall back to Season 1 when the requested season doesn't exist.
  if (seasonHint > 1 && !isMovie && hasMultiSeasonPanels) {
    return ordered;
  }

  for (const p of panels) {
    if (/^saison1(?:hs)?(?:\/|$)/i.test(p.path)) {
      push(p.path, episode);
    }
  }

  for (const p of panels) {
    if (!/\b(film|oav|ova|special|kai)\b/i.test(p.label)) {
      push(p.path, episode);
    }
  }

  for (const p of panels) {
    push(p.path, episode);
  }

  return ordered;
}

async function resolveAnimeSamaPanelUrls(hitUrl: string, panel: PanelSelection): Promise<string[]> {
  const epPageUrl = `${hitUrl}/${panel.path}/`;
  const epRes = await fetch(epPageUrl, {
    headers: { "User-Agent": BROWSER_UA, Referer: `${hitUrl}/` },
    signal: AbortSignal.timeout(3500),
  });
  if (!epRes.ok) return [];
  if (
    /\/vf\d*(?:\/|$)/i.test(panel.path) &&
    /\/vostfr\d*(?:\/|$)/i.test(epRes.url) &&
    !/\/vf\d*(?:\/|$)/i.test(epRes.url)
  ) {
    return [];
  }
  const cookie = epRes.headers.get("set-cookie");
  const epHtml = await epRes.text();

  const hasEpisodeZero = />\s*[eé]pisode\s*0\s*</i.test(epHtml);
  const epIdx = Math.max(0, panel.localEpisode - (hasEpisodeZero ? 0 : 1));
  let sourceHtml = epHtml;
  const jeton = /var epsJeton = "([^"]+)"/.exec(epHtml)?.[1];

  const extractArrayItems = (html: string): string[] => {
    const out: string[] = [];
    for (let srv = 1; srv <= 12; srv++) {
      const arrMatch = new RegExp(`var eps${srv}\\s*=\\s*\\[([^\\]]+)\\]`).exec(html);
      if (!arrMatch?.[1]) continue;
      const items = [...arrMatch[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1]!);
      const entryRaw =
        items[epIdx] ??
        (epIdx >= items.length && hasEpisodeZero ? items[panel.localEpisode - 1] : undefined);
      if (!entryRaw) continue;
      const entry = decodeHtmlEntities(entryRaw).trim();
      const lienMatch = /^lien:(\d+)$/.exec(entry);
      if (lienMatch?.[1]) {
        out.push(lienMatch[1]);
      } else if (/^https?:\/\//i.test(entry)) {
        out.push(entry);
      }
    }
    return out;
  };

  let lienIds = extractArrayItems(sourceHtml);
  if (lienIds.length === 0) {
    const jsSrcMatch = /<script[^>]+src=["']([^"']*episodes\.js[^"']*)["']/i.exec(epHtml);
    if (jsSrcMatch?.[1]) {
      const jsUrl = jsSrcMatch[1].startsWith("http")
        ? jsSrcMatch[1]
        : new URL(jsSrcMatch[1], epPageUrl).toString();
      try {
        const jsRes = await fetch(jsUrl, {
          headers: { "User-Agent": BROWSER_UA, Referer: epPageUrl },
          signal: AbortSignal.timeout(3000),
        });
        if (jsRes.ok) {
          sourceHtml = await jsRes.text();
          lienIds = extractArrayItems(sourceHtml);
        }
      } catch {
        /* ignore episodes.js failure */
      }
    }
  }

  if (lienIds.length === 0) return [];
  if (!jeton && lienIds.every((idVal) => /^https?:\/\//i.test(idVal))) {
    return [...new Set(lienIds)];
  }
  if (!jeton) {
    return [...new Set(lienIds.filter((idVal) => /^https?:\/\//i.test(idVal)))];
  }

  const origin = new URL(hitUrl).origin;
  const resolvedUrls = await Promise.all(
    lienIds.map(async (item) => {
      if (/^https?:\/\//i.test(item)) return decodeHtmlEntities(item).trim();
      try {
        const lr = await fetch(
          `${origin}/api/lien.php?j=${encodeURIComponent(jeton)}&l=${encodeURIComponent(item)}`,
          {
            headers: {
              "User-Agent": BROWSER_UA,
              Referer: epPageUrl,
              ...(cookie ? { Cookie: cookie } : {}),
            },
            signal: AbortSignal.timeout(3200),
          },
        );
        if (!lr.ok) return null;
        const json = (await lr.json()) as { u?: string };
        const cleanU = json.u ? decodeHtmlEntities(json.u).trim() : null;
        return cleanU && /^https?:\/\//i.test(cleanU) ? cleanU : null;
      } catch {
        return null;
      }
    }),
  );

  return [...new Set(resolvedUrls.filter((u): u is string => Boolean(u)))];
}

export async function resolveAnimeSamaEmbeds(params: {
  titles: (string | null | undefined)[];
  episode: number;
  season?: number | undefined;
  variant: "vf" | "vostfr";
  isMovie?: boolean;
}): Promise<ProbeableEmbed[]> {
  const cleanTitles = params.titles.map((t) => t?.trim() ?? "").filter((t) => t.length >= 2);
  if (cleanTitles.length === 0) return [];

  try {
    const hit = await searchAnimeSamaCatalog(cleanTitles);
    if (!hit) return [];

    const catRes = await fetch(`${hit.url}/`, {
      headers: { "User-Agent": BROWSER_UA },
      signal: AbortSignal.timeout(3500),
    });
    if (!catRes.ok) return [];
    const catHtml = await catRes.text();

    const detectedSeason = detectAnimeSeasonFromTitles(cleanTitles);
    const seasonHint = params.season && params.season > 1 ? params.season : detectedSeason;
    const panels = listCandidatePanels(
      catHtml,
      seasonHint,
      params.episode,
      params.variant,
      Boolean(params.isMovie),
    );
    if (panels.length === 0) return [];

    const prefix = params.variant === "vf" ? "VF" : "VOSTFR";
    let fallbackUrls: string[] = [];

    // Group variant paths (e.g. saison1/vf, saison1/vf1, saison1/vf2) by base stem and probe each batch in parallel.
    const stemGroups: { stem: string; items: PanelSelection[] }[] = [];
    const stemIndexMap = new Map<string, number>();
    for (const p of panels) {
      const stem = `${p.path.replace(/\/(vostfr|vf)\d*$/i, "")}:${p.localEpisode}`;
      const existingIdx = stemIndexMap.get(stem);
      if (existingIdx !== undefined) {
        stemGroups[existingIdx]!.items.push(p);
      } else {
        stemIndexMap.set(stem, stemGroups.length);
        stemGroups.push({ stem, items: [p] });
      }
    }

    for (const group of stemGroups.slice(0, 3)) {
      const settled = await Promise.allSettled(
        group.items.map((panel) => resolveAnimeSamaPanelUrls(hit.url, panel)),
      );
      const uniqueUrls = [
        ...new Set(
          settled.flatMap((s) => (s.status === "fulfilled" ? s.value : [])).filter(Boolean),
        ),
      ];
      if (uniqueUrls.length === 0) continue;
      if (fallbackUrls.length === 0) fallbackUrls = uniqueUrls;

      const sortedCandidates = [...uniqueUrls].sort(
        (a, b) => scoreEmbedHost(b) - scoreEmbedHost(a),
      );

      const verified = await verifyEmbedCandidates(sortedCandidates, 8);
      const workingUrls = verified.urls.filter((u) => verified.workingSet.has(u));
      if (workingUrls.length > 0 || verified.urls.length > 0) {
        const outUrls = verified.urls.length > 0 ? verified.urls : workingUrls;
        return outUrls.map((u, idx) => ({
          label: `${prefix} · Lecteur ${idx + 1}`,
          url: u,
          available: verified.workingSet.has(u),
        }));
      }
    }

    return fallbackUrls.map((u, idx) => ({
      label: `${prefix} · Lecteur ${idx + 1}`,
      url: u,
      available: KNOWN_WORKING_EMBED_HOSTS_RE.test(u),
    }));
  } catch {
    return [];
  }
}

const VOSTFREE_ORIGINS = ["https://ipv4.vostfree.ws", "https://vostfree.ws"] as const;

function buildVostfreePlayerUrl(playerClass: string, contentId: string): string | null {
  const id = contentId.trim();
  if (!id) return null;
  if (playerClass.includes("new_player_sibnet")) {
    return /^https?:\/\//i.test(id) ? id : `https://video.sibnet.ru/shell.php?videoid=${id}`;
  }
  if (playerClass.includes("new_player_sendvid")) {
    return /^https?:\/\//i.test(id) ? id : `https://sendvid.com/embed/${id}`;
  }
  if (playerClass.includes("new_player_vidmoly")) {
    return /^https?:\/\//i.test(id) ? id : `https://vidmoly.net/embed-${id}.html`;
  }
  if (playerClass.includes("new_player_ok")) {
    return /^https?:\/\//i.test(id) ? id : `https://www.ok.ru/videoembed/${id}`;
  }
  if (playerClass.includes("new_player_uqload")) {
    return /^https?:\/\//i.test(id) ? id : `https://uqload.vc/embed-${id}.html`;
  }
  if (playerClass.includes("new_player_gtv")) {
    return /^https?:\/\//i.test(id) ? id : `https://iframedream.com/embed/${id}.html`;
  }
  if (playerClass.includes("new_player_mp4")) {
    return /^https?:\/\//i.test(id) ? id : `https://www.mp4upload.com/embed-${id}.html`;
  }
  if (playerClass.includes("new_player_vip")) {
    return /^https?:\/\//i.test(id) ? id : null;
  }
  if (/^https?:\/\//i.test(id)) {
    return id;
  }
  // Skip legacy new_player_myvi because myvi embeds rely on blocked HTTP/Flash players.
  return null;
}

function matchesExpectedSeason(hay: string, seasonHint: number): boolean {
  if (seasonHint <= 1) return true;
  const romanMap: Record<number, string> = { 2: "ii", 3: "iii", 4: "iv", 5: "v" };
  const roman = romanMap[seasonHint];
  const explicitSeasonRegex = new RegExp(
    `(?:\\b(?:saison|season)\\s*0*${seasonHint}\\b|\\bs\\s*0*${seasonHint}\\b|[-_\\s]0*${seasonHint}(?:[-_/\\s]|$)|\\b${seasonHint}(?:st|nd|rd|th)\\s+season\\b${roman ? `|\\b${roman}\\b` : ""})`,
    "i",
  );
  if (explicitSeasonRegex.test(hay)) return true;
  const otherSeason = /\b(?:saison|season)\s*0*(\d+)\b/i.exec(hay)?.[1];
  if (otherSeason && Number(otherSeason) !== seasonHint) return false;
  return false;
}

export async function resolveVostfreeEmbeds(params: {
  titles: (string | null | undefined)[];
  episode: number;
  season?: number | undefined;
  variant: "vf" | "vostfr";
  isMovie?: boolean;
}): Promise<ProbeableEmbed[]> {
  const cleanTitles = params.titles.map((t) => t?.trim() ?? "").filter((t) => t.length >= 2);
  if (cleanTitles.length === 0) return [];
  const detectedSeason = detectAnimeSeasonFromTitles(cleanTitles);
  const seasonHint = params.season && params.season > 1 ? params.season : detectedSeason;

  const searchTerms = buildFrenchSearchTerms(cleanTitles);
  if (searchTerms.length === 0) return [];

  try {
    const candidates: { url: string; title: string; isVf: boolean; score: number }[] = [];
    const seenPageUrls = new Set<string>();

    const searchVostfreeOrigin = async (origin: string) => {
      const searchSettled = await Promise.allSettled(
        searchTerms.slice(0, 6).map(async (term) => {
          const res = await fetch(`${origin}/`, {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              "User-Agent": BROWSER_UA,
              Origin: origin,
              Referer: `${origin}/`,
            },
            body: new URLSearchParams({
              do: "search",
              subaction: "search",
              story: term,
            }).toString(),
            signal: AbortSignal.timeout(3500),
          });
          if (!res.ok) return [];
          const html = await res.text();
          return [
            ...html.matchAll(
              /href="(https?:\/\/(?:ipv4\.)?vostfree\.ws\/\d+-[^"]+\.html)"[^>]*>([\s\S]*?)<\/a>/gi,
            ),
          ].map((m) => ({
            url: m[1]!.replace(/^http:\/\//i, "https://"),
            title: m[2]!
              .replace(/<[^>]+>/g, " ")
              .replace(/\s+/g, " ")
              .trim(),
          }));
        }),
      );
      return searchSettled.flatMap((s) => (s.status === "fulfilled" ? s.value : []));
    };

    let rawHits = await searchVostfreeOrigin(VOSTFREE_ORIGINS[0]);
    if (rawHits.length === 0) {
      rawHits = await searchVostfreeOrigin(VOSTFREE_ORIGINS[1]);
    }

    for (const hit of rawHits) {
      if (!hit.url || seenPageUrls.has(hit.url) || hit.title.length < 2) continue;
      seenPageUrls.add(hit.url);
      const hay = `${hit.url} ${hit.title}`.toLowerCase();
      const isVf = /-vf(?:[.-]|$)|\bvf\b|\bfrench\b/i.test(hay);
      const isMovieHit = /\bfilm\b|\bmovie\b/i.test(hay);
      if (params.variant === "vf" && !isVf) continue;
      if (params.variant === "vostfr" && isVf) continue;

      if (seasonHint > 1 && !params.isMovie) {
        if (!matchesExpectedSeason(hay, seasonHint)) {
          continue;
        }
      }

      const cleanCandTitle = hit.title.replace(/\b(vf|vostfr|french)\b/gi, "").trim();
      const baseScore = scoreCatalogMatch(cleanCandTitle, searchTerms);
      if (baseScore < 260) continue;
      let score = baseScore;
      if (seasonHint > 1 && matchesExpectedSeason(hay, seasonHint)) {
        score += 140;
      }
      if (params.isMovie && isMovieHit) score += 120;
      if (!params.isMovie && isMovieHit) score -= 220;
      candidates.push({ url: hit.url, title: hit.title, isVf, score });
    }

    candidates.sort((a, b) => b.score - a.score);
    const top = candidates.find((c) => c.score >= 260);
    if (!top) return [];

    const topOrigin = new URL(top.url).origin;
    const pageRes = await fetch(top.url, {
      headers: { "User-Agent": BROWSER_UA, Referer: `${topOrigin}/` },
      signal: AbortSignal.timeout(3500),
    });
    if (!pageRes.ok) return [];
    const html = await pageRes.text();

    // Match the option tag for Episode N using explicit episode keyword first so "Saison 2 Episode 5" picks ep 5, not ep 2.
    let boxId = `buttons_${params.episode}`;
    const epOptions = [
      ...html.matchAll(/<option[^>]+value="(buttons_\d+)"[^>]*>([\s\S]*?)<\/option>/gi),
    ];
    const matchedOpt = epOptions.find((m) => {
      const labelText = (m[2] ?? "").replace(/<[^>]+>/g, " ");
      const explicitEpMatch = /\b(?:[eé]pisode|ep)\s*\.?\s*0*(\d+)\b/i.exec(labelText);
      if (explicitEpMatch?.[1]) return Number(explicitEpMatch[1]) === params.episode;
      const numMatch = /\b0*(\d+)\b/.exec(labelText);
      return numMatch && Number(numMatch[1]) === params.episode;
    });
    if (matchedOpt?.[1]) boxId = matchedOpt[1];

    const boxRegex = new RegExp(
      `<div[^>]+id="${boxId}"[^>]*>([\\s\\S]*?)<\\/div>\\s*<\\/div>`,
      "i",
    );
    const boxMatch = boxRegex.exec(html);
    const boxScope =
      boxMatch?.[1] ??
      (() => {
        const idx = html.indexOf(`id="${boxId}"`);
        if (idx === -1) return "";
        const nextBox = html.indexOf(`id="buttons_`, idx + 12);
        return html.slice(idx, nextBox > idx ? nextBox : idx + 2500);
      })();
    if (!boxScope) return [];

    const contentMap = new Map<string, string>();
    for (const cm of html.matchAll(/<div[^>]+id="content_(player_\d+)"[^>]*>([\s\S]*?)<\/div>/gi)) {
      contentMap.set(cm[1]!, cm[2]!.trim());
    }

    const rawUrls: string[] = [];
    for (const pm of boxScope.matchAll(/<div[^>]+id="(player_\d+)"[^>]+class="([^"]+)"/gi)) {
      const contentVal = contentMap.get(pm[1]!);
      if (!contentVal) continue;
      const built = buildVostfreePlayerUrl(pm[2]!, contentVal);
      if (built) rawUrls.push(decodeHtmlEntities(built).trim());
    }

    const uniqueUrls = [...new Set(rawUrls)].sort((a, b) => scoreEmbedHost(b) - scoreEmbedHost(a));
    if (uniqueUrls.length === 0) return [];

    const verified = await verifyEmbedCandidates(uniqueUrls, 8);
    const workingUrls = verified.urls.filter((u) => verified.workingSet.has(u));
    const finalUrls = verified.urls.length > 0 ? verified.urls : uniqueUrls.slice(0, 4);
    const prefix = params.variant === "vf" ? "VF" : "VOSTFR";

    return finalUrls.map((u, idx) => ({
      label: `${prefix} · Vostfree ${idx + 1}`,
      url: u,
      available: verified.workingSet.has(u) || workingUrls.length === 0,
    }));
  } catch {
    return [];
  }
}

const VOIRANIME_ORIGINS = [
  "https://voiranime.cx",
  "https://v5.voiranime.com",
  "https://voiranime.com",
] as const;

export async function resolveVoiranimeEmbeds(params: {
  titles: (string | null | undefined)[];
  episode: number;
  season?: number | undefined;
  variant: "vf" | "vostfr";
  isMovie?: boolean;
}): Promise<ProbeableEmbed[]> {
  const cleanTitles = params.titles.map((t) => t?.trim() ?? "").filter((t) => t.length >= 2);
  if (cleanTitles.length === 0) return [];
  const detectedSeason = detectAnimeSeasonFromTitles(cleanTitles);
  const seasonHint = params.season && params.season > 1 ? params.season : detectedSeason;

  const searchTerms = buildFrenchSearchTerms(cleanTitles);
  if (searchTerms.length === 0) return [];

  try {
    const candidates: { url: string; title: string; score: number }[] = [];
    const seenUrls = new Set<string>();

    const searchOrigin = async (origin: string) => {
      const settled = await Promise.allSettled(
        searchTerms.slice(0, 6).map(async (term) => {
          const searchUrl = `${origin}/?s=${encodeURIComponent(term)}&post_type=wp-manga`;
          const res = await fetch(searchUrl, {
            headers: {
              "User-Agent": BROWSER_UA,
              Referer: `${origin}/`,
              Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            },
            signal: AbortSignal.timeout(4000),
          });
          if (!res.ok) return [];
          const html = await res.text();
          return [
            ...html.matchAll(
              /href="(https?:\/\/(?:[a-z0-9-]+\.)?voiranime\.(?:cx|com|ws|to|org)\/anime\/([^"/?#]+)\/?)"[^>]*>([\s\S]*?)<\/a>/gi,
            ),
          ].map((m) => ({
            url: m[1]!.replace(/^http:\/\//i, "https://"),
            title: decodeHtmlEntities(m[3]!.replace(/<[^>]+>/g, " "))
              .replace(/\s+/g, " ")
              .trim(),
          }));
        }),
      );
      return settled.flatMap((s) => (s.status === "fulfilled" ? s.value : []));
    };

    let rawHits = await searchOrigin(VOIRANIME_ORIGINS[0]);
    if (rawHits.length === 0) {
      rawHits = await searchOrigin(VOIRANIME_ORIGINS[1]);
    }
    if (rawHits.length === 0) {
      rawHits = await searchOrigin(VOIRANIME_ORIGINS[2]);
    }

    for (const hit of rawHits) {
      if (!hit.url || seenUrls.has(hit.url) || hit.title.length < 2) continue;
      seenUrls.add(hit.url);
      const hay = `${hit.url} ${hit.title}`.toLowerCase();
      const isVf = /-vf(?:\/|$)|\bvf\b|\bfrench\b/i.test(hay);
      const isExplicitVostfr = /-vostfr(?:\/|$)|\bvostfr\b/i.test(hay);
      if (params.variant === "vf" && isExplicitVostfr && !isVf) continue;
      if (params.variant === "vostfr" && isVf && !isExplicitVostfr) continue;

      if (seasonHint > 1 && !params.isMovie) {
        if (!matchesExpectedSeason(hay, seasonHint)) {
          continue;
        }
      }

      const cleanTitle = hit.title.replace(/\b(vf|vostfr|french)\b/gi, "").trim();
      const baseScore = scoreCatalogMatch(cleanTitle, searchTerms);
      if (baseScore < 260) continue;
      let score = baseScore;
      if (params.variant === "vf" && isVf) score += 100;
      if (params.variant === "vostfr" && isExplicitVostfr) score += 100;
      if (seasonHint > 1 && matchesExpectedSeason(hay, seasonHint)) {
        score += 140;
      }
      const isMovieHit = /\bfilm\b|\bmovie\b/i.test(hay);
      if (params.isMovie && isMovieHit) score += 100;
      if (!params.isMovie && isMovieHit) score -= 200;
      candidates.push({ url: hit.url, title: hit.title, score });
    }

    candidates.sort((a, b) => b.score - a.score);
    const top = candidates.find((c) => c.score >= 260);
    if (!top) return [];

    const topOrigin = new URL(top.url).origin;
    const animeRes = await fetch(top.url, {
      headers: { "User-Agent": BROWSER_UA, Referer: `${topOrigin}/` },
      signal: AbortSignal.timeout(4000),
    });
    if (!animeRes.ok) return [];
    const animeHtml = await animeRes.text();

    const epLinks = [
      ...animeHtml.matchAll(
        /href="(https?:\/\/(?:[a-z0-9-]+\.)?voiranime\.(?:cx|com|ws|to|org)\/anime\/[^"]+?)"[^>]*>([\s\S]*?)<\/a>/gi,
      ),
    ].map((m) => ({
      url: m[1]!.replace(/^http:\/\//i, "https://"),
      label: decodeHtmlEntities(m[2]!.replace(/<[^>]+>/g, " "))
        .replace(/\s+/g, " ")
        .trim(),
    }));

    const epPattern = new RegExp(`(?:^|[-_/\\s])0*${params.episode}(?:[-_/\\s.]|$)`, "i");
    const matchingEpLinks = epLinks.filter((link) => {
      if (link.url === top.url) return false;
      const hay = `${link.url} ${link.label}`.toLowerCase();
      if (!epPattern.test(hay) && !new RegExp(`episode\\s*0*${params.episode}\\b`, "i").test(hay)) {
        return false;
      }
      const hasVfSlug = /-vf(?:-|\/|$)|\bvf\b/i.test(hay);
      const hasVostfrSlug = /-vostfr(?:-|\/|$)|\bvostfr\b/i.test(hay);
      if (params.variant === "vf" && hasVostfrSlug && !hasVfSlug) return false;
      if (params.variant === "vostfr" && hasVfSlug && !hasVostfrSlug) return false;
      return true;
    });

    const epTarget =
      matchingEpLinks.find((l) =>
        params.variant === "vf" ? /-vf|\bvf\b/i.test(`${l.url} ${l.label}`) : true,
      ) ??
      matchingEpLinks[0] ??
      (params.isMovie && params.episode === 1
        ? epLinks.find(
            (l) => l.url !== top.url && /\b(film|movie|01|1)\b/i.test(`${l.url} ${l.label}`),
          )
        : undefined);
    if (!epTarget) return [];

    const epRes = await fetch(epTarget.url, {
      headers: { "User-Agent": BROWSER_UA, Referer: top.url },
      signal: AbortSignal.timeout(4000),
    });
    if (!epRes.ok) return [];
    const epHtml = await epRes.text();

    const foundUrls: string[] = [];
    const tcsMatch = /var\s+thisChapterSources\s*=\s*(\{[\s\S]*?\});/i.exec(epHtml);
    if (tcsMatch?.[1]) {
      try {
        const tcsObj = JSON.parse(tcsMatch[1]) as Record<string, string>;
        for (const iframeHtml of Object.values(tcsObj)) {
          if (typeof iframeHtml !== "string") continue;
          const srcM = /(?:src|data-src)=["']([^"']+)["']/i.exec(iframeHtml);
          const candidate = srcM?.[1] ? decodeHtmlEntities(srcM[1]).trim() : undefined;
          if (
            candidate &&
            /^https?:\/\//i.test(candidate) &&
            (KNOWN_WORKING_EMBED_HOSTS_RE.test(candidate) || /myvi\./i.test(candidate))
          ) {
            foundUrls.push(candidate);
          }
        }
      } catch {
        for (const m of tcsMatch[1].replace(/\\\//g, "/").matchAll(/https?:\/\/[^"'\\\s<>]+/gi)) {
          if (KNOWN_WORKING_EMBED_HOSTS_RE.test(m[0]) || /myvi\./i.test(m[0])) {
            foundUrls.push(decodeHtmlEntities(m[0]).trim());
          }
        }
      }
    }

    for (const m of epHtml.matchAll(/(?:src|data-src)=["'](https?:\/\/[^"'<>]+)["']/gi)) {
      const candidate = decodeHtmlEntities(m[1]!).trim();
      if (KNOWN_WORKING_EMBED_HOSTS_RE.test(candidate) || /myvi\./i.test(candidate)) {
        foundUrls.push(candidate);
      }
    }

    const uniqueUrls = [...new Set(foundUrls)].sort(
      (a, b) => scoreEmbedHost(b) - scoreEmbedHost(a),
    );
    if (uniqueUrls.length === 0) return [];

    const verified = await verifyEmbedCandidates(uniqueUrls, 6);
    const workingUrls = verified.urls.filter((u) => verified.workingSet.has(u));
    const finalUrls = verified.urls.length > 0 ? verified.urls : uniqueUrls.slice(0, 4);
    const prefix = params.variant === "vf" ? "VF" : "VOSTFR";

    return finalUrls.map((u, idx) => ({
      label: `${prefix} · Voiranime ${idx + 1}`,
      url: u,
      available: verified.workingSet.has(u) || workingUrls.length === 0,
    }));
  } catch {
    return [];
  }
}

const FRENCH_ANIME_ORIGINS = ["https://french-anime.com", "https://www.french-anime.com"] as const;

export async function resolveFrenchAnimeSiteEmbeds(params: {
  titles: (string | null | undefined)[];
  episode: number;
  season?: number | undefined;
  variant: "vf" | "vostfr";
  isMovie?: boolean;
}): Promise<ProbeableEmbed[]> {
  const cleanTitles = params.titles.map((t) => t?.trim() ?? "").filter((t) => t.length >= 2);
  if (cleanTitles.length === 0) return [];
  const detectedSeason = detectAnimeSeasonFromTitles(cleanTitles);
  const seasonHint = params.season && params.season > 1 ? params.season : detectedSeason;
  const searchTerms = buildFrenchSearchTerms(cleanTitles);
  if (searchTerms.length === 0) return [];

  try {
    const candidates: { url: string; title: string; score: number }[] = [];
    const seenUrls = new Set<string>();

    const searchOrigin = async (origin: string) => {
      const collected: { url: string; title: string }[] = [];
      for (const term of searchTerms.slice(0, 3)) {
        try {
          const res = await fetch(`${origin}/`, {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              "User-Agent": BROWSER_UA,
              Origin: origin,
              Referer: `${origin}/`,
            },
            body: new URLSearchParams({
              do: "search",
              subaction: "search",
              story: term,
            }).toString(),
            signal: AbortSignal.timeout(3200),
          });
          if (!res.ok) continue;
          const html = await res.text();
          const parsed = [
            ...html.matchAll(
              /href="(https?:\/\/(?:www\.)?french-anime\.com\/[^"?#]+\/\d+-[^"]+\.html)"[^>]*>([\s\S]*?)<\/a>/gi,
            ),
          ].map((m) => ({
            url: m[1]!.replace(/^http:\/\//i, "https://"),
            title: m[2]!
              .replace(/<[^>]+>/g, " ")
              .replace(/\s+/g, " ")
              .trim(),
          }));
          collected.push(...parsed);
          if (parsed.length > 0) break;
        } catch {
          /* continue to next term */
        }
      }
      return collected;
    };

    let rawHits = await searchOrigin(FRENCH_ANIME_ORIGINS[0]);
    if (rawHits.length === 0) {
      rawHits = await searchOrigin(FRENCH_ANIME_ORIGINS[1]);
    }

    for (const hit of rawHits) {
      if (!hit.url || seenUrls.has(hit.url) || hit.title.length < 2) continue;
      seenUrls.add(hit.url);
      let urlPath = hit.url;
      try {
        urlPath = new URL(hit.url).pathname;
      } catch {
        /* use raw url when relative */
      }
      // Match only against pathname + title so the `french-anime.com` hostname does not falsely trigger VF detection.
      const hay = `${urlPath} ${hit.title}`.toLowerCase();
      const isVf = /-vf(?:[./-]|$)|\bvf\b|\bfrench\b|animes-vf/i.test(hay);
      const isVostfr = /-vostfr(?:[./-]|$)|\bvostfr\b|animes-vostfr/i.test(hay);
      if (params.variant === "vf" && !isVf && isVostfr) continue;
      if (params.variant === "vostfr" && isVf && !isVostfr) continue;

      if (seasonHint > 1 && !params.isMovie) {
        if (!matchesExpectedSeason(hay, seasonHint)) {
          continue;
        }
      }

      const cleanTitle = hit.title.replace(/\b(vf|vostfr|french)\b/gi, "").trim();
      const baseScore = scoreCatalogMatch(cleanTitle, searchTerms);
      if (baseScore < 260) continue;
      let score = baseScore;
      if (params.variant === "vf" && isVf) score += 100;
      if (params.variant === "vostfr" && isVostfr) score += 100;
      if (seasonHint > 1 && matchesExpectedSeason(hay, seasonHint)) {
        score += 140;
      }
      const isMovieHit = /\bfilm\b|\bmovie\b/i.test(hay);
      if (params.isMovie && isMovieHit) score += 100;
      if (!params.isMovie && isMovieHit) score -= 200;
      candidates.push({ url: hit.url, title: hit.title, score });
    }

    candidates.sort((a, b) => b.score - a.score);
    const top = candidates.find((c) => c.score >= 260);
    if (!top) return [];

    const topOrigin = new URL(top.url).origin;
    const pageRes = await fetch(top.url, {
      headers: { "User-Agent": BROWSER_UA, Referer: `${topOrigin}/` },
      signal: AbortSignal.timeout(3500),
    });
    if (!pageRes.ok) return [];
    const html = await pageRes.text();

    // French-Anime embeds list episodes in <div class="eps"> as `<ep>!url1,url2,...`
    const foundUrls: string[] = [];
    const epsBlock = /<div[^>]+class=["'][^"']*\beps\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(
      html,
    )?.[1];
    if (epsBlock) {
      const lines = epsBlock.split(/\r?\n/);
      for (const line of lines) {
        const lineMatch = /^\s*0*(\d+)\s*!\s*(.+)$/.exec(line.trim());
        if (!lineMatch) continue;
        if (Number(lineMatch[1]) === params.episode) {
          for (const raw of lineMatch[2]!.split(/[,\s]+/)) {
            const u = decodeHtmlEntities(raw).trim();
            if (/^https?:\/\//i.test(u)) foundUrls.push(u);
          }
          break;
        }
      }
    }

    if (foundUrls.length === 0) {
      for (const m of html.matchAll(/(?:src|data-src)=["'](https?:\/\/[^"'<>]+)["']/gi)) {
        const u = decodeHtmlEntities(m[1]!).trim();
        if (KNOWN_WORKING_EMBED_HOSTS_RE.test(u)) {
          foundUrls.push(u);
        }
      }
    }

    const uniqueUrls = [...new Set(foundUrls)].sort(
      (a, b) => scoreEmbedHost(b) - scoreEmbedHost(a),
    );
    if (uniqueUrls.length === 0) return [];

    const verified = await verifyEmbedCandidates(uniqueUrls, 6);
    const workingUrls = verified.urls.filter((u) => verified.workingSet.has(u));
    const finalUrls = verified.urls.length > 0 ? verified.urls : uniqueUrls.slice(0, 4);
    const prefix = params.variant === "vf" ? "VF" : "VOSTFR";

    return finalUrls.map((u, idx) => ({
      label: `${prefix} · French-Anime ${idx + 1}`,
      url: u,
      available: verified.workingSet.has(u) || workingUrls.length === 0,
    }));
  } catch {
    return [];
  }
}

const NEKO_SAMA_FR_ORIGIN = "https://neko-sama-fr.com";

interface NekoSamaCatalogItem {
  name: string;
  slug: string;
  year?: string;
}

interface NekoSamaSeason {
  name?: string;
  episods?: {
    vostfr?: { num?: number; players?: { src?: string; name?: string }[] }[];
    vf?: { num?: number; players?: { src?: string; name?: string }[] }[];
  };
}

let nekoSamaCatalogCache: { expiresAt: number; items: NekoSamaCatalogItem[] } | null = null;

async function fetchNekoSamaCatalog(): Promise<NekoSamaCatalogItem[]> {
  const useCache = !process.env.VITEST;
  if (useCache && nekoSamaCatalogCache && nekoSamaCatalogCache.expiresAt > Date.now()) {
    return nekoSamaCatalogCache.items;
  }
  try {
    const res = await fetch(`${NEKO_SAMA_FR_ORIGIN}/fr/data/search.json`, {
      headers: { "User-Agent": BROWSER_UA, Accept: "application/json" },
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as unknown;
    if (!Array.isArray(data)) return [];
    const items = data.filter(
      (x): x is NekoSamaCatalogItem =>
        Boolean(x) &&
        typeof (x as NekoSamaCatalogItem).name === "string" &&
        typeof (x as NekoSamaCatalogItem).slug === "string",
    );
    if (useCache && items.length > 0) {
      nekoSamaCatalogCache = { expiresAt: Date.now() + 15 * 60_000, items };
    }
    return items;
  } catch {
    return [];
  }
}

export async function resolveNekoSamaFrEmbeds(params: {
  titles: (string | null | undefined)[];
  episode: number;
  season?: number | undefined;
  variant: "vf" | "vostfr";
  isMovie?: boolean;
}): Promise<ProbeableEmbed[]> {
  const cleanTitles = params.titles.map((t) => t?.trim() ?? "").filter((t) => t.length >= 2);
  if (cleanTitles.length === 0) return [];
  const detectedSeason = detectAnimeSeasonFromTitles(cleanTitles);
  const seasonHint = params.season && params.season > 1 ? params.season : detectedSeason;
  const searchTerms = buildFrenchSearchTerms(cleanTitles);
  if (searchTerms.length === 0) return [];

  try {
    const catalog = await fetchNekoSamaCatalog();
    if (catalog.length === 0) return [];

    const scored = catalog
      .map((item) => {
        let score = scoreCatalogMatch(item.name, searchTerms);
        const hay = `${item.name} ${item.slug}`.toLowerCase();
        const isMovieHit = /\bfilm\b|\bmovie\b/i.test(hay);
        if (params.isMovie && isMovieHit) score += 80;
        if (!params.isMovie && isMovieHit) score -= 180;
        return { item, score };
      })
      .filter((x) => x.score >= 260)
      .sort((a, b) => b.score - a.score);

    const best = scored[0]?.item;
    if (!best) return [];

    const pageRes = await fetch(`${NEKO_SAMA_FR_ORIGIN}/anime/${encodeURIComponent(best.slug)}`, {
      headers: { "User-Agent": BROWSER_UA, Referer: `${NEKO_SAMA_FR_ORIGIN}/` },
      signal: AbortSignal.timeout(3500),
    });
    if (!pageRes.ok) return [];
    const html = await pageRes.text();
    const jsonMatch = /<script[^>]+id=["']js-seasons-data["'][^>]*>([\s\S]*?)<\/script>/i.exec(
      html,
    );
    if (!jsonMatch?.[1]) return [];
    const seasons = JSON.parse(jsonMatch[1]) as NekoSamaSeason[];
    if (!Array.isArray(seasons) || seasons.length === 0) return [];

    let selectedSeason: NekoSamaSeason | undefined;
    if (params.isMovie) {
      selectedSeason =
        seasons.find((s) => /\b(film|movie)s?\b/i.test(s.name ?? "")) ??
        (seasons.length === 1 ? seasons[0] : undefined);
    } else {
      const explicitSeason = seasons.find((s) =>
        new RegExp(`\\b(?:saison|season)\\s*0*${seasonHint}\\b`, "i").test(s.name ?? ""),
      );
      if (explicitSeason) {
        selectedSeason = explicitSeason;
      } else if (seasonHint <= 1) {
        selectedSeason =
          seasons.find((s) => !/\b(film|movie|oav|ova)s?\b/i.test(s.name ?? "")) ?? seasons[0];
      }
    }

    const epList = selectedSeason?.episods?.[params.variant];
    if (!Array.isArray(epList) || epList.length === 0) return [];

    const epEntry =
      epList.find((e) => Number(e.num) === params.episode) ??
      (params.isMovie && params.episode === 1 && epList.length === 1 ? epList[0] : undefined);
    const rawUrls = (epEntry?.players ?? [])
      .map((p) => (p.src ? decodeHtmlEntities(p.src).trim() : ""))
      .filter((u) => /^https?:\/\//i.test(u));

    const uniqueUrls = [...new Set(rawUrls)].sort((a, b) => scoreEmbedHost(b) - scoreEmbedHost(a));
    if (uniqueUrls.length === 0) return [];

    const verified = await verifyEmbedCandidates(uniqueUrls, 6);
    const workingUrls = verified.urls.filter((u) => verified.workingSet.has(u));
    const finalUrls = verified.urls.length > 0 ? verified.urls : uniqueUrls.slice(0, 4);
    const prefix = params.variant === "vf" ? "VF" : "VOSTFR";

    return finalUrls.map((u, idx) => ({
      label: `${prefix} · NekoSama ${idx + 1}`,
      url: u,
      available: verified.workingSet.has(u) || workingUrls.length === 0,
    }));
  } catch {
    return [];
  }
}

export interface FrenchAnimeProvidersResult {
  animeSama: ProbeableEmbed[];
  vostfree: ProbeableEmbed[];
  voiranime: ProbeableEmbed[];
  frenchAnime: ProbeableEmbed[];
  frMirror: ProbeableEmbed[];
}

export async function resolveFrenchAnimeProviders(params: {
  titles: (string | null | undefined)[];
  episode: number;
  season?: number | undefined;
  variant: "vf" | "vostfr";
  isMovie?: boolean;
}): Promise<FrenchAnimeProvidersResult> {
  const [samaRes, vostfreeRes, voiranimeRes, frenchAnimeRes, nekoRes] = await Promise.allSettled([
    resolveAnimeSamaEmbeds(params),
    resolveVostfreeEmbeds(params),
    resolveVoiranimeEmbeds(params),
    resolveFrenchAnimeSiteEmbeds(params),
    resolveNekoSamaFrEmbeds(params),
  ]);
  const animeSama = samaRes.status === "fulfilled" ? samaRes.value : [];
  const vostfree = vostfreeRes.status === "fulfilled" ? vostfreeRes.value : [];
  const voiranime = voiranimeRes.status === "fulfilled" ? voiranimeRes.value : [];
  const frenchAnime = frenchAnimeRes.status === "fulfilled" ? frenchAnimeRes.value : [];
  const nekoSama = nekoRes.status === "fulfilled" ? nekoRes.value : [];

  // Build Multi-FR mirror server from NekoSama-FR + secondary verified hosts across providers so switching to Server 6 offers an instant alternate host.
  const primaryUrls = new Set(
    [animeSama[0]?.url, vostfree[0]?.url, voiranime[0]?.url, frenchAnime[0]?.url].filter(
      (u): u is string => Boolean(u),
    ),
  );
  const mirrorPool: ProbeableEmbed[] = [];
  const seenMirror = new Set<string>();
  const prefix = params.variant === "vf" ? "VF" : "VOSTFR";

  for (const item of nekoSama) {
    if (!item.url || seenMirror.has(item.url)) continue;
    seenMirror.add(item.url);
    mirrorPool.push({
      ...item,
      label: `${prefix} · Multi-FR ${mirrorPool.length + 1}`,
    });
  }

  for (const list of [
    animeSama.slice(1),
    vostfree.slice(1),
    voiranime.slice(1),
    frenchAnime.slice(1),
  ]) {
    for (const item of list) {
      if (!item.url || primaryUrls.has(item.url) || seenMirror.has(item.url)) continue;
      seenMirror.add(item.url);
      mirrorPool.push({
        ...item,
        label: `${prefix} · Multi-FR ${mirrorPool.length + 1}`,
      });
    }
  }
  if (mirrorPool.length === 0) {
    for (const item of [...animeSama, ...vostfree, ...voiranime, ...frenchAnime]) {
      if (!item.url || seenMirror.has(item.url)) continue;
      seenMirror.add(item.url);
      mirrorPool.push({
        ...item,
        label: `${prefix} · Multi-FR ${mirrorPool.length + 1}`,
      });
    }
  }

  return {
    animeSama,
    vostfree,
    voiranime,
    frenchAnime,
    frMirror: mirrorPool,
  };
}

export async function resolveFrenchAnimeSources(params: {
  titles: (string | null | undefined)[];
  episode: number;
  season?: number | undefined;
  variant: "vf" | "vostfr";
  isMovie?: boolean;
}): Promise<ProbeableEmbed[]> {
  const { animeSama, vostfree, voiranime, frenchAnime, frMirror } =
    await resolveFrenchAnimeProviders(params);

  const merged: ProbeableEmbed[] = [];
  const seen = new Set<string>();
  const combined = [...animeSama, ...vostfree, ...voiranime, ...frenchAnime, ...frMirror].sort(
    (a, b) => Number(b.available !== false) - Number(a.available !== false),
  );
  for (const item of combined) {
    if (!item.url || seen.has(item.url)) continue;
    seen.add(item.url);
    merged.push(item);
  }
  return merged;
}

const MEGAPLAY_SOURCE_ENC_KEY = "i?LMTAx0Q6,:}50U";
const MEGAPLAY_SOURCE_ENC_IV = "W0;27ToaUpl_P%'c";
const MEGAPLAY_CDN_TOKEN_SECRET = "MpCdnT0k3n!9f2K#xQ7vL5mR8wN1pY4s";
const MEGAPLAY_ORIGIN = "https://megaplay.buzz";
const ANILAST_REFERER = "https://anilast.xyz/";

export interface ExtractedDirectMedia {
  sources: StreamSource[];
  subtitles: SubtitleTrack[];
  upstreamUrls: string[];
}

export interface MegaplayExtractionResult {
  source: StreamSource | null;
  subtitles: SubtitleTrack[];
  rawUpstreamUrl: string | null;
  embedAlive: boolean;
}

function padSecretBytes(secret: string, length: number): Buffer {
  const buf = Buffer.alloc(length, 0);
  const src = Buffer.from(secret, "utf8");
  src.copy(buf, 0, 0, Math.min(length, src.length));
  return buf;
}

export function decryptMegaplaySourcesEnc(enc: string): { file?: string } | null {
  try {
    const key = padSecretBytes(MEGAPLAY_SOURCE_ENC_KEY, 32);
    const iv = padSecretBytes(MEGAPLAY_SOURCE_ENC_IV, 16);
    const raw = Buffer.from(enc, "base64url");
    const decipher = crypto.createDecipheriv("aes-256-cbc", key, iv);
    const decrypted = Buffer.concat([decipher.update(raw), decipher.final()]).toString("utf8");
    const parsed = JSON.parse(decrypted) as { file?: unknown } | null;
    if (parsed && typeof parsed.file === "string" && parsed.file.length > 0) {
      return { file: parsed.file };
    }
  } catch {
    /* ignore malformed encrypted payload */
  }
  return null;
}

export function signMegaplayCdnUrl(fileUrl: string, audioType: string, ttlSeconds = 3600): string {
  let out = fileUrl;
  const normalizedType = audioType === "hsub" ? "sub" : audioType;
  if (
    (normalizedType === "sub" || normalizedType === "dub") &&
    /\/master\.m3u8(?:\?|$)/i.test(out) &&
    !/[?&]t=/.test(out)
  ) {
    out += `${out.includes("?") ? "&" : "?"}t=${encodeURIComponent(normalizedType)}`;
  }
  if (/[?&]token=/.test(out)) return out;
  const pathMatch = /\/([a-f0-9]{32})\/([a-f0-9]{32})\//i.exec(out);
  if (!pathMatch?.[1] || !pathMatch?.[2]) return out;
  const pathKey = `${pathMatch[1].toLowerCase()}/${pathMatch[2].toLowerCase()}`;
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const msg = `${exp}|${pathKey}`;
  const sig = crypto
    .createHmac("sha256", MEGAPLAY_CDN_TOKEN_SECRET)
    .update(msg)
    .digest("base64url");
  const token = `${Buffer.from(msg, "utf8").toString("base64url")}.${sig}`;
  return `${out}${out.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`;
}

function inferMegaplayTrackLang(
  labelRaw: string,
  fileUrl: string,
): { lang: string; label: string } {
  const cleanLabel = labelRaw.replace(/\s+/g, " ").trim() || "Subtitles";
  const lower = `${cleanLabel} ${fileUrl}`.toLowerCase();
  if (/\b(english|eng)\b/.test(lower)) return { lang: "en", label: cleanLabel };
  if (/\b(french|fran[cç]ais|fre|fra)\b/.test(lower)) return { lang: "fr", label: cleanLabel };
  if (/\b(spanish|espa[nñ]ol|spa)\b/.test(lower)) return { lang: "es", label: cleanLabel };
  if (/\b(portuguese|portugu[eê]s|por)\b/.test(lower)) return { lang: "pt", label: cleanLabel };
  if (/\b(german|deutsch|ger)\b/.test(lower)) return { lang: "de", label: cleanLabel };
  if (/\b(italian|italiano|ita)\b/.test(lower)) return { lang: "it", label: cleanLabel };
  if (/\b(arabic|ara)\b/.test(lower)) return { lang: "ar", label: cleanLabel };
  if (/\b(russian|rus)\b/.test(lower)) return { lang: "ru", label: cleanLabel };
  if (/\b(japanese|jpn)\b/.test(lower)) return { lang: "ja", label: cleanLabel };
  return { lang: "en", label: cleanLabel };
}

const megaplayInFlight = new Map<string, Promise<MegaplayExtractionResult>>();

export async function extractMegaplayDirectStream(
  embedUrl: string,
  opts?: {
    requestedAudio?: "sub" | "dub";
    label?: string;
    langLabel?: string;
    streamLang?: string;
  },
): Promise<MegaplayExtractionResult> {
  const cacheKey = `${embedUrl}|${opts?.requestedAudio ?? ""}|${opts?.label ?? ""}`;
  const pending = megaplayInFlight.get(cacheKey);
  if (pending) return pending;

  const task = (async (): Promise<MegaplayExtractionResult> => {
    try {
      const pageRes = await fetch(embedUrl, {
        headers: {
          "User-Agent": BROWSER_UA,
          Referer: ANILAST_REFERER,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
        },
        redirect: "follow",
        signal: AbortSignal.timeout(4500),
      });
      if (!pageRes.ok) {
        return { source: null, subtitles: [], rawUpstreamUrl: null, embedAlive: false };
      }
      const html = await pageRes.text();
      if (/<title[^>]*>\s*Error\s*[-–|]/i.test(html)) {
        return { source: null, subtitles: [], rawUpstreamUrl: null, embedAlive: false };
      }

      const dataId =
        /data-id="(\d+)"/i.exec(html)?.[1] ?? /File\s+(\d+)\s+-/i.exec(html)?.[1] ?? null;
      if (!dataId) {
        return { source: null, subtitles: [], rawUpstreamUrl: null, embedAlive: false };
      }

      const rawTypeMatch = /type:\s*["']([^"']+)["']/i.exec(html)?.[1]?.toLowerCase() ?? "";
      const resolvedType =
        rawTypeMatch === "hsub" ? "sub" : rawTypeMatch || opts?.requestedAudio || "sub";

      // Guard against MegaPlay silently serving sub HTML on a /dub request, or dub HTML on a /sub request.
      if (opts?.requestedAudio === "dub" && resolvedType !== "dub") {
        return { source: null, subtitles: [], rawUpstreamUrl: null, embedAlive: false };
      }
      if (opts?.requestedAudio === "sub" && resolvedType === "dub") {
        return { source: null, subtitles: [], rawUpstreamUrl: null, embedAlive: false };
      }

      const srcRes = await fetch(
        `${MEGAPLAY_ORIGIN}/stream/getSources?id=${encodeURIComponent(dataId)}&platform=OTHER&st=other`,
        {
          headers: {
            "User-Agent": BROWSER_UA,
            Referer: embedUrl,
            Origin: MEGAPLAY_ORIGIN,
            "X-Requested-With": "XMLHttpRequest",
            Accept: "application/json",
          },
          signal: AbortSignal.timeout(4500),
        },
      );
      if (!srcRes.ok) {
        return { source: null, subtitles: [], rawUpstreamUrl: null, embedAlive: true };
      }

      const payload = (await srcRes.json()) as {
        enc?: string;
        sources?: { file?: string } | { file?: string }[];
        tracks?: { file?: string; label?: string; kind?: string }[];
        intro?: { start?: number; end?: number } | null;
        outro?: { start?: number; end?: number } | null;
      };

      let rawFile: string | undefined;
      if (payload.enc) {
        rawFile = decryptMegaplaySourcesEnc(payload.enc)?.file;
      }
      if (!rawFile && payload.sources) {
        rawFile = Array.isArray(payload.sources) ? payload.sources[0]?.file : payload.sources.file;
      }
      if (!rawFile || !/^https?:\/\//i.test(rawFile)) {
        return { source: null, subtitles: [], rawUpstreamUrl: null, embedAlive: true };
      }

      const signedUpstream = signMegaplayCdnUrl(rawFile, resolvedType, 3600);
      const isMp4 = /\.mp4(\?|$)/i.test(signedUpstream);

      const check = await fetch(signedUpstream, {
        method: isMp4 ? "HEAD" : "GET",
        headers: {
          "User-Agent": BROWSER_UA,
          Referer: `${MEGAPLAY_ORIGIN}/`,
          Origin: MEGAPLAY_ORIGIN,
          Accept: "*/*",
        },
        redirect: "follow",
        signal: AbortSignal.timeout(4000),
      });
      if (!check.ok) {
        return { source: null, subtitles: [], rawUpstreamUrl: null, embedAlive: true };
      }
      if (!isMp4) {
        const manifest = await check.text();
        if (!manifest.includes("#EXTM3U")) {
          return { source: null, subtitles: [], rawUpstreamUrl: null, embedAlive: true };
        }
      } else {
        const ct = (check.headers.get("content-type") ?? "").toLowerCase();
        if (ct.includes("text/html")) {
          return { source: null, subtitles: [], rawUpstreamUrl: null, embedAlive: true };
        }
      }

      const subtitles: SubtitleTrack[] = [];
      const seenSubUrls = new Set<string>();
      for (const tr of payload.tracks ?? []) {
        if (!tr.file || !/^https?:\/\//i.test(tr.file)) continue;
        if (tr.kind === "thumbnails") continue;
        if (
          /\bthumb(nail)?s?\b/i.test(tr.label ?? "") ||
          /(sprite|thumbnails)\.vtt/i.test(tr.file)
        ) {
          continue;
        }
        const meta = inferMegaplayTrackLang(tr.label ?? "", tr.file);
        const signedSub = signSubtitleProxyUrl(tr.file, `${MEGAPLAY_ORIGIN}/`);
        if (seenSubUrls.has(signedSub)) continue;
        seenSubUrls.add(signedSub);
        subtitles.push({ url: signedSub, lang: meta.lang, label: meta.label });
      }

      const mpIntro = normalizeSkipInterval(payload.intro, { minDuration: 10, maxDuration: 240 });
      const mpOutro = normalizeSkipInterval(payload.outro, { minDuration: 10, maxDuration: 240 });
      const mpSkipSegments: SkipSegments | undefined =
        mpIntro || mpOutro ? { intro: mpIntro, outro: mpOutro } : undefined;

      const baseLabel = opts?.label ?? "SHADOW Server 1";
      const source: StreamSource = {
        url: signMediaProxyUrl(signedUpstream, `${MEGAPLAY_ORIGIN}/`),
        type: inferStreamType(signedUpstream, isMp4 ? "mp4" : "hls"),
        label: opts?.langLabel ? `${baseLabel} · ${opts.langLabel}` : baseLabel,
        lang: opts?.streamLang ?? (resolvedType === "dub" ? "en" : "ja"),
        ...(mpSkipSegments ? { skipSegments: mpSkipSegments } : {}),
      };

      return {
        source,
        subtitles,
        rawUpstreamUrl: rawFile,
        embedAlive: true,
      };
    } catch {
      return { source: null, subtitles: [], rawUpstreamUrl: null, embedAlive: false };
    } finally {
      megaplayInFlight.delete(cacheKey);
    }
  })();

  megaplayInFlight.set(cacheKey, task);
  return task;
}

const DECOY_OR_SAMPLE_MEDIA_RE =
  /(?:test-videos\.co\.uk|big_?buck_?bunny|sample-videos\.com|samplelib\.com|learningcontainer\.com|gtv-videos-bucket\/sample|commondatastorage\.googleapis\.com\/(?:gtv-videos|exoplayer-test-media)|file-examples\.com)/i;

export function isDecoyOrSampleMediaUrl(url: string): boolean {
  return DECOY_OR_SAMPLE_MEDIA_RE.test(url);
}

async function verifyDirectMediaUrl(
  rawUrl: string,
  referer?: string,
  origin?: string,
): Promise<{ ok: boolean; isMp4: boolean }> {
  if (isDecoyOrSampleMediaUrl(rawUrl)) return { ok: false, isMp4: /\.mp4(\?|$)/i.test(rawUrl) };
  const isMp4 = /\.mp4(\?|$)/i.test(rawUrl);
  const headers: Record<string, string> = {
    "User-Agent": BROWSER_UA,
    Accept: "*/*",
  };
  if (referer) headers["Referer"] = referer;
  if (origin) headers["Origin"] = origin;
  try {
    let check = await fetch(rawUrl, {
      method: isMp4 ? "HEAD" : "GET",
      headers,
      redirect: "follow",
      signal: AbortSignal.timeout(3500),
    });
    if (isMp4 && !check.ok) {
      check = await fetch(rawUrl, {
        method: "GET",
        headers: { ...headers, Range: "bytes=0-1" },
        redirect: "follow",
        signal: AbortSignal.timeout(3500),
      });
    }
    if (!check.ok && check.status !== 206) return { ok: false, isMp4 };
    if (!isMp4) {
      const manifest = await check.text();
      if (!manifest.includes("#EXTM3U")) return { ok: false, isMp4 };
      // Reject short promo/demo media playlists (<35s total duration when segments are listed directly).
      if (!/#EXT-X-STREAM-INF/i.test(manifest)) {
        const extInfMatches = [...manifest.matchAll(/#EXTINF:\s*([\d.]+)/gi)];
        if (extInfMatches.length > 0) {
          const totalDuration = extInfMatches.reduce(
            (sum, m) => sum + (Number.parseFloat(m[1] ?? "0") || 0),
            0,
          );
          if (totalDuration > 0 && totalDuration < 35) {
            return { ok: false, isMp4 };
          }
        }
      }
    } else {
      void check.body?.cancel().catch(() => {});
      const ct = (check.headers.get("content-type") ?? "").toLowerCase();
      if (ct.includes("text/html")) return { ok: false, isMp4 };
      const crMatch = /\/(\d+)\s*$/.exec((check.headers.get("content-range") ?? "").trim());
      const contentLen = crMatch?.[1]
        ? Number(crMatch[1])
        : Number(check.headers.get("content-length") ?? 0);
      if (Number.isFinite(contentLen) && contentLen > 0 && contentLen < 500_000) {
        return { ok: false, isMp4 };
      }
    }
    return { ok: true, isMp4 };
  } catch {
    return { ok: false, isMp4 };
  }
}

function normalizeCandidateMediaUrl(raw: string | undefined, baseOrigin?: string): string | null {
  if (!raw) return null;
  let clean = raw
    .trim()
    .replace(/\\u002F/gi, "/")
    .replace(/\\u0026/gi, "&")
    .replace(/\\\//g, "/");
  if (!clean) return null;
  if (clean.startsWith("//")) clean = `https:${clean}`;
  else if (clean.startsWith("/") && baseOrigin) clean = `${baseOrigin}${clean}`;
  return /^https?:\/\//i.test(clean) ? clean : null;
}

function unpackDeanEdwards(html: string): string[] {
  const unpacked: string[] = [];
  const re =
    /eval\(function\(p,a,c,k,e,[dr]\)\{[\s\S]*?\}\('([\s\S]*?)',\s*(\d+),\s*(\d+),\s*'([^']*)'\.split\('\|'\)/g;
  for (const m of html.matchAll(re)) {
    try {
      const p = m[1]!.replace(/\\'/g, "'").replace(/\\\\/g, "\\");
      const radix = Number(m[2]);
      let count = Number(m[3]);
      if (!Number.isFinite(radix) || radix < 2 || !Number.isFinite(count) || count > 20000)
        continue;
      const symtab = m[4]!.split("|");
      const encode = (num: number): string => {
        const prefix = num < radix ? "" : encode(Math.floor(num / radix));
        const rem = num % radix;
        return prefix + (rem > 35 ? String.fromCharCode(rem + 29) : rem.toString(36));
      };
      const dict: Record<string, string> = {};
      while (count-- > 0) {
        const token = encode(count);
        dict[token] = symtab[count] || token;
      }
      unpacked.push(p.replace(/\b\w+\b/g, (word) => dict[word] ?? word));
    } catch {
      /* ignore malformed packed script */
    }
  }
  return unpacked;
}

function decodeVoePayload(encoded: string): {
  source?: string;
  directAccessUrl?: string;
  captions?: { file?: string; label?: string; kind?: string }[];
} | null {
  try {
    const rot13 = encoded.replace(/[a-zA-Z]/g, (c) => {
      const base = c <= "Z" ? 65 : 97;
      return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
    });
    let cleaned = rot13;
    for (const sym of ["@$", "^^", "~@", "%?", "*~", "!!", "#&"]) {
      cleaned = cleaned.split(sym).join("_");
    }
    cleaned = cleaned.replace(/_/g, "");
    const step3 = Buffer.from(cleaned, "base64").toString("utf8");
    let shifted = "";
    for (let i = 0; i < step3.length; i++) {
      shifted += String.fromCharCode(step3.charCodeAt(i) - 3);
    }
    const reversed = shifted.split("").reverse().join("");
    const decoded = Buffer.from(reversed, "base64").toString("utf8");
    const parsed = JSON.parse(decoded) as {
      source?: unknown;
      direct_access_url?: unknown;
      captions?: { file?: string; label?: string; kind?: string }[];
    };
    const source = typeof parsed.source === "string" ? parsed.source : undefined;
    const directAccessUrl =
      typeof parsed.direct_access_url === "string" ? parsed.direct_access_url : undefined;
    const captions = Array.isArray(parsed.captions) ? parsed.captions : undefined;
    if (source || directAccessUrl) {
      return { source, directAccessUrl, captions };
    }
  } catch {
    /* ignore invalid VOE encoded payload */
  }
  return null;
}

function extractHostSpecificMediaCandidates(embedUrl: string, html: string): string[] {
  const out: string[] = [];
  let origin = "";
  try {
    origin = new URL(embedUrl).origin;
  } catch {
    origin = "";
  }
  const push = (raw: string | undefined, customOrigin = origin) => {
    const normalized = normalizeCandidateMediaUrl(raw, customOrigin);
    if (normalized && !isDecoyOrSampleMediaUrl(normalized)) out.push(normalized);
  };

  const voeEncoded =
    /<script[^>]+type=["']application\/json["'][^>]*>\s*\[\s*["']([^"']{40,})["']\s*\]\s*<\/script>/i.exec(
      html,
    )?.[1];
  if (voeEncoded) {
    const decoded = decodeVoePayload(voeEncoded);
    if (decoded?.source) push(decoded.source);
    if (decoded?.directAccessUrl) push(decoded.directAccessUrl);
  }

  const unpackedBlocks = unpackDeanEdwards(html);
  const scanTarget = unpackedBlocks.length > 0 ? `${html}\n${unpackedBlocks.join("\n")}` : html;

  if (/sibnet\.ru/i.test(embedUrl)) {
    const sib = /player\.src\(\[\{src:\s*["']([^"']+)["']/i.exec(scanTarget)?.[1];
    push(sib, "https://video.sibnet.ru");
  }
  if (/sendvid\.com/i.test(embedUrl)) {
    push(/<source[^>]+src=["']([^"']+)["']/i.exec(scanTarget)?.[1]);
    push(/var\s+video_source\s*=\s*["']([^"']+)["']/i.exec(scanTarget)?.[1]);
    push(/<meta[^>]+property=["']og:video["'][^>]+content=["']([^"']+)["']/i.exec(scanTarget)?.[1]);
  }
  if (
    /callistanise\.|minochinos\.|vidhide\.|dingtezuni\.|smoothpre\.|movearnpre\./i.test(embedUrl)
  ) {
    const linksMatch = /\blinks\s*=\s*(\{[^}]+\})/i.exec(scanTarget)?.[1];
    if (linksMatch) {
      try {
        const linksObj = JSON.parse(linksMatch) as Record<string, unknown>;
        for (const key of ["hls2", "hls3", "hls4"]) {
          if (typeof linksObj[key] === "string") push(linksObj[key]);
        }
      } catch {
        /* fallback regex below */
      }
    }
  }
  if (
    /vidmoly\.|filemoon\.|streamwish\.|luluvdo\.|vidhide\.|smoothpre\.|movearnpre\.|dingtezuni\.|caseyseemavoid\.|loritrainingstate\.|playmogo\.|savefiles\.|hgcloud\.|lplaygo\.|callistanise\.|minochinos\.|voe\.|teresapoliticallearn\.|megankiddifference\.|claireguessthousand\.|derricknationtop\.|jeremyparticipantanything\.|ashleyhardat\.|arianathankspecial\.|shanelocaldog\.|jamespatterncamera\.|christopherneedleave\.|cherylway\./i.test(
      embedUrl,
    )
  ) {
    push(/sources:\s*\[\s*\{[^}]*file:\s*["']([^"']+)["']/i.exec(scanTarget)?.[1]);
    push(/file:\s*["']([^"']+\.(?:m3u8|mp4)[^"']*)["']/i.exec(scanTarget)?.[1]);
    push(/<source[^>]+src=["']([^"']+\.(?:m3u8|mp4)[^"']*)["']/i.exec(scanTarget)?.[1]);
  }
  if (/uqload\./i.test(embedUrl)) {
    push(/sources:\s*\[\s*["']([^"']+\.(?:mp4|m3u8)[^"']*)["']/i.exec(scanTarget)?.[1]);
    push(
      /sources:\s*\[\s*\{\s*file:\s*["']([^"']+\.(?:mp4|m3u8)[^"']*)["']/i.exec(scanTarget)?.[1],
    );
  }
  if (/mp4upload\./i.test(embedUrl)) {
    push(/player\.src\(\s*["']([^"']+\.mp4[^"']*)["']/i.exec(scanTarget)?.[1]);
    push(/src:\s*["']([^"']+\.mp4[^"']*)["']/i.exec(scanTarget)?.[1]);
  }
  if (/ok\.ru/i.test(embedUrl)) {
    push(/ondemandHls["']?\s*[:=]\s*["']([^"']+)["']/i.exec(scanTarget)?.[1]);
  }
  if (/ansembed\.net|iframedream\.|voembed\.net/i.test(embedUrl)) {
    push(/file:\s*["']([^"']+\.(?:m3u8|mp4)[^"']*)["']/i.exec(scanTarget)?.[1]);
    push(/<source[^>]+src=["']([^"']+)["']/i.exec(scanTarget)?.[1]);
  }

  const genericMatches =
    scanTarget.match(/(?:https?:)?\/\/[^"'\\\s<>]+?\.(?:m3u8|mp4)(?:\?[^"'\\\s<>]*)?/gi) ?? [];
  for (const m of genericMatches) push(m);

  return [...new Set(out)];
}

export async function extractDirectStreamsAndSubsFromEmbeds(
  embeds: ProbeableEmbed[],
  opts?: {
    langLabel?: string;
    streamLang?: string;
    requestedAudio?: "sub" | "dub";
    serverId?: string;
    provider?: string;
    maxCandidates?: number;
  },
): Promise<ExtractedDirectMedia> {
  const limit = Math.max(1, opts?.maxCandidates ?? 8);
  const candidates = embeds
    .filter(
      (e) =>
        KNOWN_WORKING_EMBED_HOSTS_RE.test(e.url) ||
        /(megaplay\.buzz|vidcore\.io|vidsrc\.su|vidnest\.fun|vidlink\.pro|myvi\.)/i.test(e.url) ||
        /^https?:\/\/[^/]+\/e\/[a-z0-9]{10,16}(?:$|\?)/i.test(e.url),
    )
    .slice(0, limit);

  if (candidates.length === 0) return { sources: [], subtitles: [], upstreamUrls: [] };

  const extracted: StreamSource[] = [];
  const subtitles: SubtitleTrack[] = [];
  const upstreamUrls: string[] = [];
  const seen = new Set<string>();
  const seenSubs = new Set<string>();

  await Promise.allSettled(
    candidates.map(async (emb) => {
      try {
        if (/^https?:\/\/(?:www\.)?megaplay\.buzz\//i.test(emb.url)) {
          const mp = await extractMegaplayDirectStream(emb.url, {
            ...(opts?.requestedAudio ? { requestedAudio: opts.requestedAudio } : {}),
            label: emb.label,
            ...(opts?.langLabel ? { langLabel: opts.langLabel } : {}),
            ...(opts?.streamLang ? { streamLang: opts.streamLang } : {}),
          });
          if (mp.source && mp.rawUpstreamUrl && !seen.has(mp.rawUpstreamUrl)) {
            seen.add(mp.rawUpstreamUrl);
            extracted.push({
              ...mp.source,
              ...(opts?.serverId ? { serverId: opts.serverId } : {}),
              ...(opts?.provider ? { provider: opts.provider } : {}),
            });
            upstreamUrls.push(mp.rawUpstreamUrl);
            for (const sub of mp.subtitles) {
              if (!seenSubs.has(sub.url)) {
                seenSubs.add(sub.url);
                subtitles.push(sub);
              }
            }
          }
          return;
        }

        if (/^https?:\/\/(?:www\.)?vidara\.to\/e\/([^/?#]+)/i.test(emb.url)) {
          const filecode = /\/e\/([^/?#]+)/i.exec(emb.url)?.[1];
          if (filecode) {
            const vidaraOrigin = "https://vidara.to";
            const apiRes = await fetch(
              `${vidaraOrigin}/api/stream?filecode=${encodeURIComponent(filecode)}`,
              {
                method: "POST",
                headers: {
                  "User-Agent": BROWSER_UA,
                  Referer: emb.url,
                  Origin: vidaraOrigin,
                  "Content-Type": "application/json",
                  Accept: "application/json",
                },
                body: JSON.stringify({ filecode, device: "desktop" }),
                signal: AbortSignal.timeout(3500),
              },
            );
            if (apiRes.ok) {
              const payload = (await apiRes.json()) as {
                streaming_url?: string;
                subtitles?: { url?: string; file?: string; lang?: string; label?: string }[];
              };
              const streamCandidate = normalizeCandidateMediaUrl(
                payload.streaming_url,
                vidaraOrigin,
              );
              if (
                streamCandidate &&
                !seen.has(streamCandidate) &&
                !isDecoyOrSampleMediaUrl(streamCandidate)
              ) {
                const verified = await verifyDirectMediaUrl(
                  streamCandidate,
                  `${vidaraOrigin}/`,
                  vidaraOrigin,
                );
                if (verified.ok) {
                  seen.add(streamCandidate);
                  const proxiedUrl = signMediaProxyUrl(streamCandidate, `${vidaraOrigin}/`);
                  extracted.push({
                    url: proxiedUrl,
                    type: verified.isMp4 ? "mp4" : "hls",
                    label: `${emb.label}${opts?.langLabel ? ` · ${opts.langLabel}` : ""}`,
                    lang: opts?.streamLang ?? null,
                    ...(opts?.serverId ? { serverId: opts.serverId } : {}),
                    ...(opts?.provider ? { provider: opts.provider } : {}),
                    ...(verified.isMp4
                      ? { downloadUrl: proxiedUrl, downloadType: "mp4" as const }
                      : {}),
                  });
                  upstreamUrls.push(streamCandidate);
                  for (const tr of payload.subtitles ?? []) {
                    const subRaw = tr.url || tr.file;
                    if (!subRaw || !/^https?:\/\//i.test(subRaw)) continue;
                    const signedSub = signSubtitleProxyUrl(subRaw, `${vidaraOrigin}/`);
                    if (seenSubs.has(signedSub)) continue;
                    seenSubs.add(signedSub);
                    subtitles.push({
                      url: signedSub,
                      lang: tr.lang ?? "fr",
                      label: tr.label ?? "Subtitles",
                    });
                  }
                  return;
                }
              }
            }
          }
          return;
        }

        const resolveRefererForUrl = (targetUrl: string, fallbackOrigin: string): string =>
          /uqload\./i.test(targetUrl)
            ? ""
            : /sibnet\.ru/i.test(targetUrl)
              ? "https://video.sibnet.ru/"
              : /sendvid\.com/i.test(targetUrl)
                ? "https://sendvid.com/"
                : /mp4upload\.com/i.test(targetUrl)
                  ? "https://www.mp4upload.com/"
                  : `${fallbackOrigin}/`;

        const isRestrictedOrDeletedHtml = (html: string): boolean =>
          /restricted for this domain|video embed restricted|embed restricted|domaine non autoris|file was deleted|file is no longer available|expired or has been deleted/i.test(
            html.slice(0, 12000),
          );

        let fetchUrl = emb.url.replace(/vidmoly\.(?:to|org)/gi, "vidmoly.net");
        let origin = new URL(fetchUrl).origin;
        let referer = resolveRefererForUrl(fetchUrl, origin);

        let res = await fetch(fetchUrl, {
          headers: {
            "User-Agent": BROWSER_UA,
            ...(referer ? { Referer: referer } : {}),
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          },
          redirect: "follow",
          signal: AbortSignal.timeout(3500),
        });
        let body = res.ok ? await res.text() : "";

        if (isRestrictedOrDeletedHtml(body)) {
          if (referer) {
            res = await fetch(fetchUrl, {
              headers: {
                "User-Agent": BROWSER_UA,
                Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
              },
              redirect: "follow",
              signal: AbortSignal.timeout(3500),
            });
            body = res.ok ? await res.text() : "";
          }
          if (isRestrictedOrDeletedHtml(body)) return;
        }

        // VOE primary domains (e.g. voe.sx) often serve DDoS-Guard 403s to servers;
        // replay the same /e/<id> path against a clean VOE mirror when challenged.
        if (/voe\./i.test(fetchUrl) && (!res.ok || /DDoS-Guard/i.test(body))) {
          const voeId = /\/e\/([a-z0-9]+)/i.exec(fetchUrl)?.[1];
          if (voeId) {
            fetchUrl = `https://loritrainingstate.com/e/${voeId}`;
            origin = "https://loritrainingstate.com";
            referer = `${origin}/`;
            res = await fetch(fetchUrl, {
              headers: {
                "User-Agent": BROWSER_UA,
                Referer: referer,
                Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
              },
              redirect: "follow",
              signal: AbortSignal.timeout(3500),
            });
            body = res.ok ? await res.text() : "";
          }
        }

        if (!res.ok) return;
        let activeFetchUrl = res.url && /^https?:\/\//i.test(res.url) ? res.url : fetchUrl;
        let activeOrigin = new URL(activeFetchUrl).origin;
        let activeReferer = resolveRefererForUrl(activeFetchUrl, activeOrigin);
        let matches = extractHostSpecificMediaCandidates(activeFetchUrl, body);

        if (matches.length === 0) {
          const nestedIframe = /<iframe[^>]+src=["']([^"']+)["']/i.exec(body)?.[1];
          const jsRedirect =
            /(?:window\.)?location(?:\.href)?\s*=\s*["']([^"']+)["']|(?:window\.)?location\.replace\(\s*["']([^"']+)["']\s*\)/i.exec(
              body,
            );
          const jsRedirectUrl = jsRedirect?.[1] ?? jsRedirect?.[2];
          const followCandidate = /ansembed\.net|iframedream\.|voembed\.net/i.test(activeFetchUrl)
            ? nestedIframe
            : jsRedirectUrl && /^https?:\/\//i.test(jsRedirectUrl)
              ? jsRedirectUrl
              : undefined;
          const nestedUrl = normalizeCandidateMediaUrl(followCandidate, activeOrigin);
          if (nestedUrl && nestedUrl !== activeFetchUrl) {
            const nestedOrigin = new URL(nestedUrl).origin;
            const nestedReferer = resolveRefererForUrl(nestedUrl, nestedOrigin);
            const nestedRes = await fetch(nestedUrl, {
              headers: {
                "User-Agent": BROWSER_UA,
                ...(nestedReferer ? { Referer: nestedReferer } : { Referer: `${activeOrigin}/` }),
                Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
              },
              redirect: "follow",
              signal: AbortSignal.timeout(3500),
            }).catch(() => null);
            if (nestedRes?.ok) {
              body = await nestedRes.text();
              activeFetchUrl =
                nestedRes.url && /^https?:\/\//i.test(nestedRes.url) ? nestedRes.url : nestedUrl;
              activeOrigin = new URL(activeFetchUrl).origin;
              activeReferer = resolveRefererForUrl(activeFetchUrl, activeOrigin);
              matches = extractHostSpecificMediaCandidates(activeFetchUrl, body);
            }
          }
        }

        for (const clean of matches.slice(0, 4)) {
          if (seen.has(clean) || isDecoyOrSampleMediaUrl(clean)) continue;
          seen.add(clean);

          const mediaReferer = /sibnet\.ru|uqload\.|mp4upload\./i.test(activeFetchUrl)
            ? activeFetchUrl
            : activeReferer;
          const verified = await verifyDirectMediaUrl(clean, mediaReferer, activeOrigin);
          if (!verified.ok) continue;

          const proxiedUrl = signMediaProxyUrl(clean, mediaReferer);
          extracted.push({
            url: proxiedUrl,
            type: verified.isMp4 ? "mp4" : "hls",
            label: `${emb.label}${opts?.langLabel ? ` · ${opts.langLabel}` : ""}`,
            lang: opts?.streamLang ?? null,
            ...(opts?.serverId ? { serverId: opts.serverId } : {}),
            ...(opts?.provider ? { provider: opts.provider } : {}),
            ...(verified.isMp4 ? { downloadUrl: proxiedUrl, downloadType: "mp4" as const } : {}),
          });
          upstreamUrls.push(clean);
          return;
        }
      } catch {
        /* ignore blocked embed extraction */
      }
    }),
  );

  return { sources: extracted, subtitles, upstreamUrls };
}

export async function extractDirectStreamsFromEmbeds(
  embeds: ProbeableEmbed[],
  opts?: {
    langLabel?: string;
    streamLang?: string;
    serverId?: string;
    provider?: string;
    maxCandidates?: number;
  },
): Promise<StreamSource[]> {
  const { sources } = await extractDirectStreamsAndSubsFromEmbeds(embeds, opts);
  return sources;
}
