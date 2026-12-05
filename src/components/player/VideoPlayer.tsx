import Hls, { type Level } from "hls.js";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useT, type SiteLanguage } from "@/lib/i18n";
import { computeBufferAheadSeconds, playbackBufferMonitor } from "@/lib/player/buffer-monitor";
import {
  exitLandscapeFullscreen,
  getFullscreenElement,
  isMobileDeviceViewport,
  useLandscapeFullscreen,
} from "@/lib/player/fullscreen";
import { activeCueText, parseVtt, type SubtitleCue } from "@/lib/player/subtitles";
import type { ResolvedStream, StreamSource, SubtitleTrack } from "@/lib/stream/resolver";
import {
  fetchAniSkipSegments,
  normalizeSkipInterval,
  type SkipSegments,
} from "@/lib/stream/skip-times";
import { userSettings } from "@/lib/settings/store";
import { cn } from "@/lib/utils";
import { PlayerControls } from "./PlayerControls";
import {
  PlayerBufferingStatus,
  PlayerCenterIndicators,
  PlayerErrorOverlay,
  PlayerPosterSkeleton,
  PlayerShortcutsDialog,
  PlayerSkipButton,
  PlayerSubtitlesOverlay,
  PlayerTopBar,
  PlayerUpNextOverlay,
} from "./PlayerOverlays";
import type { AudioTrackOption } from "./PlayerUiPrimitives";

export type { AudioTrackOption };

export const PRIMARY_SERVER_TIMEOUT_MS = 16_000;

export interface PlayerLiveState {
  playing: boolean;
  waiting: boolean;
  currentTime: number;
  duration: number;
  bufferedEnd: number;
  bufferAheadSeconds: number;
  pipActive: boolean;
}

export interface VideoPlayerProps {
  stream: ResolvedStream;
  title: string;
  subtitle?: string | null | undefined;
  poster?: string | null | undefined;
  initialTime?: number | undefined;
  onTimeProgress?: ((currentTime: number, duration: number) => void) | undefined;
  onPlaybackState?: ((snapshot: PlayerLiveState) => void) | undefined;
  onBack: () => void;
  onPrev?: (() => void) | null | undefined;
  onNext?: (() => void) | null | undefined;
  nextLabel?: string | null | undefined;
  onSwitchEmbed?: (() => void) | undefined;
  selectedSourceIndex?: number | undefined;
  onSelectSourceIndex?: ((index: number) => void) | undefined;
  /** Number of seconds to jump forward when Skip Intro is clicked (0 disables skip buttons). */
  skipIntroSeconds?: number | undefined;
  /** Optional MAL + episode metadata to resolve/refine exact intro & outro markers via AniSkip. */
  skipLookup?: { malId?: number | null; episode?: number | null } | undefined;
  /** Optional controls rendered on the right side of the top player bar. */
  topRight?: ReactNode | undefined;
  /** Whether to auto-enable preferred subtitles initially (defaults true). */
  preferSubtitles?: boolean | undefined;
  /** Preferred spoken audio track language inside multi-audio HLS/video streams. */
  preferredAudioLang?: "en" | "fr" | "ja" | undefined;
  /** Hide the internal overlay top bar when WatchPage renders an external header. */
  hideTopBar?: boolean | undefined;
  /** Feed items set active=false (preload="metadata"); active playback immediately switches to preload="auto". */
  active?: boolean | undefined;
  /** Explicit override for HTMLVideoElement preload attribute. */
  preload?: "none" | "metadata" | "auto" | undefined;
  /** Compact mode strips full overlay controls when docked in MiniPlayerBar. */
  compact?: boolean | undefined;
  /** Optional scope key for preserving landscape orientation across episode transitions. */
  persistLandscapeScope?: string | null | undefined;
  /** Optional ref callback to expose underlying HTMLVideoElement for mini-player controls & PiP. */
  videoElementRef?: ((el: HTMLVideoElement | null) => void) | undefined;
}

function readAutoNextPref(): boolean {
  return userSettings.get().autoPlayNext;
}

function fitAspectBox(
  containerW: number,
  containerH: number,
  aspect: number,
): { width: number; height: number } | null {
  if (containerW <= 0 || containerH <= 0 || !Number.isFinite(aspect) || aspect <= 0) return null;
  const containerAspect = containerW / containerH;
  if (containerAspect > aspect) {
    return { width: Math.round(containerH * aspect), height: Math.round(containerH) };
  }
  return { width: Math.round(containerW), height: Math.round(containerW / aspect) };
}

type NativeAudioTrackList = {
  length: number;
  [index: number]: { id?: string; label?: string; language?: string; enabled: boolean };
};

const NON_ENGLISH_AUDIO_RE =
  /(?:^|[^a-z])(?:hi|hin|hindi|ta|tam|tamil|te|tel|telugu|ml|mal|malayalam|kn|kan|kannada|bn|ben|bengali|mr|mar|marathi|pa|pan|punjabi|ur|urd|urdu|es|esp|spa|spanish|espa[nñ]ol|latino|latam|de|ger|deu|german|deutsch|it|ita|italian|pt|por|portuguese|dublado|ru|rus|russian|ar|ara|arabic|tr|tur|turkish|ko|kor|korean|zh|chi|chinese|pl|pol|polish|nl|dut|dutch|th|tha|thai|vi|vie|vietnamese|id|ind|indonesian)(?:$|[^a-z])/i;

export function pickPreferredAudioTrack(
  tracks: AudioTrackOption[],
  preferred?: "en" | "fr" | "ja",
): number {
  if (tracks.length <= 1 || !preferred) return tracks[0]?.id ?? -1;
  const matchers: Record<"en" | "fr" | "ja", RegExp> = {
    en: /(?:^|[^a-z])(?:en|eng|english|anglais|dub|us|usa)(?:$|[^a-z])/i,
    fr: /(?:^|[^a-z])(?:fr|fre|fra|french|fran[cç]ais|francais|vf|vff|vfq|truefrench)(?:$|[^a-z])/i,
    ja: /(?:^|[^a-z])(?:ja|jp|jpn|japanese|japonais|orig|original)(?:$|[^a-z])/i,
  };
  const re = matchers[preferred];
  const exact = tracks.find((tr) => re.test(tr.lang.trim()) || re.test(tr.name.trim()));
  if (exact) return exact.id;
  if (preferred === "en") {
    // Reject explicit Hindi/Tamil/Spanish/French/Japanese tracks so an untagged track wins over foreign dubs.
    const nonForeign = tracks.find((tr) => {
      const hay = `${tr.lang} ${tr.name}`;
      return !matchers.fr.test(hay) && !matchers.ja.test(hay) && !NON_ENGLISH_AUDIO_RE.test(hay);
    });
    if (nonForeign) return nonForeign.id;
  }
  return tracks[0]?.id ?? -1;
}

function isFrenchSubTrack(track: SubtitleTrack): boolean {
  return (
    /^(fr|fre|fra)\b/i.test((track.lang ?? "").trim()) ||
    /\b(french|fran[cç]ais|vostfr|vf)\b/i.test(track.label ?? "")
  );
}

function pickPreferredSubTrack(
  subtitles: SubtitleTrack[],
  lang: SiteLanguage,
  preferSubtitles = true,
): number {
  if (!preferSubtitles || subtitles.length === 0) return -1;
  if (lang === "fr") {
    const frIdx = subtitles.findIndex(isFrenchSubTrack);
    return frIdx >= 0 ? frIdx : -1;
  }
  const enIdx = subtitles.findIndex(
    (s) =>
      /^(en|eng)\b/i.test((s.lang ?? "").trim()) || /\b(english|anglais)\b/i.test(s.label ?? ""),
  );
  return enIdx >= 0 ? enIdx : 0;
}

export async function raceSecondarySources(
  candidates: StreamSource[],
  timeoutMs = 2500,
  externalSignal?: AbortSignal,
): Promise<number | null> {
  if (candidates.length === 0 || typeof fetch === "undefined") return null;
  if (externalSignal?.aborted) return null;

  const ctrl = new AbortController();
  const onExternalAbort = () => ctrl.abort();
  externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

  return new Promise<number | null>((resolve) => {
    let done = false;
    let settled = 0;
    const finish = (winner: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
      ctrl.abort();
      resolve(winner);
    };

    const timer = setTimeout(() => finish(null), timeoutMs);

    candidates.forEach((candidate, idx) => {
      void (async () => {
        try {
          if (candidate.type === "hls" || /\.m3u8(\?|$)/i.test(candidate.url)) {
            const res = await fetch(candidate.url, { method: "GET", signal: ctrl.signal });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const text = (await res.text()).trim();
            if (!text || text.startsWith("<") || !text.includes("#EXTM3U")) {
              throw new Error("Invalid HLS manifest");
            }
          } else {
            let res = await fetch(candidate.url, { method: "HEAD", signal: ctrl.signal });
            if (res.status === 405 || res.status === 501) {
              res = await fetch(candidate.url, {
                method: "GET",
                headers: { Range: "bytes=0-1" },
                signal: ctrl.signal,
              });
            }
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
          }
          finish(idx);
        } catch {
          settled += 1;
          if (settled >= candidates.length) {
            finish(null);
          }
        }
      })();
    });
  });
}

export default function VideoPlayer({
  stream,
  title,
  subtitle,
  poster,
  initialTime = 0,
  onTimeProgress,
  onPlaybackState,
  onBack,
  onPrev,
  onNext,
  nextLabel,
  onSwitchEmbed,
  selectedSourceIndex,
  onSelectSourceIndex,
  skipIntroSeconds = 85,
  skipLookup,
  topRight,
  preferSubtitles = true,
  preferredAudioLang,
  hideTopBar = false,
  active = true,
  preload,
  compact = false,
  persistLandscapeScope,
  videoElementRef,
}: VideoPlayerProps) {
  const { lang, t } = useT();
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const appliedSeekUrlRef = useRef<string | null>(null);
  const resumeOverrideRef = useRef<number | null>(null);
  const initialTimeRef = useRef(initialTime);
  const onProgressRef = useRef(onTimeProgress);
  const onPlaybackStateRef = useRef(onPlaybackState);
  const onSelectSourceRef = useRef(onSelectSourceIndex);
  const videoElementCallbackRef = useRef(videoElementRef);
  const lastReportRef = useRef(0);

  initialTimeRef.current = initialTime;
  onProgressRef.current = onTimeProgress;
  onPlaybackStateRef.current = onPlaybackState;
  onSelectSourceRef.current = onSelectSourceIndex;
  videoElementCallbackRef.current = videoElementRef;

  const effectivePreload: "none" | "metadata" | "auto" = preload ?? (active ? "auto" : "metadata");

  const sourcesSignature = JSON.stringify(
    stream.sources?.length
      ? stream.sources.map((s) => [
          s.url,
          s.type,
          s.label,
          s.lang ?? "",
          s.subtitles?.map((t) => t.url) ?? [],
        ])
      : [[stream.url, stream.type, "Server 1", "", []]],
  );

  const activeSources = useMemo<StreamSource[]>(() => {
    if (stream.sources?.length) {
      return stream.sources;
    }
    return [{ url: stream.url, type: stream.type, label: "Server 1" }];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourcesSignature]);

  const activeSourcesRef = useRef(activeSources);
  activeSourcesRef.current = activeSources;

  const preferredAudioLangRef = useRef(preferredAudioLang);
  preferredAudioLangRef.current = preferredAudioLang;
  const manualAudioChoiceRef = useRef(false);

  const [sourceIndex, setSourceIndex] = useState(() =>
    typeof selectedSourceIndex === "number" &&
    selectedSourceIndex >= 0 &&
    selectedSourceIndex < activeSources.length
      ? selectedSourceIndex
      : 0,
  );
  const [reloadNonce, setReloadNonce] = useState(0);
  const [switchingMessage, setSwitchingMessage] = useState<string | null>(null);

  const currentSource = activeSources[sourceIndex] ?? activeSources[0]!;
  const activeUrl = currentSource.url;
  const activeType = currentSource.type;

  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(active);
  const [hasFirstFrame, setHasFirstFrame] = useState(false);
  const [pipActive, setPipActive] = useState(false);
  const [current, setCurrent] = useState(initialTime > 0 ? initialTime : 0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const lastNonZeroVolumeRef = useRef(1);
  const [levels, setLevels] = useState<Level[]>([]);
  const [level, setLevel] = useState(-1);
  const [activeLevel, setActiveLevel] = useState(-1);
  const [audioTracks, setAudioTracks] = useState<AudioTrackOption[]>([]);
  const [audioTrackIndex, setAudioTrackIndex] = useState(-1);
  const [rate, setRate] = useState(1);
  const {
    fullscreen,
    pseudoFullscreen,
    isLandscape,
    cssLandscapeForced,
    toggleFullscreen: runLandscapeFullscreen,
    toggleOrientation: runToggleOrientation,
  } = useLandscapeFullscreen(containerRef, videoRef, { persistScope: persistLandscapeScope });
  const [controlsVisible, setControlsVisible] = useState(true);
  const [revealGuard, setRevealGuard] = useState(false);
  const revealGuardRef = useRef(false);
  const controlsHiddenOnGestureRef = useRef(false);
  const lastTouchTimeRef = useRef(0);
  const revealGuardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const topBarRef = useRef<HTMLDivElement>(null);
  const bottomControlsRef = useRef<HTMLDivElement>(null);
  const [controlsBounds, setControlsBounds] = useState({ topH: 0, bottomH: 0 });
  const [menu, setMenu] = useState<null | "settings" | "servers">(null);
  const menuRef = useRef(menu);
  menuRef.current = menu;
  const [error, setError] = useState<string | null>(null);
  const [introDismissed, setIntroDismissed] = useState(false);
  const [outroDismissed, setOutroDismissed] = useState(false);
  const [fetchedSkipSegments, setFetchedSkipSegments] = useState<SkipSegments | null>(null);
  const [aniSkipLookupPending, setAniSkipLookupPending] = useState(false);
  const [autoNext, setAutoNext] = useState<boolean>(readAutoNextPref);
  const [autoSkipIntro, setAutoSkipIntro] = useState<boolean>(
    () => userSettings.get().autoSkipIntro,
  );
  const autoSkippedIntroKeyRef = useRef<string | null>(null);
  const autoSkippedOutroKeyRef = useRef<string | null>(null);
  const [upNextIn, setUpNextIn] = useState<number | null>(null);
  const [endedManual, setEndedManual] = useState(false);
  const [videoAspect, setVideoAspect] = useState(16 / 9);
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const [vttCues, setVttCues] = useState<SubtitleCue[]>([]);
  const [nativeCueText, setNativeCueText] = useState("");
  const [rafCueText, setRafCueText] = useState("");
  const [subOffset, setSubOffset] = useState(0);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [osdMessage, setOsdMessage] = useState<string | null>(null);
  const osdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [centerPulse, setCenterPulse] = useState<{ kind: "play" | "pause"; key: number } | null>(
    null,
  );
  const pulseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activateRevealGuard = useCallback((ms = 360) => {
    revealGuardRef.current = true;
    setRevealGuard(true);
    if (revealGuardTimerRef.current) clearTimeout(revealGuardTimerRef.current);
    revealGuardTimerRef.current = setTimeout(() => {
      revealGuardRef.current = false;
      controlsHiddenOnGestureRef.current = false;
      setRevealGuard(false);
    }, ms);
  }, []);

  const clearRevealGuardSoon = useCallback((ms = 0) => {
    if (revealGuardTimerRef.current) clearTimeout(revealGuardTimerRef.current);
    revealGuardTimerRef.current = setTimeout(() => {
      revealGuardRef.current = false;
      controlsHiddenOnGestureRef.current = false;
      setRevealGuard(false);
    }, ms);
  }, []);

  const triggerCenterPulse = useCallback((kind: "play" | "pause") => {
    setCenterPulse({ kind, key: Date.now() + Math.random() });
    if (pulseTimerRef.current) clearTimeout(pulseTimerRef.current);
    pulseTimerRef.current = setTimeout(() => {
      setCenterPulse(null);
    }, 460);
  }, []);

  const reportBufferAndState = useCallback(
    (
      v: HTMLVideoElement | null,
      overrides?: { playing?: boolean; waiting?: boolean; pipActive?: boolean },
    ) => {
      if (!v) return;
      const isPlaying = overrides?.playing ?? !v.paused;
      const isWaiting = overrides?.waiting ?? false;
      const isPip =
        overrides?.pipActive ??
        Boolean(typeof document !== "undefined" && document.pictureInPictureElement === v);
      const { bufferedEnd, bufferAheadSeconds } = computeBufferAheadSeconds(
        v.buffered,
        v.currentTime,
      );
      playbackBufferMonitor.report({
        active: Boolean(active),
        playing: isPlaying,
        waiting: isWaiting,
        currentTime: v.currentTime || 0,
        bufferedEnd,
        bufferAheadSeconds,
      });
      onPlaybackStateRef.current?.({
        playing: isPlaying,
        waiting: isWaiting,
        currentTime: v.currentTime || 0,
        duration: Number.isFinite(v.duration) ? v.duration : 0,
        bufferedEnd,
        bufferAheadSeconds,
        pipActive: isPip,
      });
    },
    [active],
  );

  useEffect(() => {
    const el = videoRef.current;
    videoElementCallbackRef.current?.(el);
    return () => {
      videoElementCallbackRef.current?.(null);
      playbackBufferMonitor.reset();
    };
  }, []);

  const announce = useCallback((msg: string) => {
    setOsdMessage(msg);
    if (osdTimer.current) clearTimeout(osdTimer.current);
    osdTimer.current = setTimeout(() => setOsdMessage(null), 1100);
  }, []);

  const rawSubtitles = currentSource.subtitles?.length
    ? currentSource.subtitles
    : (stream.subtitles ?? []);
  const subtitlesSignature = JSON.stringify(
    rawSubtitles.map((s) => [s.url, s.lang ?? "", s.label ?? ""]),
  );
  const subtitles = useMemo(
    () => rawSubtitles,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [subtitlesSignature],
  );
  const [subTrack, setSubTrack] = useState<number>(() =>
    pickPreferredSubTrack(subtitles, lang, preferSubtitles),
  );
  const failedSubtitleUrlsRef = useRef<Set<string>>(new Set());

  const streamResetKey = `${stream.url}::${sourcesSignature}`;
  const resetIdentityRef = useRef({
    title,
    subtitle: subtitle ?? "",
    initialTime,
  });

  useEffect(() => {
    const v = videoRef.current;
    const prev = resetIdentityRef.current;
    const sameEpisodeIdentity = prev.title === title && prev.subtitle === (subtitle ?? "");
    const resetToStart = !sameEpisodeIdentity || (initialTime === 0 && prev.initialTime > 0);
    resetIdentityRef.current = { title, subtitle: subtitle ?? "", initialTime };
    const preservedTime = !resetToStart && v && v.currentTime > 1 ? v.currentTime : null;
    setReloadNonce(0);
    setSwitchingMessage(null);
    resumeOverrideRef.current = preservedTime;
    if (resetToStart) {
      const startAt = initialTime > 0 ? initialTime : 0;
      setCurrent(startAt);
      if (v) {
        try {
          v.currentTime = startAt;
        } catch {
          /* ignore */
        }
      }
      autoSkippedIntroKeyRef.current = null;
      autoSkippedOutroKeyRef.current = null;
    }
    setIntroDismissed(false);
    setOutroDismissed(false);
    setUpNextIn(null);
    setEndedManual(false);
    appliedSeekUrlRef.current = null;
  }, [streamResetKey, title, subtitle, initialTime]);

  useEffect(() => {
    setAutoSkipIntro(userSettings.get().autoSkipIntro);
    return userSettings.subscribe(() => {
      setAutoSkipIntro(userSettings.get().autoSkipIntro);
    });
  }, []);

  const lookupMalId = skipLookup?.malId ?? null;
  const lookupEpisode = skipLookup?.episode ?? null;
  const lookupDurationBucket = duration > 30 ? Math.round(duration / 15) * 15 : 0;

  useEffect(() => {
    setFetchedSkipSegments(null);
  }, [lookupMalId, lookupEpisode]);

  useEffect(() => {
    if (!lookupMalId || !lookupEpisode || skipIntroSeconds <= 0) {
      setAniSkipLookupPending(false);
      return;
    }
    const hasServerIntro = Boolean(stream.skipSegments?.intro || currentSource.skipSegments?.intro);
    const hasServerOutro = Boolean(stream.skipSegments?.outro || currentSource.skipSegments?.outro);
    // Avoid duplicate lookup on mount when server already resolved both intervals and duration is unknown yet.
    if (hasServerIntro && hasServerOutro && lookupDurationBucket === 0) {
      setAniSkipLookupPending(false);
      return;
    }
    let cancelled = false;
    setAniSkipLookupPending(!hasServerIntro && !hasServerOutro && !fetchedSkipSegments);
    void fetchAniSkipSegments(lookupMalId, lookupEpisode, lookupDurationBucket).then((segs) => {
      if (cancelled) return;
      setAniSkipLookupPending(false);
      if (segs) setFetchedSkipSegments(segs);
    });
    return () => {
      cancelled = true;
    };
  }, [
    lookupMalId,
    lookupEpisode,
    lookupDurationBucket,
    skipIntroSeconds,
    stream.skipSegments?.intro,
    stream.skipSegments?.outro,
    currentSource.skipSegments?.intro,
    currentSource.skipSegments?.outro,
    fetchedSkipSegments,
  ]);

  useEffect(() => {
    const nextIdx =
      typeof selectedSourceIndex === "number" &&
      selectedSourceIndex >= 0 &&
      selectedSourceIndex < activeSources.length
        ? selectedSourceIndex
        : 0;
    setSourceIndex(nextIdx);
    appliedSeekUrlRef.current = null;
  }, [streamResetKey, selectedSourceIndex, activeSources.length]);

  useEffect(() => {
    failedSubtitleUrlsRef.current.clear();
    setSubTrack(pickPreferredSubTrack(subtitles, lang, preferSubtitles));
    setSubOffset(0);
  }, [streamResetKey, subtitles, lang, preferSubtitles]);

  const switchToSource = useCallback(
    (nextIdx: number, statusMessage?: string) => {
      if (nextIdx < 0 || nextIdx >= activeSources.length) return;
      const v = videoRef.current;
      if (v && v.currentTime > 1) {
        resumeOverrideRef.current = v.currentTime;
      }
      appliedSeekUrlRef.current = null;
      setError(null);
      setWaiting(true);
      setSwitchingMessage(
        statusMessage ?? `${t("player.switchingTo")} ${activeSources[nextIdx]!.label}…`,
      );
      setSourceIndex(nextIdx);
      onSelectSourceRef.current?.(nextIdx);
      setMenu(null);
    },
    [activeSources, t],
  );

  const raceSeqRef = useRef(0);
  const preRacedOffsetRef = useRef<number | null>(null);
  const fallbackAttemptKeyRef = useRef<string | null>(null);

  const triggerFallback = useCallback(() => {
    const attemptKey = `${sourceIndex}:${activeUrl}:${reloadNonce}`;
    if (fallbackAttemptKeyRef.current === attemptKey) return;
    fallbackAttemptKeyRef.current = attemptKey;

    const remaining = activeSources.slice(sourceIndex + 1);
    if (remaining.length === 0) {
      if (onSwitchEmbed) {
        setSwitchingMessage(t("player.switchingAlternate"));
        onSwitchEmbed();
        return;
      }
      setSwitchingMessage(null);
      setWaiting(false);
      setError(t("player.errorTitle"));
      return;
    }

    const preRaced = preRacedOffsetRef.current;
    if (preRaced !== null && preRaced >= 0 && preRaced < remaining.length) {
      const nextIdx = sourceIndex + 1 + preRaced;
      preRacedOffsetRef.current = null;
      switchToSource(nextIdx, `${t("player.switchingBackup")} (${activeSources[nextIdx]!.label})…`);
      return;
    }

    if (remaining.length === 1) {
      const nextIdx = sourceIndex + 1;
      switchToSource(nextIdx, `${t("player.switchingBackup")} (${activeSources[nextIdx]!.label})…`);
      return;
    }

    const seq = ++raceSeqRef.current;
    setError(null);
    setWaiting(true);
    setSwitchingMessage(t("player.racingBackups"));
    void raceSecondarySources(remaining, 2500).then((winnerOffset) => {
      if (raceSeqRef.current !== seq) return;
      const chosenOffset = winnerOffset !== null ? winnerOffset : 0;
      const nextIdx = sourceIndex + 1 + chosenOffset;
      switchToSource(nextIdx, `${t("player.switchingBackup")} (${activeSources[nextIdx]!.label})…`);
    });
  }, [sourceIndex, activeUrl, reloadNonce, activeSources, switchToSource, onSwitchEmbed, t]);

  const triggerFallbackRef = useRef(triggerFallback);
  triggerFallbackRef.current = triggerFallback;

  // Measure the viewport container and control bars so the video frame box, subtitles, and center Play/Pause never collide.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      setContainerSize({ width: el.clientWidth, height: el.clientHeight });
      const topH = topBarRef.current?.offsetHeight ?? 0;
      const bottomH = bottomControlsRef.current?.offsetHeight ?? 0;
      setControlsBounds((prev) =>
        prev.topH === topH && prev.bottomH === bottomH ? prev : { topH, bottomH },
      );
    };
    measure();
    const rafId = requestAnimationFrame(measure);
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      if (topBarRef.current) ro.observe(topBarRef.current);
      if (bottomControlsRef.current) ro.observe(bottomControlsRef.current);
      return () => {
        cancelAnimationFrame(rafId);
        ro.disconnect();
      };
    }
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", measure);
    };
  }, [
    cssLandscapeForced,
    pseudoFullscreen,
    fullscreen,
    isLandscape,
    hideTopBar,
    controlsVisible,
    playing,
  ]);

  const applyInitialSeek = useCallback(
    (video: HTMLVideoElement, markApplied = true) => {
      const target = resumeOverrideRef.current ?? initialTimeRef.current;
      if (target <= 0.5 || appliedSeekUrlRef.current === activeUrl) return;
      if (markApplied) {
        appliedSeekUrlRef.current = activeUrl;
        resumeOverrideRef.current = null;
      }
      const maxTarget =
        Number.isFinite(video.duration) && video.duration > 2 ? video.duration - 1 : target;
      video.currentTime = Math.min(target, maxTarget);
      setCurrent(video.currentTime);
    },
    [activeUrl],
  );

  const applyInitialSeekRef = useRef(applyInitialSeek);
  applyInitialSeekRef.current = applyInitialSeek;

  const sourceIndexRef = useRef(sourceIndex);
  sourceIndexRef.current = sourceIndex;
  const autoplayBlockedRef = useRef(false);
  const userPausedRef = useRef(false);
  const lastKnownTimeRef = useRef(initialTime > 0 ? initialTime : 0);
  const lastTouchTapRef = useRef<{ at: number; x: number; y: number } | null>(null);

  // Load parsed WebVTT cues for active subtitle track so captions always render inside the video frame.
  useEffect(() => {
    setVttCues([]);
    setRafCueText("");
    setNativeCueText("");
    const active = subTrack >= 0 ? subtitles[subTrack] : null;
    if (!active?.url) {
      return;
    }
    const ctrl = new AbortController();
    fetch(active.url, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.text() : ""))
      .then((text) => {
        if (ctrl.signal.aborted) return;
        const parsed = text ? parseVtt(text) : [];
        if (parsed.length > 0) {
          setVttCues(parsed);
          return;
        }
        setVttCues([]);
        if (lang === "fr" && isFrenchSubTrack(active)) {
          failedSubtitleUrlsRef.current.add(active.url);
          const nextFr = subtitles.findIndex(
            (s, idx) =>
              idx !== subTrack && !failedSubtitleUrlsRef.current.has(s.url) && isFrenchSubTrack(s),
          );
          setSubTrack(nextFr >= 0 ? nextFr : -1);
        }
      })
      .catch(() => {
        if (ctrl.signal.aborted) return;
        setVttCues([]);
        if (lang === "fr" && isFrenchSubTrack(active)) {
          failedSubtitleUrlsRef.current.add(active.url);
          const nextFr = subtitles.findIndex(
            (s, idx) =>
              idx !== subTrack && !failedSubtitleUrlsRef.current.has(s.url) && isFrenchSubTrack(s),
          );
          setSubTrack(nextFr >= 0 ? nextFr : -1);
        }
      });
    return () => ctrl.abort();
  }, [subTrack, subtitles, lang]);

  // Frame-accurate subtitle cue synchronization using requestAnimationFrame (avoids 250-500ms onTimeUpdate lag).
  useEffect(() => {
    if (subTrack < 0 || vttCues.length === 0) {
      setRafCueText("");
      return;
    }
    const v = videoRef.current;
    if (!v) return;

    let lastCue = activeCueText(vttCues, v.currentTime + subOffset);
    setRafCueText(lastCue);

    if (!playing) return;

    let rafId = 0;
    const tick = () => {
      const vid = videoRef.current;
      if (!vid) return;
      const nextCue = activeCueText(vttCues, vid.currentTime + subOffset);
      if (nextCue !== lastCue) {
        lastCue = nextCue;
        setRafCueText(nextCue);
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [playing, subTrack, vttCues, subOffset]);

  // Keep native <track> elements hidden (so browser never renders inside viewport black bars) while listening to cuechange fallback.
  useEffect(() => {
    const v = videoRef.current;
    if (!v?.textTracks) return;
    const listeners: (() => void)[] = [];
    const syncTracks = () => {
      for (let i = 0; i < v.textTracks.length; i++) {
        const track = v.textTracks[i];
        if (!track) continue;
        track.mode = "hidden";
        if (i === subTrack && track.addEventListener) {
          const onCue = () => {
            const list = track.activeCues;
            if (!list || !list.length) {
              setNativeCueText("");
              return;
            }
            const lines: string[] = [];
            for (let k = 0; k < list.length; k++) {
              const cue = list[k] as VTTCue | undefined;
              if (cue?.text) lines.push(cue.text.replace(/<[^>]+>/g, "").trim());
            }
            setNativeCueText(lines.join("\n"));
          };
          track.addEventListener("cuechange", onCue);
          listeners.push(() => track.removeEventListener?.("cuechange", onCue));
        }
      }
    };
    syncTracks();
    v.textTracks.addEventListener?.("addtrack", syncTracks);
    return () => {
      v.textTracks?.removeEventListener?.("addtrack", syncTracks);
      listeners.forEach((off) => off());
    };
  }, [subTrack, subtitles]);

  const toggleAutoNext = useCallback(() => {
    setAutoNext((prev) => {
      const next = !prev;
      userSettings.update({ autoPlayNext: next });
      return next;
    });
  }, []);

  // Attach the source: hls.js where MSE exists, native HLS on Safari/iOS, plain src for MP4.
  // Gives the primary/current server 16 seconds to initialize AND become playable before racing backup providers.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    setError(null);
    setHasFirstFrame(false);
    setWaiting(active);
    setLevels([]);
    setLevel(-1);
    setAudioTracks([]);
    setAudioTrackIndex(-1);
    manualAudioChoiceRef.current = false;
    autoplayBlockedRef.current = false;
    userPausedRef.current = false;
    preRacedOffsetRef.current = null;
    fallbackAttemptKeyRef.current = null;

    if (!active) {
      if (activeType !== "hls") {
        video.src = activeUrl;
      }
      playbackBufferMonitor.report({
        active: false,
        playing: false,
        waiting: false,
        bufferAheadSeconds: 0,
      });
      return () => {
        video.removeAttribute("src");
      };
    }

    const myRaceSeq = ++raceSeqRef.current;

    let disposed = false;
    let hasStarted = false;
    let networkRetries = 0;
    let mediaRetries = 0;
    let preRaceTimer: ReturnType<typeof setTimeout> | null = null;
    let startupTimeout: ReturnType<typeof setTimeout> | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let preRaceCtrl = new AbortController();

    const clearStartupWatchers = () => {
      if (startupTimeout) {
        clearTimeout(startupTimeout);
        startupTimeout = null;
      }
      if (preRaceTimer) {
        clearTimeout(preRaceTimer);
        preRaceTimer = null;
      }
      preRaceCtrl.abort();
    };

    const armStartupWatchers = () => {
      clearStartupWatchers();
      if (disposed || hasStarted || (typeof document !== "undefined" && document.hidden)) return;
      preRaceCtrl = new AbortController();
      const remainingSources = activeSourcesRef.current.slice(sourceIndexRef.current + 1);
      if (remainingSources.length > 1) {
        preRaceTimer = setTimeout(
          () => {
            if (
              disposed ||
              hasStarted ||
              autoplayBlockedRef.current ||
              userPausedRef.current ||
              (typeof document !== "undefined" && document.hidden)
            ) {
              return;
            }
            void raceSecondarySources(remainingSources, 3200, preRaceCtrl.signal).then(
              (winnerOffset) => {
                if (!disposed && !hasStarted && raceSeqRef.current === myRaceSeq) {
                  preRacedOffsetRef.current = winnerOffset;
                }
              },
            );
          },
          Math.max(1000, PRIMARY_SERVER_TIMEOUT_MS - 3500),
        );
      }
      startupTimeout = setTimeout(() => {
        if (
          !disposed &&
          !hasStarted &&
          !autoplayBlockedRef.current &&
          !userPausedRef.current &&
          !(typeof document !== "undefined" && document.hidden)
        ) {
          triggerFallbackRef.current();
        }
      }, PRIMARY_SERVER_TIMEOUT_MS);
    };

    armStartupWatchers();

    const markPlayable = () => {
      if (hasStarted) return;
      hasStarted = true;
      networkRetries = 0;
      mediaRetries = 0;
      setHasFirstFrame(true);
      clearStartupWatchers();
      setSwitchingMessage(null);
    };

    const onLoadedMetadata = () => {
      if (video.readyState >= 2) {
        setHasFirstFrame(true);
      }
      if (video.readyState >= 3) {
        markPlayable();
      }
    };

    const onLoadedData = () => {
      setHasFirstFrame(true);
      setWaiting(false);
    };

    const onVideoPlayIntent = () => {
      autoplayBlockedRef.current = false;
      userPausedRef.current = false;
      if (!hasStarted && !startupTimeout) {
        armStartupWatchers();
      }
    };

    const onVideoPauseIntent = () => {
      if (!hasStarted && !video.ended) {
        userPausedRef.current = true;
        clearStartupWatchers();
      }
    };

    const onEnterPip = () => {
      setPipActive(true);
      reportBufferAndState(video, { pipActive: true });
    };
    const onLeavePip = () => {
      setPipActive(false);
      reportBufferAndState(video, { pipActive: false });
    };

    video.addEventListener("loadedmetadata", onLoadedMetadata);
    video.addEventListener("loadeddata", onLoadedData);
    video.addEventListener("canplay", markPlayable);
    video.addEventListener("playing", markPlayable);
    video.addEventListener("play", onVideoPlayIntent);
    video.addEventListener("pause", onVideoPauseIntent);
    video.addEventListener("enterpictureinpicture", onEnterPip);
    video.addEventListener("leavepictureinpicture", onLeavePip);

    const startTarget = resumeOverrideRef.current ?? initialTimeRef.current;

    const syncHlsAudioTracks = (hls: Hls) => {
      const tracks: AudioTrackOption[] = (hls.audioTracks ?? []).map((tr, idx) => ({
        id: idx,
        name: tr.name || tr.lang || `${t("player.audioTrack")} ${idx + 1}`,
        lang: tr.lang || "",
      }));
      setAudioTracks(tracks);
      if (tracks.length > 1) {
        if (manualAudioChoiceRef.current && hls.audioTrack >= 0 && hls.audioTrack < tracks.length) {
          setAudioTrackIndex(hls.audioTrack);
          return;
        }
        const chosen = pickPreferredAudioTrack(tracks, preferredAudioLangRef.current);
        if (chosen >= 0 && hls.audioTrack !== chosen) {
          hls.audioTrack = chosen;
        }
        setAudioTrackIndex(chosen >= 0 ? chosen : hls.audioTrack);
      } else if (tracks.length === 1) {
        setAudioTrackIndex(0);
      }
    };

    if (activeType === "hls" && Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: false,
        startLevel: 0,
        abrEwmaDefaultEstimate: 500_000,
        abrEwmaFastLive: 2.0,
        abrEwmaSlowLive: 6.0,
        abrEwmaFastVoD: 2.0,
        abrEwmaSlowVoD: 6.0,
        abrBandWidthUpFactor: 0.8,
        startFragPrefetch: true,
        lowLatencyMode: false,
        maxBufferLength: 20,
        maxMaxBufferLength: 45,
        maxBufferHole: 0.5,
        backBufferLength: 30,
        startPosition: startTarget > 0.5 ? startTarget : -1,
      });
      hlsRef.current = hls;
      hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
        setLevels(data.levels);
        syncHlsAudioTracks(hls);
        applyInitialSeekRef.current(video, video.readyState >= 1);
        const playPromise = video.play?.();
        if (playPromise && typeof playPromise.catch === "function") {
          playPromise.catch(() => {
            autoplayBlockedRef.current = true;
            clearStartupWatchers();
            setPlaying(false);
            setWaiting(false);
          });
        } else {
          setWaiting(false);
        }
        if (video.readyState >= 3) {
          markPlayable();
        }
      });
      hls.on(Hls.Events.FRAG_BUFFERED, () => {
        networkRetries = 0;
        mediaRetries = 0;
        reportBufferAndState(video);
      });
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
        syncHlsAudioTracks(hls);
      });
      hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, (_e, data) => {
        setAudioTrackIndex(data.id);
      });
      hls.on(Hls.Events.LEVEL_SWITCHED, (_e, data) => setActiveLevel(data.level));
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal || disposed) return;
        const statusCode = (data.response as { code?: number } | undefined)?.code ?? 0;
        const hardBlocked = statusCode === 403 || statusCode === 404 || statusCode === 410;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < 2 && !hardBlocked) {
          networkRetries += 1;
          if (data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR) {
            if (retryTimer) clearTimeout(retryTimer);
            retryTimer = setTimeout(() => {
              if (!disposed) {
                hls.loadSource(activeUrl);
                hls.startLoad();
              }
            }, 500);
          } else {
            hls.startLoad();
          }
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 2) {
          mediaRetries += 1;
          if (mediaRetries === 2) {
            hls.swapAudioCodec();
          }
          hls.recoverMediaError();
        } else {
          triggerFallbackRef.current();
        }
      });
      hls.loadSource(activeUrl);
      hls.attachMedia(video);
      return () => {
        disposed = true;
        if (retryTimer) clearTimeout(retryTimer);
        clearStartupWatchers();
        video.removeEventListener("loadedmetadata", onLoadedMetadata);
        video.removeEventListener("loadeddata", onLoadedData);
        video.removeEventListener("canplay", markPlayable);
        video.removeEventListener("playing", markPlayable);
        video.removeEventListener("play", onVideoPlayIntent);
        video.removeEventListener("pause", onVideoPauseIntent);
        video.removeEventListener("enterpictureinpicture", onEnterPip);
        video.removeEventListener("leavepictureinpicture", onLeavePip);
        if (video.currentTime > 0) {
          onProgressRef.current?.(video.currentTime, video.duration || 0);
        }
        hls.destroy();
        hlsRef.current = null;
      };
    }

    if (activeType === "hls" && !video.canPlayType("application/vnd.apple.mpegurl")) {
      clearStartupWatchers();
      video.removeEventListener("loadedmetadata", onLoadedMetadata);
      video.removeEventListener("loadeddata", onLoadedData);
      video.removeEventListener("canplay", markPlayable);
      video.removeEventListener("playing", markPlayable);
      video.removeEventListener("play", onVideoPlayIntent);
      video.removeEventListener("pause", onVideoPauseIntent);
      video.removeEventListener("enterpictureinpicture", onEnterPip);
      video.removeEventListener("leavepictureinpicture", onLeavePip);
      triggerFallbackRef.current();
      return;
    }

    video.src = activeUrl;
    try {
      void video.play?.()?.catch?.(() => {
        autoplayBlockedRef.current = true;
        clearStartupWatchers();
        setPlaying(false);
        setWaiting(false);
      });
    } catch {
      setPlaying(false);
    }
    return () => {
      disposed = true;
      clearStartupWatchers();
      video.removeEventListener("loadedmetadata", onLoadedMetadata);
      video.removeEventListener("loadeddata", onLoadedData);
      video.removeEventListener("canplay", markPlayable);
      video.removeEventListener("playing", markPlayable);
      video.removeEventListener("play", onVideoPlayIntent);
      video.removeEventListener("pause", onVideoPauseIntent);
      video.removeEventListener("enterpictureinpicture", onEnterPip);
      video.removeEventListener("leavepictureinpicture", onLeavePip);
      if (video.currentTime > 0) {
        onProgressRef.current?.(video.currentTime, video.duration || 0);
      }
      video.removeAttribute("src");
      try {
        video.load?.();
      } catch {
        /* ignore */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeUrl, activeType, reloadNonce, active]);

  // Stall watchdog: if buffering stays stuck for > 16s mid-playback without user pausing or progressing, fail over cleanly.
  // Never penalize or trigger failover when browser tab is backgrounded/hidden.
  useEffect(() => {
    if (!waiting || error) return;
    if (typeof document !== "undefined" && document.hidden) return;
    const armedTime = videoRef.current?.currentTime ?? 0;
    const stallTimer = setTimeout(() => {
      const v = videoRef.current;
      if (
        !v ||
        v.paused ||
        v.seeking ||
        userPausedRef.current ||
        autoplayBlockedRef.current ||
        (typeof document !== "undefined" && document.hidden)
      ) {
        return;
      }
      if (v.readyState >= 3 || Math.abs(v.currentTime - armedTime) >= 0.25) {
        setWaiting(false);
        return;
      }
      triggerFallbackRef.current();
    }, PRIMARY_SERVER_TIMEOUT_MS);
    return () => clearTimeout(stallTimer);
  }, [waiting, error, activeUrl, reloadNonce]);

  // Preserve & restore playback position if browser discards/resets media buffer while tab is idle in background.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibility = () => {
      const v = videoRef.current;
      if (!v) return;
      if (document.hidden) {
        if (v.currentTime > 1) {
          lastKnownTimeRef.current = v.currentTime;
          onProgressRef.current?.(v.currentTime, v.duration || 0);
        }
      } else if (lastKnownTimeRef.current > 2 && v.currentTime < 1 && !v.ended) {
        const target = lastKnownTimeRef.current;
        resumeOverrideRef.current = target;
        appliedSeekUrlRef.current = null;
        try {
          v.currentTime = target;
          setCurrent(target);
        } catch {
          /* applyInitialSeek will seek once metadata reloads */
        }
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    manualAudioChoiceRef.current = false;
    if (audioTracks.length <= 1) return;
    const chosen = pickPreferredAudioTrack(audioTracks, preferredAudioLang);
    if (chosen < 0) return;
    if (hlsRef.current && hlsRef.current.audioTrack !== chosen) {
      hlsRef.current.audioTrack = chosen;
    }
    const nativeList = (
      videoRef.current as (HTMLVideoElement & { audioTracks?: NativeAudioTrackList }) | null
    )?.audioTracks;
    if (nativeList && nativeList.length > 1) {
      for (let i = 0; i < nativeList.length; i++) {
        if (nativeList[i]) nativeList[i]!.enabled = i === chosen;
      }
    }
    setAudioTrackIndex(chosen);
  }, [preferredAudioLang, audioTracks]);

  const syncSubtitlesAt = useCallback(
    (timeSeconds: number) => {
      if (subTrack >= 0 && vttCues.length > 0) {
        setRafCueText(activeCueText(vttCues, timeSeconds + subOffset));
      }
    },
    [subTrack, vttCues, subOffset],
  );

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      autoplayBlockedRef.current = false;
      userPausedRef.current = false;
      triggerCenterPulse("play");
      void v.play?.()?.catch?.(() => {});
    } else {
      userPausedRef.current = true;
      triggerCenterPulse("pause");
      v.pause();
    }
  }, [triggerCenterPulse]);

  const seekBy = useCallback(
    (delta: number) => {
      const v = videoRef.current;
      if (!v) return;
      const max = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : Infinity;
      const next = Math.max(0, Math.min(max, v.currentTime + delta));
      v.currentTime = next;
      setCurrent(next);
      syncSubtitlesAt(next);
      announce(delta > 0 ? `+${delta}s` : `${delta}s`);
    },
    [announce, syncSubtitlesAt],
  );

  const toggleFullscreen = useCallback(async () => {
    if (getFullscreenElement() || pseudoFullscreen) {
      announce(t("player.exitFullScreen"));
      if (getFullscreenElement()) {
        await exitLandscapeFullscreen();
      } else {
        await runLandscapeFullscreen();
      }
      return;
    }
    announce(t("player.fullScreen"));
    await runLandscapeFullscreen();
  }, [announce, pseudoFullscreen, runLandscapeFullscreen, t]);

  const toggleOrientation = useCallback(async () => {
    await runToggleOrientation();
    announce(isLandscape ? t("player.exitLandscape") : t("player.rotateLandscape"));
  }, [announce, isLandscape, runToggleOrientation, t]);

  const toggleMute = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    const currentlyMuted = v.muted || v.volume <= 0.001;
    if (currentlyMuted) {
      const restored =
        v.volume > 0.001
          ? v.volume
          : lastNonZeroVolumeRef.current > 0.05
            ? lastNonZeroVolumeRef.current
            : 1;
      v.volume = restored;
      v.muted = false;
      setVolume(restored);
      setMuted(false);
      announce(`${t("player.volume")} ${Math.round(restored * 100)}%`);
    } else {
      if (v.volume > 0.05) {
        lastNonZeroVolumeRef.current = v.volume;
      }
      v.muted = true;
      setMuted(true);
      announce(t("player.muted"));
    }
  }, [announce, t]);

  const toggleAutoSkipIntro = useCallback(() => {
    setAutoSkipIntro((prev) => {
      const next = !prev;
      userSettings.update({ autoSkipIntro: next });
      announce(`${t("player.autoSkipIntro")}: ${next ? t("settings.on") : t("settings.off")}`);
      return next;
    });
  }, [announce, t]);

  const cycleSubtitles = useCallback(() => {
    if (subtitles.length === 0) {
      announce(t("player.noSubtitles"));
      return;
    }
    setSubTrack((prev) => {
      const next = prev + 1 >= subtitles.length ? -1 : prev + 1;
      announce(
        next >= 0
          ? `${t("player.subtitles")}: ${subtitles[next]!.label}`
          : t("player.subtitlesOff"),
      );
      return next;
    });
  }, [subtitles, announce, t]);

  const poke = useCallback(() => {
    setControlsVisible(true);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      if (!videoRef.current?.paused && !menuRef.current) {
        setControlsVisible(false);
        setMenu(null);
      }
    }, 3000);
  }, []);

  useEffect(() => {
    if (menu) {
      setControlsVisible(true);
      if (hideTimer.current) clearTimeout(hideTimer.current);
    } else {
      poke();
    }
  }, [menu, poke]);

  const sourceSkip =
    stream.sources?.[sourceIndex]?.skipSegments ?? currentSource.skipSegments ?? null;
  const activeIntro = useMemo(
    () =>
      normalizeSkipInterval(
        sourceSkip?.intro ?? fetchedSkipSegments?.intro ?? stream.skipSegments?.intro ?? null,
        { minDuration: 8, maxDuration: 260 },
      ),
    [sourceSkip?.intro, fetchedSkipSegments?.intro, stream.skipSegments?.intro],
  );
  const activeOutro = useMemo(
    () =>
      normalizeSkipInterval(
        sourceSkip?.outro ?? fetchedSkipSegments?.outro ?? stream.skipSegments?.outro ?? null,
        { minDuration: 8, maxDuration: 260 },
      ),
    [sourceSkip?.outro, fetchedSkipSegments?.outro, stream.skipSegments?.outro],
  );

  const canRenderSkipControls =
    !compact && skipIntroSeconds > 0 && !error && !waiting && upNextIn === null && !endedManual;

  const showSkipOutro =
    canRenderSkipControls &&
    Boolean(activeOutro) &&
    !outroDismissed &&
    current >= activeOutro!.start &&
    current < activeOutro!.end - 0.75 &&
    (duration === 0 || current < duration - 1.5);

  const showSkipIntro =
    canRenderSkipControls &&
    !showSkipOutro &&
    !introDismissed &&
    (activeIntro
      ? current >= activeIntro.start &&
        current < activeIntro.end - 0.75 &&
        (duration === 0 || duration > current + 4)
      : !activeOutro &&
        !aniSkipLookupPending &&
        current >= 0 &&
        current < skipIntroSeconds - 0.75 &&
        (duration === 0 || duration > current + 15));

  const introSegmentKey = activeIntro
    ? `${streamResetKey}::${title}::${subtitle ?? ""}::intro:${activeIntro.start}-${activeIntro.end}`
    : null;
  const outroSegmentKey = activeOutro
    ? `${streamResetKey}::${title}::${subtitle ?? ""}::outro:${activeOutro.start}-${activeOutro.end}`
    : null;

  const skipIntro = useCallback(() => {
    const v = videoRef.current;
    if (!v || skipIntroSeconds <= 0) return;
    let next: number;
    if (activeIntro) {
      const maxTarget = Number.isFinite(v.duration) && v.duration > 2 ? v.duration - 1 : Infinity;
      next = Math.min(maxTarget, activeIntro.end);
    } else {
      const maxTarget = Number.isFinite(v.duration) && v.duration > 5 ? v.duration - 2 : Infinity;
      next = Math.min(maxTarget, v.currentTime + skipIntroSeconds);
    }
    if (introSegmentKey) {
      autoSkippedIntroKeyRef.current = introSegmentKey;
    }
    v.currentTime = next;
    setCurrent(next);
    syncSubtitlesAt(next);
    setIntroDismissed(true);
    announce(t("player.skippedIntro"));
    if (!v.paused && v.readyState >= 2) {
      void v.play?.().catch?.(() => {});
    }
  }, [activeIntro, introSegmentKey, skipIntroSeconds, announce, syncSubtitlesAt, t]);

  const performSkipOutro = useCallback(
    (isAuto: boolean) => {
      const v = videoRef.current;
      if (!v || !activeOutro) return;
      if (outroSegmentKey) {
        autoSkippedOutroKeyRef.current = outroSegmentKey;
      }
      const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
      const outroReachesEnd = dur > 0 && activeOutro.end >= dur - 4;
      if (outroReachesEnd && onNext && (!isAuto || autoNext)) {
        setOutroDismissed(true);
        announce(t("player.skippedOutro"));
        onNext();
        return;
      }
      const maxTarget = dur > 1 ? dur - 0.5 : Infinity;
      const next = Math.min(maxTarget, activeOutro.end);
      v.currentTime = next;
      setCurrent(next);
      syncSubtitlesAt(next);
      setOutroDismissed(true);
      announce(t("player.skippedOutro"));
      if (!v.paused && v.readyState >= 2) {
        void v.play?.().catch?.(() => {});
      }
    },
    [activeOutro, outroSegmentKey, onNext, autoNext, announce, syncSubtitlesAt, t],
  );

  const skipOutro = useCallback(() => {
    performSkipOutro(false);
  }, [performSkipOutro]);

  const inAutoIntroWindow = Boolean(
    autoSkipIntro &&
    playing &&
    canRenderSkipControls &&
    activeIntro &&
    introSegmentKey &&
    !introDismissed &&
    current >= activeIntro.start &&
    current < activeIntro.end - 0.75 &&
    (duration === 0 || duration > current + 4),
  );

  const inAutoOutroWindow = Boolean(
    autoSkipIntro &&
    playing &&
    canRenderSkipControls &&
    activeOutro &&
    outroSegmentKey &&
    !outroDismissed &&
    current >= activeOutro.start &&
    current < activeOutro.end - 0.75 &&
    (duration === 0 || current < duration - 1.5),
  );

  useEffect(() => {
    if (inAutoIntroWindow && introSegmentKey) {
      if (autoSkippedIntroKeyRef.current === introSegmentKey) return;
      const timer = setTimeout(() => {
        const vid = videoRef.current;
        if (!vid || vid.paused) return;
        if (autoSkippedIntroKeyRef.current === introSegmentKey) return;
        skipIntro();
      }, 650);
      return () => clearTimeout(timer);
    }
    if (inAutoOutroWindow && outroSegmentKey) {
      if (autoSkippedOutroKeyRef.current === outroSegmentKey) return;
      const timer = setTimeout(() => {
        const vid = videoRef.current;
        if (!vid || vid.paused) return;
        if (autoSkippedOutroKeyRef.current === outroSegmentKey) return;
        performSkipOutro(true);
      }, 650);
      return () => clearTimeout(timer);
    }
  }, [
    inAutoIntroWindow,
    introSegmentKey,
    inAutoOutroWindow,
    outroSegmentKey,
    skipIntro,
    performSkipOutro,
  ]);

  useEffect(() => {
    if (upNextIn === null) return;
    if (upNextIn <= 0) {
      setUpNextIn(null);
      onNext?.();
      return;
    }
    const timer = setTimeout(() => setUpNextIn((n) => (n !== null ? n - 1 : null)), 1000);
    return () => clearTimeout(timer);
  }, [upNextIn, onNext]);

  // Fullscreen & screen orientation lifecycle is managed by useLandscapeFullscreen.

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target?.isContentEditable ||
        (tag === "INPUT" && (target as HTMLInputElement).type !== "range")
      ) {
        return;
      }
      const isRangeInput = tag === "INPUT" && (target as HTMLInputElement).type === "range";
      const v = videoRef.current;
      if (!v) return;

      if (e.key === "Escape") {
        if (shortcutsOpen) {
          e.preventDefault();
          setShortcutsOpen(false);
          return;
        }
        if (menu) {
          e.preventDefault();
          setMenu(null);
          return;
        }
        return;
      }

      if (e.key === "?" || (e.key === "/" && e.shiftKey)) {
        e.preventDefault();
        setShortcutsOpen((o) => !o);
        poke();
        return;
      }

      if (isRangeInput && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
        return;
      }

      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      switch (key) {
        case " ":
        case "k":
          e.preventDefault();
          togglePlay();
          break;
        case "ArrowRight":
        case "l":
          e.preventDefault();
          seekBy(10);
          break;
        case "ArrowLeft":
        case "j":
          e.preventDefault();
          seekBy(-10);
          break;
        case "ArrowUp": {
          e.preventDefault();
          const baseVol = v.muted && v.volume <= 0.001 ? 0 : v.volume;
          const nextVol = Math.min(1, Math.round((baseVol + 0.1) * 10) / 10);
          if (nextVol > 0.05) lastNonZeroVolumeRef.current = nextVol;
          v.volume = nextVol;
          if (nextVol > 0 && v.muted) v.muted = false;
          setVolume(nextVol);
          setMuted(v.muted);
          announce(`${t("player.volume")} ${Math.round(nextVol * 100)}%`);
          break;
        }
        case "ArrowDown": {
          e.preventDefault();
          if (v.volume > 0.05) lastNonZeroVolumeRef.current = v.volume;
          const nextVol = Math.max(0, Math.round((v.volume - 0.1) * 10) / 10);
          if (nextVol > 0.05) lastNonZeroVolumeRef.current = nextVol;
          v.volume = nextVol;
          v.muted = nextVol <= 0.001;
          setVolume(nextVol);
          setMuted(v.muted);
          announce(
            nextVol <= 0.001
              ? t("player.muted")
              : `${t("player.volume")} ${Math.round(nextVol * 100)}%`,
          );
          break;
        }
        case "f":
          e.preventDefault();
          void toggleFullscreen();
          break;
        case "r":
          if (!e.shiftKey) {
            e.preventDefault();
            void toggleOrientation();
          } else {
            return;
          }
          break;
        case "m":
          e.preventDefault();
          toggleMute();
          break;
        case "c":
          e.preventDefault();
          cycleSubtitles();
          break;
        case "s":
          if (showSkipOutro) {
            e.preventDefault();
            skipOutro();
          } else if (showSkipIntro) {
            e.preventDefault();
            skipIntro();
          }
          break;
        case "n":
          if (e.shiftKey && onNext) {
            e.preventDefault();
            onNext();
          } else {
            return;
          }
          break;
        default:
          if (/^[0-9]$/.test(key) && Number.isFinite(v.duration) && v.duration > 0) {
            e.preventDefault();
            const pctJump = Number(key) * 10;
            const targetTime = (v.duration * pctJump) / 100;
            v.currentTime = targetTime;
            setCurrent(targetTime);
            syncSubtitlesAt(targetTime);
            announce(`${t("player.jump")} ${pctJump}%`);
            break;
          }
          return;
      }
      poke();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    togglePlay,
    seekBy,
    toggleFullscreen,
    toggleOrientation,
    toggleMute,
    cycleSubtitles,
    skipIntro,
    skipOutro,
    showSkipIntro,
    showSkipOutro,
    syncSubtitlesAt,
    onNext,
    poke,
    announce,
    shortcutsOpen,
    menu,
    t,
  ]);

  useEffect(
    () => () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      if (osdTimer.current) clearTimeout(osdTimer.current);
      if (pulseTimerRef.current) clearTimeout(pulseTimerRef.current);
      if (revealGuardTimerRef.current) clearTimeout(revealGuardTimerRef.current);
    },
    [],
  );

  const chooseLevel = (i: number) => {
    setLevel(i);
    if (hlsRef.current) hlsRef.current.currentLevel = i;
  };
  const chooseAudioTrack = (idx: number) => {
    manualAudioChoiceRef.current = true;
    setAudioTrackIndex(idx);
    if (hlsRef.current) {
      hlsRef.current.audioTrack = idx;
    }
    const nativeList = (
      videoRef.current as (HTMLVideoElement & { audioTracks?: NativeAudioTrackList }) | null
    )?.audioTracks;
    if (nativeList && nativeList.length > 1) {
      for (let i = 0; i < nativeList.length; i++) {
        if (nativeList[i]) nativeList[i]!.enabled = i === idx;
      }
    }
  };
  const chooseRate = (r: number) => {
    setRate(r);
    if (videoRef.current) videoRef.current.playbackRate = r;
  };
  const togglePip = async () => {
    const v = videoRef.current;
    if (!v) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await v.requestPictureInPicture();
    } catch {
      // PiP unavailable
    }
  };

  const pct = duration ? (current / duration) * 100 : 0;
  const bufPct = duration ? (buffered / duration) * 100 : 0;
  const showUi = controlsVisible || !playing;
  const levelLabel = (l: Level) =>
    l.height ? `${l.height}p` : `${Math.round(l.bitrate / 1000)} kbps`;
  const currentQuality =
    level === -1
      ? `${t("player.auto")}${levels[activeLevel] ? ` (${levelLabel(levels[activeLevel]!)})` : ""}`
      : levels[level]
        ? levelLabel(levels[level]!)
        : t("player.auto");

  const mobileViewport = isMobileDeviceViewport();
  const mobileLandscapeFill = !compact && isLandscape && (cssLandscapeForced || mobileViewport);
  const videoBox = mobileLandscapeFill
    ? null
    : fitAspectBox(containerSize.width, containerSize.height, videoAspect);
  const controlsTouchBottom =
    mobileLandscapeFill || !videoBox || containerSize.height - videoBox.height < 140;
  const showTopBar =
    !compact && (!hideTopBar || fullscreen || cssLandscapeForced || mobileLandscapeFill);
  const isCompactStage =
    containerSize.width > 0
      ? containerSize.width < 640 || containerSize.height < 460
      : mobileViewport;
  const centerTopStyle = (() => {
    if (!showUi || containerSize.height <= 0 || !isCompactStage) return undefined;
    const effectiveTop = showTopBar ? controlsBounds.topH : 0;
    const effectiveBottom =
      controlsBounds.bottomH > 0 ? controlsBounds.bottomH : containerSize.width < 640 ? 64 : 68;
    const availHeight = containerSize.height - effectiveTop - effectiveBottom;
    if (availHeight <= 24) return undefined;
    return { top: `${Math.round(effectiveTop + availHeight / 2)}px` };
  })();
  const centerOffsetClass = showUi && isCompactStage ? "top-[calc(50%-24px)]" : "top-1/2";
  const captionText =
    subTrack >= 0
      ? vttCues.length > 0
        ? playing
          ? rafCueText
          : activeCueText(vttCues, current + subOffset)
        : nativeCueText
      : "";
  const hasServerMenu = activeSources.length > 1 || Boolean(onSwitchEmbed);

  const handleVideoSurfaceClick = () => {
    const wasHidden = !showUi || controlsHiddenOnGestureRef.current || revealGuardRef.current;
    const recentTouch = Date.now() - lastTouchTimeRef.current < 1500;
    const isTouchOrMobile = recentTouch || mobileViewport;
    if (wasHidden) {
      poke();
      clearRevealGuardSoon(0);
      return;
    }
    if (isTouchOrMobile && playing) {
      setControlsVisible((visible) => {
        const next = !visible;
        if (next) {
          poke();
        } else if (hideTimer.current) {
          clearTimeout(hideTimer.current);
        }
        return next;
      });
      return;
    }
    togglePlay();
  };

  return (
    <div
      ref={containerRef}
      data-landscape={isLandscape ? "true" : "false"}
      data-fill-landscape={mobileLandscapeFill ? "true" : "false"}
      className={cn(
        "flex select-none items-center justify-center overflow-hidden bg-scrim",
        cssLandscapeForced
          ? "fixed left-1/2 top-1/2 z-[9999] h-[100vw] w-[100dvh] -translate-x-1/2 -translate-y-1/2 rotate-90"
          : pseudoFullscreen || mobileLandscapeFill
            ? "fixed inset-0 z-[9999] h-[100dvh] w-screen"
            : "relative size-full",
        !showUi && "cursor-none",
      )}
      onMouseMove={() => {
        if (Date.now() - lastTouchTimeRef.current < 650) return;
        poke();
      }}
      onPointerDownCapture={(e) => {
        if (e.pointerType === "touch") {
          lastTouchTimeRef.current = Date.now();
        }
        if (!showUi) {
          controlsHiddenOnGestureRef.current = true;
          activateRevealGuard(420);
          poke();
        }
      }}
      onTouchStart={() => {
        lastTouchTimeRef.current = Date.now();
        if (!showUi) {
          controlsHiddenOnGestureRef.current = true;
          activateRevealGuard(420);
        }
        poke();
      }}
      onTouchEnd={() => {
        lastTouchTimeRef.current = Date.now();
        if (controlsHiddenOnGestureRef.current) {
          activateRevealGuard(180);
        }
      }}
      onClickCapture={() => {
        if (controlsHiddenOnGestureRef.current || revealGuardRef.current) {
          clearRevealGuardSoon(0);
        }
      }}
    >
      <div
        data-testid="video-frame"
        className="relative overflow-hidden"
        style={
          videoBox
            ? { width: videoBox.width, height: videoBox.height }
            : { width: "100%", height: "100%" }
        }
      >
        <video
          ref={videoRef}
          className={cn(
            "relative z-[1] size-full",
            mobileLandscapeFill ? "object-cover" : "object-contain",
          )}
          playsInline
          preload={effectivePreload}
          {...(poster ? { poster } : {})}
          onClick={compact ? undefined : handleVideoSurfaceClick}
          onDoubleClick={compact ? undefined : () => void toggleFullscreen()}
          onTouchEnd={
            compact
              ? undefined
              : (e) => {
                  const touch = e.changedTouches[0];
                  if (!touch) return;
                  const now = Date.now();
                  const prev = lastTouchTapRef.current;
                  if (
                    prev &&
                    now - prev.at < 300 &&
                    Math.abs(touch.clientX - prev.x) < 36 &&
                    Math.abs(touch.clientY - prev.y) < 36
                  ) {
                    lastTouchTapRef.current = null;
                    void toggleFullscreen();
                  } else {
                    lastTouchTapRef.current = { at: now, x: touch.clientX, y: touch.clientY };
                  }
                }
          }
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            if (v.videoWidth > 0 && v.videoHeight > 0) {
              setVideoAspect(v.videoWidth / v.videoHeight);
            }
            const nativeList = (v as HTMLVideoElement & { audioTracks?: NativeAudioTrackList })
              .audioTracks;
            if (nativeList && nativeList.length > 1 && !hlsRef.current) {
              const opts: AudioTrackOption[] = [];
              for (let i = 0; i < nativeList.length; i++) {
                const tr = nativeList[i]!;
                opts.push({
                  id: i,
                  name: tr.label || tr.language || `${t("player.audioTrack")} ${i + 1}`,
                  lang: tr.language || "",
                });
              }
              setAudioTracks(opts);
              const chosen = pickPreferredAudioTrack(opts, preferredAudioLang);
              if (chosen >= 0) {
                for (let i = 0; i < nativeList.length; i++) {
                  if (nativeList[i]) nativeList[i]!.enabled = i === chosen;
                }
                setAudioTrackIndex(chosen);
              }
            }
            if (!v.muted && v.volume > 0.05) {
              lastNonZeroVolumeRef.current = v.volume;
            }
            setVolume(v.volume);
            setMuted(v.muted);
            applyInitialSeek(v);
            reportBufferAndState(v);
          }}
          onLoadedData={() => {
            setHasFirstFrame(true);
            setWaiting(false);
          }}
          onPlay={(e) => {
            setPlaying(true);
            poke();
            reportBufferAndState(e.currentTarget, { playing: true });
          }}
          onPause={(e) => {
            setPlaying(false);
            setControlsVisible(true);
            if (e.currentTarget.currentTime > 0.5) {
              lastKnownTimeRef.current = e.currentTarget.currentTime;
            }
            onProgressRef.current?.(e.currentTarget.currentTime, e.currentTarget.duration || 0);
            reportBufferAndState(e.currentTarget, { playing: false });
          }}
          onWaiting={(e) => {
            setWaiting(true);
            reportBufferAndState(e.currentTarget, { waiting: true });
          }}
          onPlaying={(e) => {
            setWaiting(false);
            setHasFirstFrame(true);
            setSwitchingMessage(null);
            syncSubtitlesAt(e.currentTarget.currentTime);
            reportBufferAndState(e.currentTarget, { playing: true, waiting: false });
          }}
          onCanPlay={(e) => {
            setWaiting(false);
            setHasFirstFrame(true);
            setSwitchingMessage(null);
            applyInitialSeek(e.currentTarget);
            syncSubtitlesAt(e.currentTarget.currentTime);
            reportBufferAndState(e.currentTarget, { waiting: false });
          }}
          onRateChange={(e) => {
            setRate(e.currentTarget.playbackRate || 1);
            syncSubtitlesAt(e.currentTarget.currentTime);
          }}
          onTimeUpdate={(e) => {
            const v = e.currentTarget;
            const cur = v.currentTime;
            const d = v.duration || 0;
            if (cur > 0.5) {
              lastKnownTimeRef.current = cur;
            }
            setCurrent(cur);
            if (!v.paused && v.readyState >= 3) {
              setWaiting(false);
              setHasFirstFrame(true);
            }
            reportBufferAndState(v);
            const now = Date.now();
            if (now - lastReportRef.current >= 1500) {
              lastReportRef.current = now;
              onProgressRef.current?.(cur, d);
            }
          }}
          onSeeked={(e) => {
            const v = e.currentTarget;
            if (v.currentTime > 0.5) {
              lastKnownTimeRef.current = v.currentTime;
            }
            if (Number.isFinite(v.duration) && v.duration > 0) {
              setDuration((prev) => (prev === v.duration ? prev : v.duration));
            }
            setCurrent(v.currentTime);
            if (
              activeIntro &&
              v.currentTime >= activeIntro.start &&
              v.currentTime < activeIntro.end - 1
            ) {
              setIntroDismissed(false);
            }
            if (
              activeOutro &&
              v.currentTime >= activeOutro.start &&
              v.currentTime < activeOutro.end - 1
            ) {
              setOutroDismissed(false);
            }
            if (v.readyState >= 3) {
              setWaiting(false);
            }
            syncSubtitlesAt(v.currentTime);
            onProgressRef.current?.(v.currentTime, v.duration || 0);
            reportBufferAndState(v);
          }}
          onDurationChange={(e) => {
            setDuration(e.currentTarget.duration);
            reportBufferAndState(e.currentTarget);
          }}
          onProgress={(e) => {
            const b = e.currentTarget.buffered;
            if (b.length) setBuffered(b.end(b.length - 1));
            reportBufferAndState(e.currentTarget);
          }}
          onVolumeChange={(e) => {
            const v = e.currentTarget;
            if (!v.muted && v.volume > 0.05) {
              lastNonZeroVolumeRef.current = v.volume;
            }
            setVolume(v.volume);
            setMuted(v.muted);
          }}
          onEnded={(e) => {
            setPlaying(false);
            setWaiting(false);
            reportBufferAndState(e.currentTarget, { playing: false, waiting: false });
            const d = e.currentTarget.duration || 0;
            const cur = e.currentTarget.currentTime || 0;
            if (d > 5 && cur >= d - 5) {
              onProgressRef.current?.(Math.max(cur, d), d);
            }
            if (!onNext) return;
            if (autoNext) setUpNextIn(3);
            else setEndedManual(true);
          }}
          onError={(e) => {
            const mediaErr = e.currentTarget.error;
            if (mediaErr?.code === 1 || !e.currentTarget.getAttribute("src")) return;
            if (!hlsRef.current) triggerFallback();
          }}
        >
          {subtitles.map((track, i) => (
            <track
              key={track.url}
              kind="subtitles"
              src={track.url}
              srcLang={track.lang}
              label={track.label}
              default={i === Math.max(0, subTrack)}
            />
          ))}
        </video>

        {!hasFirstFrame && !error && (
          <PlayerPosterSkeleton
            poster={poster}
            waitingOrSwitching={Boolean(waiting || switchingMessage)}
            compact={compact}
          />
        )}

        {captionText && !error && !compact && (
          <PlayerSubtitlesOverlay
            captionText={captionText}
            showUi={showUi}
            controlsTouchBottom={controlsTouchBottom}
          />
        )}
      </div>

      {(waiting || switchingMessage) && !error && !compact && (
        <PlayerBufferingStatus switchingMessage={switchingMessage} />
      )}

      {error && (
        <PlayerErrorOverlay
          error={error}
          hasMultipleSources={activeSources.length > 1}
          hasSwitchEmbed={Boolean(onSwitchEmbed)}
          onRetry={() => {
            setError(null);
            setWaiting(true);
            setReloadNonce((n) => n + 1);
          }}
          onTryNextServer={() => switchToSource((sourceIndex + 1) % activeSources.length)}
          onSwitchEmbed={onSwitchEmbed}
        />
      )}

      {(showSkipOutro || showSkipIntro) && (
        <PlayerSkipButton
          kind={showSkipOutro ? "outro" : "intro"}
          showUi={showUi}
          controlsTouchBottom={controlsTouchBottom}
          onSkip={showSkipOutro ? skipOutro : skipIntro}
        />
      )}

      {!compact && osdMessage && (
        <div
          role="status"
          aria-live="polite"
          data-testid="player-shortcut-feedback"
          className="pointer-events-none absolute left-1/2 top-20 z-30 -translate-x-1/2 rounded-lg border border-foreground/15 bg-scrim/90 px-4 py-1.5 font-display text-xs font-semibold text-foreground shadow-card backdrop-blur-md"
        >
          {osdMessage}
        </div>
      )}

      {!compact && shortcutsOpen && (
        <PlayerShortcutsDialog onClose={() => setShortcutsOpen(false)} />
      )}

      {!compact && onNext && (upNextIn !== null || endedManual) && (
        <PlayerUpNextOverlay
          upNextIn={upNextIn}
          nextLabel={nextLabel}
          onPlayNext={() => {
            setUpNextIn(null);
            setEndedManual(false);
            onNext();
          }}
          onStay={() => {
            setUpNextIn(null);
            setEndedManual(false);
          }}
        />
      )}

      {showTopBar && (
        <PlayerTopBar
          topBarRef={topBarRef}
          cssLandscapeForced={cssLandscapeForced}
          showUi={showUi}
          revealGuard={revealGuard}
          title={title}
          subtitle={subtitle}
          topRight={topRight}
          onBack={() => {
            if (videoRef.current) {
              onProgressRef.current?.(videoRef.current.currentTime, videoRef.current.duration || 0);
            }
            onBack();
          }}
        />
      )}

      <PlayerCenterIndicators
        compact={compact}
        error={error}
        centerPulse={centerPulse}
        playing={playing}
        waiting={waiting}
        showUi={showUi}
        revealGuard={revealGuard}
        isCompactStage={isCompactStage}
        centerTopStyle={centerTopStyle}
        centerOffsetClass={centerOffsetClass}
        onTogglePlay={togglePlay}
        isGestureGuarded={() => revealGuardRef.current || controlsHiddenOnGestureRef.current}
      />

      {!compact && (
        <PlayerControls
          bottomControlsRef={bottomControlsRef}
          cssLandscapeForced={cssLandscapeForced}
          showUi={showUi}
          revealGuard={revealGuard}
          duration={duration}
          current={current}
          pct={pct}
          bufPct={bufPct}
          playing={playing}
          muted={muted}
          volume={volume}
          pipActive={pipActive}
          fullscreen={fullscreen}
          isLandscape={isLandscape}
          autoNext={autoNext}
          autoSkipIntro={autoSkipIntro}
          showSkipIntro={showSkipIntro}
          showSkipOutro={showSkipOutro}
          menu={menu}
          setMenu={setMenu}
          hasServerMenu={hasServerMenu}
          activeSources={activeSources}
          sourceIndex={sourceIndex}
          currentSourceLabel={currentSource.label}
          onSelectSource={(idx) => switchToSource(idx)}
          onSwitchEmbed={onSwitchEmbed}
          audioTracks={audioTracks}
          audioTrackIndex={audioTrackIndex}
          onChooseAudioTrack={chooseAudioTrack}
          levels={levels}
          level={level}
          currentQuality={currentQuality}
          levelLabel={levelLabel}
          onChooseLevel={chooseLevel}
          subtitles={subtitles}
          subTrack={subTrack}
          onSelectSubTrack={setSubTrack}
          subOffset={subOffset}
          onChangeSubOffset={setSubOffset}
          rate={rate}
          onChooseRate={chooseRate}
          shortcutsOpen={shortcutsOpen}
          onToggleShortcuts={() => setShortcutsOpen((o) => !o)}
          onOpenShortcuts={() => setShortcutsOpen(true)}
          onSeek={(next) => {
            if (!showUi || controlsHiddenOnGestureRef.current || revealGuardRef.current) {
              poke();
              return;
            }
            const v = videoRef.current;
            if (v) v.currentTime = next;
            setCurrent(next);
            if (activeIntro && next >= activeIntro.start && next < activeIntro.end - 1) {
              setIntroDismissed(false);
            }
            if (activeOutro && next >= activeOutro.start && next < activeOutro.end - 1) {
              setOutroDismissed(false);
            }
            syncSubtitlesAt(next);
          }}
          onTogglePlay={togglePlay}
          onSeekBy={seekBy}
          onPrev={onPrev}
          onNext={onNext}
          onSkipIntro={skipIntro}
          onSkipOutro={skipOutro}
          onToggleMute={toggleMute}
          onVolumeChange={(nextVol) => {
            const v = videoRef.current;
            if (!v) return;
            const clamped = Math.max(0, Math.min(1, nextVol));
            if (clamped <= 0.001 && v.volume > 0.05) {
              lastNonZeroVolumeRef.current = v.volume;
            } else if (clamped > 0.05) {
              lastNonZeroVolumeRef.current = clamped;
            }
            v.volume = clamped;
            v.muted = clamped <= 0.001;
            setVolume(clamped);
            setMuted(clamped <= 0.001);
          }}
          onToggleAutoNext={toggleAutoNext}
          onToggleAutoSkipIntro={toggleAutoSkipIntro}
          onTogglePip={() => void togglePip()}
          onToggleOrientation={() => void toggleOrientation()}
          onToggleFullscreen={() => void toggleFullscreen()}
        />
      )}
    </div>
  );
}
