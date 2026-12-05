import { Captions, Check, Download, FileVideo, Loader2 } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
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
  const [menuCoords, setMenuCoords] = useState<{ top: number; left: number }>({
    top: 8,
    left: 8,
  });
  const wrapperRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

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

  const updateMenuPosition = useCallback(() => {
    if (typeof window === "undefined") return;
    const anchor = buttonRef.current ?? wrapperRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const menuWidth = Math.min(256, Math.max(200, vw - 16));
    const estHeight = menuRef.current?.offsetHeight || 190;
    const preferRight = compact || rect.left + menuWidth > vw - 8;
    const rawLeft = preferRight ? rect.right - menuWidth : rect.left;
    const left = Math.max(8, Math.min(rawLeft, Math.max(8, vw - menuWidth - 8)));
    const placeAbove = rect.bottom + 8 + estHeight > vh - 8 && rect.top > estHeight + 16;
    const rawTop = placeAbove ? rect.top - estHeight - 8 : rect.bottom + 8;
    const top = Math.max(8, Math.min(rawTop, Math.max(8, vh - estHeight - 8)));
    setMenuCoords({ top, left });
  }, [compact]);

  useLayoutEffect(() => {
    if (!menuOpen) return;
    updateMenuPosition();
  }, [menuOpen, updateMenuPosition]);

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        (wrapperRef.current && target && wrapperRef.current.contains(target)) ||
        (menuRef.current && target && menuRef.current.contains(target))
      ) {
        return;
      }
      setMenuOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    const handleReposition = () => updateMenuPosition();
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleReposition, true);
    window.addEventListener("resize", handleReposition);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleReposition, true);
      window.removeEventListener("resize", handleReposition);
    };
  }, [menuOpen, updateMenuPosition]);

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

  const menuNode = menuOpen && (
    <div
      ref={menuRef}
      role="menu"
      data-testid="download-options-menu"
      aria-label={t("download.chooseOption")}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      style={{ top: menuCoords.top, left: menuCoords.left }}
      className="fixed z-[120] w-64 max-w-[calc(100vw-1rem)] rounded-xl border border-foreground/15 bg-popover/95 p-1.5 text-popover-foreground shadow-card backdrop-blur-xl"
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
            {trackAudio === "dub" ? t("download.optionStandardDub") : t("download.optionStandard")}
          </span>
          <span className="block text-[11px] text-muted-foreground">
            {t("download.optionStandardDesc")}
          </span>
        </span>
      </button>
    </div>
  );

  return (
    <div ref={wrapperRef} className="relative inline-flex" onClick={(e) => e.stopPropagation()}>
      <Button
        ref={buttonRef}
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

      {menuNode &&
        (typeof document !== "undefined" ? createPortal(menuNode, document.body) : menuNode)}
    </div>
  );
}
