import { Check, Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isAnimeItem } from "@/lib/catalog/anime-bridge";
import type { MediaItem } from "@/lib/catalog/types";
import { offlineLibrary, useOfflineLibrary } from "@/lib/download/offline-db";
import { downloads, useDownloads } from "@/lib/download/store";
import { useT } from "@/lib/i18n";
import { canStreamSource, type AudioOption, type ResolvedStream } from "@/lib/stream/resolver";
import { cn } from "@/lib/utils";

function hasDirectMediaStreamUrl(stream?: ResolvedStream | null): boolean {
  const candidate = stream?.downloadUrl || stream?.url || "";
  if (!candidate) return false;
  if (/\/api\/embed\b/i.test(candidate)) return false;
  if (
    /\.(mp4|m3u8)(?:[?#]|$)/i.test(candidate) ||
    /\/api\/(?:media|anilast)\/(?:hls|stream|download)(?:\?|#|$)/i.test(candidate) ||
    /\/api\/proxy-download(?:\?|#|$)/i.test(candidate) ||
    /master\.txt(?:\?|#|$)/i.test(candidate) ||
    stream?.type === "hls" ||
    stream?.type === "mp4" ||
    stream?.downloadType === "hls" ||
    stream?.downloadType === "mp4"
  ) {
    return true;
  }
  return false;
}

export function DownloadButton({
  item,
  episode = 1,
  season,
  audio = "sub",
  includeSubtitles = false,
  anilistId,
  serverId,
  serverLabel,
  preferredStream,
  streamAvailable,
  variant = "glass",
  compact = false,
  className,
}: {
  item: Pick<
    MediaItem,
    | "source"
    | "id"
    | "title"
    | "malId"
    | "imdbId"
    | "tmdbId"
    | "mediaType"
    | "englishTitle"
    | "romajiTitle"
  > &
    Partial<Pick<MediaItem, "section" | "genres" | "language" | "poster">>;
  episode?: number;
  season?: number | undefined;
  audio?: AudioOption | undefined;
  includeSubtitles?: boolean | undefined;
  anilistId?: string | null | undefined;
  serverId?: string | undefined;
  serverLabel?: string | undefined;
  preferredStream?: ResolvedStream | null | undefined;
  streamAvailable?: boolean | undefined;
  variant?: "glass" | "icon";
  compact?: boolean;
  className?: string;
}) {
  const { lang, t } = useT();
  const jobs = useDownloads();
  const offlineEntries = useOfflineLibrary();
  const trackAudio: AudioOption = audio ?? "sub";
  const includeSubs = Boolean(includeSubtitles);
  const seasonNum = season ?? 1;
  const jobId = `${item.source}:${item.id}:${seasonNum}:${episode}:${trackAudio}:${lang}:${includeSubs ? "subs" : "nosubs"}${serverId ? `:${serverId}` : ""}`;
  const offlineEntryId = offlineLibrary.buildId({
    source: item.source,
    id: item.id,
    season: seasonNum,
    episode,
    audio: trackAudio,
    lang,
    includeSubtitles: includeSubs,
  });
  const legacyOfflineEntryId = offlineLibrary.buildId({
    source: item.source,
    id: item.id,
    season: seasonNum,
    episode,
    audio: trackAudio,
    lang,
  });
  const job = jobs.find((j) => j.id === jobId);
  const busy =
    job?.status === "queued" || job?.status === "resolving" || job?.status === "downloading";
  const savedOffline =
    !serverId &&
    offlineEntries.some(
      (entry) =>
        entry.id === offlineEntryId ||
        (entry.id === legacyOfflineEntryId && Boolean(entry.includeSubtitles) === includeSubs),
    );
  const done = job?.status === "done" || savedOffline;
  const isAnime = Boolean(isAnimeItem(item) || anilistId);
  const isMovie = item.mediaType === "movie";

  const sourceUnavailable =
    streamAvailable === false ||
    (preferredStream !== undefined &&
      streamAvailable !== true &&
      !hasDirectMediaStreamUrl(preferredStream));

  const audioShort =
    lang === "fr" ? (trackAudio === "dub" ? "VF" : "VOSTFR") : trackAudio.toUpperCase();
  const formatTag =
    (preferredStream?.downloadType ?? preferredStream?.type) === "mp4" ? " · MP4" : "";

  const label = busy
    ? `${Math.round((job?.progress ?? 0) * 100)}%`
    : done
      ? t("common.saved")
      : sourceUnavailable
        ? t("download.unavailableForSource")
        : isAnime
          ? `${t("common.download")} ${audioShort}${formatTag}${includeSubs ? ` ${t("watch.plusSubs")}` : ""}`
          : isMovie
            ? t("common.downloadMovie")
            : t("common.download");
  if (!canStreamSource(item.source)) return null;

  const buttonTitle = sourceUnavailable || !serverLabel ? label : `${label} (${serverLabel})`;

  return (
    <Button
      type="button"
      variant={variant}
      size={compact ? "round" : "xl"}
      disabled={sourceUnavailable && !done && !busy}
      className={cn(
        compact && "size-9",
        sourceUnavailable && !done && !busy && "cursor-not-allowed opacity-60",
        className,
      )}
      title={buttonTitle}
      data-testid="watch-download-button"
      data-download-server={serverId ?? "auto"}
      data-download-url={preferredStream?.downloadUrl ?? preferredStream?.url ?? ""}
      data-download-available={sourceUnavailable ? "false" : "true"}
      aria-label={
        compact
          ? isMovie
            ? `${label} — ${item.title}`
            : `${label} episode ${episode}`
          : buttonTitle
      }
      onClick={(e) => {
        e.stopPropagation();
        if (busy || (sourceUnavailable && !done)) return;
        void downloads.start({
          source: item.source,
          id: item.id,
          episode,
          season: seasonNum,
          mediaType: item.mediaType,
          title: item.title,
          poster: item.poster ?? null,
          audio: trackAudio,
          includeSubtitles: includeSubs,
          lang,
          isAnime,
          anilistId: anilistId ?? undefined,
          malId: item.malId,
          imdbId: item.imdbId,
          tmdbId: item.tmdbId,
          englishTitle: item.englishTitle,
          romajiTitle: item.romajiTitle,
          serverId,
          serverLabel,
          preferredStream,
        });
      }}
    >
      {busy ? <Loader2 className="animate-spin" /> : done ? <Check /> : <Download />}
      {!compact && <span>{label}</span>}
    </Button>
  );
}
