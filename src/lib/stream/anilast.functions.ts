import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import {
  inferStreamType,
  type StreamSource,
  type StreamType,
  type SubtitleTrack,
} from "./resolver";
import type { SkipSegments } from "./skip-times";

export interface AnimeEmbedFallback {
  label: string;
  url: string;
  available?: boolean;
}

export interface AnimeServerOption {
  id: string;
  name?: string;
  label: string;
  provider: string;
  kind: "stream" | "embed";
  url?: string | null;
  type?: "hls" | "mp4" | "embed";
  headers?: Record<string, string>;
  streamUrl?: string | null;
  streamType?: StreamType;
  subtitles?: SubtitleTrack[];
  embedUrl?: string | null;
  embedFallbacks?: AnimeEmbedFallback[];
  downloadUrl?: string | null;
  downloadType?: StreamType;
  skipSegments?: SkipSegments | null | undefined;
  available: boolean;
}

export function normalizeAnimeServerOption(srv: AnimeServerOption): AnimeServerOption {
  const fallbackEmbed =
    srv.embedUrl ??
    srv.embedFallbacks?.find((fb) => fb.available !== false)?.url ??
    srv.embedFallbacks?.[0]?.url ??
    null;
  const url = srv.url ?? srv.streamUrl ?? fallbackEmbed ?? null;
  const resolvedType: "hls" | "mp4" | "embed" =
    srv.type ??
    (srv.streamUrl
      ? (srv.streamType ?? inferStreamType(srv.streamUrl))
      : url && srv.kind === "stream"
        ? inferStreamType(url)
        : "embed");
  const headers: Record<string, string> = srv.headers ?? {
    "X-AnyGo-Client": "shadow-web/1.0",
    Referer: fallbackEmbed || "https://anilast.xyz/",
  };
  return {
    ...srv,
    name: srv.name || srv.label,
    url,
    type: resolvedType,
    headers,
  };
}

export function buildAnimeEmbedFallbacks(params: {
  anilistId?: string | null | undefined;
  malId?: number | null | undefined;
  episode: number;
  audio: "sub" | "dub";
}): AnimeEmbedFallback[] {
  const out: AnimeEmbedFallback[] = [];
  const seen = new Set<string>();
  const anilistId = params.anilistId && /^\d+$/.test(params.anilistId) ? params.anilistId : "";
  const push = (label: string, url: string) => {
    if (!seen.has(url)) {
      seen.add(url);
      out.push({ label, url });
    }
  };

  if (params.audio === "dub") {
    // Dedicated /dub endpoints first so DUB never silently defaults to Japanese Sub audio.
    if (params.malId && params.malId > 0) {
      push(
        "megaplay.buzz",
        `https://megaplay.buzz/stream/mal/${params.malId}/${params.episode}/dub`,
      );
    }
    if (anilistId) {
      push("vidsrc.su", `https://vidsrc.su/embed/anime/${anilistId}/${params.episode}/dub`);
      push("vidlink.pro", `https://vidlink.pro/anime/${anilistId}/${params.episode}/dub`);
      push("vidnest.fun", `https://vidnest.fun/anime/${anilistId}/${params.episode}/dub`);
      push(
        "animotvslash.ru",
        `https://animotvslash.ru/watch/${anilistId}/${params.episode}?lang=dub&embed=1`,
      );
      push(
        "megaplay.buzz (AniList)",
        `https://megaplay.buzz/stream/ani/${anilistId}/${params.episode}/dub`,
      );
      push("tryembed", `https://tryembed.us.cc/embed/anime/${anilistId}/${params.episode}/dub`);
      push(
        "vidnest.fun (Mirror)",
        `https://vidnest.fun/animepahe/${anilistId}/${params.episode}/dub`,
      );
      push("vidcore.io", `https://vidcore.io/embed/anime/${anilistId}/${params.episode}?dub=true`);
    }
    return out;
  }

  if (anilistId) {
    push("vidcore.io", `https://vidcore.io/embed/anime/${anilistId}/${params.episode}`);
  }
  if (params.malId && params.malId > 0) {
    push(
      "megaplay.buzz",
      `https://megaplay.buzz/stream/mal/${params.malId}/${params.episode}/${params.audio}`,
    );
  }
  if (anilistId) {
    push(
      "vidsrc.su",
      `https://vidsrc.su/embed/anime/${anilistId}/${params.episode}/${params.audio}`,
    );
    push("vidnest.fun", `https://vidnest.fun/anime/${anilistId}/${params.episode}/${params.audio}`);
    push("vidlink.pro", `https://vidlink.pro/anime/${anilistId}/${params.episode}/${params.audio}`);
    push(
      "animotvslash.ru",
      `https://animotvslash.ru/watch/${anilistId}/${params.episode}?lang=${params.audio}&embed=1`,
    );
    push(
      "megaplay.buzz (AniList)",
      `https://megaplay.buzz/stream/ani/${anilistId}/${params.episode}/${params.audio}`,
    );
    push(
      "tryembed",
      `https://tryembed.us.cc/embed/anime/${anilistId}/${params.episode}/${params.audio}`,
    );
    push(
      "vidnest.fun (Mirror)",
      `https://vidnest.fun/animepahe/${anilistId}/${params.episode}/${params.audio}`,
    );
  }
  return out;
}

export interface AniLastStreamResult {
  ok: boolean;
  streamUrl: string | null;
  type: StreamType;
  provider: string;
  quality: string | null;
  subtitles: SubtitleTrack[];
  sources?: StreamSource[];
  servers?: AnimeServerOption[];
  embedUrl?: string | null;
  embedFallbacks?: AnimeEmbedFallback[];
  hasFrenchSubtitles?: boolean;
  isFrenchAudio?: boolean;
  dubFallbackToEnglish?: boolean;
  dubNotAvailable?: boolean;
  hasSubAvailable?: boolean;
  titleUnavailable?: boolean;
  malId?: number | null | undefined;
  skipSegments?: SkipSegments | null | undefined;
  error?: string;
}

const StreamInputSchema = z.object({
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

export const getAniLastAnimeStream = createServerFn({ method: "GET" })
  .inputValidator((input) => StreamInputSchema.parse(input))
  .handler(async ({ data }): Promise<AniLastStreamResult> => {
    try {
      setResponseHeader("Cache-Control", "no-store");
    } catch {
      /* ignore when invoked outside HTTP request context */
    }
    const { resolveAnimeStream } = await import("./anilast.server");
    return resolveAnimeStream(data);
  });
