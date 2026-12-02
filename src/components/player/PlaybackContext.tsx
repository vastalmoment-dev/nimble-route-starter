import { Loader2 } from "lucide-react";
import {
  createContext,
  lazy,
  memo,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { PlayerLiveState, VideoPlayerProps } from "@/components/player/VideoPlayer";
import type { Source } from "@/lib/catalog/types";
import { playbackBufferMonitor } from "@/lib/player/buffer-monitor";
import type { AudioOption, ResolvedStream } from "@/lib/stream/resolver";

const LazyVideoPlayer = lazy(() => import("@/components/player/VideoPlayer"));

export interface WatchRouteTarget {
  source: Source;
  id: string;
  search: {
    ep?: number | undefined;
    season?: number | undefined;
    audio?: AudioOption | undefined;
    offline?: string | undefined;
  };
}

export interface PlaybackCallbacks {
  onTimeProgress?: ((currentTime: number, duration: number) => void) | undefined;
  onBack: () => void;
  onPrev?: (() => void) | null | undefined;
  onNext?: (() => void) | null | undefined;
  onSwitchEmbed?: (() => void) | undefined;
  onSelectSourceIndex?: ((index: number) => void) | undefined;
}

export interface PlaybackSessionInput {
  sessionKey: string;
  watchHref: string;
  watchTarget?: WatchRouteTarget | undefined;
  stream: ResolvedStream;
  title: string;
  subtitle?: string | null | undefined;
  poster?: string | null | undefined;
  initialTime?: number | undefined;
  skipIntroSeconds?: number | undefined;
  skipLookup?: { malId?: number | null; episode?: number | null } | undefined;
  preferSubtitles?: boolean | undefined;
  preferredAudioLang?: "en" | "fr" | "ja" | undefined;
  selectedSourceIndex?: number | undefined;
  nextLabel?: string | null | undefined;
  hideTopBar?: boolean | undefined;
  topRight?: ReactNode | undefined;
  pausedOverlay?: ReactNode | undefined;
  persistLandscapeScope?: string | null | undefined;
}

export interface PlaybackContextValue {
  session: PlaybackSessionInput | null;
  isWatchDocked: boolean;
  activateSession: (next: PlaybackSessionInput, callbacks: PlaybackCallbacks) => void;
  stop: () => void;
  togglePlay: () => void;
  seekBy: (seconds: number) => void;
  seekTo: (seconds: number) => void;
  togglePip: () => Promise<void>;
  claimWatchSlot: (el: HTMLElement) => void;
  releaseWatchSlot: (el: HTMLElement) => void;
  claimMiniSlot: (el: HTMLElement) => void;
  releaseMiniSlot: (el: HTMLElement) => void;
  subscribeLive: (fn: () => void) => () => void;
  getLiveSnapshot: () => PlayerLiveState;
}

const DEFAULT_LIVE_STATE: PlayerLiveState = {
  playing: false,
  waiting: false,
  currentTime: 0,
  duration: 0,
  bufferedEnd: 0,
  bufferAheadSeconds: 0,
  pipActive: false,
};

const PlaybackContext = createContext<PlaybackContextValue | null>(null);

function moveHostElement(
  hostEl: HTMLElement | null,
  target: HTMLElement | null,
  video: HTMLVideoElement | null,
) {
  if (!hostEl) return;
  if (!target) {
    if (hostEl.parentNode) {
      hostEl.parentNode.removeChild(hostEl);
    }
    return;
  }
  if (hostEl.parentNode === target) return;

  const wasPlaying = Boolean(video && !video.paused && !video.ended);
  const moveBefore = (
    target as HTMLElement & { moveBefore?: (node: Node, child: Node | null) => void }
  ).moveBefore;
  if (typeof moveBefore === "function") {
    try {
      moveBefore.call(target, hostEl, null);
    } catch {
      target.appendChild(hostEl);
    }
  } else {
    target.appendChild(hostEl);
  }
  if (wasPlaying && video && video.paused) {
    void video.play?.()?.catch?.(() => {});
  }
}

function isSameSessionMetadata(a: PlaybackSessionInput | null, b: PlaybackSessionInput): boolean {
  if (!a) return false;
  return (
    a.sessionKey === b.sessionKey &&
    a.watchHref === b.watchHref &&
    a.stream.url === b.stream.url &&
    a.stream.type === b.stream.type &&
    (a.stream.sources?.length ?? 0) === (b.stream.sources?.length ?? 0) &&
    a.title === b.title &&
    (a.subtitle ?? null) === (b.subtitle ?? null) &&
    (a.poster ?? null) === (b.poster ?? null) &&
    a.selectedSourceIndex === b.selectedSourceIndex &&
    (a.nextLabel ?? null) === (b.nextLabel ?? null) &&
    Boolean(a.hideTopBar) === Boolean(b.hideTopBar) &&
    a.preferSubtitles === b.preferSubtitles &&
    a.preferredAudioLang === b.preferredAudioLang &&
    a.skipIntroSeconds === b.skipIntroSeconds &&
    (a.skipLookup?.malId ?? null) === (b.skipLookup?.malId ?? null) &&
    (a.skipLookup?.episode ?? null) === (b.skipLookup?.episode ?? null) &&
    (a.stream.skipSegments?.intro?.start ?? null) ===
      (b.stream.skipSegments?.intro?.start ?? null) &&
    (a.stream.skipSegments?.intro?.end ?? null) === (b.stream.skipSegments?.intro?.end ?? null) &&
    (a.stream.skipSegments?.outro?.start ?? null) ===
      (b.stream.skipSegments?.outro?.start ?? null) &&
    (a.stream.skipSegments?.outro?.end ?? null) === (b.stream.skipSegments?.outro?.end ?? null) &&
    a.topRight === b.topRight &&
    a.pausedOverlay === b.pausedOverlay &&
    (a.persistLandscapeScope ?? null) === (b.persistLandscapeScope ?? null)
  );
}

interface PersistentPlayerContentProps {
  session: PlaybackSessionInput;
  compact: boolean;
  onSessionTimeProgress: (sessionKey: string, t: number, d: number) => void;
  onBack: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSwitchEmbed: () => void;
  onSelectSourceIndex: (idx: number) => void;
  hasPrev: boolean;
  hasNext: boolean;
  hasSwitchEmbed: boolean;
  onPlaybackState: (snapshot: PlayerLiveState) => void;
  videoElementRef: (el: HTMLVideoElement | null) => void;
}

const PersistentPlayerContent = memo(function PersistentPlayerContent({
  session,
  compact,
  onSessionTimeProgress,
  onBack,
  onPrev,
  onNext,
  onSwitchEmbed,
  onSelectSourceIndex,
  hasPrev,
  hasNext,
  hasSwitchEmbed,
  onPlaybackState,
  videoElementRef,
}: PersistentPlayerContentProps) {
  const sessionKey = session.sessionKey;
  const scopedOnTimeProgress = useCallback(
    (t: number, d: number) => {
      onSessionTimeProgress(sessionKey, t, d);
    },
    [onSessionTimeProgress, sessionKey],
  );

  const playerProps: VideoPlayerProps = {
    stream: session.stream,
    title: session.title,
    subtitle: session.subtitle,
    poster: session.poster,
    initialTime: session.initialTime,
    onTimeProgress: scopedOnTimeProgress,
    onPlaybackState,
    onBack,
    onPrev: hasPrev ? onPrev : null,
    onNext: hasNext ? onNext : null,
    nextLabel: session.nextLabel,
    onSwitchEmbed: hasSwitchEmbed ? onSwitchEmbed : undefined,
    selectedSourceIndex: session.selectedSourceIndex,
    onSelectSourceIndex,
    skipIntroSeconds: session.skipIntroSeconds,
    skipLookup: session.skipLookup,
    preferSubtitles: session.preferSubtitles,
    preferredAudioLang: session.preferredAudioLang,
    hideTopBar: session.hideTopBar,
    topRight: session.topRight,
    pausedOverlay: session.pausedOverlay,
    persistLandscapeScope: session.persistLandscapeScope,
    active: true,
    preload: "auto",
    compact,
    videoElementRef,
  };

  return (
    <Suspense
      fallback={
        <div
          data-testid="player-poster-skeleton"
          className="relative flex size-full items-center justify-center overflow-hidden bg-scrim"
        >
          {session.poster && (
            <img
              src={session.poster}
              alt=""
              aria-hidden="true"
              className="absolute inset-0 size-full object-cover opacity-35 blur-sm"
            />
          )}
          <span className="relative z-10 inline-flex size-12 items-center justify-center rounded-full border border-foreground/15 bg-scrim/75 shadow-card backdrop-blur-md">
            <Loader2 className="size-6 animate-spin text-cerulean" />
          </span>
        </div>
      }
    >
      <LazyVideoPlayer key={session.sessionKey} {...playerProps} />
    </Suspense>
  );
});

export function PlaybackProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<PlaybackSessionInput | null>(null);
  const [isWatchDocked, setIsWatchDocked] = useState(false);

  const [callbackPresence, setCallbackPresence] = useState({
    hasPrev: false,
    hasNext: false,
    hasSwitchEmbed: false,
  });

  const callbacksRef = useRef<PlaybackCallbacks>({
    onBack: () => {},
  });
  const callbacksMapRef = useRef<Map<string, PlaybackCallbacks>>(new Map());
  const watchSlotRef = useRef<HTMLElement | null>(null);
  const miniSlotRef = useRef<HTMLElement | null>(null);
  const videoElRef = useRef<HTMLVideoElement | null>(null);

  const liveStateRef = useRef<PlayerLiveState>(DEFAULT_LIVE_STATE);
  const liveListenersRef = useRef<Set<() => void>>(new Set());

  const hostEl = useMemo(() => {
    if (typeof document === "undefined") return null;
    const div = document.createElement("div");
    div.className = "size-full";
    div.dataset["testid"] = "persistent-video-host";
    return div;
  }, []);

  useEffect(() => {
    return () => {
      if (hostEl?.parentNode) {
        hostEl.parentNode.removeChild(hostEl);
      }
    };
  }, [hostEl]);

  const setVideoEl = useCallback((el: HTMLVideoElement | null) => {
    videoElRef.current = el;
  }, []);

  const syncDocking = useCallback(() => {
    const watchEl = watchSlotRef.current;
    const miniEl = miniSlotRef.current;
    if (watchEl) {
      moveHostElement(hostEl, watchEl, videoElRef.current);
      setIsWatchDocked(true);
    } else if (miniEl) {
      moveHostElement(hostEl, miniEl, videoElRef.current);
      setIsWatchDocked(false);
    } else {
      moveHostElement(hostEl, null, videoElRef.current);
      setIsWatchDocked(false);
    }
  }, [hostEl]);

  const claimWatchSlot = useCallback(
    (el: HTMLElement) => {
      watchSlotRef.current = el;
      syncDocking();
    },
    [syncDocking],
  );

  const releaseWatchSlot = useCallback(
    (el: HTMLElement) => {
      if (watchSlotRef.current === el) {
        watchSlotRef.current = null;
        syncDocking();
      }
    },
    [syncDocking],
  );

  const claimMiniSlot = useCallback(
    (el: HTMLElement) => {
      miniSlotRef.current = el;
      if (!watchSlotRef.current) {
        moveHostElement(hostEl, el, videoElRef.current);
        setIsWatchDocked(false);
      }
    },
    [hostEl],
  );

  const releaseMiniSlot = useCallback(
    (el: HTMLElement) => {
      if (miniSlotRef.current === el) {
        miniSlotRef.current = null;
        if (!watchSlotRef.current) {
          moveHostElement(hostEl, null, videoElRef.current);
        }
      }
    },
    [hostEl],
  );

  const activateSession = useCallback(
    (next: PlaybackSessionInput, callbacks: PlaybackCallbacks) => {
      callbacksRef.current = callbacks;
      callbacksMapRef.current.set(next.sessionKey, callbacks);
      if (callbacksMapRef.current.size > 8) {
        const oldestKey = callbacksMapRef.current.keys().next().value;
        if (oldestKey && oldestKey !== next.sessionKey) {
          callbacksMapRef.current.delete(oldestKey);
        }
      }
      const nextPresence = {
        hasPrev: Boolean(callbacks.onPrev),
        hasNext: Boolean(callbacks.onNext),
        hasSwitchEmbed: Boolean(callbacks.onSwitchEmbed),
      };
      setCallbackPresence((prev) =>
        prev.hasPrev === nextPresence.hasPrev &&
        prev.hasNext === nextPresence.hasNext &&
        prev.hasSwitchEmbed === nextPresence.hasSwitchEmbed
          ? prev
          : nextPresence,
      );
      setSession((prev) => (isSameSessionMetadata(prev, next) ? prev : next));
    },
    [],
  );

  const stop = useCallback(() => {
    const v = videoElRef.current;
    if (v) {
      try {
        v.pause?.();
      } catch {
        /* ignore */
      }
    }
    playbackBufferMonitor.reset();
    liveStateRef.current = DEFAULT_LIVE_STATE;
    liveListenersRef.current.forEach((fn) => fn());
    setSession(null);
  }, []);

  const togglePlay = useCallback(() => {
    const v = videoElRef.current;
    if (!v) return;
    if (v.paused) void v.play?.()?.catch?.(() => {});
    else v.pause?.();
  }, []);

  const seekBy = useCallback((seconds: number) => {
    const v = videoElRef.current;
    if (!v) return;
    const max =
      Number.isFinite(v.duration) && v.duration > 0 ? v.duration : Number.POSITIVE_INFINITY;
    v.currentTime = Math.max(0, Math.min(max, v.currentTime + seconds));
  }, []);

  const seekTo = useCallback((seconds: number) => {
    const v = videoElRef.current;
    if (!v) return;
    const max = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : seconds;
    v.currentTime = Math.max(0, Math.min(max, seconds));
  }, []);

  const togglePip = useCallback(async () => {
    const v = videoElRef.current as
      | (HTMLVideoElement & {
          requestPictureInPicture?: () => Promise<PictureInPictureWindow>;
          webkitSetPresentationMode?: (m: string) => void;
          webkitPresentationMode?: string;
        })
      | null;
    if (!v || typeof document === "undefined") return;
    try {
      if (document.pictureInPictureElement === v) {
        await document.exitPictureInPicture();
      } else if (v.requestPictureInPicture) {
        await v.requestPictureInPicture();
      } else if (v.webkitSetPresentationMode) {
        v.webkitSetPresentationMode(
          v.webkitPresentationMode === "picture-in-picture" ? "inline" : "picture-in-picture",
        );
      }
    } catch {
      /* ignore browser PiP rejection */
    }
  }, []);

  const subscribeLive = useCallback((fn: () => void) => {
    liveListenersRef.current.add(fn);
    return () => {
      liveListenersRef.current.delete(fn);
    };
  }, []);

  const getLiveSnapshot = useCallback(() => liveStateRef.current, []);

  const handlePlaybackState = useCallback((snapshot: PlayerLiveState) => {
    liveStateRef.current = snapshot;
    liveListenersRef.current.forEach((fn) => fn());
  }, []);

  const handleSessionTimeProgress = useCallback((sessionKey: string, t: number, d: number) => {
    const target = callbacksMapRef.current.get(sessionKey) ?? callbacksRef.current;
    target.onTimeProgress?.(t, d);
  }, []);

  const handleBack = useCallback(() => {
    callbacksRef.current.onBack();
  }, []);

  const handlePrev = useCallback(() => {
    callbacksRef.current.onPrev?.();
  }, []);

  const handleNext = useCallback(() => {
    callbacksRef.current.onNext?.();
  }, []);

  const handleSwitchEmbed = useCallback(() => {
    callbacksRef.current.onSwitchEmbed?.();
  }, []);

  const handleSelectSourceIndex = useCallback((idx: number) => {
    callbacksRef.current.onSelectSourceIndex?.(idx);
  }, []);

  const value = useMemo<PlaybackContextValue>(
    () => ({
      session,
      isWatchDocked,
      activateSession,
      stop,
      togglePlay,
      seekBy,
      seekTo,
      togglePip,
      claimWatchSlot,
      releaseWatchSlot,
      claimMiniSlot,
      releaseMiniSlot,
      subscribeLive,
      getLiveSnapshot,
    }),
    [
      session,
      isWatchDocked,
      activateSession,
      stop,
      togglePlay,
      seekBy,
      seekTo,
      togglePip,
      claimWatchSlot,
      releaseWatchSlot,
      claimMiniSlot,
      releaseMiniSlot,
      subscribeLive,
      getLiveSnapshot,
    ],
  );

  return (
    <PlaybackContext.Provider value={value}>
      {children}
      {hostEl &&
        session &&
        createPortal(
          <PersistentPlayerContent
            session={session}
            compact={!isWatchDocked}
            onSessionTimeProgress={handleSessionTimeProgress}
            onBack={handleBack}
            onPrev={handlePrev}
            onNext={handleNext}
            onSwitchEmbed={handleSwitchEmbed}
            onSelectSourceIndex={handleSelectSourceIndex}
            hasPrev={callbackPresence.hasPrev}
            hasNext={callbackPresence.hasNext}
            hasSwitchEmbed={callbackPresence.hasSwitchEmbed}
            onPlaybackState={handlePlaybackState}
            videoElementRef={setVideoEl}
          />,
          hostEl,
        )}
    </PlaybackContext.Provider>
  );
}

export function usePlayback(): PlaybackContextValue | null {
  return useContext(PlaybackContext);
}

export function usePlaybackLiveState(): PlayerLiveState {
  const ctx = usePlayback();
  return useSyncExternalStore(
    ctx ? ctx.subscribeLive : () => () => {},
    ctx ? ctx.getLiveSnapshot : () => DEFAULT_LIVE_STATE,
    () => DEFAULT_LIVE_STATE,
  );
}

export function WatchPlayerStageSlot({ className }: { className?: string }) {
  const playback = usePlayback();
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!playback || !el) return;
    playback.claimWatchSlot(el);
    return () => {
      playback.releaseWatchSlot(el);
    };
  }, [playback]);

  return <div ref={ref} data-testid="watch-player-slot" className={className ?? "size-full"} />;
}

export function MiniVideoSlot({ className }: { className?: string }) {
  const playback = usePlayback();
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!playback || !el) return;
    playback.claimMiniSlot(el);
    return () => {
      playback.releaseMiniSlot(el);
    };
  }, [playback]);

  return (
    <div ref={ref} data-testid="mini-player-video-slot" className={className ?? "size-full"} />
  );
}
