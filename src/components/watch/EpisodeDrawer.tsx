import { CheckSquare, Download, Layers, Play, Square, X } from "lucide-react";
import { DownloadButton } from "@/components/media/DownloadButton";
import { Button } from "@/components/ui/button";
import type { MediaItem, MediaRelation, Source } from "@/lib/catalog/types";
import { useT } from "@/lib/i18n";
import type { AudioOption } from "@/lib/stream/resolver";
import { cn } from "@/lib/utils";

export function AnimeEpisodeDrawer({
  lang,
  audio,
  episodesCount,
  ep,
  season,
  source,
  includeSubtitles,
  canonicalAnilistId,
  downloadItem,
  drawerBatchMode,
  drawerSelectedEps,
  drawerEpisodesList,
  relations,
  onToggleBatchMode,
  onClose,
  onSelectAll,
  onClearSelection,
  onStartBatchDownload,
  onToggleEp,
  onSwitchAnimeSeason,
  onSwitchEpisode,
}: {
  lang: "en" | "fr";
  audio: AudioOption;
  episodesCount: number;
  ep: number;
  season: number;
  source: Source;
  includeSubtitles: boolean;
  canonicalAnilistId: string | null;
  downloadItem: MediaItem | { source: Source; id: string; section: "anime"; title: string };
  drawerBatchMode: boolean;
  drawerSelectedEps: number[];
  drawerEpisodesList: { id: string; number: number }[];
  relations: MediaRelation[];
  onToggleBatchMode: () => void;
  onClose: () => void;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onStartBatchDownload: () => void;
  onToggleEp: (num: number) => void;
  onSwitchAnimeSeason: (nextId: string) => void;
  onSwitchEpisode: (epNum: number) => void;
}) {
  const { t } = useT();
  return (
    <aside
      aria-label={t("watch.episodeSelector")}
      className="fixed inset-y-0 right-0 z-[55] flex w-80 max-w-full flex-col border-l border-foreground/10 bg-popover/95 shadow-card backdrop-blur-xl"
    >
      <div className="flex items-center justify-between border-b border-foreground/10 px-4 py-3">
        <div>
          <p className="font-display text-sm font-semibold">{t("detail.episodes")}</p>
          <p className="text-xs text-muted-foreground">
            Audio: {lang === "fr" ? (audio === "dub" ? "VF" : "VOSTFR") : audio.toUpperCase()} ·{" "}
            {episodesCount || ep} {t("watch.available")}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant={drawerBatchMode ? "brand" : "glass"}
            size="sm"
            className="min-h-[44px] rounded-full px-3 text-xs sm:h-8 sm:min-h-0"
            onClick={onToggleBatchMode}
          >
            {drawerBatchMode ? t("detail.cancelSelect") : t("detail.selectEpisodes")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="round"
            className="min-h-[44px] min-w-[44px] sm:size-8 sm:min-h-0 sm:min-w-0"
            aria-label={t("watch.closeEpisodes")}
            onClick={onClose}
          >
            <X className="size-4" />
          </Button>
        </div>
      </div>
      {drawerBatchMode && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-foreground/10 bg-surface/60 px-3 py-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onSelectAll}
              className="min-h-[36px] rounded-md border border-foreground/15 bg-surface px-2.5 py-1 text-xs font-medium text-foreground transition hover:border-cerulean/50 sm:min-h-0"
            >
              {t("detail.selectAll")}
            </button>
            <button
              type="button"
              disabled={drawerSelectedEps.length === 0}
              onClick={onClearSelection}
              className="min-h-[36px] rounded-md border border-foreground/15 bg-surface px-2.5 py-1 text-xs font-medium text-muted-foreground transition hover:text-foreground disabled:opacity-40 sm:min-h-0"
            >
              {t("detail.clearSelection")}
            </button>
          </div>
          <Button
            type="button"
            variant="brand"
            size="sm"
            disabled={drawerSelectedEps.length === 0}
            onClick={onStartBatchDownload}
            className="min-h-[36px] gap-1.5 px-3 text-xs sm:min-h-0"
          >
            <Download className="size-3.5" />
            <span>
              {t("detail.downloadSelected").replace("{count}", String(drawerSelectedEps.length))}
            </span>
          </Button>
        </div>
      )}
      {relations.length > 0 && (
        <div className="border-b border-foreground/10 p-3">
          <p className="mb-2 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
            <Layers className="size-3.5 text-cerulean" /> {t("watch.allSeasonsRelated")}
          </p>
          <div className="flex max-h-36 flex-col gap-1 overflow-y-auto">
            {relations.map((rel) => (
              <button
                key={rel.id}
                type="button"
                onClick={() => onSwitchAnimeSeason(rel.id)}
                className="flex min-h-[44px] items-center justify-between gap-2 rounded-lg border border-foreground/10 bg-surface/60 px-2.5 py-1.5 text-left text-xs transition hover:border-cerulean/50 hover:bg-surface sm:min-h-0"
              >
                <span className="line-clamp-1 font-medium">{rel.title}</span>
                <span className="shrink-0 text-[10px] font-bold uppercase text-cerulean">
                  {rel.relationType}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="flex-1 overflow-y-auto p-2">
        <ol className="flex flex-col gap-1">
          {drawerEpisodesList.map((item) => {
            const active = item.number === ep;
            const checked = drawerSelectedEps.includes(item.number);
            return (
              <li
                key={item.id}
                className={cn(
                  "flex items-center justify-between gap-2 rounded-lg px-3 py-1.5 transition",
                  drawerBatchMode && checked
                    ? "bg-cerulean/15 ring-1 ring-cerulean/50"
                    : active
                      ? "bg-cerulean/15 ring-1 ring-cerulean/40"
                      : "hover:bg-surface",
                )}
              >
                {drawerBatchMode ? (
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    aria-label={t("detail.selectEpisodeAria").replace("{ep}", String(item.number))}
                    onClick={() => onToggleEp(item.number)}
                    className="flex min-h-[44px] flex-1 items-center gap-2.5 text-left font-display text-sm font-semibold tabular-nums sm:min-h-0"
                  >
                    {checked ? (
                      <CheckSquare className="size-4 shrink-0 text-cerulean" />
                    ) : (
                      <Square className="size-4 shrink-0 text-muted-foreground" />
                    )}
                    <span>
                      {t("detail.episode")} {item.number}
                    </span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => onSwitchEpisode(item.number)}
                      className="flex min-h-[44px] flex-1 items-center gap-2 text-left font-display text-sm font-semibold tabular-nums sm:min-h-0"
                    >
                      {active && <Play className="size-3.5 fill-current text-cerulean" />}
                      <span>{item.number}</span>
                    </button>
                    <DownloadButton
                      item={downloadItem}
                      season={source === "anilist" ? 1 : season}
                      episode={item.number}
                      audio={audio}
                      includeSubtitles={includeSubtitles}
                      anilistId={canonicalAnilistId}
                      variant="icon"
                      compact
                    />
                  </>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </aside>
  );
}

export function MediaEpisodeDrawer({
  id,
  season,
  ep,
  seasons,
  drawerSeason,
  drawerEpisodes,
  includeSubtitles,
  downloadItem,
  onSelectSeason,
  onSwitchEpisode,
  onClose,
}: {
  id: string;
  season: number;
  ep: number;
  seasons: number[];
  drawerSeason: number;
  drawerEpisodes: {
    id: string;
    number: number;
    season?: number | null | undefined;
    title?: string | null | undefined;
  }[];
  includeSubtitles: boolean;
  downloadItem:
    | MediaItem
    | {
        source: Source;
        id: string;
        title: string;
        imdbId?: string | null;
        tmdbId?: string | null;
        mediaType?: "movie" | "tv";
      };
  onSelectSeason: (s: number) => void;
  onSwitchEpisode: (epNum: number, itemSeason: number) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const displayList = drawerEpisodes.length
    ? drawerEpisodes
    : Array.from({ length: Math.max(ep + 5, 12) }, (_, i) => ({
        id: `${id}-${drawerSeason}-${i + 1}`,
        number: i + 1,
        season: drawerSeason,
        title: `Episode ${i + 1}`,
      }));

  return (
    <aside
      aria-label={t("watch.episodeSelector")}
      className="fixed inset-y-0 right-0 z-[55] flex w-80 max-w-full flex-col border-l border-foreground/10 bg-popover/95 shadow-card backdrop-blur-xl"
    >
      <div className="flex items-center justify-between border-b border-foreground/10 px-4 py-3">
        <div>
          <p className="font-display text-sm font-semibold">{t("detail.episodes")}</p>
          <p className="text-xs text-muted-foreground">
            {seasons.length > 1
              ? `${t("detail.season")} ${drawerSeason} · ${drawerEpisodes.length} ${t("watch.episodesLower")}`
              : `${drawerEpisodes.length || ep} ${t("watch.available")}`}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="round"
          className="min-h-[44px] min-w-[44px] sm:size-8 sm:min-h-0 sm:min-w-0"
          aria-label={t("watch.closeEpisodes")}
          onClick={onClose}
        >
          <X className="size-4" />
        </Button>
      </div>
      {seasons.length > 1 && (
        <div className="flex flex-wrap gap-1.5 border-b border-foreground/10 p-3">
          {seasons.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => onSelectSeason(s)}
              className={cn(
                "min-h-[44px] rounded-full border px-3 py-1 text-xs font-semibold transition sm:min-h-0",
                drawerSeason === s
                  ? "border-cerulean bg-brand-gradient text-primary-foreground"
                  : "border-foreground/10 bg-surface text-muted-foreground hover:text-foreground",
              )}
            >
              S{s}
            </button>
          ))}
        </div>
      )}
      <div className="flex-1 overflow-y-auto p-2">
        <ol className="flex flex-col gap-1">
          {displayList.map((item) => {
            const itemSeason = item.season ?? drawerSeason;
            const active = itemSeason === season && item.number === ep;
            const cleaned = item.title?.replace(/^S\d+·E\d+\s*[—–-]\s*/i, "").trim();
            const subLabel =
              cleaned && !new RegExp(`^Episode\\s*${item.number}$`, "i").test(cleaned)
                ? cleaned
                : null;
            return (
              <li
                key={item.id}
                className={cn(
                  "flex items-center justify-between gap-2 rounded-lg px-3 py-1.5 transition",
                  active ? "bg-cerulean/15 ring-1 ring-cerulean/40" : "hover:bg-surface",
                )}
              >
                <button
                  type="button"
                  onClick={() => onSwitchEpisode(item.number, itemSeason)}
                  className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2 text-left font-display text-sm font-semibold tabular-nums sm:min-h-0"
                >
                  {active && <Play className="size-3.5 shrink-0 fill-current text-cerulean" />}
                  <span>{item.number}</span>
                  {subLabel && (
                    <span className="truncate font-sans text-xs font-normal text-muted-foreground">
                      {subLabel}
                    </span>
                  )}
                </button>
                <DownloadButton
                  item={downloadItem}
                  season={itemSeason}
                  episode={item.number}
                  includeSubtitles={includeSubtitles}
                  variant="icon"
                  compact
                />
              </li>
            );
          })}
        </ol>
      </div>
    </aside>
  );
}
