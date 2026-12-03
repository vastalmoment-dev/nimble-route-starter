import type { SiteLanguage } from "@/lib/i18n";
import type { AnimeServerOption, AniLastStreamResult } from "@/lib/stream/anilast.functions";
import type { EmbedFallback } from "@/lib/stream/media.functions";
import type { StreamSource, StreamType, SubtitleTrack } from "@/lib/stream/resolver";

export type MediaServerLangTag = "EN" | "FR" | "VF" | "VOSTFR" | "Multi" | "Original";
export type MediaServerLangGroup = "all" | "en" | "fr" | "multi" | "original";

export interface MediaServerOption {
  id: string;
  number: number;
  label: string;
  displayLabel: string;
  provider: string;
  kind: "stream" | "embed";
  langTag: MediaServerLangTag;
  langGroup: Exclude<MediaServerLangGroup, "all">;
  sourceIndex?: number;
  embedIndex?: number;
  streamUrl: string | null;
  streamType?: StreamType;
  embedUrl: string | null;
  subtitles?: SubtitleTrack[];
  headers?: Record<string, string>;
  downloadUrl?: string | null;
  downloadType?: StreamType;
  available: boolean;
}

export interface MediaLanguageTab {
  id: MediaServerLangGroup;
  label: string;
  count: number;
}

export function detectMediaServerLangTag(
  hint: string | null | undefined,
  opts?: {
    siteLang?: SiteLanguage | undefined;
    section?: string | undefined;
    titleLang?: string | undefined;
    kind?: "stream" | "embed" | undefined;
  },
): { tag: MediaServerLangTag; group: Exclude<MediaServerLangGroup, "all"> } {
  const raw = (hint ?? "").trim();
  if (/\bvostfr\b/i.test(raw)) return { tag: "VOSTFR", group: "fr" };
  if (/\bvf\b|\btruefrench\b|\bvf\/vostfr\b/i.test(raw)) return { tag: "VF", group: "fr" };
  if (
    /^(fr|fre|fra)\b/i.test(raw) ||
    /\b(french|fran[cç]ais|frembed|fsapi|nontongo)\b/i.test(raw)
  ) {
    return { tag: "FR", group: "fr" };
  }
  if (/\bmulti\b/i.test(raw)) return { tag: "Multi", group: "multi" };
  if (/^(en|eng)\b/i.test(raw) || /\benglish\b/i.test(raw)) {
    return { tag: "EN", group: "en" };
  }
  if (
    /\b(original|hindi|korean|telugu|tamil|yoruba|igbo|hausa|japanese|arabic|spanish|portuguese)\b/i.test(
      raw,
    ) ||
    /^(hi|ko|te|ta|ja|es|pt|ar|yo|ig|ha)\b/i.test(raw)
  ) {
    return { tag: "Original", group: "original" };
  }
  if (
    opts?.section &&
    ["bollywood", "tollywood", "k-dramas"].includes(opts.section) &&
    opts.titleLang &&
    !/^(en|fr)/i.test(opts.titleLang) &&
    opts.kind === "stream"
  ) {
    return { tag: "Original", group: "original" };
  }
  return opts?.siteLang === "fr" && /vf|fr/i.test(raw)
    ? { tag: "FR", group: "fr" }
    : { tag: "EN", group: "en" };
}

function cleanProviderDisplay(label: string | undefined, url?: string | null): string {
  const trimmed = (label ?? "")
    .replace(/\s*·\s*(VF\/VOSTFR|VF\/Multi|VF|VOSTFR|Multi|EN|FR|Original)\b/gi, "")
    .trim();
  if (trimmed) return trimmed;
  if (url) {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      /* ignore */
    }
  }
  return "SHADOW Stream";
}

export function normalizeMediaServers(params: {
  sources?: StreamSource[] | null | undefined;
  embedFallbacks?: EmbedFallback[] | null | undefined;
  fallbackStreamUrl?: string | null | undefined;
  fallbackStreamType?: StreamType | undefined;
  defaultProvider?: string | undefined;
  defaultSubtitles?: SubtitleTrack[] | undefined;
  siteLang: SiteLanguage;
  section?: string | undefined;
  titleLang?: string | undefined;
}): MediaServerOption[] {
  const {
    sources = [],
    embedFallbacks = [],
    fallbackStreamUrl,
    fallbackStreamType = "hls",
    defaultProvider = "SHADOW Stream",
    defaultSubtitles = [],
    siteLang,
    section,
    titleLang,
  } = params;

  const out: MediaServerOption[] = [];
  const serverWord = siteLang === "fr" ? "Serveur" : "Server";
  const effectiveSources: StreamSource[] =
    sources && sources.length > 0
      ? sources
      : fallbackStreamUrl
        ? [
            {
              url: fallbackStreamUrl,
              type: fallbackStreamType,
              label: defaultProvider,
              subtitles: defaultSubtitles,
            },
          ]
        : [];

  effectiveSources.forEach((src, idx) => {
    const number = out.length + 1;
    const label = `${serverWord} ${number}`;
    const langInfo = detectMediaServerLangTag(`${src.lang ?? ""} ${src.label ?? ""}`, {
      siteLang,
      section,
      titleLang,
      kind: "stream",
    });
    const provider = cleanProviderDisplay(src.provider || src.label || defaultProvider);
    out.push({
      id: `stream-${idx}`,
      number,
      label,
      displayLabel: `${label} · ${langInfo.tag}`,
      provider,
      kind: "stream",
      langTag: langInfo.tag,
      langGroup: langInfo.group,
      sourceIndex: idx,
      streamUrl: src.url,
      streamType: src.type,
      embedUrl: null,
      subtitles: src.subtitles ?? defaultSubtitles,
      ...(src.headers ? { headers: src.headers } : {}),
      downloadUrl: src.downloadUrl ?? src.url,
      downloadType: src.downloadType ?? src.type,
      available: Boolean(src.url),
    });
  });

  (embedFallbacks ?? []).forEach((fb, idx) => {
    if (fb.available === false) return;
    const number = out.length + 1;
    const label = `${serverWord} ${number}`;
    const langInfo = detectMediaServerLangTag(fb.label, {
      siteLang,
      section,
      titleLang,
      kind: "embed",
    });
    const provider = cleanProviderDisplay(fb.label, fb.url);
    out.push({
      id: `embed-${idx}`,
      number,
      label,
      displayLabel: `${label} · ${langInfo.tag}`,
      provider,
      kind: "embed",
      langTag: langInfo.tag,
      langGroup: langInfo.group,
      embedIndex: idx,
      streamUrl: null,
      embedUrl: fb.url,
      downloadUrl: null,
      available: fb.available !== false && Boolean(fb.url),
    });
  });

  return out;
}

export function buildMediaServerLanguageTabs(
  servers: MediaServerOption[],
  siteLang: SiteLanguage,
): MediaLanguageTab[] {
  const counts: Record<Exclude<MediaServerLangGroup, "all">, number> = {
    en: 0,
    fr: 0,
    multi: 0,
    original: 0,
  };
  for (const srv of servers) {
    counts[srv.langGroup] += 1;
  }

  const tabs: MediaLanguageTab[] = [
    {
      id: "all",
      label: siteLang === "fr" ? "Tous les serveurs" : "All Servers",
      count: servers.length,
    },
  ];
  const order: Exclude<MediaServerLangGroup, "all">[] =
    siteLang === "fr" ? ["fr", "multi", "en", "original"] : ["en", "fr", "multi", "original"];

  for (const group of order) {
    if (counts[group] <= 0) continue;
    const label =
      group === "fr"
        ? "FR · VF/VOSTFR"
        : group === "en"
          ? "EN"
          : group === "multi"
            ? "Multi"
            : siteLang === "fr"
              ? "Originale"
              : "Original";
    tabs.push({ id: group, label, count: counts[group] });
  }
  return tabs;
}

export function filterMediaServersByLanguage(
  servers: MediaServerOption[],
  group: MediaServerLangGroup,
): MediaServerOption[] {
  if (group === "all") return servers;
  const filtered = servers.filter((srv) => srv.langGroup === group);
  return filtered.length > 0 ? filtered : servers;
}

export function buildFallbackAnimeServers(
  lang: SiteLanguage,
  data: AniLastStreamResult | undefined,
  fallbackEmbedPool: { label: string; url: string; available?: boolean }[],
): AnimeServerOption[] {
  const server1: AnimeServerOption = {
    id: "server-1",
    label: lang === "fr" ? "Serveur 1 (Par défaut)" : "Server 1 (Default)",
    provider: data?.provider || "SHADOW Server 1",
    kind: data?.streamUrl ? "stream" : "embed",
    streamUrl: data?.streamUrl ?? null,
    streamType: data?.type ?? "hls",
    subtitles: data?.subtitles ?? [],
    embedUrl: fallbackEmbedPool[0]?.url ?? data?.embedUrl ?? null,
    embedFallbacks: fallbackEmbedPool,
    downloadUrl: data?.streamUrl ?? null,
    downloadType: data?.type ?? "hls",
    available: Boolean(data?.streamUrl || fallbackEmbedPool.length > 0 || data?.embedUrl),
  };

  if (lang === "fr") {
    return [
      server1,
      {
        id: "anime-sama",
        label: "Serveur 2 (Secours · Anime-Sama)",
        provider: "Anime-Sama",
        kind: "embed",
        streamUrl: null,
        downloadUrl: null,
        available: false,
      },
      {
        id: "vostfree",
        label: "Serveur 3 (Secours · Vostfree)",
        provider: "Vostfree",
        kind: "embed",
        streamUrl: null,
        downloadUrl: null,
        available: false,
      },
      {
        id: "voiranime",
        label: "Serveur 4 (Rapide · Voiranime)",
        provider: "Voiranime",
        kind: "embed",
        streamUrl: null,
        downloadUrl: null,
        available: false,
      },
      {
        id: "french-anime",
        label: "Serveur 5 (Secours · French-Anime)",
        provider: "French-Anime",
        kind: "embed",
        streamUrl: null,
        downloadUrl: null,
        available: false,
      },
      {
        id: "fr-mirror",
        label: "Serveur 6 (Miroir · Multi-FR)",
        provider: "Multi-FR",
        kind: "embed",
        streamUrl: null,
        downloadUrl: null,
        available: false,
      },
      {
        id: "fr-onyx",
        label: "Serveur 7 (Turbo · Onyx FR)",
        provider: "SHADOW Onyx FR",
        kind: "embed",
        streamUrl: null,
        downloadUrl: null,
        available: false,
      },
      {
        id: "fr-plus",
        label: "Serveur 8 (Secours · Lecteur Plus)",
        provider: "SHADOW Plus FR",
        kind: "embed",
        streamUrl: null,
        downloadUrl: null,
        available: false,
      },
    ];
  }

  return [
    server1,
    {
      id: "animepahe",
      label: "Server 2 (Backup · Nova)",
      provider: "SHADOW Nova",
      kind: "stream",
      streamUrl: null,
      downloadUrl: null,
      available: false,
    },
    {
      id: "hianime-allanime",
      label: "Server 3 (Fast · Pulse)",
      provider: "SHADOW Pulse",
      kind: "stream",
      streamUrl: null,
      downloadUrl: null,
      available: false,
    },
    {
      id: "animekai",
      label: "Server 4 (HD · Kai)",
      provider: "SHADOW Kai",
      kind: "stream",
      streamUrl: null,
      downloadUrl: null,
      available: false,
    },
    {
      id: "aurora",
      label: "Server 5 (Backup · Aurora)",
      provider: "SHADOW Aurora",
      kind: "stream",
      streamUrl: null,
      downloadUrl: null,
      available: false,
    },
    {
      id: "zenith",
      label: "Server 6 (Mirror · Zenith)",
      provider: "SHADOW Zenith",
      kind: "embed",
      streamUrl: null,
      downloadUrl: null,
      available: false,
    },
    {
      id: "onyx",
      label: "Server 7 (Turbo · Onyx)",
      provider: "SHADOW Onyx",
      kind: "stream",
      streamUrl: null,
      downloadUrl: null,
      available: false,
    },
    {
      id: "titan",
      label: "Server 8 (Ultra · Titan)",
      provider: "SHADOW Titan",
      kind: "embed",
      streamUrl: null,
      downloadUrl: null,
      available: false,
    },
  ];
}
