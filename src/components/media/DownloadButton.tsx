import { Captions, Check, Download, FileVideo, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { isAnimeItem } from "@/lib/catalog/anime-bridge";
import type { MediaItem } from "@/lib/catalog/types";
import { offlineLibrary, useOfflineLibrary } from "@/lib/download/offline-db";
import { downloads, useDownloads } from "@/lib/download/store";
import { useT } from "@/lib/i18n";
import {
  canStreamSource,
  type AudioOption,
  type DownloadMode,
  type ResolvedStream,
} from "@/lib/stream/resolver";
import { cn } from "@/lib/utils";

function isDirectMediaTarget(
  candidate: string | null | undefined,
  streamType?: ResolvedStream["type"] | null,
): boolean {
  if (!candidate) return false;
  if (/\/api\/embed\b/i.test(candidate)) return false;
  if (
    /\.(mp4|m3u8)(?:[?#]|$)/i.test(candidate) ||
    /\/api\/(?:media|anilast)\/(?:hls|stream|download)(?:\?|#|$)/i.test(candidate) ||
    /\/api\/proxy-download(?:\?|#|$)/i.test(candidate) ||
    /master\.txt(?:\?|#|$)/i.test(candidate) ||
    streamType === "hls" ||
    streamType === "mp4"
  ) {
    return true;
  }
  return false;
}

function hasDirectMediaStreamUrl(stream?: ResolvedStream | null): boolean {
  if (!stream) return false;
  const candidate = stream.downloadUrl || stream.url || "";
  if (isDirectMediaTarget(candidate, stream.downloadType ?? stream.type)) {
    return true;
  }
  return Boolean(
    stream.sources?.some((src) =>
      isDirectMediaTarget(src.downloadUrl || src.url, src.downloadType ?? src.type),
    ),
  );
}

function deriveDownloadCategory(
  item: Pick<MediaItem, "mediaType"> & Partial<Pick<MediaItem, "section">>,
  isAnime: boolean,
): string {
  if (isAnime) return "anime";
  switch (item.section) {
    case "k-dramas":
      return "kdrama";
    case "nollywood":
      return "nollywood";
    case "bollywood":
      return "bollywood";
    case "tollywood":
      return "tollywood";
    case "cartoons":
      return "cartoon";
    case "hollywood":
      return item.mediaType === "movie" ? "movie" : "series";
    default:
      return item.mediaType === "movie" ? "movie" : "series";
  }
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
  const [menuOpen, setMenuOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);

  const trackAudio: AudioOption = audio ?? "sub";
  const includeSubs = Boolean(includeSubtitles);
  const seasonNum = season ?? 1;
  const isAnime = Boolean(isAnimeItem(item) || anilistId);
  const isMovie = item.mediaType === "movie";

  const standardJobId = `${item.source}:${item.id}:${seasonNum}:${episode}:${trackAudio}:${lang}:nosubs${serverId ? `:${serverId}` : ""}`;
  const subSubsJobId = isAnime
    ? `${item.source}:${item.id}:${seasonNum}:${episode}:sub:${lang}:subs:animeheaven`
    : `${item.source}:${item.id}:${seasonNum}:${episode}:${trackAudio}:${lang}:subs${serverId ? `:${serverId}` : ""}`;
  const matchingActiveJob = jobs.find(
    (j) =>
      (j.id === standardJobId || j.id === subSubsJobId) &&
      (j.status === "queued" || j.status === "resolving" || j.status === "downloading"),
  );
  const job =
    matchingActiveJob ??
    jobs.find((j) => j.id === (includeSubs ? subSubsJobId : standardJobId)) ??
    jobs.find((j) => j.id === standardJobId || j.id === subSubsJobId);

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

  const sourceUnavailable =
    streamAvailable === false ||
    (preferredStream !== undefined &&
      streamAvailable !== true &&
      !hasDirectMediaStreamUrl(preferredStream));

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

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
  const buttonTooltip = sourceUnavailable ? t("download.unavailableServerTooltip") : buttonTitle;

  const startDownload = (mode: DownloadMode) => {
    setMenuOpen(false);
    const isSubSubs = mode === "sub-subs";
    void downloads.start({
      source: item.source,
      id: item.id,
      episode,
      season: seasonNum,
      mediaType: item.mediaType,
      section: item.section,
      category: deriveDownloadCategory(item, isAnime),
      title: item.title,
      poster: item.poster ?? null,
      audio: isSubSubs && isAnime ? "sub" : trackAudio,
      includeSubtitles: isSubSubs,
      downloadMode: mode,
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
  };

  return (
    <div ref={wrapperRef} className="relative inline-flex" onClick={(e) => e.stopPropagation()}>
      <Button
        type="button"
        variant={variant}
        size={compact ? "round" : "xl"}
        disabled={sourceUnavailable && !done && !busy}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        className={cn(
          compact && "size-9",
          sourceUnavailable && !done && !busy && "cursor-not-allowed opacity-60",
          className,
        )}
        title={buttonTooltip}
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
          setMenuOpen((prev) => !prev);
        }}
      >
        {busy ? <Loader2 className="animate-spin" /> : done ? <Check /> : <Download />}
        {!compact && <span>{label}</span>}
      </Button>

      {menuOpen && (
        <div
          role="menu"
          data-testid="download-options-menu"
          aria-label={t("download.chooseOption")}
          className={cn(
            "absolute top-full z-50 mt-2 w-64 rounded-xl border border-foreground/15 bg-popover/95 p-1.5 text-popover-foreground shadow-card backdrop-blur-xl",
            compact ? "right-0" : "left-0",
          )}
        >
          <p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            {t("download.chooseOption")}
          </p>
          <button
            type="button"
            role="menuitem"
            data-testid="download-option-sub-subs"
            onClick={() => startDownload("sub-subs")}
            className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition hover:bg-cerulean/15 focus-visible:bg-cerulean/15 focus-visible:outline-none"
          >
            <Captions className="mt-0.5 size-4 shrink-0 text-cerulean" />
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold text-foreground">
                {isAnime ? t("download.optionSubSubs") : t("download.optionMediaSubs")}
              </span>
              <span className="block text-[11px] text-muted-foreground">
                {isAnime ? t("download.optionSubSubsDesc") : t("download.optionMediaSubsDesc")}
              </span>
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="download-option-standard"
            onClick={() => startDownload("standard")}
            className="mt-0.5 flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
          >
            <FileVideo className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold text-foreground">
                {trackAudio === "dub"
                  ? t("download.optionStandardDub")
                  : t("download.optionStandard")}
              </span>
              <span className="block text-[11px] text-muted-foreground">
                {t("download.optionStandardDesc")}
              </span>
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
