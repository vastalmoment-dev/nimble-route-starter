import { Link } from "@tanstack/react-router";
import {
  Bookmark,
  CheckCircle2,
  Clapperboard,
  Clock,
  Download,
  HardDrive,
  History,
  Loader2,
  Play,
  RefreshCw,
  Smile,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { MediaCard } from "@/components/media/MediaCard";
import { MediaImage } from "@/components/media/MediaImage";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { isAnimeItem } from "@/lib/catalog/anime-bridge";
import { offlineLibrary, useOfflineLibrary } from "@/lib/download/offline-db";
import { downloads, useDownloads } from "@/lib/download/store";
import { getSectionMeta, useT, type TranslationKey } from "@/lib/i18n";
import { formatPlaybackClock, playbackProgress, useContinueWatching } from "@/lib/player/progress";
import { resolvePreferredAnimeAudio, useUserSettings } from "@/lib/settings/store";
import { cn } from "@/lib/utils";
import {
  importFromAniList,
  importFromMyAnimeList,
  loadExternalSyncProfile,
  pushProgressToAniList,
  pushProgressToMyAnimeList,
  saveExternalSyncProfile,
  type ExternalSyncProvider,
} from "@/lib/watchlist/external-sync";
import { useWatchlist, watchlist } from "@/lib/watchlist/store";

export type WatchlistFilter =
  "all" | "history" | "downloads" | "offline" | "anime" | "cartoons" | "movies" | "series";

const FILTERS: { id: WatchlistFilter; labelKey: TranslationKey }[] = [
  { id: "all", labelKey: "watchlist.filterAll" },
  { id: "history", labelKey: "watchlist.filterHistory" },
  { id: "downloads", labelKey: "watchlist.filterDownloads" },
  { id: "offline", labelKey: "watchlist.filterOffline" },
  { id: "anime", labelKey: "watchlist.filterAnime" },
  { id: "cartoons", labelKey: "watchlist.filterCartoons" },
  { id: "movies", labelKey: "watchlist.filterMovies" },
  { id: "series", labelKey: "watchlist.filterSeries" },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  return mb >= 1000 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
}

export function WatchlistPage({ initialTab }: { initialTab?: WatchlistFilter | undefined }) {
  const { lang, t } = useT();
  const entries = useWatchlist();
  const historyEntries = useContinueWatching();
  const settings = useUserSettings();
  const downloadJobs = useDownloads();
  const offlineEntries = useOfflineLibrary();
  const [filter, setFilter] = useState<WatchlistFilter>(initialTab ?? "all");
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncProvider, setSyncProvider] = useState<ExternalSyncProvider>("anilist");
  const [syncUsername, setSyncUsername] = useState("");
  const [syncToken, setSyncToken] = useState("");
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);

  useEffect(() => {
    if (initialTab) setFilter(initialTab);
  }, [initialTab]);

  useEffect(() => {
    const saved = loadExternalSyncProfile();
    if (saved) {
      setSyncProvider(saved.provider);
      setSyncUsername(saved.username);
      setSyncToken(saved.accessToken ?? "");
      setLastSyncedAt(saved.lastSyncedAt ?? null);
    }
  }, []);

  const handleImportSync = async () => {
    setSyncBusy(true);
    setSyncError(null);
    setSyncMessage(null);
    try {
      const res =
        syncProvider === "anilist"
          ? await importFromAniList({ username: syncUsername, accessToken: syncToken })
          : await importFromMyAnimeList({ username: syncUsername, accessToken: syncToken });
      setLastSyncedAt(res.syncedAt);
      setSyncMessage(
        t("watchlist.syncDone")
          .replace("{added}", String(res.added))
          .replace("{updated}", String(res.updated))
          .replace("{pushed}", String(res.pushed)),
      );
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncBusy(false);
    }
  };

  const handlePushSync = async () => {
    setSyncBusy(true);
    setSyncError(null);
    setSyncMessage(null);
    try {
      const res =
        syncProvider === "anilist"
          ? await pushProgressToAniList({ username: syncUsername, accessToken: syncToken })
          : await pushProgressToMyAnimeList({ username: syncUsername, accessToken: syncToken });
      setLastSyncedAt(res.syncedAt);
      setSyncMessage(
        t("watchlist.syncDone")
          .replace("{added}", String(res.added))
          .replace("{updated}", String(res.updated))
          .replace("{pushed}", String(res.pushed)),
      );
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncBusy(false);
    }
  };

  const handleClearSync = () => {
    saveExternalSyncProfile(null);
    setSyncUsername("");
    setSyncToken("");
    setLastSyncedAt(null);
    setSyncMessage(null);
    setSyncError(null);
  };

  const filtered = useMemo(() => {
    const items = entries.map((e) => e.item);
    switch (filter) {
      case "anime":
        return items.filter((i) => i.section === "anime");
      case "cartoons":
        return items.filter((i) => i.section === "cartoons");
      case "movies":
        return items.filter((i) => i.mediaType === "movie");
      case "series":
        return items.filter(
          (i) => i.mediaType !== "movie" && i.section !== "anime" && i.section !== "cartoons",
        );
      default:
        return items;
    }
  }, [entries, filter]);

  const activeJobsCount = downloadJobs.filter(
    (j) => j.status === "queued" || j.status === "resolving" || j.status === "downloading",
  ).length;
  const finishedJobsCount = downloadJobs.length - activeJobsCount;
  const showTabs =
    entries.length > 0 ||
    historyEntries.length > 0 ||
    offlineEntries.length > 0 ||
    downloadJobs.length > 0 ||
    filter === "history" ||
    filter === "downloads" ||
    filter === "offline";
  const totalOfflineBytes = offlineEntries.reduce((sum, e) => sum + e.byteSize, 0);

  return (
    <div className="min-h-screen px-4 pb-16 pt-24 sm:px-8 lg:px-12">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-foreground/5 pb-6">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight sm:text-4xl">
            {filter === "history" ? t("watchlist.filterHistory") : t("watchlist.title")}
          </h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {filter === "history"
              ? historyEntries.length === 0
                ? t("watchlist.historyEmpty")
                : `${historyEntries.length} ${
                    historyEntries.length === 1
                      ? t("watchlist.titleSingular")
                      : t("watchlist.titlePlural")
                  } ${t("watchlist.historyCountSuffix")}`
              : filter === "downloads"
                ? downloadJobs.length === 0
                  ? t("watchlist.downloadsEmpty")
                  : `${activeJobsCount} ${t("watchlist.downloadsActive")} · ${downloadJobs.length} total`
                : filter === "offline"
                  ? offlineEntries.length === 0
                    ? t("watchlist.offlineEmpty")
                    : `${offlineEntries.length} ${t("watchlist.offlineStored")} · ${formatBytes(totalOfflineBytes)}`
                  : entries.length === 0
                    ? t("watchlist.emptySubtitle")
                    : `${entries.length} ${
                        entries.length === 1
                          ? t("watchlist.titleSingular")
                          : t("watchlist.titlePlural")
                      } ${t("watchlist.savedCountSuffix")}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant={syncOpen ? "brand" : "glass"}
            size="sm"
            data-testid="watchlist-sync-toggle"
            aria-expanded={syncOpen}
            onClick={() => setSyncOpen((v) => !v)}
            className="rounded-full px-4 text-xs"
          >
            <RefreshCw className={cn("size-3.5", syncBusy && "animate-spin")} />
            <span>{t("watchlist.syncBtn")}</span>
          </Button>
          {filter === "history"
            ? historyEntries.length > 0 && (
                <Button
                  type="button"
                  variant="glass"
                  size="sm"
                  onClick={() => playbackProgress.clearHistory("all")}
                  className="rounded-full px-4 text-xs text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="size-3.5" />
                  <span>{t("continue.clearHistory")}</span>
                </Button>
              )
            : filter === "downloads"
              ? finishedJobsCount > 0 && (
                  <Button
                    type="button"
                    variant="glass"
                    size="sm"
                    onClick={() => downloads.clearFinished()}
                    className="rounded-full px-4 text-xs text-muted-foreground hover:text-foreground"
                  >
                    <Trash2 className="size-3.5" />
                    <span>{t("watchlist.downloadsClearDone")}</span>
                  </Button>
                )
              : filter === "offline"
                ? offlineEntries.length > 0 && (
                    <Button
                      type="button"
                      variant="glass"
                      size="sm"
                      onClick={() => void offlineLibrary.clear()}
                      className="rounded-full px-4 text-xs text-muted-foreground hover:text-foreground"
                    >
                      <Trash2 className="size-3.5" />
                      <span>{t("watchlist.offlineClear")}</span>
                    </Button>
                  )
                : entries.length > 0 && (
                    <Button
                      type="button"
                      variant="glass"
                      size="sm"
                      onClick={() => watchlist.clear()}
                      className="rounded-full px-4 text-xs text-muted-foreground hover:text-foreground"
                    >
                      <Trash2 className="size-3.5" />
                      <span>{t("watchlist.clear")}</span>
                    </Button>
                  )}
        </div>
      </div>

      {syncOpen && (
        <section
          data-testid="watchlist-sync-panel"
          className="mt-6 rounded-2xl border border-cerulean/25 bg-surface/85 p-5 sm:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-semibold text-foreground">
                {t("watchlist.syncTitle")}
              </h2>
              <p className="mt-1 text-xs text-muted-foreground">{t("watchlist.syncDesc")}</p>
            </div>
            <div className="flex gap-1.5 rounded-full border border-foreground/10 bg-background/70 p-1">
              {(["anilist", "mal"] as ExternalSyncProvider[]).map((prov) => (
                <button
                  key={prov}
                  type="button"
                  aria-pressed={syncProvider === prov}
                  onClick={() => setSyncProvider(prov)}
                  className={cn(
                    "rounded-full px-3 py-1 text-xs font-semibold transition",
                    syncProvider === prov
                      ? "bg-brand-gradient text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {prov === "anilist"
                    ? t("watchlist.syncProviderAniList")
                    : t("watchlist.syncProviderMal")}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-muted-foreground">
                {t("watchlist.syncUsernameLabel")}
              </span>
              <input
                type="text"
                value={syncUsername}
                onChange={(e) => setSyncUsername(e.target.value)}
                placeholder={t("watchlist.syncUsernamePlaceholder")}
                className="w-full rounded-xl border border-foreground/15 bg-background/80 px-3 py-2 text-sm text-foreground outline-none transition focus:border-cerulean"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-muted-foreground">
                {t("watchlist.syncTokenLabel")}
              </span>
              <input
                type="password"
                value={syncToken}
                onChange={(e) => setSyncToken(e.target.value)}
                placeholder={t("watchlist.syncTokenPlaceholder")}
                className="w-full rounded-xl border border-foreground/15 bg-background/80 px-3 py-2 text-sm text-foreground outline-none transition focus:border-cerulean"
              />
            </label>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2.5">
            <Button
              type="button"
              variant="brand"
              size="sm"
              disabled={syncBusy}
              onClick={() => void handleImportSync()}
              className="rounded-full px-4 text-xs"
            >
              <RefreshCw className={cn("size-3.5", syncBusy && "animate-spin")} />
              <span>{syncBusy ? t("watchlist.syncImporting") : t("watchlist.syncImportBtn")}</span>
            </Button>
            {syncToken.trim() && (
              <Button
                type="button"
                variant="glass"
                size="sm"
                disabled={syncBusy}
                onClick={() => void handlePushSync()}
                className="rounded-full px-4 text-xs"
              >
                <span>{t("watchlist.syncPushBtn")}</span>
              </Button>
            )}
            {(syncUsername || syncToken || lastSyncedAt) && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={syncBusy}
                onClick={handleClearSync}
                className="rounded-full px-3 text-xs text-muted-foreground hover:text-destructive"
              >
                <span>{t("watchlist.syncDisconnect")}</span>
              </Button>
            )}
            {lastSyncedAt && (
              <span className="ml-auto text-xs text-muted-foreground">
                {t("watchlist.syncLastAt")}: {new Date(lastSyncedAt).toLocaleTimeString()}
              </span>
            )}
          </div>

          {syncMessage && (
            <p className="mt-3 text-xs font-medium text-emerald-400" role="status">
              {syncMessage}
            </p>
          )}
          {syncError && (
            <p className="mt-3 text-xs font-medium text-destructive" role="alert">
              {syncError}
            </p>
          )}
        </section>
      )}

      {showTabs && (
        <div
          role="tablist"
          aria-label={t("watchlist.filterAria")}
          className="mt-6 flex flex-wrap items-center gap-2"
        >
          {FILTERS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={filter === tab.id}
              onClick={() => setFilter(tab.id)}
              className={cn(
                "inline-flex min-h-[44px] items-center gap-1.5 whitespace-nowrap rounded-full border px-4 py-1.5 text-xs font-semibold transition sm:min-h-0",
                filter === tab.id
                  ? "border-cerulean bg-brand-gradient text-primary-foreground shadow-sm"
                  : "border-foreground/10 bg-surface text-muted-foreground hover:text-foreground",
              )}
            >
              {tab.id === "history" && <History className="size-3.5" />}
              {tab.id === "downloads" && <Download className="size-3.5" />}
              {tab.id === "offline" && <HardDrive className="size-3.5" />}
              <span>{t(tab.labelKey)}</span>
              {tab.id === "history" && historyEntries.length > 0 && (
                <span className="ml-0.5 rounded-full bg-background/25 px-1.5 py-0.5 text-[10px] tabular-nums">
                  {historyEntries.length}
                </span>
              )}
              {tab.id === "downloads" && downloadJobs.length > 0 && (
                <span className="ml-0.5 rounded-full bg-background/25 px-1.5 py-0.5 text-[10px] tabular-nums">
                  {activeJobsCount > 0 ? activeJobsCount : downloadJobs.length}
                </span>
              )}
              {tab.id === "offline" && offlineEntries.length > 0 && (
                <span className="ml-0.5 rounded-full bg-background/25 px-1.5 py-0.5 text-[10px] tabular-nums">
                  {offlineEntries.length}
                </span>
              )}
            </button>
          ))}
        </div>
      )}

      {filter === "history" ? (
        historyEntries.length === 0 ? (
          <div className="mt-12 flex flex-col items-center justify-center rounded-2xl border border-foreground/10 bg-surface/40 px-6 py-16 text-center">
            <div className="flex size-14 items-center justify-center rounded-2xl bg-cerulean/15 text-cerulean">
              <History className="size-7" />
            </div>
            <p className="mt-4 max-w-md text-sm text-muted-foreground">
              {t("watchlist.historyEmpty")}
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <Button asChild variant="brand" size="lg">
                <Link to="/anime">
                  <Sparkles /> {t("watchlist.browseAnime")}
                </Link>
              </Button>
              <Button asChild variant="glass" size="lg">
                <Link to="/hollywood">
                  <Clapperboard /> {t("watchlist.browseMovies")}
                </Link>
              </Button>
            </div>
          </div>
        ) : (
          <ul data-testid="watch-history-tab-list" className="mt-8 space-y-3">
            {historyEntries.map((entry) => {
              const anime = isAnimeItem(entry.item);
              const pct =
                entry.duration > 30 && entry.currentTime > 1
                  ? Math.min(
                      100,
                      Math.max(2, Math.round((entry.currentTime / entry.duration) * 100)),
                    )
                  : null;
              const isSerial = entry.item.mediaType !== "movie";
              const epText = isSerial
                ? entry.item.source !== "anilist" && entry.season > 1
                  ? `S${entry.season}·${lang === "fr" ? "Ép." : "Ep"} ${entry.episode}`
                  : `${lang === "fr" ? "Ép." : "Ep"} ${entry.episode}`
                : t("watch.fullMovie");
              const resumeAudio = anime
                ? resolvePreferredAnimeAudio({
                    lastWatched: {
                      season: entry.season,
                      episode: entry.episode,
                      audio: entry.audio,
                      updatedAt: entry.updatedAt,
                    },
                    settings,
                  })
                : undefined;
              const resumeSearch =
                entry.item.source === "anilist"
                  ? { ep: entry.episode, ...(resumeAudio ? { audio: resumeAudio } : {}) }
                  : entry.item.mediaType === "movie"
                    ? resumeAudio
                      ? { audio: resumeAudio }
                      : {}
                    : {
                        season: entry.season,
                        ep: entry.episode,
                        ...(resumeAudio ? { audio: resumeAudio } : {}),
                      };

              return (
                <li
                  key={entry.item.key}
                  className="flex flex-col gap-4 rounded-2xl border border-foreground/10 bg-surface/60 p-4 transition hover:border-cerulean/35 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3.5">
                    <Link
                      to="/title/$source/$id"
                      params={{ source: entry.item.source, id: entry.item.id }}
                      className="relative h-20 w-14 shrink-0 overflow-hidden rounded-lg bg-background ring-1 ring-foreground/10"
                    >
                      <MediaImage
                        src={entry.item.poster ?? entry.item.posterHd}
                        fallbackSrc={entry.item.backdrop}
                        source={entry.item.source}
                        itemId={entry.item.id}
                        imdbId={entry.item.imdbId}
                        alt={entry.item.title}
                        className="size-full object-cover"
                      />
                    </Link>
                    <div className="min-w-0 flex-1">
                      <Link
                        to="/title/$source/$id"
                        params={{ source: entry.item.source, id: entry.item.id }}
                        className="block truncate font-display text-sm font-semibold text-foreground transition hover:text-cerulean"
                      >
                        {entry.item.title}
                      </Link>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums">
                        <span className={anime ? "font-medium text-genre-anime" : undefined}>
                          {anime
                            ? "Anime"
                            : entry.item.mediaType === "movie"
                              ? lang === "fr"
                                ? "Film"
                                : "Movie"
                              : lang === "fr"
                                ? "Série"
                                : "Series"}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{epText}</span>
                        {entry.audio && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="uppercase">{entry.audio}</span>
                          </>
                        )}
                        {entry.currentTime > 1 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              {formatPlaybackClock(entry.currentTime)}
                              {entry.duration > 1
                                ? ` / ${formatPlaybackClock(entry.duration)}`
                                : ""}
                            </span>
                          </>
                        )}
                        {pct !== null && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-semibold text-cerulean">{pct}%</span>
                          </>
                        )}
                      </div>
                      {pct !== null && (
                        <div className="mt-2 h-1.5 w-full max-w-xs overflow-hidden rounded-full bg-foreground/10">
                          <div
                            className="h-full rounded-full bg-brand-gradient"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      asChild
                      variant="brand"
                      size="sm"
                      className="min-h-10 gap-1.5 rounded-lg px-3.5 text-xs sm:min-h-9"
                    >
                      <Link
                        to="/watch/$source/$id"
                        params={{ source: entry.item.source, id: entry.item.id }}
                        search={resumeSearch}
                      >
                        <Play className="size-3.5 fill-current" />
                        <span>{t("settings.resumeItem")}</span>
                      </Link>
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={t("settings.deleteItemAria").replace("{title}", entry.item.title)}
                      onClick={() =>
                        playbackProgress.removeShowHistory(entry.item.source, entry.item.id)
                      }
                      className="min-h-10 rounded-lg border border-foreground/15 px-3 text-xs text-muted-foreground hover:border-destructive/50 hover:text-destructive sm:min-h-9"
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )
      ) : filter === "downloads" ? (
        downloadJobs.length === 0 ? (
          <div className="mt-12 flex flex-col items-center justify-center rounded-2xl border border-foreground/10 bg-surface/40 px-6 py-16 text-center">
            <div className="flex size-14 items-center justify-center rounded-2xl bg-cerulean/15 text-cerulean">
              <Download className="size-7" />
            </div>
            <p className="mt-4 max-w-md text-sm text-muted-foreground">
              {t("watchlist.downloadsEmpty")}
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <Button asChild variant="brand" size="lg">
                <Link to="/anime">
                  <Sparkles /> {t("watchlist.browseAnime")}
                </Link>
              </Button>
              {offlineEntries.length > 0 && (
                <Button
                  type="button"
                  variant="glass"
                  size="lg"
                  onClick={() => setFilter("offline")}
                >
                  <HardDrive /> {t("watchlist.filterOffline")} ({offlineEntries.length})
                </Button>
              )}
            </div>
          </div>
        ) : (
          <ul data-testid="downloads-tab-list" className="mt-8 space-y-3">
            {downloadJobs.map((job) => {
              const active =
                job.status === "queued" ||
                job.status === "resolving" ||
                job.status === "downloading";
              return (
                <li
                  key={job.id}
                  className="rounded-2xl border border-foreground/10 bg-surface/60 p-4 transition hover:border-cerulean/35"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      {job.status === "queued" && (
                        <Clock className="size-5 shrink-0 text-muted-foreground" />
                      )}
                      {(job.status === "resolving" || job.status === "downloading") && (
                        <Loader2 className="size-5 shrink-0 animate-spin text-cerulean" />
                      )}
                      {job.status === "done" && (
                        <CheckCircle2 className="size-5 shrink-0 text-emerald-400" />
                      )}
                      {(job.status === "error" || job.status === "cancelled") && (
                        <XCircle className="size-5 shrink-0 text-destructive" />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-display text-sm font-semibold">{job.title}</p>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {job.status === "queued" && t("downloads.queued")}
                          {job.status === "resolving" && t("downloads.resolving")}
                          {job.status === "downloading" &&
                            (job.throttled
                              ? `${t("downloads.throttled")} · ${Math.round(job.progress * 100)}%`
                              : job.retrying
                                ? `${t("downloads.retrying")} · ${Math.round(job.progress * 100)}%`
                                : `${t("downloads.saving")} · ${Math.round(job.progress * 100)}%`)}
                          {job.status === "done" && t("downloads.done")}
                          {job.status === "cancelled" && t("downloads.cancelled")}
                          {job.status === "error" && (job.error || "Download failed")}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {job.status === "done" && (
                        <Button
                          type="button"
                          variant="brand"
                          size="sm"
                          onClick={() => setFilter("offline")}
                          className="min-h-9 gap-1.5 rounded-full px-3 text-xs"
                        >
                          <HardDrive className="size-3.5" />
                          <span>{t("downloads.openOffline")}</span>
                        </Button>
                      )}
                      {job.status === "error" && job.fallbackAvailable && (
                        <Button
                          type="button"
                          variant="brand"
                          size="sm"
                          data-testid="downloads-fallback-standard"
                          onClick={() => downloads.fallbackToStandard(job.id)}
                          className="min-h-9 gap-1.5 rounded-full px-3 text-xs"
                        >
                          <Download className="size-3.5" />
                          <span>{t("downloads.fallbackStandard")}</span>
                        </Button>
                      )}
                      {(job.status === "error" || job.status === "cancelled") && (
                        <Button
                          type="button"
                          variant="glass"
                          size="sm"
                          onClick={() => downloads.retry(job.id)}
                          className="min-h-9 gap-1.5 rounded-full px-3 text-xs"
                        >
                          <RefreshCw className="size-3.5" />
                          <span>{t("watchlist.downloadsRetry")}</span>
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={active ? t("downloads.cancelAria") : t("downloads.dismissAria")}
                        onClick={() =>
                          active ? downloads.cancel(job.id) : downloads.dismiss(job.id)
                        }
                        className="min-h-9 rounded-full px-2.5 text-xs text-muted-foreground hover:text-foreground"
                      >
                        <X className="size-4" />
                      </Button>
                    </div>
                  </div>
                  {active && <Progress value={job.progress * 100} className="mt-3 h-1.5" />}
                </li>
              );
            })}
          </ul>
        )
      ) : filter === "offline" ? (
        offlineEntries.length === 0 ? (
          <div className="mt-12 flex flex-col items-center justify-center rounded-2xl border border-foreground/10 bg-surface/40 px-6 py-16 text-center">
            <div className="flex size-14 items-center justify-center rounded-2xl bg-cerulean/15 text-cerulean">
              <HardDrive className="size-7" />
            </div>
            <p className="mt-4 max-w-md text-sm text-muted-foreground">
              {t("watchlist.offlineEmpty")}
            </p>
          </div>
        ) : (
          <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {offlineEntries.map((entry) => {
              const isMovie = entry.mediaType === "movie";
              const epLabel = isMovie
                ? t("watch.fullMovie")
                : entry.source === "anilist" || entry.season <= 1
                  ? `${t("detail.episode")} ${entry.episode}`
                  : `S${entry.season} · E${entry.episode}`;
              const audioLabel =
                entry.lang === "fr"
                  ? entry.audio === "dub"
                    ? "VF"
                    : "VOSTFR"
                  : entry.audio.toUpperCase();
              const isEntryAnime =
                entry.section === "anime" ||
                entry.category === "anime" ||
                entry.source === "anilist";
              const sectionLabel = entry.section
                ? getSectionMeta(entry.section, lang)?.label
                : entry.category && entry.category !== "movie" && entry.category !== "series"
                  ? entry.category.toUpperCase()
                  : null;
              return (
                <div
                  key={entry.id}
                  className="flex gap-4 rounded-2xl border border-foreground/10 bg-surface/60 p-3.5 transition hover:border-cerulean/40"
                >
                  <div className="h-28 w-20 shrink-0 overflow-hidden rounded-xl bg-scrim">
                    <MediaImage
                      src={entry.poster ?? null}
                      source={entry.source}
                      itemId={entry.itemId}
                      className="size-full object-cover"
                    />
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col justify-between gap-2">
                    <div>
                      <p className="line-clamp-1 font-display text-sm font-semibold">
                        {entry.title}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {sectionLabel ? `${sectionLabel} · ` : ""}
                        {epLabel}
                        {isEntryAnime || entry.lang === "fr" ? ` · ${audioLabel}` : ""} ·{" "}
                        {entry.includeSubtitles ? t("watch.plusSubs") : t("watch.noSubs")} ·{" "}
                        {formatBytes(entry.byteSize)}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        asChild
                        variant="brand"
                        size="sm"
                        className="min-h-9 gap-1.5 rounded-full px-3 text-xs"
                      >
                        <Link
                          to="/watch/$source/$id"
                          params={{ source: entry.source, id: entry.itemId }}
                          search={{
                            ep: entry.episode,
                            season: entry.season,
                            audio: entry.audio,
                            offline: entry.id,
                          }}
                        >
                          <Play className="size-3.5 fill-current" />
                          <span>{t("watchlist.playOffline")}</span>
                        </Link>
                      </Button>
                      <Button
                        type="button"
                        variant="glass"
                        size="sm"
                        onClick={() => void offlineLibrary.exportToDevice(entry.id)}
                        className="min-h-9 gap-1.5 rounded-full px-3 text-xs"
                      >
                        <Download className="size-3.5" />
                        <span>{t("watchlist.exportFile")}</span>
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={t("watchlist.removeOffline")}
                        onClick={() => void offlineLibrary.remove(entry.id)}
                        className="min-h-9 rounded-full px-2.5 text-xs text-muted-foreground hover:text-destructive"
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : entries.length === 0 ? (
        <div className="mt-16 flex flex-col items-center justify-center rounded-2xl border border-foreground/10 bg-surface/40 px-6 py-16 text-center">
          <div className="flex size-14 items-center justify-center rounded-2xl bg-cerulean/15 text-cerulean">
            <Bookmark className="size-7" />
          </div>
          <h2 className="mt-5 font-display text-xl font-semibold">{t("watchlist.emptyTitle")}</h2>
          <p className="mt-2 max-w-md text-sm text-muted-foreground">{t("watchlist.emptyBody")}</p>
          <div className="mt-7 flex flex-wrap justify-center gap-3">
            <Button asChild variant="brand" size="lg">
              <Link to="/anime">
                <Sparkles /> {t("watchlist.browseAnime")}
              </Link>
            </Button>
            <Button asChild variant="glass" size="lg">
              <Link to="/cartoons">
                <Smile /> {t("watchlist.browseCartoons")}
              </Link>
            </Button>
            <Button asChild variant="glass" size="lg">
              <Link to="/hollywood">
                <Clapperboard /> {t("watchlist.browseMovies")}
              </Link>
            </Button>
          </div>
        </div>
      ) : filtered.length === 0 ? (
        <div className="mt-12 rounded-2xl border border-foreground/10 bg-surface/40 px-6 py-12 text-center text-sm text-muted-foreground">
          {t("watchlist.noFilterMatch")}
        </div>
      ) : (
        <div className="mt-8 grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {filtered.map((item) => (
            <MediaCard key={item.key} item={item} />
          ))}
        </div>
      )}
    </div>
  );
}
