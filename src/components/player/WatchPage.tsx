import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  HardDrive,
  ListVideo,
  Play,
  RefreshCw,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DownloadButton } from "@/components/media/DownloadButton";
import { LanguageToggle } from "@/components/media/LanguageToggle";
import { ReleaseCountdown } from "@/components/media/ReleaseCountdown";
import { usePlayback } from "@/components/player/PlaybackContext";
import { EmbedPlayerFrame } from "@/components/watch/EmbedPlayerFrame";
import { AnimeEpisodeDrawer, MediaEpisodeDrawer } from "@/components/watch/EpisodeDrawer";
import {
  buildFallbackAnimeServers,
  buildMediaServerLanguageTabs,
  filterMediaServersByLanguage,
  normalizeMediaServers,
  type MediaServerLangGroup,
  type MediaServerOption,
} from "@/components/watch/server-defaults";
import {
  AnimeControlBar,
  EmbedFallbackStrip,
  MediaControlBar,
} from "@/components/watch/ServerSelector";
import {
  EmbedModeSync,
  NativePlayerSlot,
  WatchDiscordPrompt,
  WatchPosterSkeleton,
} from "@/components/watch/WatchStatusViews";
import { Button } from "@/components/ui/button";
import { detailQuery } from "@/lib/catalog";
import {
  isAnimeItem,
  resolveAniListIdForItem,
  resolveAnimeSeasonTarget,
} from "@/lib/catalog/anime-bridge";
import { getReleaseCountdownInfo } from "@/lib/catalog/release-countdown";
import type { Source } from "@/lib/catalog/types";
import { offlineLibrary, type OfflineMediaEntry } from "@/lib/download/offline-db";
import { downloads } from "@/lib/download/store";
import { useT } from "@/lib/i18n";
import { clearPersistedLandscape, usePersistedLandscape } from "@/lib/player/fullscreen";
import { playbackProgress, useShowProgress } from "@/lib/player/progress";
import {
  buildAnimeEmbedFallbacks,
  getAniLastAnimeStream,
  normalizeAnimeServerOption,
  type AnimeServerOption,
} from "@/lib/stream/anilast.functions";
import { customStreamUrl, isDirectVideo } from "@/lib/stream/custom-streams";
import {
  buildMediaEmbedFallbacks,
  getMediaStream,
  prioritizeEmbedsForLanguage,
} from "@/lib/stream/media.functions";
import { preconnectMediaOriginsForItem, preconnectOrigin } from "@/lib/stream/preconnect";
import {
  inferStreamType,
  type AudioOption,
  type ResolvedStream,
  type StreamSource,
} from "@/lib/stream/resolver";
import { resolvePreferredAnimeAudio, userSettings, useUserSettings } from "@/lib/settings/store";
import { cn } from "@/lib/utils";

export const EMBED_FAILOVER_TIMEOUT_MS = 16_000;

export interface WatchPageProps {
  source: Source;
  id: string;
  ep?: number | undefined;
  season?: number | undefined;
  audio?: AudioOption | undefined;
  offlineId?: string | undefined;
}

export function WatchPage({
  source,
  id,
  ep: searchEp,
  season: searchSeason,
  audio: searchAudio,
  offlineId,
}: WatchPageProps) {
  const { lang, setLang, t } = useT();
  const settings = useUserSettings();
  const playback = usePlayback();

  const { last: lastWatched } = useShowProgress(source, id);
  const ep = searchEp ?? lastWatched?.episode ?? 1;
  const season = searchSeason ?? lastWatched?.season ?? 1;
  const audio: AudioOption = resolvePreferredAnimeAudio({
    explicitAudio: searchAudio,
    lastWatched,
    settings,
  });

  const navigate = useNavigate();

  const detail = useQuery(detailQuery(source, id, lang));
  const savedContinueEntry = useMemo(
    () => playbackProgress.getContinueEntry(source, id),
    [source, id],
  );
  const showIdentityKey = `${source}:${id}`;
  const lastResolvedDetailRef = useRef<{
    key: string;
    item: NonNullable<typeof detail.data>;
  } | null>(null);
  if (detail.data) {
    lastResolvedDetailRef.current = { key: showIdentityKey, item: detail.data };
  }
  const resolvedDetailData =
    detail.data ??
    (lastResolvedDetailRef.current?.key === showIdentityKey
      ? lastResolvedDetailRef.current.item
      : undefined);
  const effectiveDetailItem = resolvedDetailData ?? savedContinueEntry?.item;

  const isAnime = source === "anilist" || isAnimeItem(effectiveDetailItem);
  const waitingDetailClassification =
    !offlineId &&
    source !== "anilist" &&
    !isAnime &&
    !resolvedDetailData &&
    detail.isLoading &&
    ((effectiveDetailItem?.genres?.length ?? 0) === 0 ||
      !effectiveDetailItem?.language ||
      effectiveDetailItem?.section === "cartoons");
  const bridgedAnilist = useQuery({
    queryKey: [
      "anime-bridge",
      source,
      id,
      effectiveDetailItem?.imdbId ?? null,
      effectiveDetailItem?.tmdbId ?? null,
      effectiveDetailItem?.title ?? null,
      effectiveDetailItem?.romajiTitle ?? null,
    ],
    queryFn: () =>
      resolveAniListIdForItem({
        source,
        id,
        title: effectiveDetailItem?.title,
        englishTitle: effectiveDetailItem?.englishTitle,
        romajiTitle: effectiveDetailItem?.romajiTitle,
        imdbId: effectiveDetailItem?.imdbId,
        tmdbId:
          effectiveDetailItem?.tmdbId ??
          (source === "tmdb" ? id.replace(/^(movie|tv)-/, "") : null),
      }),
    enabled:
      !offlineId &&
      isAnime &&
      source !== "anilist" &&
      Boolean(
        effectiveDetailItem?.imdbId || effectiveDetailItem?.tmdbId || effectiveDetailItem?.title,
      ),
    staleTime: 1000 * 60 * 60,
  });
  const canonicalAnilistId = source === "anilist" ? id : (bridgedAnilist.data ?? null);
  const useAnimePipeline = source === "anilist" || isAnime;

  const [offlineState, setOfflineState] = useState<{
    loading: boolean;
    entry: OfflineMediaEntry | null;
    videoUrl: string | null;
    subtitleUrl: string | null;
    notFound: boolean;
  }>({
    loading: Boolean(offlineId),
    entry: null,
    videoUrl: null,
    subtitleUrl: null,
    notFound: false,
  });

  useEffect(() => {
    if (!offlineId) {
      setOfflineState({
        loading: false,
        entry: null,
        videoUrl: null,
        subtitleUrl: null,
        notFound: false,
      });
      return;
    }
    let cancelled = false;
    let vUrl: string | null = null;
    let sUrl: string | null = null;
    setOfflineState({
      loading: true,
      entry: null,
      videoUrl: null,
      subtitleUrl: null,
      notFound: false,
    });
    void offlineLibrary.get(offlineId).then((entry) => {
      if (cancelled) return;
      if (!entry) {
        setOfflineState({
          loading: false,
          entry: null,
          videoUrl: null,
          subtitleUrl: null,
          notFound: true,
        });
        return;
      }
      vUrl = URL.createObjectURL(entry.videoBlob);
      if (entry.subtitleVtt) {
        sUrl = URL.createObjectURL(
          new Blob([entry.subtitleVtt], { type: "text/vtt; charset=utf-8" }),
        );
      }
      setOfflineState({
        loading: false,
        entry,
        videoUrl: vUrl,
        subtitleUrl: sUrl,
        notFound: false,
      });
    });
    return () => {
      cancelled = true;
      if (vUrl) URL.revokeObjectURL(vUrl);
      if (sUrl) URL.revokeObjectURL(sUrl);
    };
  }, [offlineId]);

  const [playerMode, setPlayerMode] = useState<"native" | "embed">("native");
  const [selectedSourceIndex, setSelectedSourceIndex] = useState(0);
  const [selectedServerId, setSelectedServerId] = useState<string>("auto");
  const [mediaLangGroup, setMediaLangGroup] = useState<MediaServerLangGroup>("all");
  const [failedServerIds, setFailedServerIds] = useState<string[]>([]);
  const [embedIndex, setEmbedIndex] = useState(0);
  const [failedEmbedUrls, setFailedEmbedUrls] = useState<string[]>([]);
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const [autoSwitchNote, setAutoSwitchNote] = useState<string | null>(null);
  const [episodesOpen, setEpisodesOpen] = useState(false);
  const [includeSubtitles, setIncludeSubtitles] = useState(() => settings.downloadIncludeSubtitles);

  useEffect(() => {
    setIncludeSubtitles(settings.downloadIncludeSubtitles);
  }, [settings.downloadIncludeSubtitles]);
  const [drawerSeason, setDrawerSeason] = useState(season);
  const [drawerBatchMode, setDrawerBatchMode] = useState(false);
  const [drawerSelectedEps, setDrawerSelectedEps] = useState<number[]>([]);

  const epKey = `${source}:${id}:s${season}:e${ep}`;
  const activeEpKeyRef = useRef(epKey);
  activeEpKeyRef.current = epKey;

  const persistedLandscapeState = usePersistedLandscape("watch");
  const persistedCssLandscape = persistedLandscapeState.cssLandscapeForced;
  const persistedLandscape =
    persistedLandscapeState.manualOrientation === "landscape" ||
    persistedLandscapeState.pseudoFullscreen ||
    persistedLandscapeState.cssLandscapeForced;

  useEffect(() => {
    return () => {
      clearPersistedLandscape("watch");
    };
  }, []);

  const liveProgressRef = useRef<{ epKey: string; time: number; duration: number }>({
    epKey,
    time: 0,
    duration: 0,
  });
  const carryOverRef = useRef<{ epKey: string; time: number } | null>(null);
  const forceFreshStartEpKeyRef = useRef<string | null>(null);
  const autoSwitchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeEmbedTargetRef = useRef<{
    url: string | null;
    pool: { label: string; url: string; available?: boolean }[];
  }>({ url: null, pool: [] });
  const activeServerAdvanceRef = useRef<(() => boolean) | null>(null);

  const [resumeState, setResumeState] = useState<{ epKey: string; time: number }>(() => {
    const saved = playbackProgress.get(source, id, season, ep);
    return { epKey, time: saved?.currentTime ?? 0 };
  });

  if (liveProgressRef.current.epKey !== epKey) {
    const carry =
      carryOverRef.current && carryOverRef.current.epKey === epKey
        ? carryOverRef.current.time
        : null;
    const isFreshStart = forceFreshStartEpKeyRef.current === epKey;
    const savedForNewEp =
      carry === null && !isFreshStart ? playbackProgress.get(source, id, season, ep) : null;
    const resetTime = carry ?? (isFreshStart ? 0 : (savedForNewEp?.currentTime ?? 0));
    liveProgressRef.current = {
      epKey,
      time: resetTime,
      duration: savedForNewEp?.duration ?? 0,
    };
  }

  const effectiveResumeTime =
    forceFreshStartEpKeyRef.current === epKey
      ? 0
      : resumeState.epKey === epKey
        ? resumeState.time
        : (playbackProgress.get(source, id, season, ep)?.currentTime ?? 0);
  const activeLiveTime =
    forceFreshStartEpKeyRef.current === epKey
      ? 0
      : liveProgressRef.current.epKey === epKey
        ? liveProgressRef.current.time
        : 0;
  const initialEpisodeTime = Math.max(effectiveResumeTime, activeLiveTime);

  useEffect(() => {
    setDrawerSeason(season);
  }, [season]);

  const prevEpKeyRef = useRef<string>(epKey);
  const trackKey = `${epKey}:${lang}:${audio}`;
  const prevTrackKeyRef = useRef<string>(trackKey);

  useEffect(() => {
    if (playback?.session && !playback.session.sessionKey.startsWith(`${epKey}:`)) {
      playback.stop();
    }
    if (prevTrackKeyRef.current !== trackKey) {
      prevTrackKeyRef.current = trackKey;
      playback?.stop();
    }
  }, [playback, epKey, trackKey]);

  useEffect(() => {
    const sameEpisode = prevEpKeyRef.current === epKey;
    prevEpKeyRef.current = epKey;
    setPlayerMode("native");
    setSelectedSourceIndex(0);
    setSelectedServerId("auto");
    setMediaLangGroup("all");
    setFailedServerIds([]);
    setEmbedIndex(0);
    setFailedEmbedUrls([]);
    setIframeLoaded(false);
    setAutoSwitchNote(null);
    if (forceFreshStartEpKeyRef.current === epKey) {
      forceFreshStartEpKeyRef.current = null;
      carryOverRef.current = null;
      liveProgressRef.current = { epKey, time: 0, duration: 0 };
      setResumeState({ epKey, time: 0 });
      return;
    }
    if (carryOverRef.current && carryOverRef.current.epKey === epKey) {
      const carryTime = carryOverRef.current.time;
      liveProgressRef.current = {
        epKey,
        time: carryTime,
        duration: liveProgressRef.current.duration,
      };
      setResumeState({ epKey, time: carryTime });
      carryOverRef.current = null;
      return;
    }
    const saved = playbackProgress.get(source, id, season, ep);
    if (sameEpisode) {
      const keepTime = Math.max(
        liveProgressRef.current.epKey === epKey ? liveProgressRef.current.time : 0,
        saved?.currentTime ?? 0,
      );
      const keepDur =
        (liveProgressRef.current.epKey === epKey ? liveProgressRef.current.duration : 0) ||
        saved?.duration ||
        0;
      liveProgressRef.current = { epKey, time: keepTime, duration: keepDur };
      setResumeState({ epKey, time: keepTime });
      return;
    }
    const t = saved?.currentTime ?? 0;
    liveProgressRef.current = { epKey, time: t, duration: saved?.duration ?? 0 };
    setResumeState({ epKey, time: t });
  }, [source, id, season, ep, epKey, audio, lang]);

  useEffect(() => {
    setDrawerBatchMode(false);
    setDrawerSelectedEps([]);
  }, [source, id]);

  const detailItemRef = useRef(effectiveDetailItem);
  detailItemRef.current = effectiveDetailItem;

  const handleTimeProgress = useCallback(
    (currentTime: number, duration: number) => {
      const isCurrentEpisode = activeEpKeyRef.current === epKey;
      if (isCurrentEpisode) {
        if (currentTime > 0.5 && forceFreshStartEpKeyRef.current === epKey) {
          forceFreshStartEpKeyRef.current = null;
        }
        liveProgressRef.current = { epKey, time: currentTime, duration };
      }
      playbackProgress.save({
        source,
        id,
        season,
        episode: ep,
        currentTime,
        duration,
        audio: isAnime ? audio : undefined,
        item: detailItemRef.current,
        suppressLastWatched: !isCurrentEpisode,
      });
    },
    [source, id, season, ep, epKey, audio, isAnime],
  );

  // Record show/episode in Continue Watching as soon as metadata resolves (covers iframe embeds too!)
  useEffect(() => {
    if (!effectiveDetailItem) return;
    const saved = playbackProgress.get(source, id, season, ep);
    const liveTime = liveProgressRef.current.epKey === epKey ? liveProgressRef.current.time : 0;
    const liveDur = liveProgressRef.current.epKey === epKey ? liveProgressRef.current.duration : 0;
    playbackProgress.save({
      source,
      id,
      season,
      episode: ep,
      currentTime: saved?.currentTime ?? liveTime,
      duration: saved?.duration ?? liveDur,
      audio: isAnime ? audio : undefined,
      item: effectiveDetailItem,
    });
  }, [source, id, season, ep, epKey, audio, isAnime, effectiveDetailItem]);

  useEffect(() => {
    const flush = (unmounting = false) => {
      if (liveProgressRef.current.epKey !== epKey) return;
      const { time, duration } = liveProgressRef.current;
      if (time > 0.5) {
        playbackProgress.save({
          source,
          id,
          season,
          episode: ep,
          currentTime: time,
          duration,
          audio: isAnime ? audio : undefined,
          item: detailItemRef.current,
          suppressLastWatched: unmounting && activeEpKeyRef.current !== epKey,
        });
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flush(false);
    };
    const onWindowFlush = () => flush(false);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("blur", onWindowFlush);
    window.addEventListener("beforeunload", onWindowFlush);
    window.addEventListener("pagehide", onWindowFlush);
    return () => {
      flush(true);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("blur", onWindowFlush);
      window.removeEventListener("beforeunload", onWindowFlush);
      window.removeEventListener("pagehide", onWindowFlush);
    };
  }, [source, id, season, ep, epKey, audio, isAnime]);

  useEffect(() => {
    if (detail.data) {
      preconnectMediaOriginsForItem(detail.data);
    }
  }, [detail.data]);

  const title = effectiveDetailItem?.title ?? "";
  const streamUrl = effectiveDetailItem
    ? customStreamUrl(effectiveDetailItem.key, effectiveDetailItem.videoStreamUrl)
    : null;

  useEffect(() => {
    if (streamUrl) preconnectOrigin(streamUrl);
  }, [streamUrl]);

  const continuousEp = useMemo(() => {
    if (source === "anilist" || season <= 1) return ep;
    const allEps = resolvedDetailData?.episodes ?? [];
    const earlierCount = allEps.filter((e) => (e.season ?? 1) < season).length;
    return earlierCount > 0 ? earlierCount + ep : ep;
  }, [source, season, ep, resolvedDetailData?.episodes]);

  const needsSeasonTarget =
    !offlineId &&
    useAnimePipeline &&
    Boolean(canonicalAnilistId) &&
    !(detail.isLoading && !effectiveDetailItem) &&
    source !== "anilist" &&
    season > 1 &&
    effectiveDetailItem?.mediaType !== "movie";

  const animeSeasonTarget = useQuery({
    queryKey: [
      "anime-season-target",
      source,
      id,
      canonicalAnilistId,
      season,
      ep,
      effectiveDetailItem?.mediaType ?? null,
      continuousEp,
    ],
    queryFn: () =>
      resolveAnimeSeasonTarget({
        source,
        canonicalAnilistId: canonicalAnilistId!,
        season,
        episode: ep,
        mediaType: effectiveDetailItem?.mediaType,
        malId: effectiveDetailItem?.malId,
        title: effectiveDetailItem?.title,
        englishTitle: effectiveDetailItem?.englishTitle,
        romajiTitle: effectiveDetailItem?.romajiTitle,
        continuousEpisode: continuousEp,
      }),
    enabled: needsSeasonTarget,
    staleTime: 1000 * 60 * 5,
  });

  const targetAnilistId = needsSeasonTarget
    ? (animeSeasonTarget.data?.anilistId ?? canonicalAnilistId)
    : canonicalAnilistId;
  const targetMalId = needsSeasonTarget
    ? (animeSeasonTarget.data?.malId ?? effectiveDetailItem?.malId ?? null)
    : (effectiveDetailItem?.malId ?? null);
  const animeEpNumber = needsSeasonTarget ? (animeSeasonTarget.data?.episode ?? ep) : ep;
  const targetAnimeTitle = needsSeasonTarget
    ? (animeSeasonTarget.data?.title ?? effectiveDetailItem?.title ?? null)
    : (effectiveDetailItem?.title ?? null);
  const waitingForSeasonTarget = needsSeasonTarget && animeSeasonTarget.isPending;

  const aniStream = useQuery({
    queryKey: [
      "anime-stream",
      targetAnilistId,
      targetMalId,
      season,
      animeEpNumber,
      continuousEp,
      audio,
      lang,
      effectiveDetailItem?.mediaType ?? null,
      effectiveDetailItem?.title ?? null,
      effectiveDetailItem?.synonyms?.join("|") ?? null,
    ],
    queryFn: () =>
      getAniLastAnimeStream({
        data: {
          anilistId: targetAnilistId ?? null,
          malId: targetMalId,
          ...(source !== "anilist" && season > 1 ? { season } : {}),
          ...(source !== "anilist" && season > 1 && continuousEp > animeEpNumber
            ? { continuousEpisode: continuousEp }
            : {}),
          episode: animeEpNumber,
          audio,
          lang,
          isMovie: effectiveDetailItem?.mediaType === "movie",
          title: targetAnimeTitle,
          englishTitle: needsSeasonTarget
            ? (animeSeasonTarget.data?.englishTitle ?? null)
            : (effectiveDetailItem?.englishTitle ?? null),
          romajiTitle: needsSeasonTarget
            ? (animeSeasonTarget.data?.romajiTitle ?? null)
            : (effectiveDetailItem?.romajiTitle ?? null),
          synonyms: effectiveDetailItem?.synonyms ?? null,
        },
      }),
    enabled:
      !offlineId &&
      useAnimePipeline &&
      !(source !== "anilist" && bridgedAnilist.isPending) &&
      !waitingForSeasonTarget &&
      !(detail.isLoading && !effectiveDetailItem) &&
      !streamUrl &&
      Boolean(
        targetAnilistId ||
        effectiveDetailItem?.title ||
        effectiveDetailItem?.englishTitle ||
        effectiveDetailItem?.romajiTitle,
      ),
    staleTime: 1000 * 60 * 5,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const advanceEmbedServer = useCallback(
    (badUrl: string, pool: { label: string; url: string }[]) => {
      const nextFailed = failedEmbedUrls.includes(badUrl)
        ? failedEmbedUrls
        : [...failedEmbedUrls, badUrl];
      const remaining = pool.filter((item) => !nextFailed.includes(item.url));
      setFailedEmbedUrls(nextFailed);
      setEmbedIndex(0);
      setIframeLoaded(false);
      if (remaining[0]) {
        const msg = t("watch.switchingServer").replace("{server}", remaining[0].label);
        setAutoSwitchNote(msg);
        if (autoSwitchTimerRef.current) clearTimeout(autoSwitchTimerRef.current);
        autoSwitchTimerRef.current = setTimeout(() => setAutoSwitchNote(null), 3500);
        return;
      }
      // All mirrors on the current server failed -> advance automatically to the next backup server in dropdown.
      activeServerAdvanceRef.current?.();
    },
    [failedEmbedUrls, t],
  );

  const switchToEmbedMode = useCallback(() => {
    setEmbedIndex(0);
    setIframeLoaded(false);
    setPlayerMode("embed");
  }, []);

  // Anime audio/subtitle mode initialization when stream resolves.
  useEffect(() => {
    if (!useAnimePipeline || !aniStream.data) return;
    if (audio === "dub") {
      if (
        aniStream.data.dubNotAvailable ||
        (!aniStream.data.ok &&
          !aniStream.data.streamUrl &&
          !(aniStream.data.isFrenchAudio && aniStream.data.embedUrl))
      ) {
        setPlayerMode("native");
        return;
      }
      setPlayerMode(aniStream.data.ok && aniStream.data.streamUrl ? "native" : "embed");
      return;
    }
    if (lang === "fr") {
      if (
        audio === "sub" &&
        !aniStream.data.hasFrenchSubtitles &&
        (aniStream.data.embedFallbacks?.length ?? 0) > 0 &&
        !(
          aniStream.data.ok &&
          aniStream.data.streamUrl &&
          aniStream.data.sources?.some((s) => s.label.includes("VOSTFR"))
        )
      ) {
        setPlayerMode("embed");
      } else if (aniStream.data.ok && aniStream.data.streamUrl) {
        setPlayerMode("native");
      } else {
        setPlayerMode("embed");
      }
      return;
    }
    if (aniStream.data.ok && aniStream.data.streamUrl) {
      setPlayerMode("native");
    } else {
      setPlayerMode("embed");
    }
  }, [useAnimePipeline, lang, audio, aniStream.data]);

  const inferredMediaType: "movie" | "tv" =
    effectiveDetailItem?.mediaType ??
    savedContinueEntry?.item.mediaType ??
    (source === "tvmaze" || id.startsWith("series-") || id.startsWith("tv-") ? "tv" : "movie");
  const rawImdb =
    effectiveDetailItem?.imdbId ??
    savedContinueEntry?.item.imdbId ??
    id.match(/(tt\d{5,10})/)?.[1] ??
    null;
  const rawTmdb =
    effectiveDetailItem?.tmdbId ??
    savedContinueEntry?.item.tmdbId ??
    (source === "tmdb" ? id.replace(/^(movie|tv)-/, "") : null);

  const rawTvmaze = source === "tvmaze" && /^\d{1,10}$/.test(id) ? id : null;

  const mediaStream = useQuery({
    queryKey: [
      "media-stream",
      source,
      id,
      inferredMediaType,
      season,
      ep,
      rawImdb,
      rawTmdb,
      rawTvmaze,
      effectiveDetailItem?.title ?? null,
      effectiveDetailItem?.year ?? null,
      effectiveDetailItem?.section ?? null,
      lang,
    ],
    queryFn: () =>
      getMediaStream({
        data: {
          mediaType: inferredMediaType,
          imdbId: rawImdb,
          tmdbId: rawTmdb,
          tvmazeId: rawTvmaze,
          title: effectiveDetailItem?.title ?? null,
          year: effectiveDetailItem?.year ?? null,
          section: effectiveDetailItem?.section ?? null,
          season: inferredMediaType === "movie" ? 1 : season,
          episode: inferredMediaType === "movie" ? 1 : ep,
          lang,
        },
      }),
    enabled:
      !offlineId &&
      !useAnimePipeline &&
      !waitingDetailClassification &&
      !(detail.isLoading && !effectiveDetailItem) &&
      !streamUrl &&
      Boolean(rawImdb || rawTmdb || rawTvmaze || effectiveDetailItem?.title),
    staleTime: 1000 * 60 * 5,
    refetchOnWindowFocus: false,
    retry: false,
  });

  // Non-anime routing: switch to French server only when lang=fr & native lacks FR audio
  // AND the server returned a verified French VF/VOSTFR embed (avoiding blind wrapper fallback over working VOSTFR native streams),
  // otherwise use native player when playable, or fall back cleanly to embed mode so watchdog failover runs.
  useEffect(() => {
    if (useAnimePipeline || !mediaStream.data) return;
    const hasNativeFrSub =
      lang === "fr" &&
      (mediaStream.data.subtitles?.some(
        (tr) =>
          /^(fr|fre|fra)\b/i.test(tr.lang.trim()) ||
          /\b(french|fran[cç]ais|vostfr)\b/i.test(`${tr.lang} ${tr.label}`),
      ) ??
        false);
    const hasVerifiedDirectVfEmbed =
      mediaStream.data.embedFallbacks?.some(
        (fb) =>
          fb.available !== false &&
          /\bvf\b/i.test(fb.label) &&
          !/vf\/vostfr/i.test(fb.label) &&
          !/frembed\.(?:one|com|pics)\//i.test(fb.url),
      ) ?? false;
    const hasAnyWorkingVfEmbed =
      mediaStream.data.embedFallbacks?.some(
        (fb) => fb.available !== false && fb.label.includes("VF"),
      ) ?? false;
    if (
      lang === "fr" &&
      !mediaStream.data.hasFrenchAudio &&
      (hasVerifiedDirectVfEmbed || (!hasNativeFrSub && hasAnyWorkingVfEmbed))
    ) {
      setPlayerMode("embed");
    } else if (mediaStream.data.ok && mediaStream.data.streamUrl) {
      setPlayerMode("native");
    } else {
      setPlayerMode("embed");
    }
  }, [useAnimePipeline, lang, mediaStream.data]);

  // Watchdog: give each embed server at least 16s to load before auto-advancing to backup.
  useEffect(() => {
    if (playerMode !== "embed" || iframeLoaded) return;
    const { url, pool } = activeEmbedTargetRef.current;
    if (!url || pool.length <= 1) return;
    const timer = setTimeout(() => {
      advanceEmbedServer(url, pool);
    }, EMBED_FAILOVER_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [
    playerMode,
    iframeLoaded,
    selectedServerId,
    embedIndex,
    failedEmbedUrls.length,
    aniStream.data,
    mediaStream.data,
    advanceEmbedServer,
  ]);

  // Also listen for explicit player/sandbox error events posted from the active embed iframe origin.
  useEffect(() => {
    if (playerMode !== "embed") return;
    const onMessage = (event: MessageEvent) => {
      const { url, pool } = activeEmbedTargetRef.current;
      if (!url || pool.length <= 1) return;
      try {
        if (event.origin !== new URL(url).origin) return;
      } catch {
        return;
      }
      const raw = typeof event.data === "string" ? event.data : JSON.stringify(event.data ?? "");
      if (
        /"(?:event|type)"\s*:\s*"(?:error|PLAYER_ERROR|sandbox)"|"fatal"\s*:\s*true|disable\s*sandbox|sandbox\s*not\s*allowed/i.test(
          raw,
        )
      ) {
        advanceEmbedServer(url, pool);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [playerMode, advanceEmbedServer]);

  const goBack = () => {
    const { epKey: liveEpKey, time, duration } = liveProgressRef.current;
    if (liveEpKey === epKey && (time > 0.5 || detailItemRef.current)) {
      playbackProgress.save({
        source,
        id,
        season,
        episode: ep,
        currentTime: time,
        duration,
        audio: isAnime ? audio : undefined,
        item: detailItemRef.current,
      });
    }
    void navigate({
      to: "/title/$source/$id",
      params: { source, id },
      search: {
        ...(season > 1 ? { season } : {}),
        ...(isAnime ? { audio } : {}),
      },
      replace: true,
    });
  };

  const switchEpisode = (
    nextEp: number,
    nextSeason = season,
    options?: { freshStart?: boolean },
  ) => {
    setEpisodesOpen(false);
    if (options?.freshStart) {
      const nextEpKey = `${source}:${id}:s${nextSeason}:e${nextEp}`;
      forceFreshStartEpKeyRef.current = nextEpKey;
      carryOverRef.current = null;
      playbackProgress.resetEpisode(source, id, nextSeason, nextEp);
    }
    void navigate({
      to: "/watch/$source/$id",
      params: { source, id },
      search: isAnime
        ? source !== "anilist" && nextSeason > 1
          ? { season: nextSeason, ep: nextEp, audio }
          : { ep: nextEp, audio }
        : { season: nextSeason, ep: nextEp },
      replace: true,
    });
  };

  const switchAnimeSeason = (nextId: string) => {
    setEpisodesOpen(false);
    const nextEpKey = `anilist:${nextId}:s1:e1`;
    forceFreshStartEpKeyRef.current = nextEpKey;
    carryOverRef.current = null;
    playbackProgress.resetEpisode("anilist", nextId, 1, 1);
    void navigate({
      to: "/watch/$source/$id",
      params: { source: "anilist", id: nextId },
      search: { ep: 1, audio },
      replace: true,
    });
  };

  const switchAudio = (nextAudio: AudioOption) => {
    if (nextAudio === audio) return;
    const { time, duration } = liveProgressRef.current;
    carryOverRef.current = { epKey, time };
    if (time > 0.5 || detailItemRef.current) {
      playbackProgress.save({
        source,
        id,
        season,
        episode: ep,
        currentTime: time,
        duration,
        audio: nextAudio,
        item: detailItemRef.current,
      });
    }
    void navigate({
      to: "/watch/$source/$id",
      params: { source, id },
      search: {
        ...(source !== "anilist" && season > 1 ? { season } : {}),
        ep,
        audio: nextAudio,
      },
      replace: true,
    });
  };

  const switchLanguageTrack = (nextLang: "en" | "fr", nextAudio: AudioOption) => {
    if (nextLang === lang && nextAudio === audio) return;
    const { time, duration } = liveProgressRef.current;
    carryOverRef.current = { epKey, time };
    if (time > 0.5 || detailItemRef.current) {
      playbackProgress.save({
        source,
        id,
        season,
        episode: ep,
        currentTime: time,
        duration,
        audio: nextAudio,
        item: detailItemRef.current,
      });
    }
    setSelectedServerId("auto");
    setFailedServerIds([]);
    setFailedEmbedUrls([]);
    setEmbedIndex(0);
    setIframeLoaded(false);
    setAutoSwitchNote(null);
    if (nextLang !== lang) {
      setLang(nextLang);
    }
    if (nextAudio !== audio) {
      void navigate({
        to: "/watch/$source/$id",
        params: { source, id },
        search: {
          ...(source !== "anilist" && season > 1 ? { season } : {}),
          ep,
          audio: nextAudio,
        },
        replace: true,
      });
    }
  };

  const watchHref = `/watch/${source}/${id}?ep=${ep}${source !== "anilist" && season > 1 ? `&season=${season}` : ""}${isAnime ? `&audio=${audio}` : ""}${offlineId ? `&offline=${encodeURIComponent(offlineId)}` : ""}`;
  const watchTarget = {
    source,
    id,
    search: {
      ep,
      ...(source !== "anilist" && season > 1 ? { season } : {}),
      ...(isAnime ? { audio } : {}),
      ...(offlineId ? { offline: offlineId } : {}),
    },
  };

  if (offlineId) {
    if (offlineState.loading) {
      return (
        <div className="fixed inset-0 z-50 flex flex-col bg-scrim">
          <div className="flex-1">
            <WatchPosterSkeleton poster={detail.data?.backdrop ?? detail.data?.poster ?? null} />
          </div>
          <WatchDiscordPrompt />
        </div>
      );
    }
    if (offlineState.notFound || !offlineState.entry || !offlineState.videoUrl) {
      return (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-scrim px-6 text-center">
          <HardDrive className="size-10 text-muted-foreground" />
          <p className="font-display text-xl font-semibold">{t("watch.offlineUnavailable")}</p>
          <Button variant="glass" size="xl" onClick={goBack}>
            {t("common.goBack")}
          </Button>
        </div>
      );
    }
    const offEntry = offlineState.entry;
    const isOffMovie = offEntry.mediaType === "movie";
    const offSubLabel = isOffMovie
      ? t("watch.fullMovie")
      : `${offEntry.season > 1 ? `S${offEntry.season} · ` : ""}${t("detail.episode")} ${offEntry.episode}`;
    return (
      <div className="fixed inset-0 z-50 flex flex-col bg-scrim">
        <div className="relative min-h-0 flex-1">
          <NativePlayerSlot
            session={{
              sessionKey: `${epKey}:offline:${offEntry.id}`,
              watchHref,
              watchTarget,
              stream: {
                url: offlineState.videoUrl,
                type: "mp4",
                provider: "SHADOW Offline",
                isDemo: false,
                ...(offlineState.subtitleUrl
                  ? {
                      subtitles: [
                        {
                          url: offlineState.subtitleUrl,
                          lang: offEntry.lang,
                          label: offEntry.lang === "fr" ? "Français" : "English",
                        },
                      ],
                    }
                  : {}),
              },
              title: offEntry.title || title,
              subtitle: `${offSubLabel} · ${t("watch.offlineBadge")}`,
              poster: offEntry.poster ?? detail.data?.backdrop ?? detail.data?.poster ?? null,
              initialTime: initialEpisodeTime,
              persistLandscapeScope: "watch",
              preferSubtitles: Boolean(offlineState.subtitleUrl),
              preferredAudioLang:
                offEntry.audio === "dub" ? (offEntry.lang === "fr" ? "fr" : "en") : "ja",
              topRight: (
                <span className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-emerald-400/30 bg-scrim/80 px-3 py-1 text-xs font-semibold text-foreground backdrop-blur-md">
                  <HardDrive className="size-3.5 text-emerald-400" />
                  <span>{t("watch.offlineBadge")}</span>
                </span>
              ),
            }}
            callbacks={{
              onTimeProgress: handleTimeProgress,
              onBack: goBack,
            }}
          />
        </div>
        <WatchDiscordPrompt />
      </div>
    );
  }

  if (streamUrl && isDirectVideo(streamUrl)) {
    const isCustomMovie = inferredMediaType === "movie";
    const directDownloadItem = effectiveDetailItem ?? {
      source,
      id,
      title: title || "SHADOW Video",
      mediaType: inferredMediaType,
      imdbId: rawImdb,
      tmdbId: rawTmdb,
    };
    const directResolvedStream: ResolvedStream = {
      url: streamUrl,
      type: inferStreamType(streamUrl),
      provider: "SHADOW Stream",
      isDemo: false,
      subtitles: [],
    };
    const customServers = normalizeMediaServers({
      fallbackStreamUrl: streamUrl,
      fallbackStreamType: inferStreamType(streamUrl),
      defaultProvider: "SHADOW Stream",
      siteLang: lang,
      section: effectiveDetailItem?.section,
      titleLang: effectiveDetailItem?.language,
    });
    return (
      <div className="fixed inset-0 z-50 flex flex-col overflow-y-auto overflow-x-hidden bg-scrim">
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-foreground/10 bg-scrim/95 px-2.5 py-2 backdrop-blur-md sm:gap-3 sm:px-5 sm:py-3">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <Button
              variant="glass"
              size="round"
              className="min-h-[44px] min-w-[44px] shrink-0 sm:size-10 sm:min-h-0 sm:min-w-0"
              aria-label={t("common.back")}
              onClick={goBack}
            >
              <ArrowLeft className="size-5" />
            </Button>
            <div className="min-w-0">
              <p className="truncate font-display text-sm font-semibold sm:text-lg">
                {title || ""}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {isCustomMovie
                  ? `${t("watch.fullMovie")}${lang === "fr" ? " · FR" : ""}`
                  : `${t("detail.season")} ${season} · ${t("detail.episode")} ${ep}`}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2">
            <LanguageToggle compact />
          </div>
        </header>
        <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col items-center justify-center gap-3 px-2 py-3 sm:px-4 sm:py-4">
          <div
            data-testid="media-player-stage"
            data-landscape={persistedLandscape ? "true" : undefined}
            className="relative flex aspect-video w-full flex-col overflow-hidden rounded-xl border border-foreground/10 bg-black shadow-card"
          >
            <NativePlayerSlot
              session={{
                sessionKey: `${epKey}:direct`,
                watchHref,
                watchTarget,
                hideTopBar: true,
                stream: directResolvedStream,
                title,
                poster: effectiveDetailItem?.backdrop ?? effectiveDetailItem?.poster ?? null,
                initialTime: initialEpisodeTime,
                persistLandscapeScope: "watch",
                preferredAudioLang: lang,
              }}
              callbacks={{
                onTimeProgress: handleTimeProgress,
                onBack: goBack,
              }}
            />
          </div>
          <MediaControlBar
            languageTabs={buildMediaServerLanguageTabs(customServers, lang)}
            selectedLangGroup="all"
            onSelectLangGroup={() => {}}
            effectiveAutoServer
            activeServer={customServers[0] ?? null}
            filteredServers={customServers}
            onSelectAuto={() => {}}
            onSelectServer={() => {}}
            includeSubtitles={includeSubtitles}
            onToggleIncludeSubtitles={() => {
              const next = !includeSubtitles;
              setIncludeSubtitles(next);
              userSettings.update({ downloadIncludeSubtitles: next });
            }}
            downloadItem={directDownloadItem}
            season={isCustomMovie ? 1 : season}
            ep={isCustomMovie ? 1 : ep}
            activePreferredStream={directResolvedStream}
            downloadServerId={customServers[0]?.id}
            downloadServerLabel={customServers[0]?.displayLabel}
            mediaDownloadAvailable
          />
        </main>
        <WatchDiscordPrompt />
      </div>
    );
  }

  if (useAnimePipeline && !streamUrl) {
    const allEpisodes = [...(resolvedDetailData?.episodes ?? [])].sort(
      (a, b) => (a.season ?? 1) - (b.season ?? 1) || a.number - b.number,
    );
    const episodes =
      source !== "anilist" && allEpisodes.some((e) => (e.season ?? 1) === season)
        ? allEpisodes.filter((e) => (e.season ?? 1) === season)
        : allEpisodes;
    const relations = resolvedDetailData?.relations ?? [];
    const currentEp = episodes.find((e) => e.number === ep);
    const hasPrev = ep > 1;
    const nextSequel = relations.find(
      (r) =>
        r.mediaType !== "movie" &&
        r.status !== "not yet released" &&
        r.status !== "upcoming" &&
        (r.relationType.toLowerCase().includes("sequel") ||
          (r.year != null &&
            effectiveDetailItem?.year != null &&
            r.year >= effectiveDetailItem.year)),
    );
    const maxEpInSeason = episodes.reduce((max, item) => Math.max(max, item.number), 0);
    const hasNextInSeason = episodes.length ? ep < maxEpInSeason : true;
    const hasNext = hasNextInSeason || Boolean(nextSequel);
    const nextAction = hasNextInSeason
      ? () => switchEpisode(ep + 1, season, { freshStart: true })
      : nextSequel
        ? () => switchAnimeSeason(nextSequel.id)
        : null;
    const nextLabel = hasNextInSeason
      ? `${t("detail.episode")} ${ep + 1}`
      : nextSequel
        ? `${nextSequel.title} · Ep 1`
        : null;
    const downloadItem = effectiveDetailItem ?? {
      source,
      id,
      section: "anime" as const,
      title: title || `Anime ${id}`,
    };

    const isFrenchDub = lang === "fr" && audio === "dub";
    const isFrenchSub = lang === "fr" && audio === "sub";
    const waitingForAnimeResolve =
      (source !== "anilist" && bridgedAnilist.isPending) ||
      waitingForSeasonTarget ||
      aniStream.isPending;

    const aniSources = aniStream.data?.sources ?? [];
    const clientAniEmbeds = targetAnilistId
      ? buildAnimeEmbedFallbacks({
          anilistId: targetAnilistId,
          malId: targetMalId,
          episode: animeEpNumber,
          audio,
        })
      : [];
    const fallbackEmbedPool = aniStream.data
      ? (aniStream.data.embedFallbacks ?? [])
      : audio === "dub"
        ? []
        : clientAniEmbeds;

    const rawServerList: AnimeServerOption[] = aniStream.data?.servers?.length
      ? aniStream.data.servers
      : buildFallbackAnimeServers(lang, aniStream.data, fallbackEmbedPool);

    const serverList: AnimeServerOption[] = rawServerList.map(normalizeAnimeServerOption);

    const getServerEmbeds = (srv: AnimeServerOption) => {
      const pool = srv.embedFallbacks?.length
        ? srv.embedFallbacks
        : srv.embedUrl
          ? [{ label: srv.provider, url: srv.embedUrl, available: srv.available }]
          : [];
      return pool.filter((fb) => fb.available !== false && !failedEmbedUrls.includes(fb.url));
    };

    const isServerPlayable = (srv: AnimeServerOption) => {
      if (!srv.available || failedServerIds.includes(srv.id)) return false;
      if (srv.streamUrl) return true;
      return getServerEmbeds(srv).length > 0;
    };

    const isAutoServer = selectedServerId === "auto" || !selectedServerId;
    const manualServer = !isAutoServer
      ? (serverList.find((s) => s.id === selectedServerId) ?? null)
      : null;
    const effectiveAutoServer = isAutoServer || !manualServer;
    const firstPlayableServer = serverList.find(isServerPlayable) ?? null;
    const activeServer =
      manualServer &&
      !failedServerIds.includes(manualServer.id) &&
      (manualServer.available || !firstPlayableServer)
        ? manualServer
        : (firstPlayableServer ?? serverList[0] ?? null);

    const markServerFailedAndAdvance = (badServerId: string): boolean => {
      const nextFailed = failedServerIds.includes(badServerId)
        ? failedServerIds
        : [...failedServerIds, badServerId];
      const remaining = serverList.find(
        (s) =>
          s.id !== badServerId &&
          !nextFailed.includes(s.id) &&
          s.available &&
          (Boolean(s.streamUrl) || getServerEmbeds(s).length > 0),
      );
      setFailedServerIds(nextFailed);
      if (remaining) {
        const badLabel = serverList.find((s) => s.id === badServerId)?.label ?? badServerId;
        if (!isAutoServer) {
          setSelectedServerId(remaining.id);
        }
        setEmbedIndex(0);
        setIframeLoaded(false);
        setPlayerMode(remaining.streamUrl ? "native" : "embed");
        setAutoSwitchNote(
          t("watch.serverAutoFallback")
            .replace("{from}", badLabel)
            .replace("{to}", remaining.label),
        );
        if (autoSwitchTimerRef.current) clearTimeout(autoSwitchTimerRef.current);
        autoSwitchTimerRef.current = setTimeout(() => setAutoSwitchNote(null), 4500);
        return true;
      }
      return false;
    };

    activeServerAdvanceRef.current = activeServer
      ? () => markServerFailedAndAdvance(activeServer.id)
      : null;

    const handleSelectServer = (nextId: string) => {
      if (nextId === "auto") {
        setSelectedServerId("auto");
        setFailedServerIds([]);
        setFailedEmbedUrls([]);
        setEmbedIndex(0);
        setIframeLoaded(false);
        const best =
          serverList.find(
            (s) =>
              s.available &&
              (Boolean(s.streamUrl) ||
                Boolean(s.embedUrl) ||
                Boolean(s.embedFallbacks?.some((fb) => fb.available !== false))),
          ) ?? serverList[0];
        if (best) {
          setPlayerMode(best.streamUrl ? "native" : "embed");
        }
        return;
      }
      const chosen = serverList.find((s) => s.id === nextId);
      if (!chosen) return;
      setSelectedServerId(nextId);
      setFailedServerIds((prev) => prev.filter((idVal) => idVal !== nextId));
      setEmbedIndex(0);
      setIframeLoaded(false);
      setPlayerMode(chosen.streamUrl ? "native" : "embed");
    };

    const activeEmbeds = activeServer ? getServerEmbeds(activeServer) : [];
    const safeAniEmbedIdx = activeEmbeds.length ? Math.min(embedIndex, activeEmbeds.length - 1) : 0;
    const rawAniEmbedUrl = activeEmbeds[safeAniEmbedIdx]?.url ?? null;
    const releaseCountdownInfo = effectiveDetailItem
      ? getReleaseCountdownInfo(effectiveDetailItem, {
          episode: effectiveDetailItem.mediaType === "movie" ? null : ep,
          season,
          lang,
        })
      : null;
    const showUnreleasedCountdown = Boolean(
      releaseCountdownInfo?.isUnreleased &&
      !waitingForAnimeResolve &&
      !aniStream.data?.ok &&
      !activeServer?.streamUrl,
    );
    const blockSilentDubIframe =
      audio === "dub" &&
      !waitingForAnimeResolve &&
      !activeServer?.streamUrl &&
      !aniStream.data?.isFrenchAudio &&
      (Boolean(aniStream.data?.dubNotAvailable) || aniStream.data?.ok === false || !rawAniEmbedUrl);
    const aniEmbedUrl = blockSilentDubIframe || showUnreleasedCountdown ? null : rawAniEmbedUrl;

    const forceServer1VostfrEmbed =
      isFrenchSub &&
      activeServer?.id === "server-1" &&
      Boolean(aniStream.data) &&
      (!aniStream.data?.hasFrenchSubtitles ||
        !(activeServer.subtitles ?? []).some(
          (tr) =>
            /^(fr|fre|fra)\b/i.test(tr.lang.trim()) ||
            /\b(french|fran[cç]ais|vostfr)\b/i.test(`${tr.lang} ${tr.label}`),
        )) &&
      activeEmbeds.length > 0 &&
      !aniSources.some((s) => s.label.includes("VOSTFR"));

    const showAniNative =
      Boolean(activeServer?.streamUrl) &&
      !forceServer1VostfrEmbed &&
      (playerMode === "native" || !aniEmbedUrl);

    activeEmbedTargetRef.current = {
      url: showAniNative ? null : aniEmbedUrl,
      pool: blockSilentDubIframe || showUnreleasedCountdown ? [] : activeEmbeds,
    };

    const nativePlayerSources: StreamSource[] = [];
    const seenNativeUrls = new Set<string>();
    for (const srv of serverList) {
      if (!srv.streamUrl || seenNativeUrls.has(srv.streamUrl)) continue;
      seenNativeUrls.add(srv.streamUrl);
      nativePlayerSources.push({
        url: srv.streamUrl,
        type: srv.streamType ?? inferStreamType(srv.streamUrl),
        label: srv.label,
        lang: audio === "dub" ? (lang === "fr" ? "fr" : "en") : "ja",
        serverId: srv.id,
        provider: srv.provider,
        ...(srv.headers ? { headers: srv.headers } : {}),
        subtitles: srv.subtitles ?? aniStream.data?.subtitles ?? [],
        ...(srv.downloadUrl
          ? { downloadUrl: srv.downloadUrl, downloadType: srv.downloadType ?? "mp4" }
          : {}),
      });
    }
    for (const src of aniSources) {
      if (seenNativeUrls.has(src.url)) continue;
      seenNativeUrls.add(src.url);
      nativePlayerSources.push(src);
    }

    const activeNativeIdx = activeServer
      ? Math.max(
          0,
          nativePlayerSources.findIndex((s) => s.serverId === activeServer.id),
        )
      : 0;

    const activeServerStreamSource: StreamSource | null =
      activeServer && (activeServer.streamUrl || activeServer.downloadUrl)
        ? {
            url: activeServer.streamUrl || activeServer.downloadUrl!,
            type:
              activeServer.streamType ||
              activeServer.downloadType ||
              inferStreamType(activeServer.streamUrl || activeServer.downloadUrl!),
            label: activeServer.label,
            serverId: activeServer.id,
            provider: activeServer.provider,
            ...(activeServer.headers ? { headers: activeServer.headers } : {}),
            subtitles: activeServer.subtitles ?? aniStream.data?.subtitles ?? [],
            ...(activeServer.downloadUrl
              ? {
                  downloadUrl: activeServer.downloadUrl,
                  downloadType: activeServer.downloadType ?? "mp4",
                }
              : {}),
          }
        : null;

    const allDownloadSources: StreamSource[] = [];
    const seenDownloadUrls = new Set<string>();
    const pushDownloadSource = (src: StreamSource | null | undefined) => {
      if (!src) return;
      const key = src.downloadUrl || src.url;
      if (!key || seenDownloadUrls.has(key)) return;
      seenDownloadUrls.add(key);
      allDownloadSources.push(src);
    };
    pushDownloadSource(activeServerStreamSource);
    for (const src of nativePlayerSources) {
      pushDownloadSource(src);
    }

    const fallbackDownloadSource = allDownloadSources[0] ?? null;
    const activePreferredStream: ResolvedStream | null = activeServerStreamSource
      ? {
          url: activeServerStreamSource.url,
          type: activeServerStreamSource.type,
          provider: activeServerStreamSource.provider || activeServer!.provider,
          isDemo: false,
          ...(activeServerStreamSource.headers
            ? { headers: activeServerStreamSource.headers }
            : {}),
          subtitles: activeServerStreamSource.subtitles ?? aniStream.data?.subtitles ?? [],
          ...(activeServerStreamSource.downloadUrl
            ? {
                downloadUrl: activeServerStreamSource.downloadUrl,
                downloadType: activeServerStreamSource.downloadType ?? "mp4",
              }
            : {}),
          ...(allDownloadSources.length > 0 ? { sources: allDownloadSources } : {}),
        }
      : fallbackDownloadSource
        ? {
            url: fallbackDownloadSource.downloadUrl || fallbackDownloadSource.url,
            type: fallbackDownloadSource.downloadUrl
              ? (fallbackDownloadSource.downloadType ??
                inferStreamType(fallbackDownloadSource.downloadUrl))
              : fallbackDownloadSource.type,
            provider: fallbackDownloadSource.provider || "SHADOW Stream",
            isDemo: false,
            ...(fallbackDownloadSource.headers ? { headers: fallbackDownloadSource.headers } : {}),
            subtitles: fallbackDownloadSource.subtitles ?? aniStream.data?.subtitles ?? [],
            ...(fallbackDownloadSource.downloadUrl
              ? {
                  downloadUrl: fallbackDownloadSource.downloadUrl,
                  downloadType: fallbackDownloadSource.downloadType ?? "mp4",
                }
              : {}),
            ...(allDownloadSources.length > 0 ? { sources: allDownloadSources } : {}),
          }
        : null;

    const hasOnDemandDownloadCandidate =
      !waitingForAnimeResolve &&
      !showUnreleasedCountdown &&
      !aniStream.data?.dubNotAvailable &&
      !aniStream.data?.titleUnavailable &&
      (activeEmbeds.length > 0 || serverList.some((srv) => srv.available));
    const animeDownloadAvailable = waitingForAnimeResolve
      ? undefined
      : Boolean(activePreferredStream) || hasOnDemandDownloadCandidate;

    const aniAudioBadge =
      lang === "fr"
        ? audio === "dub"
          ? aniStream.data?.dubFallbackToEnglish
            ? t("watch.dubEnFrSubs")
            : "VF"
          : "VOSTFR"
        : audio.toUpperCase();

    const server1Entry = serverList[0];
    const autoFallbackActiveNote =
      !autoSwitchNote &&
      effectiveAutoServer &&
      server1Entry &&
      activeServer &&
      activeServer.id !== server1Entry.id &&
      !(lang === "fr" && showAniNative)
        ? t("watch.serverAutoFallback")
            .replace("{from}", server1Entry.label)
            .replace("{to}", activeServer.label)
        : autoSwitchNote;

    const allLanguageTabs = [
      { id: "en-sub", lang: "en" as const, audio: "sub" as const, label: t("watch.tabEnSub") },
      { id: "en-dub", lang: "en" as const, audio: "dub" as const, label: t("watch.tabEnDub") },
      { id: "fr-sub", lang: "fr" as const, audio: "sub" as const, label: t("watch.tabFrVostfr") },
      { id: "fr-dub", lang: "fr" as const, audio: "dub" as const, label: t("watch.tabFrVf") },
    ];
    const languageTabs = allLanguageTabs.filter((tab) => tab.lang === lang);

    const drawerEpisodesList = episodes.length
      ? episodes
      : Array.from({ length: Math.max(ep + 5, 12) }, (_, i) => ({
          id: `${id}-${i + 1}`,
          number: i + 1,
        }));

    const toggleDrawerEp = (num: number) => {
      setDrawerSelectedEps((prev) =>
        prev.includes(num) ? prev.filter((n) => n !== num) : [...prev, num],
      );
    };

    const startDrawerBatchDownload = () => {
      const sorted = [...drawerSelectedEps].sort((a, b) => a - b);
      if (!sorted.length) return;
      void downloads.startBatch(
        sorted.map((epNum) => ({
          source,
          id,
          episode: epNum,
          season: source === "anilist" ? 1 : season,
          mediaType: effectiveDetailItem?.mediaType,
          title: downloadItem.title,
          poster: effectiveDetailItem?.poster ?? null,
          audio,
          includeSubtitles,
          lang,
          isAnime: true,
          anilistId: canonicalAnilistId,
          malId: effectiveDetailItem?.malId,
          imdbId: effectiveDetailItem?.imdbId,
          tmdbId: effectiveDetailItem?.tmdbId,
          englishTitle: effectiveDetailItem?.englishTitle,
          romajiTitle: effectiveDetailItem?.romajiTitle,
        })),
      );
      setDrawerBatchMode(false);
      setDrawerSelectedEps([]);
    };

    const episodeDrawer = episodesOpen && (
      <AnimeEpisodeDrawer
        lang={lang}
        audio={audio}
        episodesCount={episodes.length}
        ep={ep}
        season={season}
        source={source}
        includeSubtitles={includeSubtitles}
        canonicalAnilistId={canonicalAnilistId}
        downloadItem={downloadItem}
        drawerBatchMode={drawerBatchMode}
        drawerSelectedEps={drawerSelectedEps}
        drawerEpisodesList={drawerEpisodesList}
        relations={relations}
        onToggleBatchMode={() => {
          setDrawerBatchMode((prev) => {
            if (prev) setDrawerSelectedEps([]);
            return !prev;
          });
        }}
        onClose={() => {
          setEpisodesOpen(false);
          setDrawerBatchMode(false);
          setDrawerSelectedEps([]);
        }}
        onSelectAll={() => setDrawerSelectedEps(drawerEpisodesList.map((item) => item.number))}
        onClearSelection={() => setDrawerSelectedEps([])}
        onStartBatchDownload={startDrawerBatchDownload}
        onToggleEp={toggleDrawerEp}
        onSwitchAnimeSeason={switchAnimeSeason}
        onSwitchEpisode={(epNum) => switchEpisode(epNum)}
      />
    );

    const subtitleLabel = `${t("detail.episode")} ${ep} · ${aniAudioBadge}${
      currentEp?.title && currentEp.title !== `Episode ${ep}` ? ` — ${currentEp.title}` : ""
    }`;

    return (
      <div className="fixed inset-0 z-50 flex flex-col overflow-y-auto overflow-x-hidden bg-scrim">
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-foreground/10 bg-scrim/95 px-2.5 py-2 backdrop-blur-md sm:gap-3 sm:px-5 sm:py-3">
          <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
            <Button
              variant="glass"
              size="round"
              className="min-h-[44px] min-w-[44px] shrink-0 sm:size-10 sm:min-h-0 sm:min-w-0"
              aria-label={t("common.back")}
              onClick={goBack}
            >
              <ArrowLeft className="size-5" />
            </Button>
            <div className="min-w-0">
              <p className="truncate font-display text-sm font-semibold sm:text-lg">
                {title || ""}
              </p>
              <p className="truncate text-xs text-muted-foreground">{subtitleLabel}</p>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5 sm:gap-2">
            <LanguageToggle compact />
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="glass"
                size="round"
                className="size-10 sm:size-9"
                disabled={!hasPrev}
                aria-label={t("watch.prevEpisode")}
                onClick={() => switchEpisode(ep - 1)}
              >
                <ChevronLeft className="size-4" />
              </Button>
              <Button
                type="button"
                variant="glass"
                size="round"
                className="size-10 sm:size-9"
                disabled={!hasNext}
                aria-label={t("watch.nextEpisode")}
                onClick={() => nextAction?.()}
              >
                <ChevronRight className="size-4" />
              </Button>
            </div>
            <Button
              type="button"
              variant="glass"
              size="sm"
              className="min-h-[44px] rounded-full px-3 text-xs sm:h-9 sm:min-h-0"
              onClick={() => setEpisodesOpen((o) => !o)}
            >
              <ListVideo className="size-3.5" />
              <span>
                {lang === "fr" ? "Ép." : "Ep"} {ep}
              </span>
              {episodes.length > 0 && (
                <span className="text-muted-foreground">/ {episodes.length}</span>
              )}
            </Button>
          </div>
        </header>

        <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col items-center justify-center gap-3 px-2 py-3 sm:px-4 sm:py-4">
          {(() => {
            const detailLoadingWithoutFallback = detail.isLoading && !effectiveDetailItem;
            const stageLoadingOrFallback =
              detailLoadingWithoutFallback ||
              waitingForAnimeResolve ||
              (!showAniNative && !aniEmbedUrl);
            return (
              <div
                data-testid="anime-player-stage"
                data-landscape={persistedLandscape ? "true" : undefined}
                className={cn(
                  "relative flex aspect-video w-full flex-col overflow-hidden rounded-xl border border-foreground/10 bg-black shadow-card",
                  stageLoadingOrFallback &&
                    persistedCssLandscape &&
                    "fixed left-1/2 top-1/2 z-[9999] aspect-auto h-[100vw] w-[100dvh] max-w-none -translate-x-1/2 -translate-y-1/2 rotate-90 rounded-none border-0",
                  stageLoadingOrFallback &&
                    !persistedCssLandscape &&
                    persistedLandscape &&
                    "fixed inset-0 z-[9999] aspect-auto h-[100dvh] w-full max-w-none rounded-none border-0",
                  !persistedLandscape &&
                    !detailLoadingWithoutFallback &&
                    !waitingForAnimeResolve &&
                    !showAniNative &&
                    Boolean(aniEmbedUrl) &&
                    "min-h-[60vh] sm:min-h-[min(72vh,680px)]",
                )}
              >
                {detailLoadingWithoutFallback || waitingForAnimeResolve ? (
                  <WatchPosterSkeleton
                    poster={effectiveDetailItem?.backdrop ?? effectiveDetailItem?.poster ?? null}
                    label={t("watch.loadingAudioEp")
                      .replace(
                        "{audio}",
                        lang === "fr" ? (audio === "dub" ? "VF" : "VOSTFR") : audio.toUpperCase(),
                      )
                      .replace("{ep}", String(ep))}
                  />
                ) : showAniNative && activeServer?.streamUrl ? (
                  <NativePlayerSlot
                    session={{
                      sessionKey: `${epKey}:${activeServer.id}:${lang}:${audio}`,
                      watchHref,
                      watchTarget,
                      hideTopBar: true,
                      stream: {
                        url: activeServer.streamUrl,
                        type: activeServer.streamType ?? inferStreamType(activeServer.streamUrl),
                        provider: activeServer.provider,
                        isDemo: false,
                        ...(activeServer.headers ? { headers: activeServer.headers } : {}),
                        subtitles: activeServer.subtitles ?? aniStream.data?.subtitles ?? [],
                        ...(nativePlayerSources.length ? { sources: nativePlayerSources } : {}),
                        skipSegments:
                          activeServer.skipSegments ?? aniStream.data?.skipSegments ?? undefined,
                      },
                      title: title || "",
                      subtitle: subtitleLabel,
                      poster: effectiveDetailItem?.backdrop ?? effectiveDetailItem?.poster ?? null,
                      initialTime: initialEpisodeTime,
                      persistLandscapeScope: "watch",
                      nextLabel,
                      selectedSourceIndex: activeNativeIdx,
                      skipIntroSeconds: settings.skipIntroSeconds,
                      skipLookup: {
                        malId: aniStream.data?.malId ?? targetMalId,
                        episode: animeEpNumber,
                      },
                      preferSubtitles: settings.autoShowSubtitles,
                      preferredAudioLang: audio === "dub" ? (lang === "fr" ? "fr" : "en") : "ja",
                    }}
                    callbacks={{
                      onTimeProgress: handleTimeProgress,
                      onBack: goBack,
                      onPrev: hasPrev ? () => switchEpisode(ep - 1) : null,
                      onNext: nextAction,
                      onSwitchEmbed: aniEmbedUrl
                        ? switchToEmbedMode
                        : () => {
                            if (activeServer) markServerFailedAndAdvance(activeServer.id);
                          },
                      onSelectSourceIndex: (idx) => {
                        const target = nativePlayerSources[idx];
                        if (target?.serverId && target.serverId !== activeServer.id) {
                          setSelectedServerId(target.serverId);
                          setPlayerMode("native");
                        }
                      },
                    }}
                  />
                ) : aniEmbedUrl ? (
                  <>
                    <EmbedModeSync />
                    <EmbedPlayerFrame
                      src={aniEmbedUrl}
                      title={`${title || "Anime"} — ${t("detail.episode")} ${ep}`}
                      persistScope="watch"
                      className="h-full w-full flex-1 self-stretch border-0 rounded-none"
                      onLoad={() => setIframeLoaded(true)}
                      onError={() => advanceEmbedServer(aniEmbedUrl, activeEmbeds)}
                    />
                  </>
                ) : (
                  <div
                    data-testid={
                      blockSilentDubIframe && !showUnreleasedCountdown
                        ? "dub-not-available-state"
                        : "stream-unavailable-state"
                    }
                    className="relative flex flex-1 flex-col items-center justify-center overflow-hidden p-6 text-center"
                  >
                    {(effectiveDetailItem?.backdrop ?? effectiveDetailItem?.poster) && (
                      <img
                        src={effectiveDetailItem?.backdrop ?? effectiveDetailItem?.poster ?? ""}
                        alt=""
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-30 blur-sm"
                      />
                    )}
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black via-black/75 to-black/50" />
                    <div className="relative z-10 m-auto flex w-full max-w-lg flex-col items-center gap-4">
                      {showUnreleasedCountdown && effectiveDetailItem ? (
                        <ReleaseCountdown
                          item={effectiveDetailItem}
                          episode={effectiveDetailItem.mediaType === "movie" ? null : ep}
                          season={season}
                          lang={lang}
                        />
                      ) : (
                        <>
                          <button
                            type="button"
                            aria-label={t("watch.retryCheckOtherSources")}
                            onClick={() => {
                              setFailedServerIds([]);
                              setFailedEmbedUrls([]);
                              setSelectedServerId("auto");
                              setEmbedIndex(0);
                              void aniStream.refetch();
                            }}
                            className="flex size-16 items-center justify-center rounded-full border border-foreground/25 bg-scrim/80 text-foreground shadow-lg backdrop-blur-md transition duration-200 hover:scale-105 hover:border-cerulean/70 sm:size-20"
                          >
                            <Play className="size-7 translate-x-0.5 fill-current sm:size-8" />
                          </button>
                          <p className="font-display text-lg font-semibold sm:text-xl">
                            {blockSilentDubIframe
                              ? isFrenchDub
                                ? t("watch.frenchDubNotOutYet")
                                : t("watch.englishDubNotOutYet")
                              : aniStream.data?.titleUnavailable
                                ? t("watch.titleNotAvailableYet")
                                : isFrenchDub
                                  ? t("watch.vfUnavailable")
                                  : aniStream.data?.error || t("watch.streamUnavailable")}
                          </p>
                        </>
                      )}
                      <div className="flex flex-wrap justify-center gap-3">
                        {blockSilentDubIframe &&
                        !showUnreleasedCountdown &&
                        aniStream.data?.hasSubAvailable !== false ? (
                          <Button
                            data-testid="switch-to-sub-button"
                            variant="brand"
                            className="min-h-[44px]"
                            onClick={() => switchAudio("sub")}
                          >
                            {t("watch.switchToSubbedJapanese")}
                          </Button>
                        ) : (
                          !blockSilentDubIframe && (
                            <Button
                              variant="glass"
                              className="min-h-[44px]"
                              onClick={() => switchAudio(audio === "sub" ? "dub" : "sub")}
                            >
                              {t("watch.switchTo")}{" "}
                              {audio === "sub"
                                ? lang === "fr"
                                  ? "DUB · VF"
                                  : "DUB"
                                : lang === "fr"
                                  ? "SUB · VOSTFR"
                                  : "SUB"}
                            </Button>
                          )
                        )}
                        <Button
                          data-testid="retry-sources-button"
                          variant={
                            blockSilentDubIframe && !showUnreleasedCountdown ? "glass" : "brand"
                          }
                          className="min-h-[44px]"
                          onClick={() => {
                            setFailedServerIds([]);
                            setFailedEmbedUrls([]);
                            setSelectedServerId("auto");
                            setEmbedIndex(0);
                            void aniStream.refetch();
                          }}
                        >
                          <RefreshCw className="size-4" />{" "}
                          {aniStream.data?.titleUnavailable || blockSilentDubIframe
                            ? t("watch.retryCheckOtherSources")
                            : t("watch.retryStream")}
                        </Button>
                        {hasNext && nextAction && (
                          <Button variant="glass" className="min-h-[44px]" onClick={nextAction}>
                            {t("watch.nextEpisode")}
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          <AnimeControlBar
            languageTabs={languageTabs}
            lang={lang}
            audio={audio}
            onSelectLanguageTrack={switchLanguageTrack}
            effectiveAutoServer={effectiveAutoServer}
            activeServer={activeServer}
            serverList={serverList}
            onSelectServer={handleSelectServer}
            includeSubtitles={includeSubtitles}
            onToggleIncludeSubtitles={() => {
              const next = !includeSubtitles;
              setIncludeSubtitles(next);
              userSettings.update({ downloadIncludeSubtitles: next });
            }}
            downloadItem={downloadItem}
            source={source}
            season={season}
            ep={ep}
            canonicalAnilistId={canonicalAnilistId}
            activePreferredStream={activePreferredStream}
            downloadServerId={
              activePreferredStream
                ? activeServerStreamSource
                  ? activeServer?.id
                  : fallbackDownloadSource?.serverId
                : undefined
            }
            downloadServerLabel={
              activePreferredStream
                ? activeServerStreamSource
                  ? activeServer?.label
                  : fallbackDownloadSource?.label
                : undefined
            }
            animeDownloadAvailable={animeDownloadAvailable}
          />

          {(autoFallbackActiveNote ||
            (!(detail.isLoading && !effectiveDetailItem) &&
              !waitingForAnimeResolve &&
              !showAniNative &&
              activeEmbeds.length > 0)) && (
            <EmbedFallbackStrip
              variant="anime"
              noticeText={autoFallbackActiveNote ?? t("watch.embedNotice")}
              showEmbedPills={!showAniNative}
              embeds={activeEmbeds}
              safeEmbedIdx={safeAniEmbedIdx}
              activeEmbedUrl={aniEmbedUrl}
              onSelectEmbedIdx={(idx) => {
                setIframeLoaded(false);
                setEmbedIndex(idx);
              }}
              onAdvanceEmbed={(badUrl) => advanceEmbedServer(badUrl, activeEmbeds)}
            />
          )}
        </main>

        <WatchDiscordPrompt />
        {episodeDrawer}
      </div>
    );
  }

  if (!useAnimePipeline && !streamUrl) {
    const isMovie = inferredMediaType === "movie";
    const allEpisodes = [...(resolvedDetailData?.episodes ?? [])].sort(
      (a, b) => (a.season ?? 1) - (b.season ?? 1) || a.number - b.number,
    );
    const seasons = (
      resolvedDetailData?.seasons?.length
        ? [...resolvedDetailData.seasons]
        : [...new Set(allEpisodes.map((e) => e.season ?? 1))]
    ).sort((a, b) => a - b);
    const seasonEpisodes = (
      seasons.length > 1 ? allEpisodes.filter((e) => (e.season ?? 1) === season) : allEpisodes
    ).sort((a, b) => a.number - b.number);
    const drawerEpisodes = (
      seasons.length > 1 ? allEpisodes.filter((e) => (e.season ?? 1) === drawerSeason) : allEpisodes
    ).sort((a, b) => a.number - b.number);
    const currentIdx = seasonEpisodes.findIndex((e) => e.number === ep);
    const currentEp = currentIdx >= 0 ? seasonEpisodes[currentIdx] : undefined;
    const activeSeasonIdx = seasons.indexOf(season);

    const prevTarget = (() => {
      if (isMovie) return null;
      if (currentIdx > 0) return { season, ep: seasonEpisodes[currentIdx - 1]!.number };
      if (activeSeasonIdx > 0) {
        const prevSeason = seasons[activeSeasonIdx - 1]!;
        const prevEps = allEpisodes.filter((e) => (e.season ?? 1) === prevSeason);
        const lastEp = prevEps[prevEps.length - 1];
        if (lastEp) return { season: prevSeason, ep: lastEp.number };
      }
      if (ep > 1) return { season, ep: ep - 1 };
      return null;
    })();

    const nextTarget = (() => {
      if (isMovie) return null;
      if (currentIdx >= 0 && currentIdx + 1 < seasonEpisodes.length) {
        return { season, ep: seasonEpisodes[currentIdx + 1]!.number };
      }
      if (activeSeasonIdx >= 0 && activeSeasonIdx + 1 < seasons.length) {
        const nextSeason = seasons[activeSeasonIdx + 1]!;
        const nextEps = allEpisodes.filter((e) => (e.season ?? 1) === nextSeason);
        const firstEp = nextEps[0];
        if (firstEp) return { season: nextSeason, ep: firstEp.number };
      }
      if (!seasonEpisodes.length) return { season, ep: ep + 1 };
      return null;
    })();

    const downloadItem = effectiveDetailItem ?? {
      source,
      id,
      title: title || "SHADOW Video",
      imdbId: rawImdb,
      tmdbId: rawTmdb,
      mediaType: inferredMediaType,
    };

    const mediaSources = mediaStream.data?.sources ?? [];
    const canUseNative = Boolean(mediaStream.data?.ok && mediaStream.data.streamUrl);
    const clientEmbedFallbacks = prioritizeEmbedsForLanguage(
      buildMediaEmbedFallbacks({
        mediaType: inferredMediaType,
        imdbId: rawImdb,
        tmdbId: rawTmdb,
        season: isMovie ? 1 : season,
        episode: isMovie ? 1 : ep,
        lang,
      }),
      lang,
    );
    const mediaReleaseInfo = effectiveDetailItem
      ? getReleaseCountdownInfo(effectiveDetailItem, {
          episode: isMovie ? null : ep,
          season,
          lang,
        })
      : null;
    const showMediaUnreleasedCountdown = Boolean(
      mediaReleaseInfo?.isUnreleased &&
      !mediaStream.isPending &&
      !canUseNative &&
      !mediaStream.data?.embedFallbacks?.some((fb) => fb.available !== false),
    );
    const serverEmbeds = mediaStream.data?.embedFallbacks ?? [];
    const seenEmbedUrls = new Set(serverEmbeds.map((fb) => fb.url));
    const rawEmbedFallbacks =
      mediaStream.data?.titleUnavailable || showMediaUnreleasedCountdown
        ? []
        : lang === "fr" && serverEmbeds.length > 0
          ? serverEmbeds
          : prioritizeEmbedsForLanguage(
              serverEmbeds.length > 0
                ? [
                    ...serverEmbeds,
                    ...clientEmbedFallbacks.filter((fb) => !seenEmbedUrls.has(fb.url)),
                  ]
                : clientEmbedFallbacks,
              lang,
            );
    const embedFallbacks = rawEmbedFallbacks.filter((fb) => !failedEmbedUrls.includes(fb.url));

    const mediaServerList = waitingDetailClassification
      ? []
      : normalizeMediaServers({
          sources: mediaSources,
          embedFallbacks,
          fallbackStreamUrl: canUseNative ? mediaStream.data?.streamUrl : null,
          fallbackStreamType: mediaStream.data?.type,
          defaultProvider: mediaStream.data?.provider,
          defaultSubtitles: mediaStream.data?.subtitles ?? [],
          siteLang: lang,
          section: effectiveDetailItem?.section,
          titleLang: effectiveDetailItem?.language,
        });
    const mediaLanguageTabs = buildMediaServerLanguageTabs(mediaServerList, lang);
    const filteredMediaServers = filterMediaServersByLanguage(mediaServerList, mediaLangGroup);

    const isAutoMediaServer = selectedServerId === "auto" || !selectedServerId;
    const manualMediaServer = !isAutoMediaServer
      ? (mediaServerList.find((s) => s.id === selectedServerId) ?? null)
      : null;
    const effectiveAutoMediaServer = isAutoMediaServer || !manualMediaServer;
    const isAutoEligibleMediaServer = (s: MediaServerOption) =>
      s.available && !(lang === "fr" && failedServerIds.includes(s.id));
    const preferredAutoServer =
      playerMode === "embed"
        ? (filteredMediaServers.find((s) => s.kind === "embed" && isAutoEligibleMediaServer(s)) ??
          filteredMediaServers.find(isAutoEligibleMediaServer) ??
          mediaServerList.find(isAutoEligibleMediaServer) ??
          null)
        : (filteredMediaServers.find((s) => s.kind === "stream" && isAutoEligibleMediaServer(s)) ??
          filteredMediaServers.find(isAutoEligibleMediaServer) ??
          mediaServerList.find(isAutoEligibleMediaServer) ??
          null);
    const activeMediaServer =
      manualMediaServer &&
      !failedServerIds.includes(manualMediaServer.id) &&
      manualMediaServer.available
        ? manualMediaServer
        : (preferredAutoServer ?? mediaServerList[0] ?? null);

    const showNative = Boolean(
      activeMediaServer?.kind === "stream" &&
      activeMediaServer.streamUrl &&
      (playerMode === "native" || !embedFallbacks.length),
    );
    const safeEmbedIdx =
      activeMediaServer?.kind === "embed" && activeMediaServer.embedIndex !== undefined
        ? activeMediaServer.embedIndex
        : embedFallbacks.length
          ? Math.min(embedIndex, embedFallbacks.length - 1)
          : 0;
    const mediaEmbedUrl =
      activeMediaServer?.kind === "embed" && activeMediaServer.embedUrl
        ? activeMediaServer.embedUrl
        : (embedFallbacks[safeEmbedIdx]?.url ?? null);

    activeEmbedTargetRef.current = {
      url: showNative ? null : mediaEmbedUrl,
      pool: embedFallbacks,
    };
    activeServerAdvanceRef.current = () => {
      if (!activeMediaServer) return false;
      if (lang === "fr") {
        const nextFailed = failedServerIds.includes(activeMediaServer.id)
          ? failedServerIds
          : [...failedServerIds, activeMediaServer.id];
        const nextPlayable = mediaServerList.find(
          (s) => s.id !== activeMediaServer.id && !nextFailed.includes(s.id) && s.available,
        );
        setFailedServerIds(nextFailed);
        if (nextPlayable) {
          setSelectedServerId(effectiveAutoMediaServer ? "auto" : nextPlayable.id);
          setEmbedIndex(nextPlayable.embedIndex ?? 0);
          setIframeLoaded(false);
          setPlayerMode(nextPlayable.kind === "stream" ? "native" : "embed");
          return true;
        }
      }
      setSelectedServerId("auto");
      setEmbedIndex(0);
      setIframeLoaded(false);
      return true;
    };

    const directMediaServers = mediaServerList.filter(
      (s): s is MediaServerOption & { streamUrl: string } =>
        s.kind === "stream" && Boolean(s.streamUrl),
    );
    const nativeMediaSources: StreamSource[] = directMediaServers.map((srv) => ({
      url: srv.streamUrl,
      type: srv.streamType ?? inferStreamType(srv.streamUrl),
      label: srv.displayLabel,
      lang: srv.langTag,
      serverId: srv.id,
      provider: srv.provider,
      ...(srv.headers ? { headers: srv.headers } : {}),
      subtitles: srv.subtitles ?? mediaStream.data?.subtitles ?? [],
      ...(srv.downloadUrl
        ? {
            downloadUrl: srv.downloadUrl,
            downloadType: srv.downloadType ?? srv.streamType ?? "mp4",
          }
        : {}),
    }));
    const activeNativeMediaIdx = activeMediaServer
      ? Math.max(
          0,
          nativeMediaSources.findIndex((s) => s.serverId === activeMediaServer.id),
        )
      : 0;

    const allMediaDownloadSources: StreamSource[] = [];
    const seenMediaDlUrls = new Set<string>();
    const pushMediaDlSource = (src: StreamSource | null | undefined) => {
      if (!src) return;
      const key = src.downloadUrl || src.url;
      if (!key || seenMediaDlUrls.has(key)) return;
      seenMediaDlUrls.add(key);
      allMediaDownloadSources.push(src);
    };
    if (activeMediaServer?.kind === "stream") {
      const activeSrc = nativeMediaSources.find((s) => s.serverId === activeMediaServer.id);
      pushMediaDlSource(activeSrc);
    }
    for (const src of nativeMediaSources) {
      pushMediaDlSource(src);
    }
    const primaryMediaDl = allMediaDownloadSources[0] ?? null;
    const activePreferredMediaStream: ResolvedStream | null = primaryMediaDl
      ? {
          url: primaryMediaDl.downloadUrl || primaryMediaDl.url,
          type: primaryMediaDl.downloadUrl
            ? (primaryMediaDl.downloadType ?? inferStreamType(primaryMediaDl.downloadUrl))
            : primaryMediaDl.type,
          provider: primaryMediaDl.provider || "SHADOW Stream",
          isDemo: false,
          ...(primaryMediaDl.headers ? { headers: primaryMediaDl.headers } : {}),
          subtitles: primaryMediaDl.subtitles ?? mediaStream.data?.subtitles ?? [],
          ...(primaryMediaDl.downloadUrl
            ? {
                downloadUrl: primaryMediaDl.downloadUrl,
                downloadType: primaryMediaDl.downloadType ?? primaryMediaDl.type,
              }
            : {}),
          ...(allMediaDownloadSources.length > 0 ? { sources: allMediaDownloadSources } : {}),
        }
      : null;

    const mediaWaitingForResolve =
      waitingDetailClassification ||
      (detail.isLoading && !effectiveDetailItem) ||
      (!mediaEmbedUrl && !showNative && mediaStream.isPending) ||
      (playerMode === "native" && !showNative && mediaStream.isPending);
    const mediaDownloadAvailable = mediaWaitingForResolve
      ? undefined
      : Boolean(activePreferredMediaStream);
    const mediaDownloadServerId = activePreferredMediaStream
      ? activeMediaServer?.kind === "stream"
        ? activeMediaServer.id
        : directMediaServers[0]?.id
      : undefined;
    const mediaDownloadServerLabel = activePreferredMediaStream
      ? activeMediaServer?.kind === "stream"
        ? activeMediaServer.displayLabel
        : directMediaServers[0]?.displayLabel
      : undefined;

    const handleSelectMediaAuto = () => {
      setSelectedServerId("auto");
      setFailedServerIds([]);
      setFailedEmbedUrls([]);
      setEmbedIndex(0);
      setIframeLoaded(false);
      setAutoSwitchNote(null);
      const best =
        filteredMediaServers.find((s) => s.kind === "stream" && s.available) ??
        filteredMediaServers.find((s) => s.available) ??
        mediaServerList.find((s) => s.kind === "stream" && s.available) ??
        mediaServerList.find((s) => s.available);
      if (best) {
        setPlayerMode(best.kind === "stream" ? "native" : "embed");
        if (best.sourceIndex !== undefined) setSelectedSourceIndex(best.sourceIndex);
        if (best.embedIndex !== undefined) setEmbedIndex(best.embedIndex);
      }
    };

    const handleSelectMediaServer = (srv: MediaServerOption) => {
      setSelectedServerId(srv.id);
      setFailedServerIds((prev) => prev.filter((idVal) => idVal !== srv.id));
      setIframeLoaded(false);
      setAutoSwitchNote(null);
      if (srv.kind === "stream") {
        setSelectedSourceIndex(srv.sourceIndex ?? 0);
        setPlayerMode("native");
      } else {
        setEmbedIndex(srv.embedIndex ?? 0);
        setPlayerMode("embed");
      }
    };

    const handleSelectMediaLangGroup = (group: MediaServerLangGroup) => {
      setMediaLangGroup(group);
      const matching = filterMediaServersByLanguage(mediaServerList, group);
      if (
        !isAutoMediaServer &&
        activeMediaServer &&
        group !== "all" &&
        activeMediaServer.langGroup !== group
      ) {
        const firstInGroup =
          matching.find((s) => s.kind === "stream" && s.available) ??
          matching.find((s) => s.available);
        if (firstInGroup) {
          handleSelectMediaServer(firstInGroup);
        } else {
          setSelectedServerId("auto");
        }
      } else if (isAutoMediaServer && group !== "all") {
        const firstInGroup =
          matching.find((s) => s.kind === "stream" && s.available) ??
          matching.find((s) => s.available);
        if (firstInGroup) {
          setPlayerMode(firstInGroup.kind === "stream" ? "native" : "embed");
          if (firstInGroup.embedIndex !== undefined) setEmbedIndex(firstInGroup.embedIndex);
        }
      }
    };

    const mediaDrawer = !isMovie && episodesOpen && (
      <MediaEpisodeDrawer
        id={id}
        season={season}
        ep={ep}
        seasons={seasons}
        drawerSeason={drawerSeason}
        drawerEpisodes={drawerEpisodes}
        includeSubtitles={includeSubtitles}
        downloadItem={downloadItem}
        onSelectSeason={setDrawerSeason}
        onSwitchEpisode={(epNum, itemSeason) => switchEpisode(epNum, itemSeason)}
        onClose={() => setEpisodesOpen(false)}
      />
    );

    const mediaSubtitleLabel = isMovie
      ? `${t("watch.fullMovie")}${
          activeMediaServer?.langTag
            ? ` · ${activeMediaServer.langTag}`
            : lang === "fr"
              ? " · FR"
              : ""
        }`
      : `${seasons.length > 1 ? `${t("detail.season")} ${season} · ` : ""}${t("detail.episode")} ${ep}${
          currentEp?.title && currentEp.title !== `Episode ${ep}` ? ` — ${currentEp.title}` : ""
        }`;

    const stageLoadingOrFallback = mediaWaitingForResolve || (!showNative && !mediaEmbedUrl);

    return (
      <div className="fixed inset-0 z-50 flex flex-col overflow-y-auto overflow-x-hidden bg-scrim">
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-foreground/10 bg-scrim/95 px-2.5 py-2 backdrop-blur-md sm:gap-3 sm:px-5 sm:py-3 [@media(max-height:500px)]:py-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
            <Button
              variant="glass"
              size="round"
              className="min-h-[44px] min-w-[44px] shrink-0 sm:size-10 sm:min-h-0 sm:min-w-0"
              aria-label={t("common.back")}
              onClick={goBack}
            >
              <ArrowLeft className="size-5" />
            </Button>
            <div className="min-w-0">
              <p className="truncate font-display text-sm font-semibold sm:text-lg">
                {title || ""}
              </p>
              <p className="truncate text-xs text-muted-foreground">{mediaSubtitleLabel}</p>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5 sm:gap-2">
            <LanguageToggle compact />
            {!isMovie && (
              <>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant="glass"
                    size="round"
                    className="size-10 sm:size-9"
                    disabled={!prevTarget}
                    aria-label={t("watch.prevEpisode")}
                    onClick={() => prevTarget && switchEpisode(prevTarget.ep, prevTarget.season)}
                  >
                    <ChevronLeft className="size-4" />
                  </Button>
                  <Button
                    type="button"
                    variant="glass"
                    size="round"
                    className="size-10 sm:size-9"
                    disabled={!nextTarget}
                    aria-label={t("watch.nextEpisode")}
                    onClick={() =>
                      nextTarget &&
                      switchEpisode(nextTarget.ep, nextTarget.season, { freshStart: true })
                    }
                  >
                    <ChevronRight className="size-4" />
                  </Button>
                </div>
                <Button
                  type="button"
                  variant="glass"
                  size="sm"
                  className="min-h-[44px] rounded-full px-3 text-xs sm:h-9 sm:min-h-0"
                  onClick={() => setEpisodesOpen((o) => !o)}
                >
                  <ListVideo className="size-3.5" />
                  <span>
                    {seasons.length > 1
                      ? `S${season} · ${lang === "fr" ? "Ép." : "Ep"} ${ep}`
                      : `${lang === "fr" ? "Ép." : "Ep"} ${ep}`}
                  </span>
                  {seasonEpisodes.length > 0 && (
                    <span className="text-muted-foreground">/ {seasonEpisodes.length}</span>
                  )}
                </Button>
              </>
            )}
          </div>
        </header>

        <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col items-center justify-center gap-3 px-2 py-3 sm:px-4 sm:py-4">
          <div
            data-testid="media-player-stage"
            data-landscape={persistedLandscape ? "true" : undefined}
            className={cn(
              "relative flex aspect-video w-full flex-col overflow-hidden rounded-xl border border-foreground/10 bg-black shadow-card",
              stageLoadingOrFallback &&
                persistedCssLandscape &&
                "fixed left-1/2 top-1/2 z-[9999] aspect-auto h-[100vw] w-[100dvh] max-w-none -translate-x-1/2 -translate-y-1/2 rotate-90 rounded-none border-0",
              stageLoadingOrFallback &&
                !persistedCssLandscape &&
                persistedLandscape &&
                "fixed inset-0 z-[9999] aspect-auto h-[100dvh] w-full max-w-none rounded-none border-0",
              !persistedLandscape &&
                !mediaWaitingForResolve &&
                !showNative &&
                Boolean(mediaEmbedUrl) &&
                "min-h-[60vh] sm:min-h-[min(72vh,680px)]",
            )}
          >
            {mediaWaitingForResolve ? (
              <WatchPosterSkeleton
                poster={effectiveDetailItem?.backdrop ?? effectiveDetailItem?.poster ?? null}
                label={
                  isMovie
                    ? t("watch.loadingMovie")
                    : t("watch.loadingSeasonEp")
                        .replace("{season}", String(season))
                        .replace("{ep}", String(ep))
                }
              />
            ) : showNative && activeMediaServer?.streamUrl ? (
              <NativePlayerSlot
                session={{
                  sessionKey: `${epKey}:media:${activeMediaServer.id}:${lang}`,
                  watchHref,
                  watchTarget,
                  hideTopBar: true,
                  stream: {
                    url: activeMediaServer.streamUrl,
                    type:
                      activeMediaServer.streamType ?? inferStreamType(activeMediaServer.streamUrl),
                    provider: activeMediaServer.provider,
                    isDemo: false,
                    ...(activeMediaServer.headers ? { headers: activeMediaServer.headers } : {}),
                    subtitles: activeMediaServer.subtitles ?? mediaStream.data?.subtitles ?? [],
                    ...(nativeMediaSources.length ? { sources: nativeMediaSources } : {}),
                  },
                  title: title || "",
                  subtitle: mediaSubtitleLabel,
                  poster: effectiveDetailItem?.backdrop ?? effectiveDetailItem?.poster ?? null,
                  initialTime: initialEpisodeTime,
                  persistLandscapeScope: "watch",
                  nextLabel: nextTarget
                    ? seasons.length > 1
                      ? `${t("detail.season")} ${nextTarget.season} · Ep ${nextTarget.ep}`
                      : `${t("detail.episode")} ${nextTarget.ep}`
                    : null,
                  selectedSourceIndex: activeNativeMediaIdx,
                  skipIntroSeconds:
                    settings.skipIntroSeconds === 0 ? 0 : isMovie ? 90 : settings.skipIntroSeconds,
                  preferSubtitles: settings.autoShowSubtitles,
                  preferredAudioLang:
                    activeMediaServer.langTag === "FR" ||
                    activeMediaServer.langTag === "VF" ||
                    activeMediaServer.langTag === "VOSTFR"
                      ? "fr"
                      : lang,
                }}
                callbacks={{
                  onTimeProgress: handleTimeProgress,
                  onBack: goBack,
                  onPrev: prevTarget ? () => switchEpisode(prevTarget.ep, prevTarget.season) : null,
                  onNext: nextTarget
                    ? () => switchEpisode(nextTarget.ep, nextTarget.season, { freshStart: true })
                    : null,
                  onSwitchEmbed:
                    embedFallbacks.length > 0
                      ? () => {
                          const firstEmbed =
                            filteredMediaServers.find((s) => s.kind === "embed") ??
                            mediaServerList.find((s) => s.kind === "embed");
                          if (firstEmbed) setSelectedServerId(firstEmbed.id);
                          switchToEmbedMode();
                        }
                      : undefined,
                  onSelectSourceIndex: (idx) => {
                    const target = nativeMediaSources[idx];
                    if (target?.serverId) {
                      setSelectedServerId(target.serverId);
                      setPlayerMode("native");
                      setSelectedSourceIndex(idx);
                    }
                  },
                }}
              />
            ) : mediaEmbedUrl ? (
              <>
                <EmbedModeSync />
                <EmbedPlayerFrame
                  src={mediaEmbedUrl}
                  title={
                    isMovie ? `${title || "Movie"}` : `${title || "Series"} — S${season} E${ep}`
                  }
                  persistScope="watch"
                  className="h-full w-full flex-1 self-stretch border-0 rounded-none"
                  onLoad={() => setIframeLoaded(true)}
                  onError={() => advanceEmbedServer(mediaEmbedUrl, embedFallbacks)}
                />
              </>
            ) : (
              <div
                data-testid="media-unavailable-state"
                className="relative flex flex-1 flex-col items-center justify-center overflow-hidden p-6 text-center"
              >
                {(effectiveDetailItem?.backdrop ?? effectiveDetailItem?.poster) && (
                  <img
                    src={effectiveDetailItem?.backdrop ?? effectiveDetailItem?.poster ?? ""}
                    alt=""
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-30 blur-sm"
                  />
                )}
                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black via-black/75 to-black/50" />
                <div className="relative z-10 m-auto flex w-full max-w-lg flex-col items-center gap-4">
                  {showMediaUnreleasedCountdown && effectiveDetailItem ? (
                    <ReleaseCountdown
                      item={effectiveDetailItem}
                      episode={isMovie ? null : ep}
                      season={season}
                      lang={lang}
                    />
                  ) : (
                    <p className="font-display text-lg font-semibold sm:text-xl">
                      {mediaStream.data?.titleUnavailable
                        ? t("watch.titleNotAvailableYet")
                        : mediaStream.data?.error || t("watch.streamUnavailable")}
                    </p>
                  )}
                  <Button
                    data-testid="media-retry-sources-button"
                    variant="brand"
                    className="min-h-[44px]"
                    onClick={() => {
                      setFailedServerIds([]);
                      setFailedEmbedUrls([]);
                      setSelectedServerId("auto");
                      setEmbedIndex(0);
                      if (!detail.data) void detail.refetch();
                      void mediaStream.refetch();
                    }}
                  >
                    <RefreshCw className="size-4" />{" "}
                    {mediaStream.data?.titleUnavailable
                      ? t("watch.retryCheckOtherSources")
                      : t("watch.retryStream")}
                  </Button>
                </div>
              </div>
            )}
          </div>

          <MediaControlBar
            languageTabs={mediaLanguageTabs}
            selectedLangGroup={mediaLangGroup}
            onSelectLangGroup={handleSelectMediaLangGroup}
            effectiveAutoServer={effectiveAutoMediaServer}
            activeServer={activeMediaServer}
            filteredServers={filteredMediaServers}
            onSelectAuto={handleSelectMediaAuto}
            onSelectServer={handleSelectMediaServer}
            includeSubtitles={includeSubtitles}
            onToggleIncludeSubtitles={() => {
              const next = !includeSubtitles;
              setIncludeSubtitles(next);
              userSettings.update({ downloadIncludeSubtitles: next });
            }}
            downloadItem={downloadItem}
            season={isMovie ? 1 : season}
            ep={isMovie ? 1 : ep}
            activePreferredStream={activePreferredMediaStream}
            downloadServerId={mediaDownloadServerId}
            downloadServerLabel={mediaDownloadServerLabel}
            mediaDownloadAvailable={mediaDownloadAvailable}
          />

          {(autoSwitchNote ||
            (!mediaWaitingForResolve && !showNative && embedFallbacks.length > 0)) && (
            <EmbedFallbackStrip
              variant="anime"
              noticeText={autoSwitchNote ?? t("watch.embedNotice")}
              showEmbedPills={!showNative}
              embeds={embedFallbacks}
              safeEmbedIdx={safeEmbedIdx}
              activeEmbedUrl={mediaEmbedUrl}
              onSelectEmbedIdx={(idx) => {
                setIframeLoaded(false);
                setEmbedIndex(idx);
                const matchingServer = mediaServerList.find(
                  (s) => s.kind === "embed" && s.embedIndex === idx,
                );
                if (matchingServer) setSelectedServerId(matchingServer.id);
              }}
              onAdvanceEmbed={(badUrl) => advanceEmbedServer(badUrl, embedFallbacks)}
            />
          )}
        </main>

        <WatchDiscordPrompt />
        {mediaDrawer}
      </div>
    );
  }

  const customEmbedItem = effectiveDetailItem ?? {
    source,
    id,
    title: title || "SHADOW Video",
    mediaType: inferredMediaType,
  };
  const customEmbedServers = streamUrl
    ? normalizeMediaServers({
        embedFallbacks: [{ label: t("watch.directEmbed"), url: streamUrl }],
        siteLang: lang,
        section: effectiveDetailItem?.section,
        titleLang: effectiveDetailItem?.language,
      })
    : [];

  return (
    <div className="fixed inset-0 z-50 flex flex-col overflow-y-auto overflow-x-hidden bg-scrim">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-foreground/10 bg-scrim/95 px-2.5 py-2 backdrop-blur-md sm:gap-3 sm:px-5 sm:py-3">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <Button
            variant="glass"
            size="round"
            className="min-h-[44px] min-w-[44px] shrink-0 sm:size-10 sm:min-h-0 sm:min-w-0"
            aria-label={t("common.back")}
            onClick={goBack}
          >
            <ArrowLeft className="size-5" />
          </Button>
          <div className="min-w-0">
            <p className="truncate font-display text-sm font-semibold sm:text-lg">{title || ""}</p>
            <p className="text-xs text-muted-foreground">{t("watch.nowPlaying")}</p>
          </div>
        </div>
        <LanguageToggle compact />
      </header>
      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col items-center justify-center gap-3 px-2 py-3 sm:px-4 sm:py-4">
        <div
          data-testid="media-player-stage"
          className="relative flex aspect-video min-h-[60vh] w-full flex-col overflow-hidden rounded-xl border border-foreground/10 bg-black shadow-card sm:min-h-[min(72vh,680px)]"
        >
          {detail.isLoading ? (
            <WatchPosterSkeleton poster={null} />
          ) : streamUrl ? (
            <>
              <EmbedModeSync />
              <EmbedPlayerFrame
                src={streamUrl}
                title={title}
                persistScope="watch"
                className="h-full w-full flex-1 self-stretch border-0 rounded-none"
                referrerPolicy="no-referrer"
              />
            </>
          ) : (
            <div className="m-auto flex flex-col items-center gap-4 p-6 text-center">
              <p className="font-display text-xl font-semibold">{t("watch.streamUnavailable")}</p>
              <Button variant="glass" size="xl" onClick={goBack}>
                {t("common.goBack")}
              </Button>
            </div>
          )}
        </div>
        {streamUrl && (
          <MediaControlBar
            languageTabs={buildMediaServerLanguageTabs(customEmbedServers, lang)}
            selectedLangGroup="all"
            onSelectLangGroup={() => {}}
            effectiveAutoServer
            activeServer={customEmbedServers[0] ?? null}
            filteredServers={customEmbedServers}
            onSelectAuto={() => {}}
            onSelectServer={() => {}}
            includeSubtitles={includeSubtitles}
            onToggleIncludeSubtitles={() => {
              const next = !includeSubtitles;
              setIncludeSubtitles(next);
              userSettings.update({ downloadIncludeSubtitles: next });
            }}
            downloadItem={customEmbedItem}
            season={inferredMediaType === "movie" ? 1 : season}
            ep={inferredMediaType === "movie" ? 1 : ep}
            activePreferredStream={null}
            mediaDownloadAvailable={false}
          />
        )}
      </main>
      <WatchDiscordPrompt />
    </div>
  );
}
