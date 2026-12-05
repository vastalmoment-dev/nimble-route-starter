import { z } from "zod";
import {
  buildAnimeEmbedFallbacks,
  normalizeAnimeServerOption,
  type AnimeEmbedFallback,
  type AnimeServerOption,
  type AniLastStreamResult,
} from "./anilast.functions";
import {
  detectAnimeSeasonFromTitles,
  extractDirectStreamsAndSubsFromEmbeds,
  extractDirectStreamsFromEmbeds,
  extractMegaplayDirectStream,
  fetchAnimeExternalIds,
  fetchEnglishOpenSubtitles,
  fetchFrenchOpenSubtitles,
  resolveFrenchAnimeProviders,
  type MegaplayExtractionResult,
} from "./anime-fr";
import type { AnimeEnOnyxResolution, AnimeEnServerResolution } from "./anime-en";
import { fetchAnimoTvSlashSources, resolveAnimoTvSlashOrgMirrors } from "./animotvslash";
import { filterAndRankEmbeds, probeSingleEmbed, type ProbeableEmbed } from "./embed-probe";
import { resolveImdbByTitle, resolveMediaStream } from "./media.functions";
import { signMediaProxyUrl, signSubtitleProxyUrl } from "./media-proxy";
import { inferStreamType, type StreamSource, type SubtitleTrack } from "./resolver";
import { fetchAniSkipSegments, mergeSkipSegments, type SkipSegments } from "./skip-times";

const ANILAST_ORIGIN = "https://anilast.xyz";

const ANILAST_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Referer: `${ANILAST_ORIGIN}/`,
  Origin: ANILAST_ORIGIN,
  Accept: "application/json",
  "Accept-Language": "en-US,en;q=0.9",
  "Sec-Fetch-Dest": "empty",
  "Sec-Fetch-Mode": "cors",
  "Sec-Fetch-Site": "same-origin",
};

export const StreamInputSchema = z.object({
  anilistId: z.string().regex(/^\d+$/).nullable().optional(),
  malId: z.number().int().positive().nullable().optional(),
  episode: z.number().int().min(1).max(5000),
  season: z.number().int().min(1).max(100).optional(),
  continuousEpisode: z.number().int().min(1).max(5000).optional(),
  audio: z.enum(["sub", "dub"]).default("sub"),
  lang: z.enum(["en", "fr"]).default("en"),
  isMovie: z.boolean().optional(),
  forDownload: z.boolean().optional(),
  title: z.string().max(300).nullable().optional(),
  englishTitle: z.string().max(300).nullable().optional(),
  romajiTitle: z.string().max(300).nullable().optional(),
  synonyms: z.array(z.string().max(300)).max(20).nullable().optional(),
});

function rewriteAnimeProxyPath(raw: string, kind: "hls" | "subtitle" | "stream"): string {
  const effectiveKind =
    kind === "subtitle" ? "subtitle" : raw.includes("/api/proxy/stream") ? "stream" : "hls";
  const target =
    effectiveKind === "subtitle"
      ? "/api/anilast/subtitle"
      : effectiveKind === "stream"
        ? "/api/anilast/stream"
        : "/api/anilast/hls";

  if (raw.startsWith(`/api/proxy/${effectiveKind}`)) {
    return raw.replace(`/api/proxy/${effectiveKind}`, target);
  }
  if (raw.startsWith(`${ANILAST_ORIGIN}/api/proxy/${effectiveKind}`)) {
    return raw.replace(`${ANILAST_ORIGIN}/api/proxy/${effectiveKind}`, target);
  }
  if (/^https?:\/\//i.test(raw)) {
    return effectiveKind === "subtitle"
      ? signSubtitleProxyUrl(raw, `${ANILAST_ORIGIN}/`)
      : signMediaProxyUrl(raw, `${ANILAST_ORIGIN}/`);
  }
  return raw;
}

function isFrenchTrack(track: SubtitleTrack): boolean {
  const s = `${track.lang} ${track.label}`.toLowerCase();
  return /^(fr|fre|fra)\b/i.test(track.lang.trim()) || /\b(french|fran[cç]ais|vostfr)\b/i.test(s);
}

function trackPriority(track: SubtitleTrack, prefLang: "en" | "fr"): number {
  const s = `${track.lang} ${track.label}`.toLowerCase();
  const signsPenalty = /\bsigns?\b|\bsongs?\b|\bforced\b/i.test(track.label) ? -0.5 : 0;
  if (prefLang === "fr") {
    if (isFrenchTrack(track)) return 3 + signsPenalty;
    if (s.startsWith("en") || s.includes("english")) return 2 + signsPenalty;
    return signsPenalty;
  }
  if (s.startsWith("en") || s.includes("english")) return 3 + signsPenalty;
  if (isFrenchTrack(track)) return 1 + signsPenalty;
  return signsPenalty;
}

interface AniLastApiResponse {
  provider?: string;
  type?: string;
  url?: string;
  quality?: string;
  audio?: string;
  subtitles?: { url?: string; lang?: string; label?: string }[];
  error?: string;
}

function decodeSafe(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function looksSubOnlyResponse(hit: AniLastApiResponse): boolean {
  const hay = decodeSafe(`${hit.audio ?? ""} ${hit.provider ?? ""} ${hit.url ?? ""}`).toLowerCase();
  const hasSubTag = /(?:^|[/?&=_.-])sub(?:bed)?(?:$|[/?&=_.-])|\bjapanese\b|\braw\b/.test(hay);
  const hasDubTag = /(?:^|[/?&=_.-])(?:dub|dubbed|dual|english)(?:$|[/?&=_.-])/.test(hay);
  return hasSubTag && !hasDubTag;
}

function looksExplicitDubResponse(hit: AniLastApiResponse): boolean {
  const hay = decodeSafe(`${hit.audio ?? ""} ${hit.provider ?? ""} ${hit.url ?? ""}`).toLowerCase();
  return /(?:^|[/?&=_.-])(?:dub|dubbed|dual|english)(?:$|[/?&=_.-])/.test(hay);
}

async function queryAnimeEndpoint(
  lookupId: string | number,
  data: z.infer<typeof StreamInputSchema>,
): Promise<AniLastApiResponse | null> {
  const params = new URLSearchParams({
    lang: data.audio,
  });
  if (data.anilistId) params.set("anilistId", data.anilistId);
  if (data.title) params.set("title", data.title);
  if (data.englishTitle) params.set("englishTitle", data.englishTitle);
  if (data.romajiTitle) params.set("romajiTitle", data.romajiTitle);

  const endpoint = `${ANILAST_ORIGIN}/api/anime/stream/${lookupId}/${data.episode}?${params.toString()}`;
  const res = await fetch(endpoint, {
    headers: ANILAST_HEADERS,
    signal: AbortSignal.timeout(5500),
  });
  if (!res.ok) return null;
  const json = (await res.json()) as AniLastApiResponse;
  if (!json.url) return null;
  return json;
}

function dedupeEmbeds(list: AnimeEmbedFallback[]): AnimeEmbedFallback[] {
  const seen = new Set<string>();
  const out: AnimeEmbedFallback[] = [];
  for (const item of list) {
    if (!item.url || seen.has(item.url)) continue;
    seen.add(item.url);
    out.push(item);
  }
  return out;
}

function orderFrenchEmbeds<T extends { url: string; available?: boolean | undefined }>(
  list: T[],
): T[] {
  const cleanLive: T[] = [];
  const uqloadLive: T[] = [];
  const inactive: T[] = [];
  for (const item of list) {
    if (item.available === false) {
      inactive.push(item);
    } else if (/uqload\./i.test(item.url)) {
      uqloadLive.push(item);
    } else {
      cleanLive.push(item);
    }
  }
  return [...cleanLive, ...uqloadLive, ...inactive];
}

const MIN_FULL_MP4_BYTES = 2_000_000;

function parseContentRangeTotal(header: string | null): number | null {
  if (!header) return null;
  const m = /\/(\d+)\s*$/.exec(header.trim());
  if (!m?.[1]) return null;
  const total = Number(m[1]);
  return Number.isFinite(total) ? total : null;
}

async function isPlayableMp4DirectHit(rawUrl: string): Promise<boolean> {
  const probeUrl = rawUrl.startsWith("/api/proxy/") ? `${ANILAST_ORIGIN}${rawUrl}` : rawUrl;
  if (!/^https?:\/\//i.test(probeUrl)) return false;

  const probeReq = async (method: "HEAD" | "GET", range?: string) =>
    fetch(probeUrl, {
      method,
      headers: {
        ...ANILAST_HEADERS,
        Accept: "*/*",
        ...(range ? { Range: range } : {}),
      },
      redirect: "follow",
      signal: AbortSignal.timeout(4500),
    });

  try {
    let res = await probeReq("GET", "bytes=0-0");
    if (!res.ok && res.status !== 206) {
      res = await probeReq("HEAD");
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

function canonicalUpstreamPathKey(rawUrl: string): string {
  const decoded = decodeSafe(rawUrl);
  const hashPair = /\/([a-f0-9]{32}\/[a-f0-9]{32})\//i.exec(decoded)?.[1]?.toLowerCase();
  if (hashPair) return `hash:${hashPair}`;
  const nested = /[?&]url=([^&]+)/i.exec(decoded)?.[1];
  const inner = nested ? decodeSafe(nested) : decoded;
  return inner.split("?")[0]!.toLowerCase();
}

function canonicalSubtitlePathKey(rawUrl: string): string {
  const decoded = decodeSafe(rawUrl);
  const nested = /[?&]url=([^&]+)/i.exec(decoded)?.[1];
  const inner = nested ? decodeSafe(nested) : decoded;
  return inner.split("?")[0]!.toLowerCase();
}

function isNonDialogueSubtitle(s: { url?: string; lang?: string; label?: string }): boolean {
  const label = (s.label ?? "").toLowerCase();
  const url = (s.url ?? "").toLowerCase();
  return /\bthumb(nail)?s?\b/.test(label) || /(?:sprite|thumbnails)\.vtt/i.test(url);
}

function buildFrenchServerEntry(params: {
  id: string;
  label: string;
  provider: string;
  embeds: ProbeableEmbed[];
  directSources: StreamSource[];
  subtitles?: SubtitleTrack[];
}): AnimeServerOption {
  const primaryDirect = params.directSources[0] ?? null;
  const firstEmbed = params.embeds[0]?.url ?? null;
  const hasWorkingEmbed = params.embeds.some((e) => e.available !== false);
  const available = Boolean(primaryDirect?.url || params.embeds.length > 0);
  return {
    id: params.id,
    label: params.label,
    provider: params.provider,
    kind: primaryDirect ? "stream" : "embed",
    streamUrl: primaryDirect?.url ?? null,
    ...(primaryDirect ? { streamType: primaryDirect.type } : {}),
    ...(params.subtitles?.length ? { subtitles: params.subtitles } : {}),
    embedUrl: firstEmbed,
    embedFallbacks: params.embeds,
    downloadUrl: primaryDirect?.downloadUrl ?? primaryDirect?.url ?? null,
    downloadType: primaryDirect?.downloadType ?? primaryDirect?.type ?? "hls",
    available:
      available && (Boolean(primaryDirect?.url) || hasWorkingEmbed || params.embeds.length > 0),
  };
}

function buildFrenchServersList(params: {
  server1: AnimeServerOption;
  frProviders: {
    animeSama: ProbeableEmbed[];
    vostfree: ProbeableEmbed[];
    voiranime: ProbeableEmbed[];
    frenchAnime: ProbeableEmbed[];
    frMirror: ProbeableEmbed[];
  };
  samaDirect: StreamSource[];
  vostDirect: StreamSource[];
  voirDirect: StreamSource[];
  frenchAnimeDirect: StreamSource[];
  frMirrorDirect: StreamSource[];
  onyxFr?: AnimeEnOnyxResolution | null;
  spareEmbeds?: ProbeableEmbed[];
  subtitles?: SubtitleTrack[];
}): AnimeServerOption[] {
  const usedEmbedUrls = new Set<string>();
  const usedDirectUrls = new Set<string>();

  if (params.server1.streamUrl) usedDirectUrls.add(params.server1.streamUrl);
  if (params.server1.embedUrl) usedEmbedUrls.add(params.server1.embedUrl);

  for (const list of [
    params.frProviders.animeSama,
    params.frProviders.vostfree,
    params.frProviders.voiranime,
    params.frProviders.frenchAnime,
    params.frProviders.frMirror,
  ]) {
    if (list[0]?.url) usedEmbedUrls.add(list[0].url);
  }
  for (const dList of [
    params.samaDirect,
    params.vostDirect,
    params.voirDirect,
    params.frenchAnimeDirect,
    params.frMirrorDirect,
  ]) {
    if (dList[0]?.url) usedDirectUrls.add(dList[0].url);
  }

  const rawAllFrEmbeds = orderFrenchEmbeds(
    dedupeEmbeds([
      ...params.frProviders.frMirror,
      ...params.frProviders.animeSama,
      ...params.frProviders.vostfree,
      ...params.frProviders.voiranime,
      ...params.frProviders.frenchAnime,
      ...(params.spareEmbeds ?? []),
    ]),
  );
  const workingFrEmbeds = rawAllFrEmbeds.filter((e) => e.available !== false);
  const allFrEmbeds = workingFrEmbeds.length > 0 ? workingFrEmbeds : rawAllFrEmbeds;

  const allFrDirect: StreamSource[] = [];
  const seenFrDirect = new Set<string>();
  for (const s of [
    ...params.samaDirect,
    ...params.vostDirect,
    ...params.voirDirect,
    ...params.frenchAnimeDirect,
    ...params.frMirrorDirect,
  ]) {
    if (!s.url || seenFrDirect.has(s.url)) continue;
    seenFrDirect.add(s.url);
    allFrDirect.push(s);
  }

  let directRotateIdx = 0;
  let embedRotateIdx = 0;

  const takeSpareFrEmbeds = (): ProbeableEmbed[] => {
    const picked = allFrEmbeds.find((e) => e.available !== false && !usedEmbedUrls.has(e.url));
    if (picked) {
      usedEmbedUrls.add(picked.url);
      return [picked, ...allFrEmbeds.filter((e) => e.url !== picked.url)];
    }
    if (workingFrEmbeds.length > 0) {
      const rot = workingFrEmbeds[embedRotateIdx % workingFrEmbeds.length]!;
      embedRotateIdx++;
      return [rot, ...workingFrEmbeds.filter((e) => e.url !== rot.url)];
    }
    return allFrEmbeds;
  };

  const takeSpareFrDirect = (): StreamSource[] => {
    const picked = allFrDirect.find((s) => Boolean(s.url) && !usedDirectUrls.has(s.url));
    if (picked) {
      usedDirectUrls.add(picked.url);
      return [picked];
    }
    // Only reuse an existing direct stream if we still have no working embed to distinguish mirrors,
    // preferring unused working embeds first when all direct URLs are already allocated.
    return [];
  };

  const rotateWorkingFrDirect = (): StreamSource[] => {
    if (allFrDirect.length === 0) return [];
    const rot = allFrDirect[directRotateIdx % allFrDirect.length]!;
    directRotateIdx++;
    return [rot];
  };

  const frSubsOnly = (params.subtitles ?? []).filter(isFrenchTrack);

  const slotOrBackfill = (opts: {
    id: string;
    label: string;
    provider: string;
    embeds: ProbeableEmbed[];
    directSources: StreamSource[];
    onyxRes?: AnimeEnOnyxResolution | null | undefined;
  }): AnimeServerOption => {
    if (opts.onyxRes?.source?.url) {
      const mergedOnyxSubs = [...opts.onyxRes.subtitles];
      for (const ps of frSubsOnly) {
        if (!mergedOnyxSubs.some((m) => m.url === ps.url)) {
          mergedOnyxSubs.unshift(ps);
        }
      }
      const hasFrOnyxSub = mergedOnyxSubs.some(isFrenchTrack);
      const spareFr = !hasFrOnyxSub && allFrDirect.length > 0 ? takeSpareFrDirect() : [];
      if (spareFr.length > 0) {
        return buildFrenchServerEntry({
          id: opts.id,
          label: opts.label,
          provider: opts.provider,
          embeds: allFrEmbeds,
          directSources: spareFr,
          ...(frSubsOnly.length ? { subtitles: frSubsOnly } : {}),
        });
      }
      const onyxFinalSubs = mergedOnyxSubs.filter(isFrenchTrack);
      return buildFrenchServerEntry({
        id: opts.id,
        label: opts.label,
        provider: opts.provider,
        embeds: opts.onyxRes.embedUrl
          ? [
              {
                label: opts.provider,
                url: opts.onyxRes.embedUrl,
                available: opts.onyxRes.embedAvailable,
              },
            ]
          : opts.embeds,
        directSources: [opts.onyxRes.source],
        ...(onyxFinalSubs.length > 0 ? { subtitles: onyxFinalSubs } : {}),
      });
    }
    const hasOwnWorkingEmbed = opts.embeds.some((e) => e.available !== false);
    if (opts.directSources.length > 0 || hasOwnWorkingEmbed) {
      return buildFrenchServerEntry({
        id: opts.id,
        label: opts.label,
        provider: opts.provider,
        embeds: opts.embeds,
        directSources: opts.directSources,
        ...(frSubsOnly.length ? { subtitles: frSubsOnly } : {}),
      });
    }
    const spareDirect = takeSpareFrDirect();
    if (spareDirect.length > 0) {
      return buildFrenchServerEntry({
        id: opts.id,
        label: opts.label,
        provider: opts.provider,
        embeds: opts.embeds,
        directSources: spareDirect,
        ...(frSubsOnly.length ? { subtitles: frSubsOnly } : {}),
      });
    }
    if (workingFrEmbeds.length > 0) {
      return buildFrenchServerEntry({
        id: opts.id,
        label: opts.label,
        provider: opts.provider,
        embeds: takeSpareFrEmbeds(),
        directSources: rotateWorkingFrDirect(),
        ...(frSubsOnly.length ? { subtitles: frSubsOnly } : {}),
      });
    }
    const fallbackDirect = rotateWorkingFrDirect();
    return buildFrenchServerEntry({
      id: opts.id,
      label: opts.label,
      provider: opts.provider,
      embeds: opts.embeds.length > 0 ? opts.embeds : allFrEmbeds,
      directSources: fallbackDirect,
      ...(frSubsOnly.length ? { subtitles: frSubsOnly } : {}),
    });
  };

  return [
    params.server1,
    slotOrBackfill({
      id: "anime-sama",
      label: "Serveur 2 (Secours · Anime-Sama)",
      provider: "Anime-Sama",
      embeds: params.frProviders.animeSama,
      directSources: params.samaDirect,
    }),
    slotOrBackfill({
      id: "vostfree",
      label: "Serveur 3 (Secours · Vostfree)",
      provider: "Vostfree",
      embeds: params.frProviders.vostfree,
      directSources: params.vostDirect,
    }),
    slotOrBackfill({
      id: "voiranime",
      label: "Serveur 4 (Rapide · Voiranime)",
      provider: "Voiranime",
      embeds: params.frProviders.voiranime,
      directSources: params.voirDirect,
    }),
    slotOrBackfill({
      id: "french-anime",
      label: "Serveur 5 (Secours · French-Anime)",
      provider: "French-Anime",
      embeds: params.frProviders.frenchAnime,
      directSources: params.frenchAnimeDirect,
    }),
    slotOrBackfill({
      id: "fr-mirror",
      label: "Serveur 6 (Miroir · Multi-FR)",
      provider: "Multi-FR",
      embeds: params.frProviders.frMirror,
      directSources: params.frMirrorDirect,
    }),
    slotOrBackfill({
      id: "fr-onyx",
      label: "Serveur 7 (Turbo · Onyx FR)",
      provider: "SHADOW Onyx FR",
      embeds: [],
      directSources: [],
      onyxRes: params.onyxFr,
    }),
    slotOrBackfill({
      id: "fr-plus",
      label: "Serveur 8 (Secours · Lecteur Plus)",
      provider: "SHADOW Plus FR",
      embeds: [],
      directSources: [],
    }),
  ];
}

function buildEnglishServers(params: {
  sources: StreamSource[];
  subtitles: SubtitleTrack[];
  resolvedDefaultEmbeds: AnimeEmbedFallback[];
  extraMirrors?: AnimeEmbedFallback[];
  disableEmbedFallback?: boolean;
  enBackups: {
    animePahe: AnimeEnServerResolution | null;
    hianimeAllAnime: AnimeEnServerResolution | null;
    animeKai: AnimeEnServerResolution | null;
    auroraBackup: AnimeEnServerResolution | null;
    onyxBackup: AnimeEnOnyxResolution | null;
  };
}): AnimeServerOption[] {
  const server1Sources = params.sources.filter((s) => s.serverId === "server-1");
  const server1Primary = server1Sources[0] ?? null;
  const allCandidateEmbeds = params.disableEmbedFallback
    ? []
    : dedupeEmbeds([...params.resolvedDefaultEmbeds, ...(params.extraMirrors ?? [])]);
  const workingEmbeds = allCandidateEmbeds.filter((e) => e.available !== false);
  const server1HasWorkingEmbed = !params.disableEmbedFallback && workingEmbeds.length > 0;

  const usedStreamUrls = new Set<string>();
  if (server1Primary?.url) usedStreamUrls.add(server1Primary.url);
  for (const res of [
    params.enBackups.animePahe,
    params.enBackups.hianimeAllAnime,
    params.enBackups.animeKai,
    params.enBackups.auroraBackup,
    params.enBackups.onyxBackup,
  ]) {
    if (res?.source?.url) usedStreamUrls.add(res.source.url);
  }

  const extraDirectStreams = server1Sources
    .slice(1)
    .filter((s) => Boolean(s.url) && !usedStreamUrls.has(s.url));

  const usedEmbedUrls = new Set<string>();
  if (!server1Primary && params.resolvedDefaultEmbeds[0]?.url) {
    usedEmbedUrls.add(params.resolvedDefaultEmbeds[0].url);
  }

  const takeExtraStream = (): StreamSource | null => {
    const picked = extraDirectStreams.find((s) => !usedStreamUrls.has(s.url)) ?? null;
    if (picked) usedStreamUrls.add(picked.url);
    return picked;
  };

  let embedRotateIdx = 0;
  const takeWorkingEmbed = (allowFallbackPool = false): AnimeEmbedFallback[] => {
    const picked = workingEmbeds.find((e) => !usedEmbedUrls.has(e.url)) ?? null;
    if (picked) {
      usedEmbedUrls.add(picked.url);
      return [picked, ...workingEmbeds.filter((e) => e.url !== picked.url)];
    }
    if (workingEmbeds.length > 0) {
      const idx = embedRotateIdx % workingEmbeds.length;
      embedRotateIdx += 1;
      const rotatedHead = workingEmbeds[idx]!;
      return [rotatedHead, ...workingEmbeds.filter((e) => e.url !== rotatedHead.url)];
    }
    if (allowFallbackPool && params.resolvedDefaultEmbeds.length > 1) {
      return [...params.resolvedDefaultEmbeds.slice(1), params.resolvedDefaultEmbeds[0]!];
    }
    return [];
  };

  const buildBackupEnServer = (opts: {
    id: string;
    label: string;
    provider: string;
    resolved: AnimeEnServerResolution | AnimeEnOnyxResolution | null;
    defaultDownloadType: "mp4" | "hls";
    allowFallbackEmbedPool?: boolean;
  }): AnimeServerOption => {
    if (opts.resolved?.source?.url) {
      return {
        id: opts.id,
        label: opts.label,
        provider: opts.provider,
        kind: "stream",
        streamUrl: opts.resolved.source.url,
        streamType: opts.resolved.source.type,
        subtitles: opts.resolved.source.subtitles ?? params.subtitles,
        ...(opts.resolved.embedUrl
          ? {
              embedUrl: opts.resolved.embedUrl,
              embedFallbacks: [
                { label: opts.provider, url: opts.resolved.embedUrl, available: true },
                ...workingEmbeds,
              ],
            }
          : {}),
        downloadUrl: opts.resolved.downloadUrl ?? opts.resolved.source.url,
        downloadType: opts.resolved.downloadType ?? opts.resolved.source.type,
        ...(opts.resolved.source.skipSegments
          ? { skipSegments: opts.resolved.source.skipSegments }
          : {}),
        available: true,
      };
    }
    const resolvedOnyx = opts.resolved && "embedAvailable" in opts.resolved ? opts.resolved : null;
    if (resolvedOnyx?.embedUrl && resolvedOnyx.embedAvailable) {
      const onyxEmbed: AnimeEmbedFallback = {
        label: opts.provider,
        url: resolvedOnyx.embedUrl,
        available: true,
      };
      return {
        id: opts.id,
        label: opts.label,
        provider: opts.provider,
        kind: "embed",
        streamUrl: null,
        subtitles: params.subtitles,
        embedUrl: onyxEmbed.url,
        embedFallbacks: [onyxEmbed, ...workingEmbeds.filter((e) => e.url !== onyxEmbed.url)],
        downloadUrl: null,
        available: true,
      };
    }
    const fallbackStream = takeExtraStream();
    if (fallbackStream) {
      return {
        id: opts.id,
        label: opts.label,
        provider: opts.provider,
        kind: "stream",
        streamUrl: fallbackStream.url,
        streamType: fallbackStream.type,
        subtitles: fallbackStream.subtitles ?? params.subtitles,
        embedUrl: null,
        embedFallbacks: workingEmbeds,
        downloadUrl: fallbackStream.downloadUrl ?? fallbackStream.url,
        downloadType: fallbackStream.downloadType ?? fallbackStream.type,
        available: true,
      };
    }
    const embedPool = takeWorkingEmbed(opts.allowFallbackEmbedPool);
    if (embedPool.length > 0) {
      return {
        id: opts.id,
        label: opts.label,
        provider: opts.provider,
        kind: "embed",
        streamUrl: null,
        subtitles: params.subtitles,
        embedUrl: embedPool[0]!.url,
        embedFallbacks: embedPool,
        downloadUrl: null,
        available: embedPool.some((e) => e.available !== false),
      };
    }
    return {
      id: opts.id,
      label: opts.label,
      provider: opts.provider,
      kind: "stream",
      streamUrl: null,
      downloadUrl: null,
      downloadType: opts.defaultDownloadType,
      available: false,
    };
  };

  const server1: AnimeServerOption = {
    id: "server-1",
    label: "Server 1 (Default)",
    provider: server1Primary?.provider || "SHADOW Core",
    kind: server1Primary ? "stream" : "embed",
    streamUrl: server1Primary?.url ?? null,
    ...(server1Primary ? { streamType: server1Primary.type } : {}),
    subtitles: server1Primary?.subtitles ?? params.subtitles,
    embedUrl: params.disableEmbedFallback ? null : (params.resolvedDefaultEmbeds[0]?.url ?? null),
    embedFallbacks: params.disableEmbedFallback ? [] : params.resolvedDefaultEmbeds,
    downloadUrl: server1Primary?.downloadUrl ?? server1Primary?.url ?? null,
    downloadType: server1Primary?.downloadType ?? server1Primary?.type ?? "hls",
    ...(server1Primary?.skipSegments ? { skipSegments: server1Primary.skipSegments } : {}),
    available: Boolean(server1Primary) || server1HasWorkingEmbed,
  };

  const server2 = buildBackupEnServer({
    id: "animepahe",
    label: "Server 2 (Backup · Nova)",
    provider: "SHADOW Nova",
    resolved: params.enBackups.animePahe,
    defaultDownloadType: "mp4",
  });

  const server3 = buildBackupEnServer({
    id: "hianime-allanime",
    label: "Server 3 (Fast · Pulse)",
    provider: "SHADOW Pulse",
    resolved: params.enBackups.hianimeAllAnime,
    defaultDownloadType: "hls",
  });

  const server4 = buildBackupEnServer({
    id: "animekai",
    label: "Server 4 (HD · Kai)",
    provider: "SHADOW Kai",
    resolved: params.enBackups.animeKai,
    defaultDownloadType: "hls",
  });

  const server5 = buildBackupEnServer({
    id: "aurora",
    label: "Server 5 (Backup · Aurora)",
    provider: "SHADOW Aurora",
    resolved: params.enBackups.auroraBackup,
    defaultDownloadType: "hls",
  });

  const server6 = buildBackupEnServer({
    id: "zenith",
    label: "Server 6 (Mirror · Zenith)",
    provider: "SHADOW Zenith",
    resolved: null,
    defaultDownloadType: "hls",
    allowFallbackEmbedPool: true,
  });

  const server7 = buildBackupEnServer({
    id: "onyx",
    label: "Server 7 (Turbo · Onyx)",
    provider: "SHADOW Onyx",
    resolved: params.enBackups.onyxBackup,
    defaultDownloadType: "hls",
    allowFallbackEmbedPool: true,
  });

  const server8 = buildBackupEnServer({
    id: "titan",
    label: "Server 8 (Ultra · Titan)",
    provider: "SHADOW Titan",
    resolved: null,
    defaultDownloadType: "hls",
    allowFallbackEmbedPool: true,
  });

  return [server1, server2, server3, server4, server5, server6, server7, server8];
}

export async function resolveAnimeStream(
  rawInput: z.input<typeof StreamInputSchema>,
): Promise<AniLastStreamResult> {
  const parsed = StreamInputSchema.parse(rawInput);
  const primary = await resolveAnimeStreamCore(parsed);
  const canRetryContinuous =
    !parsed.isMovie &&
    typeof parsed.continuousEpisode === "number" &&
    parsed.continuousEpisode > parsed.episode &&
    !primary.ok &&
    !primary.dubNotAvailable &&
    !primary.embedUrl &&
    !primary.servers.some((s) => s.available);

  if (canRetryContinuous) {
    const retry = await resolveAnimeStreamCore({
      ...parsed,
      episode: parsed.continuousEpisode!,
      season: 1,
      continuousEpisode: undefined,
    }).catch(() => null);
    if (retry && (retry.ok || retry.embedUrl || retry.servers.some((s) => s.available))) {
      return retry;
    }
  }
  return primary;
}

async function resolveAnimeStreamCore(
  parsed: z.infer<typeof StreamInputSchema>,
): Promise<AniLastStreamResult> {
  const effectiveEpisode = parsed.isMovie ? 1 : parsed.episode;
  const data =
    effectiveEpisode === parsed.episode ? parsed : { ...parsed, episode: effectiveEpisode };
  const validAnilistId = data.anilistId && /^\d+$/.test(data.anilistId) ? data.anilistId : null;
  const candidates: (string | number)[] = [];
  if (data.malId) candidates.push(data.malId);
  if (validAnilistId && (!data.malId || String(data.malId) !== validAnilistId)) {
    candidates.push(validAnilistId);
  }

  let effectiveMalId: number | null = data.malId ?? null;
  let baseEmbeds = buildAnimeEmbedFallbacks({
    anilistId: validAnilistId,
    malId: effectiveMalId,
    episode: data.episode,
    audio: data.audio,
  });

  const emptyExt = {
    imdbId: null,
    tmdbId: null,
    malId: effectiveMalId,
    frTitle: null,
    enTitle: data.englishTitle ?? null,
    romajiTitle: data.romajiTitle ?? null,
    isMovie: Boolean(data.isMovie),
  };

  const isEnglishTrack = (track: SubtitleTrack) => {
    const s = `${track.lang} ${track.label}`.toLowerCase();
    return /^(en|eng)\b/i.test(track.lang.trim()) || /\b(english|anglais)\b/i.test(s);
  };

  let dubFallbackToEnglish = false;

  // French mode + DUB (VF): resolve Anime-Sama (Server 2), Vostfree (Server 3), Voiranime (Server 4)
  // with Sibnet/Sendvid/Vidmoly streams & embeds while preserving Server 1 (Default).
  if (data.lang === "fr" && data.audio === "dub") {
    try {
      const ext = validAnilistId ? await fetchAnimeExternalIds(validAnilistId) : emptyExt;
      if (!effectiveMalId && ext.malId) effectiveMalId = ext.malId;
      const vfAniSkipPromise = effectiveMalId
        ? fetchAniSkipSegments(effectiveMalId, data.episode)
        : Promise.resolve(null);
      const titles = [
        data.title,
        data.englishTitle,
        data.romajiTitle,
        ext.frTitle,
        ext.enTitle,
        ext.romajiTitle,
        ...(data.synonyms ?? []),
      ];
      const isVfMovie =
        data.isMovie === true ? true : data.isMovie === false ? false : Boolean(ext.isMovie);
      let frProviders = await resolveFrenchAnimeProviders({
        titles,
        episode: data.episode,
        season: data.season,
        variant: "vf",
        isMovie: isVfMovie,
      });

      const vfMaxCandidates = data.forDownload ? 10 : 8;
      let [samaDirect, vostDirect, voirDirect, frenchAnimeDirect, frMirrorDirect] =
        await Promise.all([
          extractDirectStreamsFromEmbeds(frProviders.animeSama, {
            langLabel: "VF",
            streamLang: "fr",
            serverId: "anime-sama",
            provider: "Anime-Sama",
            maxCandidates: vfMaxCandidates,
          }),
          extractDirectStreamsFromEmbeds(frProviders.vostfree, {
            langLabel: "VF",
            streamLang: "fr",
            serverId: "vostfree",
            provider: "Vostfree",
            maxCandidates: vfMaxCandidates,
          }),
          extractDirectStreamsFromEmbeds(frProviders.voiranime, {
            langLabel: "VF",
            streamLang: "fr",
            serverId: "voiranime",
            provider: "Voiranime",
            maxCandidates: vfMaxCandidates,
          }),
          extractDirectStreamsFromEmbeds(frProviders.frenchAnime, {
            langLabel: "VF",
            streamLang: "fr",
            serverId: "french-anime",
            provider: "French-Anime",
            maxCandidates: vfMaxCandidates,
          }),
          extractDirectStreamsFromEmbeds(frProviders.frMirror, {
            langLabel: "VF",
            streamLang: "fr",
            serverId: "fr-mirror",
            provider: "Multi-FR",
            maxCandidates: vfMaxCandidates,
          }),
        ]);
      const vfAniSkip = await vfAniSkipPromise;

      let mergedVfEmbeds = orderFrenchEmbeds(
        dedupeEmbeds([
          ...frProviders.animeSama,
          ...frProviders.vostfree,
          ...frProviders.voiranime,
          ...frProviders.frenchAnime,
          ...frProviders.frMirror,
        ]),
      );
      let directVfSources = [
        ...samaDirect,
        ...vostDirect,
        ...voirDirect,
        ...frenchAnimeDirect,
        ...frMirrorDirect,
      ];

      // Bridge compilation/premiere anime films (e.g. Dan Da Dan: First Encounter, Demon Slayer: Swordsmith Village)
      // to their canonical opening TV arc in French VF when the movie entry itself has no VF listing.
      if (
        isVfMovie &&
        directVfSources.length === 0 &&
        !mergedVfEmbeds.some((e) => e.available !== false)
      ) {
        const joinedVfTitles = titles.filter(Boolean).join(" ").toLowerCase();
        const vfCompTarget = [
          {
            pattern: /\bdan\s*da\s*dan\b.*\bfirst\s*encounter\b/i,
            malId: 57334,
            episode: 1,
            titles: ["DAN DA DAN", "Dandadan"],
          },
          {
            pattern: /\bdan\s*da\s*dan\b.*\bevil\s*eye\b/i,
            malId: 60543,
            episode: 1,
            titles: ["DAN DA DAN Season 2", "Dandadan 2nd Season", "DAN DA DAN"],
          },
          {
            pattern: /\bdemon\s*slayer\b.*\bswordsmith\s*village\b/i,
            malId: 51019,
            episode: 1,
            titles: ["Demon Slayer: Kimetsu no Yaiba Swordsmith Village Arc", "Demon Slayer"],
          },
          {
            pattern: /\bdemon\s*slayer\b.*\bhashira\s*training\b/i,
            malId: 55701,
            episode: 1,
            titles: ["Demon Slayer: Kimetsu no Yaiba Hashira Training Arc", "Demon Slayer"],
          },
          {
            pattern: /\bkaiju\s*no\.?\s*8\b.*\bmission\s*recon\b/i,
            malId: 52588,
            episode: 1,
            titles: ["Kaiju No. 8"],
          },
          {
            pattern: /\bjujutsu\s*kaisen\b.*\bhidden\s*inventory\b/i,
            malId: 51009,
            episode: 1,
            titles: ["JUJUTSU KAISEN Season 2", "Jujutsu Kaisen"],
          },
        ].find((c) => c.pattern.test(joinedVfTitles));

        if (vfCompTarget) {
          frProviders = await resolveFrenchAnimeProviders({
            titles: vfCompTarget.titles,
            episode: vfCompTarget.episode,
            season: 1,
            variant: "vf",
            isMovie: false,
          });
          [samaDirect, vostDirect, voirDirect, frenchAnimeDirect, frMirrorDirect] =
            await Promise.all([
              extractDirectStreamsFromEmbeds(frProviders.animeSama, {
                langLabel: "VF",
                streamLang: "fr",
                serverId: "anime-sama",
                provider: "Anime-Sama",
                maxCandidates: vfMaxCandidates,
              }),
              extractDirectStreamsFromEmbeds(frProviders.vostfree, {
                langLabel: "VF",
                streamLang: "fr",
                serverId: "vostfree",
                provider: "Vostfree",
                maxCandidates: vfMaxCandidates,
              }),
              extractDirectStreamsFromEmbeds(frProviders.voiranime, {
                langLabel: "VF",
                streamLang: "fr",
                serverId: "voiranime",
                provider: "Voiranime",
                maxCandidates: vfMaxCandidates,
              }),
              extractDirectStreamsFromEmbeds(frProviders.frenchAnime, {
                langLabel: "VF",
                streamLang: "fr",
                serverId: "french-anime",
                provider: "French-Anime",
                maxCandidates: vfMaxCandidates,
              }),
              extractDirectStreamsFromEmbeds(frProviders.frMirror, {
                langLabel: "VF",
                streamLang: "fr",
                serverId: "fr-mirror",
                provider: "Multi-FR",
                maxCandidates: vfMaxCandidates,
              }),
            ]);
          mergedVfEmbeds = orderFrenchEmbeds(
            dedupeEmbeds([
              ...frProviders.animeSama,
              ...frProviders.vostfree,
              ...frProviders.voiranime,
              ...frProviders.frenchAnime,
              ...frProviders.frMirror,
            ]),
          );
          directVfSources = [
            ...samaDirect,
            ...vostDirect,
            ...voirDirect,
            ...frenchAnimeDirect,
            ...frMirrorDirect,
          ];
          effectiveMalId ??= vfCompTarget.malId;
        }
      }

      if (
        isVfMovie &&
        directVfSources.length === 0 &&
        !mergedVfEmbeds.some((e) => e.available !== false) &&
        (ext.imdbId || ext.tmdbId)
      ) {
        const movieVf = await resolveMediaStream({
          mediaType: "movie",
          imdbId: ext.imdbId,
          tmdbId: ext.tmdbId,
          title: data.title ?? ext.enTitle ?? ext.frTitle ?? null,
          season: 1,
          episode: 1,
          lang: "fr",
          section: "anime",
        }).catch(() => null);
        if (movieVf) {
          const vfMovieSources = (movieVf.sources ?? []).filter(
            (s) => s.lang === "fr" || s.lang === "multi" || /\bvf\b/i.test(s.label),
          );
          const vfMovieEmbeds = (movieVf.embedFallbacks ?? []).filter(
            (e) => e.available !== false && /\bvf\b/i.test(e.label) && !/vostfr/i.test(e.label),
          );
          if (vfMovieSources.length > 0) {
            directVfSources = vfMovieSources;
            frMirrorDirect = vfMovieSources;
          }
          if (vfMovieEmbeds.length > 0) {
            mergedVfEmbeds = dedupeEmbeds([...mergedVfEmbeds, ...vfMovieEmbeds]);
            frProviders = {
              ...frProviders,
              frMirror: dedupeEmbeds([...frProviders.frMirror, ...vfMovieEmbeds]),
            };
          }
        }
      }

      if (directVfSources.length > 0 || mergedVfEmbeds.some((e) => e.available !== false)) {
        const primaryVf = directVfSources[0] ?? null;
        const workingVfEmbeds = mergedVfEmbeds.filter((e) => e.available !== false);
        const server1VfEmbeds = workingVfEmbeds.length > 0 ? workingVfEmbeds : mergedVfEmbeds;
        const servers = buildFrenchServersList({
          server1: {
            id: "server-1",
            label: "Serveur 1 (Par défaut)",
            provider: primaryVf?.provider || "SHADOW Server 1",
            kind: primaryVf ? "stream" : "embed",
            streamUrl: primaryVf?.url ?? null,
            ...(primaryVf ? { streamType: primaryVf.type } : {}),
            embedUrl: server1VfEmbeds[0]?.url ?? null,
            embedFallbacks: server1VfEmbeds,
            downloadUrl: primaryVf?.downloadUrl ?? primaryVf?.url ?? null,
            downloadType: primaryVf?.downloadType ?? primaryVf?.type ?? "hls",
            available: Boolean(primaryVf?.url || workingVfEmbeds.length > 0),
          },
          frProviders,
          samaDirect,
          vostDirect,
          voirDirect,
          frenchAnimeDirect,
          frMirrorDirect,
        }).map(normalizeAnimeServerOption);

        return {
          ok: directVfSources.length > 0,
          streamUrl: directVfSources[0]?.url ?? null,
          type: directVfSources[0]?.type ?? "hls",
          provider: "SHADOW Stream",
          quality: null,
          subtitles: [],
          ...(directVfSources.length > 0 ? { sources: directVfSources } : {}),
          servers,
          embedUrl: server1VfEmbeds[0]?.url ?? mergedVfEmbeds[0]?.url ?? null,
          embedFallbacks: mergedVfEmbeds,
          hasFrenchSubtitles: false,
          isFrenchAudio: true,
          dubFallbackToEnglish: false,
          malId: effectiveMalId,
          skipSegments: vfAniSkip,
        };
      }

      // VF unavailable: continue cleanly with English Dub audio + French subtitles!
      dubFallbackToEnglish = true;
    } catch (error) {
      console.error("French anime VF lookup failed — falling back to EN dub + FR subs", error);
      dubFallbackToEnglish = true;
    }
  }

  try {
    const extPromise = validAnilistId
      ? fetchAnimeExternalIds(validAnilistId)
      : Promise.resolve(emptyExt);
    const baseTitles = [data.title, data.englishTitle, data.romajiTitle, ...(data.synonyms ?? [])];

    const frProvidersPromise =
      data.lang === "fr" && data.audio === "sub"
        ? extPromise.then((ext) =>
            resolveFrenchAnimeProviders({
              titles: [...baseTitles, ext?.frTitle, ext?.enTitle, ext?.romajiTitle],
              episode: data.episode,
              season: data.season,
              variant: "vostfr",
              isMovie:
                data.isMovie === true
                  ? true
                  : data.isMovie === false
                    ? false
                    : Boolean(ext?.isMovie),
            }),
          )
        : Promise.resolve({
            animeSama: [],
            vostfree: [],
            voiranime: [],
            frenchAnime: [],
            frMirror: [],
          });

    const enBackupsPromise =
      data.lang === "en" || (data.lang === "fr" && (data.audio === "sub" || dubFallbackToEnglish))
        ? extPromise.then(async (ext) => {
            const {
              resolveAnimePaheServer,
              resolveHianimeServer,
              resolveAllAnimeServer,
              resolveAnimeKaiServer,
              resolveKickAssAnimeServer,
              resolveOnyxServer,
            } = await import("./anime-en");
            const allEnTitles = [...baseTitles, ext?.enTitle, ext?.romajiTitle, ext?.frTitle];
            const isMov = Boolean(data.isMovie || ext?.isMovie);
            const [paheRes, hiRes, allRes, kaiRes, kickRes, onyxRes] = await Promise.allSettled([
              resolveAnimePaheServer({
                titles: allEnTitles,
                episode: data.episode,
                audio: data.audio,
                isMovie: isMov,
              }),
              resolveHianimeServer({
                titles: allEnTitles,
                episode: data.episode,
                audio: data.audio,
                isMovie: isMov,
              }),
              resolveAllAnimeServer({
                titles: allEnTitles,
                episode: data.episode,
                audio: data.audio,
                isMovie: isMov,
              }),
              resolveAnimeKaiServer({
                titles: allEnTitles,
                episode: data.episode,
                audio: data.audio,
                isMovie: isMov,
              }),
              resolveKickAssAnimeServer({
                titles: allEnTitles,
                episode: data.episode,
                audio: data.audio,
                isMovie: isMov,
              }),
              resolveOnyxServer({
                titles: allEnTitles,
                episode: data.episode,
                audio: data.audio,
                isMovie: isMov,
              }),
            ]);
            const hi = hiRes.status === "fulfilled" ? hiRes.value : null;
            const all = allRes.status === "fulfilled" ? allRes.value : null;
            const kai = kaiRes.status === "fulfilled" ? kaiRes.value : null;
            const kick = kickRes.status === "fulfilled" ? kickRes.value : null;
            const onyx = onyxRes.status === "fulfilled" ? onyxRes.value : null;
            return {
              animePahe: paheRes.status === "fulfilled" ? paheRes.value : null,
              hianimeAllAnime: hi ?? all,
              animeKai: kai,
              auroraBackup: (hi ? all : null) ?? kick,
              onyxBackup: onyx,
            };
          })
        : Promise.resolve({
            animePahe: null,
            hianimeAllAnime: null,
            animeKai: null,
            auroraBackup: null,
            onyxBackup: null,
          });

    const initialMegaplayUrl =
      effectiveMalId && effectiveMalId > 0
        ? `https://megaplay.buzz/stream/mal/${effectiveMalId}/${data.episode}/${data.audio}`
        : null;
    const megaplayPromise: Promise<MegaplayExtractionResult | null> = initialMegaplayUrl
      ? extractMegaplayDirectStream(initialMegaplayUrl, {
          requestedAudio: data.audio,
          label: "SHADOW Server 1",
          langLabel: data.audio.toUpperCase(),
          streamLang: data.audio === "dub" ? "en" : "ja",
        }).catch(() => null)
      : Promise.resolve(null);

    const animoPromise = validAnilistId
      ? fetchAnimoTvSlashSources({
          anilistId: validAnilistId,
          episode: data.episode,
          audio: data.audio,
        }).catch(() => ({ sources: [], subtitles: [] }))
      : Promise.resolve({ sources: [], subtitles: [] });

    let aniSkipPromise: Promise<SkipSegments | null> = effectiveMalId
      ? fetchAniSkipSegments(effectiveMalId, data.episode)
      : Promise.resolve(null);

    const [settledInitial, ext, frProviders, enBackups, initialMp, animoResult] = await Promise.all(
      [
        Promise.allSettled(
          candidates.map(async (lookupId) => ({
            lookupId,
            hit: await queryAnimeEndpoint(lookupId, data),
          })),
        ),
        extPromise,
        frProvidersPromise,
        enBackupsPromise,
        megaplayPromise,
        animoPromise,
      ],
    );

    const allTitles = [...baseTitles, ext?.frTitle, ext?.enTitle, ext?.romajiTitle];

    const settled = [...settledInitial];
    let megaplayUrl = initialMegaplayUrl;
    let megaplayResult = initialMp;

    if (!effectiveMalId && ext?.malId) {
      effectiveMalId = ext.malId;
      megaplayUrl = `https://megaplay.buzz/stream/mal/${effectiveMalId}/${data.episode}/${data.audio}`;
      aniSkipPromise = fetchAniSkipSegments(effectiveMalId, data.episode);
      const [extraAnilast, extraMp] = await Promise.all([
        !candidates.includes(effectiveMalId)
          ? queryAnimeEndpoint(effectiveMalId, data)
              .then((hit) => ({ lookupId: effectiveMalId!, hit }))
              .catch(() => null)
          : Promise.resolve(null),
        extractMegaplayDirectStream(megaplayUrl, {
          requestedAudio: data.audio,
          label: "SHADOW Server 1",
          langLabel: data.audio.toUpperCase(),
          streamLang: data.audio === "dub" ? "en" : "ja",
        }).catch(() => null),
      ]);
      if (extraAnilast) {
        settled.push({ status: "fulfilled", value: extraAnilast });
      }
      if (extraMp) {
        megaplayResult = extraMp;
      }
      baseEmbeds = buildAnimeEmbedFallbacks({
        anilistId: validAnilistId,
        malId: effectiveMalId,
        episode: data.episode,
        audio: data.audio,
      });
    }

    const rawDirectHits: { lookupId: string | number; hit: AniLastApiResponse }[] = [];
    let upstreamEmbedUrl: string | null = null;
    for (const r of settled) {
      if (r.status !== "fulfilled" || !r.value?.hit?.url) continue;
      const hit = r.value.hit;
      if (hit.type === "embed") {
        // Never allow a sub-only upstream embed when the viewer explicitly chose DUB.
        if (data.audio === "dub" && looksSubOnlyResponse(hit)) continue;
        upstreamEmbedUrl ??= hit.url!;
      } else {
        // When DUB is requested, reject hits explicitly tagged as Sub-only so we fall through to real Dub streams.
        if (data.audio === "dub" && looksSubOnlyResponse(hit)) continue;
        rawDirectHits.push({ lookupId: r.value.lookupId, hit });
      }
    }

    // Validate MP4 / stream-proxy direct hits so stub/blocked tiny clips (e.g. 88 KB placeholders) never claim Server 1.
    let directHits = (
      await Promise.all(
        rawDirectHits.map(async (entry) => {
          const isMp4Candidate =
            entry.hit.type === "mp4" || Boolean(entry.hit.url?.includes("/api/proxy/stream"));
          if (isMp4Candidate) {
            const okMp4 = await isPlayableMp4DirectHit(entry.hit.url!);
            if (!okMp4) return null;
          }
          return entry;
        }),
      )
    ).filter((x): x is { lookupId: string | number; hit: AniLastApiResponse } => x !== null);

    // Detect silent dub-to-sub fallback (e.g. anilast returning the exact Japanese sub URL for lang=dub).
    if (data.audio === "dub" && directHits.length > 0) {
      const suspectEntries = directHits.filter(
        ({ hit }) =>
          !looksExplicitDubResponse(hit) &&
          hit.type !== "mp4" &&
          !hit.url?.includes("/api/proxy/stream"),
      );
      if (suspectEntries.length > 0) {
        const subLookupId = suspectEntries[0]!.lookupId ?? candidates[0]!;
        const subCompare = await queryAnimeEndpoint(subLookupId, { ...data, audio: "sub" }).catch(
          () => null,
        );
        if (subCompare?.url) {
          directHits = directHits.filter(({ hit }) => hit.url !== subCompare.url);
        }
      }
    }

    if (data.audio === "dub" && directHits.length > 1) {
      directHits.sort(
        (a, b) => Number(looksExplicitDubResponse(b.hit)) - Number(looksExplicitDubResponse(a.hit)),
      );
    }

    // If upstream returned a non-MAL MegaPlay embed (or different URL), extract it too if we still lack MegaPlay.
    if (
      !megaplayResult?.source &&
      upstreamEmbedUrl &&
      /^https?:\/\/(?:www\.)?megaplay\.buzz\//i.test(upstreamEmbedUrl) &&
      upstreamEmbedUrl !== megaplayUrl
    ) {
      megaplayResult = await extractMegaplayDirectStream(upstreamEmbedUrl, {
        requestedAudio: data.audio,
        label: "SHADOW Server 1",
        langLabel: data.audio.toUpperCase(),
        streamLang: data.audio === "dub" ? "en" : "ja",
      }).catch(() => null);
    }

    // Probe embed fallbacks without firing redundant requests to MegaPlay if we already checked it.
    const embedAlreadyKnown = new Map<string, boolean>();
    if (megaplayUrl && megaplayResult) {
      embedAlreadyKnown.set(megaplayUrl, megaplayResult.embedAlive);
    }
    const embedsToProbe = baseEmbeds.filter((e) => !embedAlreadyKnown.has(e.url));
    const probedOtherEmbeds = await filterAndRankEmbeds(embedsToProbe);
    const probedBaseEmbeds = baseEmbeds
      .map((e) => {
        if (embedAlreadyKnown.has(e.url)) {
          return { ...e, available: embedAlreadyKnown.get(e.url)! };
        }
        return probedOtherEmbeds.find((p) => p.url === e.url) ?? null;
      })
      .filter((e): e is AnimeEmbedFallback & { available: boolean } => e !== null);

    const resolvedBaseEmbeds =
      probedBaseEmbeds.length > 0
        ? probedBaseEmbeds
        : baseEmbeds.map((e) => ({ ...e, available: false }));

    const isSandboxBlockedHost =
      Boolean(upstreamEmbedUrl) &&
      /(^|\.)(2embed\.cc|vidsrc\.me|vidsrc\.buzz)\b/i.test(upstreamEmbedUrl!);
    const mirrorOk =
      upstreamEmbedUrl && !isSandboxBlockedHost
        ? embedAlreadyKnown.has(upstreamEmbedUrl)
          ? embedAlreadyKnown.get(upstreamEmbedUrl)!
          : await probeSingleEmbed(upstreamEmbedUrl, 2400)
        : false;
    const mirrorList: AnimeEmbedFallback[] =
      upstreamEmbedUrl && mirrorOk
        ? [{ label: "Mirror Embed", url: upstreamEmbedUrl, available: true }]
        : [];

    let vostfrEmbeds =
      data.lang === "fr"
        ? orderFrenchEmbeds(
            dedupeEmbeds([
              ...frProviders.animeSama,
              ...frProviders.vostfree,
              ...frProviders.voiranime,
              ...frProviders.frenchAnime,
              ...frProviders.frMirror,
            ]),
          )
        : [];
    const defaultServerEmbeds = dedupeEmbeds([...mirrorList, ...resolvedBaseEmbeds]);
    const embedFallbacks = dedupeEmbeds([...vostfrEmbeds, ...defaultServerEmbeds]);
    const primaryEmbed = embedFallbacks[0]?.url ?? null;

    const canonicalSubtitleKey = (rawUrl: string): string => {
      if (
        rawUrl.startsWith("/api/media/sub?token=") ||
        rawUrl.startsWith("/api/media/segment?token=")
      ) {
        try {
          const tok = new URL(rawUrl, "http://localhost").searchParams.get("token");
          const body = tok?.split(".")[0];
          if (body) {
            const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as {
              u?: string;
            };
            if (parsed.u) return canonicalSubtitlePathKey(parsed.u);
          }
        } catch {
          /* fall back to URL key */
        }
      }
      return canonicalSubtitlePathKey(rawUrl);
    };

    const normalizeSourceSubs = (
      rawSubs: { url?: string; lang?: string; label?: string }[] | undefined,
    ): SubtitleTrack[] => {
      if (!rawSubs?.length) return [];
      const seenLocal = new Set<string>();
      const out: SubtitleTrack[] = [];
      for (const s of rawSubs) {
        if (!s.url || isNonDialogueSubtitle(s)) continue;
        const url =
          s.url.startsWith("/api/media/") || s.url.startsWith("/api/anilast/")
            ? s.url
            : rewriteAnimeProxyPath(s.url, "subtitle");
        const subKey = canonicalSubtitleKey(url);
        if (seenLocal.has(subKey)) continue;
        seenLocal.add(subKey);
        out.push({
          url,
          lang: s.lang ?? "en",
          label: s.label ?? "Subtitles",
        });
      }
      out.sort((a, b) => trackPriority(b, data.lang) - trackPriority(a, data.lang));
      return out;
    };

    // Collect combined Server 1 direct StreamSources (direct MegaPlay stream + AniLast direct hits + AnimoTVSlash).
    const canonicalSeen = new Set<string>();
    const rawSources: { source: StreamSource; quality?: string | null; priority: number }[] = [];

    if (megaplayResult?.source && megaplayResult.rawUpstreamUrl) {
      const canon = canonicalUpstreamPathKey(megaplayResult.rawUpstreamUrl);
      if (!canonicalSeen.has(canon)) {
        canonicalSeen.add(canon);
        const mpSubs = normalizeSourceSubs(megaplayResult.subtitles);
        rawSources.push({
          source: {
            ...megaplayResult.source,
            serverId: "server-1",
            provider: "SHADOW Server 1",
            ...(mpSubs.length > 0 ? { subtitles: mpSubs } : {}),
          },
          quality: "HD",
          priority: 10,
        });
      }
    }

    for (const { hit } of directHits) {
      if (!hit.url) continue;
      const canon = canonicalUpstreamPathKey(hit.url);
      if (canonicalSeen.has(canon)) continue;
      canonicalSeen.add(canon);

      const kind = hit.url.includes("/api/proxy/stream") || hit.type === "mp4" ? "stream" : "hls";
      const rewritten = rewriteAnimeProxyPath(hit.url, kind);
      const streamType =
        kind === "stream" || rewritten.startsWith("/api/anilast/stream")
          ? "mp4"
          : inferStreamType(rewritten, hit.type);
      const isAnikoto = hit.provider === "anikoto" || hit.url.includes("fetch.nexabloom.top");
      const hitSubs = normalizeSourceSubs(hit.subtitles);
      rawSources.push({
        source: {
          url: rewritten,
          type: streamType,
          label: `Server 1 · ${data.audio.toUpperCase()}`,
          lang: data.audio,
          serverId: "server-1",
          provider: hit.provider || "SHADOW Server 1",
          downloadUrl: rewritten,
          downloadType: streamType,
          ...(hitSubs.length > 0 ? { subtitles: hitSubs } : {}),
        },
        quality: hit.quality ?? null,
        priority: isAnikoto ? 9 : 7,
      });
    }

    for (const animoEntry of animoResult.sources) {
      const canon = canonicalUpstreamPathKey(animoEntry.upstreamUrl);
      if (canonicalSeen.has(canon)) continue;
      canonicalSeen.add(canon);
      const animoSubs = normalizeSourceSubs(animoEntry.source.subtitles);
      rawSources.push({
        source: {
          ...animoEntry.source,
          serverId: "server-1",
          provider: "SHADOW Core",
          downloadUrl: animoEntry.source.downloadUrl ?? animoEntry.source.url,
          downloadType: animoEntry.source.downloadType ?? animoEntry.source.type,
          ...(animoSubs.length > 0 ? { subtitles: animoSubs } : {}),
        },
        quality: animoEntry.quality,
        priority: 8,
      });
    }

    const isMovieEntry =
      data.isMovie === true ? true : data.isMovie === false ? false : Boolean(ext?.isMovie);
    const effectiveLookupEpisode = isMovieEntry ? 1 : data.episode;

    // Extract direct streams from Server 1 embeds and AnimoTVSlash mirrors so both playback and multi-server downloads stay stocked.
    let extraExtractedSubs: SubtitleTrack[] = [];
    let resolvedEmbedFallbacks = embedFallbacks;
    let resolvedDefaultEmbeds = defaultServerEmbeds;
    let extraAnimoOrgMirrors: AnimeEmbedFallback[] = [];
    if (rawSources.length < 2 || data.forDownload) {
      const [fallbackExtracted, animoOrgMirrors] = await Promise.all([
        extractDirectStreamsAndSubsFromEmbeds(defaultServerEmbeds, {
          langLabel: data.audio.toUpperCase(),
          streamLang: data.audio === "dub" ? "en" : "ja",
          requestedAudio: data.audio,
          serverId: "server-1",
          provider: "SHADOW Server 1",
          maxCandidates: data.forDownload ? 10 : 8,
        }),
        resolveAnimoTvSlashOrgMirrors({
          titles: allTitles,
          episode: effectiveLookupEpisode,
          audio: data.audio,
          isMovie: isMovieEntry,
        }).catch(() => []),
      ]);
      extraExtractedSubs = normalizeSourceSubs(fallbackExtracted.subtitles);
      fallbackExtracted.sources.forEach((src, i) => {
        const up = fallbackExtracted.upstreamUrls[i] ?? src.url;
        const canon = canonicalUpstreamPathKey(up);
        if (canonicalSeen.has(canon)) return;
        canonicalSeen.add(canon);
        rawSources.push({
          source: {
            ...src,
            serverId: "server-1",
            downloadUrl: src.downloadUrl ?? src.url,
            downloadType: src.downloadType ?? src.type,
            ...(extraExtractedSubs.length > 0 ? { subtitles: extraExtractedSubs } : {}),
          },
          quality: null,
          priority: 6,
        });
      });
      if (animoOrgMirrors.length > 0) {
        extraAnimoOrgMirrors = animoOrgMirrors;
        resolvedDefaultEmbeds = dedupeEmbeds([...defaultServerEmbeds, ...animoOrgMirrors]);
        resolvedEmbedFallbacks = dedupeEmbeds([...vostfrEmbeds, ...resolvedDefaultEmbeds]);
        const animoOrgExtracted = await extractDirectStreamsAndSubsFromEmbeds(animoOrgMirrors, {
          langLabel: data.audio.toUpperCase(),
          streamLang: data.audio === "dub" ? "en" : "ja",
          requestedAudio: data.audio,
          serverId: "server-1",
          provider: "SHADOW Core",
          maxCandidates: 4,
        }).catch(() => ({ sources: [], subtitles: [], upstreamUrls: [] }));
        const animoOrgSubs = normalizeSourceSubs(animoOrgExtracted.subtitles);
        if (animoOrgSubs.length > 0) {
          extraExtractedSubs = [...extraExtractedSubs, ...animoOrgSubs];
        }
        animoOrgExtracted.sources.forEach((src, i) => {
          const up = animoOrgExtracted.upstreamUrls[i] ?? src.url;
          const canon = canonicalUpstreamPathKey(up);
          if (canonicalSeen.has(canon)) return;
          canonicalSeen.add(canon);
          rawSources.push({
            source: {
              ...src,
              serverId: "server-1",
              downloadUrl: src.downloadUrl ?? src.url,
              downloadType: src.downloadType ?? src.type,
              ...(animoOrgSubs.length > 0 ? { subtitles: animoOrgSubs } : {}),
            },
            quality: null,
            priority: 5,
          });
        });
      }
    }

    // Extract direct streams for French VOSTFR backup servers (Anime-Sama, Vostfree, Voiranime, French-Anime, Multi-FR)
    let samaDirect: StreamSource[] = [];
    let vostDirect: StreamSource[] = [];
    let voirDirect: StreamSource[] = [];
    let frenchAnimeDirect: StreamSource[] = [];
    let frMirrorDirect: StreamSource[] = [];
    if (data.lang === "fr" && data.audio === "sub") {
      const frMaxCandidates = data.forDownload ? 10 : 8;
      [samaDirect, vostDirect, voirDirect, frenchAnimeDirect, frMirrorDirect] = await Promise.all([
        extractDirectStreamsFromEmbeds(frProviders.animeSama, {
          langLabel: "VOSTFR",
          streamLang: "ja",
          serverId: "anime-sama",
          provider: "Anime-Sama",
          maxCandidates: frMaxCandidates,
        }),
        extractDirectStreamsFromEmbeds(frProviders.vostfree, {
          langLabel: "VOSTFR",
          streamLang: "ja",
          serverId: "vostfree",
          provider: "Vostfree",
          maxCandidates: frMaxCandidates,
        }),
        extractDirectStreamsFromEmbeds(frProviders.voiranime, {
          langLabel: "VOSTFR",
          streamLang: "ja",
          serverId: "voiranime",
          provider: "Voiranime",
          maxCandidates: frMaxCandidates,
        }),
        extractDirectStreamsFromEmbeds(frProviders.frenchAnime, {
          langLabel: "VOSTFR",
          streamLang: "ja",
          serverId: "french-anime",
          provider: "French-Anime",
          maxCandidates: frMaxCandidates,
        }),
        extractDirectStreamsFromEmbeds(frProviders.frMirror, {
          langLabel: "VOSTFR",
          streamLang: "ja",
          serverId: "fr-mirror",
          provider: "Multi-FR",
          maxCandidates: frMaxCandidates,
        }),
      ]);
      for (const frSrc of [
        ...samaDirect,
        ...vostDirect,
        ...voirDirect,
        ...frenchAnimeDirect,
        ...frMirrorDirect,
      ]) {
        const canon = canonicalUpstreamPathKey(frSrc.url);
        if (canonicalSeen.has(canon)) continue;
        canonicalSeen.add(canon);
        rawSources.push({
          source: frSrc,
          quality: null,
          priority: 5,
        });
      }
    }

    // Add English backup servers: Server 2 (Nova), Server 3 (Pulse), Server 4 (Kai), Server 5 (Aurora), Server 7 (Onyx)
    const addEnBackupSource = (
      res: AnimeEnServerResolution | AnimeEnOnyxResolution | null,
      priority: number,
    ) => {
      if (!res?.source) return;
      const canon = canonicalUpstreamPathKey(res.upstreamUrl);
      if (canonicalSeen.has(canon)) return;
      canonicalSeen.add(canon);
      const bSubs = normalizeSourceSubs(res.subtitles);
      rawSources.push({
        source: {
          ...res.source,
          ...(bSubs.length > 0 ? { subtitles: bSubs } : {}),
        },
        quality: "HD",
        priority,
      });
    };
    addEnBackupSource(enBackups.animePahe, 4);
    addEnBackupSource(enBackups.hianimeAllAnime, 3);
    addEnBackupSource(enBackups.animeKai, 2);
    addEnBackupSource(enBackups.auroraBackup, 1);
    addEnBackupSource(enBackups.onyxBackup, 2);

    // Movie & download cross-provider fallback (e.g. Dandadan: First Encounter or anime series missing from anime endpoints).
    // Never fall back to an unverified title-only movie/TV lookup for non-movie TV anime episodes lacking explicit external IDs.
    if (
      (isMovieEntry ||
        (data.forDownload && data.audio !== "dub" && Boolean(ext?.imdbId || ext?.tmdbId))) &&
      rawSources.length === 0
    ) {
      const movieTitle =
        data.title ??
        ext?.enTitle ??
        data.englishTitle ??
        ext?.romajiTitle ??
        data.romajiTitle ??
        null;
      const movieFallback = await resolveMediaStream({
        mediaType: isMovieEntry ? "movie" : "tv",
        imdbId: ext?.imdbId ?? null,
        tmdbId: ext?.tmdbId ?? null,
        title: movieTitle,
        season: isMovieEntry ? 1 : (data.season ?? detectAnimeSeasonFromTitles(allTitles)),
        episode: isMovieEntry ? 1 : data.episode,
        lang: data.lang,
        section: "anime",
      }).catch(() => null);
      if (movieFallback?.sources?.length) {
        const movieSubs = normalizeSourceSubs(movieFallback.subtitles);
        for (const mSrc of movieFallback.sources) {
          if (!mSrc.url) continue;
          const canon = canonicalUpstreamPathKey(mSrc.url);
          if (canonicalSeen.has(canon)) continue;
          canonicalSeen.add(canon);
          rawSources.push({
            source: {
              ...mSrc,
              serverId: "server-1",
              provider: mSrc.provider || "SHADOW Movie",
              downloadUrl: mSrc.downloadUrl ?? mSrc.url,
              downloadType: mSrc.downloadType ?? mSrc.type,
              ...(movieSubs.length > 0 ? { subtitles: movieSubs } : {}),
            },
            quality: "HD",
            priority: 2,
          });
        }
      }
      if (data.audio !== "dub" && movieFallback?.embedFallbacks?.length) {
        const workingMovieEmbeds = movieFallback.embedFallbacks.filter(
          (e) => e.available !== false,
        );
        if (workingMovieEmbeds.length > 0) {
          resolvedDefaultEmbeds = dedupeEmbeds([...resolvedDefaultEmbeds, ...workingMovieEmbeds]);
          resolvedEmbedFallbacks = dedupeEmbeds([...resolvedEmbedFallbacks, ...workingMovieEmbeds]);
        }
      }
    }

    // Theatrical compilation / premiere anime movie fallback (e.g. Dan Da Dan: First Encounter,
    // Dan Da Dan: Evil Eye, Swordsmith Village, Hashira Training, Kaiju No. 8: Mission Recon):
    // When NO standalone movie stream AND NO working movie embed exist anywhere, bridge to the canonical opening arc!
    const hasWorkingMovieEmbedBeforeComp = resolvedEmbedFallbacks.some(
      (e) => e.available !== false,
    );
    if (isMovieEntry && rawSources.length === 0 && !hasWorkingMovieEmbedBeforeComp) {
      const joinedMovieTitles = allTitles.filter(Boolean).join(" ").toLowerCase();
      const COMPILATION_FILM_TARGETS: {
        pattern: RegExp;
        anilistId: string;
        malId: number;
        episode: number;
        titles: string[];
      }[] = [
        {
          pattern: /\bdan\s*da\s*dan\b.*\bfirst\s*encounter\b/i,
          anilistId: "171018",
          malId: 57334,
          episode: 1,
          titles: ["DAN DA DAN", "Dandadan"],
        },
        {
          pattern: /\bdan\s*da\s*dan\b.*\bevil\s*eye\b/i,
          anilistId: "185660",
          malId: 60543,
          episode: 1,
          titles: ["DAN DA DAN Season 2", "Dandadan 2nd Season", "DAN DA DAN"],
        },
        {
          pattern: /\bdemon\s*slayer\b.*\bswordsmith\s*village\b/i,
          anilistId: "145139",
          malId: 51019,
          episode: 1,
          titles: ["Demon Slayer: Kimetsu no Yaiba Swordsmith Village Arc"],
        },
        {
          pattern: /\bdemon\s*slayer\b.*\bhashira\s*training\b/i,
          anilistId: "166240",
          malId: 55701,
          episode: 1,
          titles: ["Demon Slayer: Kimetsu no Yaiba Hashira Training Arc"],
        },
        {
          pattern: /\bkaiju\s*no\.?\s*8\b.*\bmission\s*recon\b/i,
          anilistId: "153288",
          malId: 52588,
          episode: 1,
          titles: ["Kaiju No. 8"],
        },
        {
          pattern: /\bjujutsu\s*kaisen\b.*\bhidden\s*inventory\b/i,
          anilistId: "145064",
          malId: 51009,
          episode: 1,
          titles: ["JUJUTSU KAISEN Season 2", "Jujutsu Kaisen"],
        },
      ];
      const compTarget = COMPILATION_FILM_TARGETS.find((c) => c.pattern.test(joinedMovieTitles));
      if (compTarget) {
        const compMpUrl = `https://megaplay.buzz/stream/mal/${compTarget.malId}/${compTarget.episode}/${data.audio}`;
        const [compAniHit, compMp, compAnimo, compHi, compOnyx, compPahe, compFr] =
          await Promise.all([
            queryAnimeEndpoint(compTarget.malId, { ...data, episode: compTarget.episode }).catch(
              () => null,
            ),
            extractMegaplayDirectStream(compMpUrl, {
              requestedAudio: data.audio,
              label: "SHADOW Server 1",
              langLabel: data.audio.toUpperCase(),
              streamLang: data.audio === "dub" ? "en" : "ja",
            }).catch(() => null),
            fetchAnimoTvSlashSources({
              anilistId: compTarget.anilistId,
              episode: compTarget.episode,
              audio: data.audio,
            }).catch(() => ({ sources: [], subtitles: [] })),
            data.lang === "en"
              ? import("./anime-en").then((m) =>
                  m
                    .resolveHianimeServer({
                      titles: compTarget.titles,
                      episode: compTarget.episode,
                      audio: data.audio,
                      isMovie: false,
                    })
                    .catch(() => null),
                )
              : Promise.resolve(null),
            data.lang === "en"
              ? import("./anime-en").then((m) =>
                  m
                    .resolveOnyxServer({
                      titles: compTarget.titles,
                      episode: compTarget.episode,
                      audio: data.audio,
                      isMovie: false,
                    })
                    .catch(() => null),
                )
              : Promise.resolve(null),
            data.lang === "en"
              ? import("./anime-en").then((m) =>
                  m
                    .resolveAnimePaheServer({
                      titles: compTarget.titles,
                      episode: compTarget.episode,
                      audio: data.audio,
                      isMovie: false,
                    })
                    .catch(() => null),
                )
              : Promise.resolve(null),
            data.lang === "fr"
              ? resolveFrenchAnimeProviders({
                  titles: compTarget.titles,
                  episode: compTarget.episode,
                  season: 1,
                  variant: data.audio === "dub" ? "vf" : "vostfr",
                  isMovie: false,
                }).catch(() => null)
              : Promise.resolve(null),
          ]);

        if (compFr) {
          frProviders.animeSama = dedupeEmbeds([...frProviders.animeSama, ...compFr.animeSama]);
          frProviders.vostfree = dedupeEmbeds([...frProviders.vostfree, ...compFr.vostfree]);
          frProviders.voiranime = dedupeEmbeds([...frProviders.voiranime, ...compFr.voiranime]);
          frProviders.frenchAnime = dedupeEmbeds([
            ...frProviders.frenchAnime,
            ...compFr.frenchAnime,
          ]);
          frProviders.frMirror = dedupeEmbeds([...frProviders.frMirror, ...compFr.frMirror]);
          vostfrEmbeds = orderFrenchEmbeds(
            dedupeEmbeds([
              ...frProviders.animeSama,
              ...frProviders.vostfree,
              ...frProviders.voiranime,
              ...frProviders.frenchAnime,
              ...frProviders.frMirror,
            ]),
          );
          resolvedEmbedFallbacks = dedupeEmbeds([...vostfrEmbeds, ...resolvedDefaultEmbeds]);

          const compFrLabel = data.audio === "dub" ? "VF" : "VOSTFR";
          const compFrStreamLang = data.audio === "dub" ? "fr" : "ja";
          const [cSama, cVost, cVoir, cFa, cMir] = await Promise.all([
            extractDirectStreamsFromEmbeds(compFr.animeSama, {
              langLabel: compFrLabel,
              streamLang: compFrStreamLang,
              serverId: "anime-sama",
              provider: "Anime-Sama",
              maxCandidates: 6,
            }),
            extractDirectStreamsFromEmbeds(compFr.vostfree, {
              langLabel: compFrLabel,
              streamLang: compFrStreamLang,
              serverId: "vostfree",
              provider: "Vostfree",
              maxCandidates: 6,
            }),
            extractDirectStreamsFromEmbeds(compFr.voiranime, {
              langLabel: compFrLabel,
              streamLang: compFrStreamLang,
              serverId: "voiranime",
              provider: "Voiranime",
              maxCandidates: 6,
            }),
            extractDirectStreamsFromEmbeds(compFr.frenchAnime, {
              langLabel: compFrLabel,
              streamLang: compFrStreamLang,
              serverId: "french-anime",
              provider: "French-Anime",
              maxCandidates: 6,
            }),
            extractDirectStreamsFromEmbeds(compFr.frMirror, {
              langLabel: compFrLabel,
              streamLang: compFrStreamLang,
              serverId: "fr-mirror",
              provider: "Multi-FR",
              maxCandidates: 6,
            }),
          ]);
          samaDirect = [...samaDirect, ...cSama];
          vostDirect = [...vostDirect, ...cVost];
          voirDirect = [...voirDirect, ...cVoir];
          frenchAnimeDirect = [...frenchAnimeDirect, ...cFa];
          frMirrorDirect = [...frMirrorDirect, ...cMir];
          for (const frSrc of [...cSama, ...cVost, ...cVoir, ...cFa, ...cMir]) {
            const canon = canonicalUpstreamPathKey(frSrc.url);
            if (canonicalSeen.has(canon)) continue;
            canonicalSeen.add(canon);
            rawSources.push({
              source: frSrc,
              quality: null,
              priority: 5,
            });
          }
        }

        effectiveMalId = compTarget.malId;
        if (compMp?.source?.url && compMp.rawUpstreamUrl) {
          const canon = canonicalUpstreamPathKey(compMp.rawUpstreamUrl);
          if (!canonicalSeen.has(canon)) {
            canonicalSeen.add(canon);
            const mpSubs = normalizeSourceSubs(compMp.subtitles);
            rawSources.push({
              source: {
                ...compMp.source,
                serverId: "server-1",
                provider: "SHADOW Server 1",
                downloadUrl: compMp.source.url,
                downloadType: compMp.source.type,
                ...(mpSubs.length > 0 ? { subtitles: mpSubs } : {}),
              },
              quality: "HD",
              priority: 10,
            });
          }
        }
        if (compAniHit?.url && !(data.audio === "dub" && looksSubOnlyResponse(compAniHit))) {
          const canon = canonicalUpstreamPathKey(compAniHit.url);
          if (!canonicalSeen.has(canon)) {
            canonicalSeen.add(canon);
            const kind =
              compAniHit.url.includes("/api/proxy/stream") || compAniHit.type === "mp4"
                ? "stream"
                : "hls";
            const rewritten = rewriteAnimeProxyPath(compAniHit.url, kind);
            const st =
              kind === "stream" || rewritten.startsWith("/api/anilast/stream")
                ? "mp4"
                : inferStreamType(rewritten, compAniHit.type);
            const hitSubs = normalizeSourceSubs(compAniHit.subtitles);
            rawSources.push({
              source: {
                url: rewritten,
                type: st,
                label: `Server 1 · ${data.audio.toUpperCase()}`,
                lang: data.audio,
                serverId: "server-1",
                provider: compAniHit.provider || "SHADOW Server 1",
                downloadUrl: rewritten,
                downloadType: st,
                ...(hitSubs.length > 0 ? { subtitles: hitSubs } : {}),
              },
              quality: compAniHit.quality ?? null,
              priority: 8,
            });
          }
        }
        for (const animoEntry of compAnimo.sources) {
          const canon = canonicalUpstreamPathKey(animoEntry.upstreamUrl);
          if (canonicalSeen.has(canon)) continue;
          canonicalSeen.add(canon);
          rawSources.push({
            source: {
              ...animoEntry.source,
              serverId: "server-1",
              provider: "SHADOW Core",
              downloadUrl: animoEntry.source.downloadUrl ?? animoEntry.source.url,
              downloadType: animoEntry.source.downloadType ?? animoEntry.source.type,
            },
            quality: animoEntry.quality,
            priority: 7,
          });
        }
        if (compPahe && !enBackups.animePahe) enBackups.animePahe = compPahe;
        if (compHi && !enBackups.hianimeAllAnime) enBackups.hianimeAllAnime = compHi;
        if (compOnyx && !enBackups.onyxBackup) enBackups.onyxBackup = compOnyx;
        addEnBackupSource(compPahe, 4);
        addEnBackupSource(compHi, 3);
        addEnBackupSource(compOnyx, 2);
      }
    }

    const finalPrimaryEmbed = resolvedEmbedFallbacks[0]?.url ?? primaryEmbed;
    const aniSkipSegments = await aniSkipPromise.catch(() => null);

    if (rawSources.length === 0) {
      if (data.audio === "dub") {
        // Check quickly if Subbed streams exist so the player can offer a one-tap Switch to Subbed button.
        const subAvailableCheck = await (async (): Promise<boolean> => {
          if (vostfrEmbeds.some((e) => e.available !== false)) return true;
          const subChecks = await Promise.allSettled([
            ...(candidates[0]
              ? [
                  queryAnimeEndpoint(candidates[0], { ...data, audio: "sub" }).then((hit) =>
                    Boolean(hit?.url),
                  ),
                ]
              : []),
            ...(validAnilistId
              ? [
                  fetchAnimoTvSlashSources({
                    anilistId: validAnilistId,
                    episode: effectiveLookupEpisode,
                    audio: "sub",
                  }).then((res) => res.sources.length > 0),
                ]
              : []),
          ]);
          return subChecks.some((r) => r.status === "fulfilled" && r.value);
        })().catch(() => false);

        const emptyServers: AnimeServerOption[] = (
          data.lang === "fr"
            ? buildFrenchServersList({
                server1: {
                  id: "server-1",
                  label: "Serveur 1 (Par défaut)",
                  provider: "Default",
                  kind: "embed",
                  streamUrl: null,
                  embedUrl: null,
                  embedFallbacks: [],
                  downloadUrl: null,
                  available: false,
                },
                frProviders: {
                  animeSama: [],
                  vostfree: [],
                  voiranime: [],
                  frenchAnime: [],
                  frMirror: [],
                },
                samaDirect: [],
                vostDirect: [],
                voirDirect: [],
                frenchAnimeDirect: [],
                frMirrorDirect: [],
              })
            : buildEnglishServers({
                sources: [],
                subtitles: [],
                resolvedDefaultEmbeds: [],
                extraMirrors: [],
                disableEmbedFallback: true,
                enBackups: {
                  animePahe: null,
                  hianimeAllAnime: null,
                  animeKai: null,
                  auroraBackup: null,
                  onyxBackup: null,
                },
              })
        ).map(normalizeAnimeServerOption);

        return {
          ok: false,
          streamUrl: null,
          type: "hls",
          provider: "SHADOW Stream",
          quality: null,
          subtitles: [],
          servers: emptyServers,
          embedUrl: null,
          embedFallbacks: [],
          hasFrenchSubtitles: false,
          isFrenchAudio: false,
          dubFallbackToEnglish,
          dubNotAvailable: true,
          hasSubAvailable: subAvailableCheck,
          titleUnavailable: !subAvailableCheck,
          malId: effectiveMalId,
          skipSegments: aniSkipSegments,
          error:
            data.lang === "fr"
              ? "La version française (VF) de cet épisode n'est pas encore disponible."
              : "The English dub version for this episode is not out yet.",
        };
      }

      const servers: AnimeServerOption[] = (
        data.lang === "fr"
          ? buildFrenchServersList({
              server1: {
                id: "server-1",
                label: "Serveur 1 (Par défaut)",
                provider: "Default",
                kind: "embed",
                streamUrl: null,
                embedUrl: resolvedDefaultEmbeds[0]?.url ?? null,
                embedFallbacks: resolvedDefaultEmbeds,
                downloadUrl: null,
                available: resolvedDefaultEmbeds.some((e) => e.available !== false),
              },
              frProviders,
              samaDirect,
              vostDirect,
              voirDirect,
              frenchAnimeDirect,
              frMirrorDirect,
              onyxFr: enBackups.onyxBackup,
              spareEmbeds: resolvedDefaultEmbeds.filter((e) => e.available !== false),
            })
          : buildEnglishServers({
              sources: [],
              subtitles: [],
              resolvedDefaultEmbeds,
              extraMirrors: extraAnimoOrgMirrors,
              enBackups,
            })
      ).map(normalizeAnimeServerOption);

      const hasAnyAvailableServer = servers.some((s) => s.available);
      const hasAnyWorkingEmbed = resolvedEmbedFallbacks.some((e) => e.available !== false);

      return {
        ok: false,
        streamUrl: null,
        type: "hls",
        provider: "SHADOW Stream",
        quality: null,
        subtitles: [],
        servers,
        embedUrl: hasAnyWorkingEmbed ? finalPrimaryEmbed : null,
        embedFallbacks: hasAnyWorkingEmbed ? resolvedEmbedFallbacks : [],
        hasFrenchSubtitles: vostfrEmbeds.length > 0,
        isFrenchAudio: false,
        dubFallbackToEnglish,
        titleUnavailable: !hasAnyAvailableServer && !hasAnyWorkingEmbed,
        malId: effectiveMalId,
        skipSegments: aniSkipSegments,
        error:
          !hasAnyAvailableServer && !hasAnyWorkingEmbed
            ? "This title/movie is not available to stream yet"
            : "Direct video stream is temporarily unavailable for this episode.",
      };
    }

    // Order Server 1 (MegaPlay / Anikoto / AniLast) first, followed by backup providers.
    rawSources.sort((a, b) => b.priority - a.priority);
    const seenUrls = new Set<string>();
    const sources: StreamSource[] = [];
    for (const entry of rawSources) {
      if (seenUrls.has(entry.source.url)) continue;
      seenUrls.add(entry.source.url);
      const keepCustomLabel =
        entry.source.label.includes("VOSTFR") ||
        entry.source.label.includes("Nova") ||
        entry.source.label.includes("Pulse") ||
        entry.source.label.includes("Onyx");
      sources.push({
        ...entry.source,
        label: keepCustomLabel
          ? entry.source.label
          : `Server ${sources.length + 1} · ${data.audio.toUpperCase()}`,
      });
    }

    const primarySource = sources[0]!;
    const primaryQuality =
      rawSources.find((r) => r.source.url === primarySource.url)?.quality ?? null;

    const mergedRawSubs = [
      ...(primarySource.subtitles ?? []),
      ...sources.slice(1).flatMap((s) => s.subtitles ?? []),
      ...(megaplayResult?.subtitles ?? []),
      ...directHits.flatMap((h) => h.hit.subtitles ?? []),
      ...animoResult.subtitles,
      ...extraExtractedSubs,
      ...(enBackups.hianimeAllAnime?.subtitles ?? []),
      ...(enBackups.onyxBackup?.subtitles ?? []),
    ];
    const seenSubKeys = new Set<string>();
    const subtitles: SubtitleTrack[] = [];
    for (const s of mergedRawSubs) {
      if (!s.url || isNonDialogueSubtitle(s)) continue;
      const url =
        s.url.startsWith("/api/media/") || s.url.startsWith("/api/anilast/")
          ? s.url
          : rewriteAnimeProxyPath(s.url, "subtitle");
      const subKey = canonicalSubtitleKey(url);
      if (seenSubKeys.has(subKey)) continue;
      seenSubKeys.add(subKey);
      subtitles.push({
        url,
        lang: s.lang ?? "en",
        label: s.label ?? "Subtitles",
      });
    }

    // Attach French subtitles for BOTH French SUB (VOSTFR) AND French DUB-to-EN-dub fallback!
    if (data.lang === "fr" && !subtitles.some(isFrenchTrack)) {
      const subLookupTitle =
        ext?.enTitle ?? data.englishTitle ?? data.title ?? ext?.romajiTitle ?? data.romajiTitle;
      const imdbIdForFrSubs =
        ext?.imdbId ??
        (subLookupTitle
          ? await resolveImdbByTitle(subLookupTitle, isMovieEntry ? "movie" : "tv").catch(
              () => null,
            )
          : null);
      if (imdbIdForFrSubs) {
        const season = data.season ?? detectAnimeSeasonFromTitles(allTitles);
        const frSubs = await fetchFrenchOpenSubtitles({
          imdbId: imdbIdForFrSubs,
          episode: data.episode,
          season,
          isMovie: Boolean(data.isMovie || ext?.isMovie),
        });
        for (const fs of frSubs) {
          const subKey = canonicalSubtitleKey(fs.url);
          if (!seenSubKeys.has(subKey)) {
            seenSubKeys.add(subKey);
            subtitles.push(fs);
          }
        }
        if (frSubs.length > 0) {
          for (const src of sources) {
            if (!src.subtitles?.some(isFrenchTrack)) {
              src.subtitles = [...(src.subtitles ?? []), ...frSubs];
              src.subtitles.sort(
                (a, b) => trackPriority(b, data.lang) - trackPriority(a, data.lang),
              );
            }
          }
        }
      }
    }

    // In English mode (both SUB and DUB), ensure English subtitles exist via OpenSubtitles backup if upstream omitted them.
    if (data.lang === "en" && !subtitles.some(isEnglishTrack) && ext?.imdbId) {
      const season = data.season ?? detectAnimeSeasonFromTitles(allTitles);
      const enSubs = await fetchEnglishOpenSubtitles({
        imdbId: ext.imdbId,
        episode: data.episode,
        season,
        isMovie: Boolean(data.isMovie || ext.isMovie),
      });
      for (const es of enSubs) {
        const subKey = canonicalSubtitleKey(es.url);
        if (!seenSubKeys.has(subKey)) {
          seenSubKeys.add(subKey);
          subtitles.push(es);
        }
      }
      if (enSubs.length > 0) {
        for (const src of sources) {
          if (!src.subtitles?.some(isEnglishTrack)) {
            src.subtitles = [...(src.subtitles ?? []), ...enSubs];
            src.subtitles.sort((a, b) => trackPriority(b, data.lang) - trackPriority(a, data.lang));
          }
        }
      }
    }

    subtitles.sort((a, b) => trackPriority(b, data.lang) - trackPriority(a, data.lang));
    const hasFrenchSubtitles = subtitles.some(isFrenchTrack);

    // Ensure every direct stream and English backup receives discovered French subtitles sorted first.
    const frenchTracks = subtitles.filter(isFrenchTrack);
    if (data.lang === "fr" && frenchTracks.length > 0) {
      const mergeFrIntoSubs = (existing?: SubtitleTrack[]): SubtitleTrack[] => {
        const combined = [...frenchTracks, ...(existing ?? [])];
        const seenMerged = new Set<string>();
        const deduped: SubtitleTrack[] = [];
        for (const tr of combined) {
          const k = canonicalSubtitleKey(tr.url);
          if (seenMerged.has(k)) continue;
          seenMerged.add(k);
          deduped.push(tr);
        }
        deduped.sort((a, b) => trackPriority(b, data.lang) - trackPriority(a, data.lang));
        return deduped;
      };
      for (const src of sources) {
        if (!src.subtitles?.some(isFrenchTrack)) {
          src.subtitles = mergeFrIntoSubs(src.subtitles);
        } else {
          src.subtitles.sort((a, b) => trackPriority(b, data.lang) - trackPriority(a, data.lang));
        }
      }
      for (const backupRes of [
        enBackups.animePahe,
        enBackups.hianimeAllAnime,
        enBackups.animeKai,
        enBackups.auroraBackup,
        enBackups.onyxBackup,
      ]) {
        if (!backupRes) continue;
        backupRes.subtitles = mergeFrIntoSubs(backupRes.subtitles);
        if (backupRes.source) {
          backupRes.source.subtitles = mergeFrIntoSubs(backupRes.source.subtitles);
        }
      }
    }

    const frProviderIds = new Set([
      "anime-sama",
      "vostfree",
      "voiranime",
      "french-anime",
      "fr-mirror",
    ]);
    if (data.lang === "fr" && data.audio === "sub" && sources.length > 1) {
      const firstFrReady = sources.findIndex(
        (s) => s.subtitles?.some(isFrenchTrack) || frProviderIds.has(s.serverId ?? ""),
      );
      if (firstFrReady > 0) {
        const [picked] = sources.splice(firstFrReady, 1);
        if (picked) sources.unshift(picked);
      }
    }
    const effectivePrimarySource = sources[0] ?? primarySource;

    const server1Sources = sources.filter((s) => s.serverId === "server-1");
    const server1Primary = server1Sources[0] ?? null;
    const server1HasWorkingEmbed = resolvedDefaultEmbeds.some((e) => e.available !== false);

    const frBackupDirectStreams = [
      ...frMirrorDirect,
      ...(data.lang === "fr" && hasFrenchSubtitles
        ? ([
            enBackups.animePahe?.source,
            enBackups.hianimeAllAnime?.source,
            enBackups.animeKai?.source,
            enBackups.auroraBackup?.source,
          ].filter((s): s is StreamSource => Boolean(s?.url)) ?? [])
        : []),
    ];
    const effectiveServer1Primary =
      server1Primary ?? (data.lang === "fr" ? (frBackupDirectStreams[0] ?? null) : null);

    const server1HasFrenchSub = Boolean(effectiveServer1Primary?.subtitles?.some(isFrenchTrack));
    const hasWorkingVostfrEmbed = vostfrEmbeds.some((e) => e.available !== false);
    const hasGenuineFrenchVostfr =
      samaDirect.length > 0 ||
      vostDirect.length > 0 ||
      voirDirect.length > 0 ||
      frenchAnimeDirect.length > 0 ||
      frMirrorDirect.length > 0 ||
      hasWorkingVostfrEmbed;

    const servers: AnimeServerOption[] = (
      data.lang === "fr"
        ? buildFrenchServersList({
            server1: {
              id: "server-1",
              label: "Serveur 1 (Par défaut)",
              provider: effectiveServer1Primary?.provider || "SHADOW Server 1",
              kind: effectiveServer1Primary ? "stream" : "embed",
              streamUrl: effectiveServer1Primary?.url ?? null,
              ...(effectiveServer1Primary ? { streamType: effectiveServer1Primary.type } : {}),
              subtitles: effectiveServer1Primary?.subtitles ?? subtitles,
              embedUrl: resolvedDefaultEmbeds[0]?.url ?? null,
              embedFallbacks: resolvedDefaultEmbeds,
              downloadUrl:
                effectiveServer1Primary?.downloadUrl ?? effectiveServer1Primary?.url ?? null,
              downloadType:
                effectiveServer1Primary?.downloadType ?? effectiveServer1Primary?.type ?? "hls",
              // In French VOSTFR, Serveur 1 is playable when it actually carries French subtitles
              // OR when no dedicated French VOSTFR direct stream / working embed was found.
              available:
                data.audio === "sub"
                  ? (Boolean(effectiveServer1Primary) &&
                      (server1HasFrenchSub || !hasGenuineFrenchVostfr)) ||
                    (!hasGenuineFrenchVostfr && server1HasWorkingEmbed)
                  : Boolean(effectiveServer1Primary) || server1HasWorkingEmbed,
            },
            frProviders,
            samaDirect,
            vostDirect,
            voirDirect,
            frenchAnimeDirect,
            frMirrorDirect: frBackupDirectStreams,
            onyxFr: enBackups.onyxBackup,
            ...(data.audio === "sub" && (hasFrenchSubtitles || !hasGenuineFrenchVostfr)
              ? { spareEmbeds: resolvedDefaultEmbeds.filter((e) => e.available !== false) }
              : {}),
            subtitles,
          })
        : buildEnglishServers({
            sources,
            subtitles,
            resolvedDefaultEmbeds,
            extraMirrors: extraAnimoOrgMirrors,
            enBackups,
          })
    ).map(normalizeAnimeServerOption);

    const extractorSkip =
      sources.reduce<SkipSegments | null>(
        (acc, src) => mergeSkipSegments(acc, src.skipSegments),
        null,
      ) ?? null;
    const resolvedSkipSegments = mergeSkipSegments(aniSkipSegments, extractorSkip);

    return {
      ok: true,
      streamUrl: effectivePrimarySource.url,
      type: effectivePrimarySource.type,
      provider: "SHADOW Stream",
      quality: primaryQuality,
      subtitles,
      sources,
      servers,
      embedUrl: finalPrimaryEmbed,
      embedFallbacks: resolvedEmbedFallbacks,
      hasFrenchSubtitles,
      isFrenchAudio: false,
      dubFallbackToEnglish,
      malId: effectiveMalId,
      skipSegments: resolvedSkipSegments,
    };
  } catch (error) {
    console.error("Anime stream lookup failed", error);
    const suppressDubEmbeds = data.audio === "dub";
    const probedBaseEmbeds = suppressDubEmbeds
      ? []
      : await filterAndRankEmbeds(baseEmbeds).catch(() =>
          baseEmbeds.map((e) => ({ ...e, available: false })),
        );
    const hasWorkingFallbackEmbed =
      !suppressDubEmbeds && probedBaseEmbeds.some((e) => e.available !== false);
    const fallbackServers: AnimeServerOption[] = (
      data.lang === "fr"
        ? buildFrenchServersList({
            server1: {
              id: "server-1",
              label: "Serveur 1 (Par défaut)",
              provider: "SHADOW Server 1",
              kind: "embed",
              streamUrl: null,
              embedUrl: hasWorkingFallbackEmbed ? (probedBaseEmbeds[0]?.url ?? null) : null,
              embedFallbacks: hasWorkingFallbackEmbed ? probedBaseEmbeds : [],
              downloadUrl: null,
              available: hasWorkingFallbackEmbed,
            },
            frProviders: {
              animeSama: [],
              vostfree: [],
              voiranime: [],
              frenchAnime: [],
              frMirror: [],
            },
            samaDirect: [],
            vostDirect: [],
            voirDirect: [],
            frenchAnimeDirect: [],
            frMirrorDirect: [],
          })
        : buildEnglishServers({
            sources: [],
            subtitles: [],
            resolvedDefaultEmbeds: hasWorkingFallbackEmbed ? probedBaseEmbeds : [],
            ...(suppressDubEmbeds ? { disableEmbedFallback: true } : {}),
            enBackups: {
              animePahe: null,
              hianimeAllAnime: null,
              animeKai: null,
              auroraBackup: null,
              onyxBackup: null,
            },
          })
    ).map(normalizeAnimeServerOption);
    return {
      ok: false,
      streamUrl: null,
      type: "hls",
      provider: "SHADOW Stream",
      quality: null,
      subtitles: [],
      servers: fallbackServers,
      embedUrl: hasWorkingFallbackEmbed ? (probedBaseEmbeds[0]?.url ?? null) : null,
      embedFallbacks: hasWorkingFallbackEmbed ? probedBaseEmbeds : [],
      hasFrenchSubtitles: false,
      isFrenchAudio: false,
      dubFallbackToEnglish,
      ...(suppressDubEmbeds ? { dubNotAvailable: true, hasSubAvailable: false } : {}),
      titleUnavailable: !fallbackServers.some((s) => s.available) && !hasWorkingFallbackEmbed,
      malId: effectiveMalId,
      skipSegments: null,
      error: suppressDubEmbeds
        ? "The English dub version for this episode is not out yet."
        : "This title/movie is not available to stream yet",
    };
  }
}
