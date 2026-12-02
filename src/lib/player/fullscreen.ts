import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";

export type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

export type FullscreenElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

export type WebkitVideoElement = HTMLVideoElement & {
  webkitEnterFullscreen?: () => void;
  webkitExitFullscreen?: () => void;
};

export type LockableOrientation = ScreenOrientation & {
  lock?: (orientation: "landscape" | "portrait" | "any") => Promise<void>;
  unlock?: () => void;
};

export type PlayerOrientationMode = "auto" | "landscape" | "portrait";

export function isMobileDeviceViewport(): boolean {
  if (typeof window === "undefined") return false;
  const coarsePointer =
    typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
  const uaMobile =
    typeof navigator !== "undefined" &&
    /Android|iPhone|iPad|iPod|Mobile|Tablet/i.test(navigator.userAgent ?? "");
  return coarsePointer || uaMobile || window.innerWidth < 1024;
}

export function getFullscreenElement(): Element | null {
  if (typeof document === "undefined") return null;
  const doc = document as FullscreenDocument;
  return document.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

export function unlockScreenOrientation(): void {
  try {
    const orientation = (typeof screen !== "undefined" ? screen.orientation : undefined) as
      LockableOrientation | undefined;
    orientation?.unlock?.();
  } catch {
    /* ignore unsupported browsers */
  }
}

export async function lockScreenOrientation(target: "landscape" | "portrait"): Promise<boolean> {
  try {
    const orientation = (typeof screen !== "undefined" ? screen.orientation : undefined) as
      LockableOrientation | undefined;
    if (orientation?.lock) {
      await orientation.lock(target);
      return true;
    }
  } catch {
    /* desktop or iOS Safari restricts orientation.lock — safely ignored */
  }
  return false;
}

export async function lockLandscapeScreenOrientation(): Promise<void> {
  await lockScreenOrientation("landscape");
}

export async function enterLandscapeFullscreen(
  container: HTMLElement | null,
  video?: HTMLVideoElement | null,
): Promise<boolean> {
  const el = container as FullscreenElement | null;
  const v = video as WebkitVideoElement | null;
  let entered = false;

  if (el) {
    try {
      if (el.requestFullscreen) {
        await el.requestFullscreen();
        entered = true;
      } else if (el.webkitRequestFullscreen) {
        await el.webkitRequestFullscreen();
        entered = true;
      }
    } catch {
      /* fallback to iOS native video fullscreen below */
    }
  }

  if (!entered && v?.webkitEnterFullscreen) {
    try {
      v.webkitEnterFullscreen();
      entered = true;
    } catch {
      /* ignore */
    }
  }

  if (entered) {
    await lockLandscapeScreenOrientation();
  }
  return entered;
}

export async function exitLandscapeFullscreen(): Promise<void> {
  unlockScreenOrientation();
  if (typeof document === "undefined") return;
  const doc = document as FullscreenDocument;
  try {
    if (document.exitFullscreen) {
      await document.exitFullscreen();
    } else if (doc.webkitExitFullscreen) {
      await doc.webkitExitFullscreen();
    }
  } catch {
    /* ignore */
  }
}

function detectCurrentlyLandscape(): boolean {
  if (typeof window === "undefined") return true;
  if (typeof screen !== "undefined" && screen.orientation?.type) {
    return screen.orientation.type.startsWith("landscape");
  }
  return window.innerWidth >= window.innerHeight;
}

export interface PersistedLandscapeState {
  manualOrientation: PlayerOrientationMode;
  pseudoFullscreen: boolean;
  cssLandscapeForced: boolean;
}

const DEFAULT_PERSISTED_LANDSCAPE: PersistedLandscapeState = Object.freeze({
  manualOrientation: "auto",
  pseudoFullscreen: false,
  cssLandscapeForced: false,
});

const persistedLandscapeStore = new Map<string, PersistedLandscapeState>();
const persistedLandscapeListeners = new Set<() => void>();

function notifyPersistedLandscapeListeners(): void {
  for (const listener of persistedLandscapeListeners) {
    listener();
  }
}

export function getPersistedLandscapeState(scope?: string | null): PersistedLandscapeState {
  if (!scope) return DEFAULT_PERSISTED_LANDSCAPE;
  return persistedLandscapeStore.get(scope) ?? DEFAULT_PERSISTED_LANDSCAPE;
}

export function setPersistedLandscapeState(
  scope: string | null | undefined,
  next: PersistedLandscapeState,
): void {
  if (!scope) return;
  const prev = persistedLandscapeStore.get(scope);
  if (
    prev &&
    prev.manualOrientation === next.manualOrientation &&
    prev.pseudoFullscreen === next.pseudoFullscreen &&
    prev.cssLandscapeForced === next.cssLandscapeForced
  ) {
    return;
  }
  if (next.manualOrientation === "auto" && !next.pseudoFullscreen && !next.cssLandscapeForced) {
    persistedLandscapeStore.delete(scope);
  } else {
    persistedLandscapeStore.set(scope, { ...next });
  }
  notifyPersistedLandscapeListeners();
}

export function clearPersistedLandscape(scope?: string | null): void {
  if (!scope) return;
  if (!persistedLandscapeStore.has(scope)) return;
  persistedLandscapeStore.delete(scope);
  notifyPersistedLandscapeListeners();
}

export function usePersistedLandscape(scope?: string | null): PersistedLandscapeState {
  const subscribe = useCallback((listener: () => void) => {
    persistedLandscapeListeners.add(listener);
    return () => {
      persistedLandscapeListeners.delete(listener);
    };
  }, []);

  return useSyncExternalStore(
    subscribe,
    () => getPersistedLandscapeState(scope),
    () => DEFAULT_PERSISTED_LANDSCAPE,
  );
}

export function useLandscapeFullscreen(
  containerRef: RefObject<HTMLElement | null>,
  videoRef?: RefObject<HTMLVideoElement | null>,
  options?: { persistScope?: string | null | undefined },
) {
  const persistScope = options?.persistScope ?? null;
  const initialPersisted = getPersistedLandscapeState(persistScope);

  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [pseudoFullscreen, setPseudoFullscreen] = useState<boolean>(
    initialPersisted.pseudoFullscreen,
  );
  const [manualOrientation, setManualOrientation] = useState<PlayerOrientationMode>(
    initialPersisted.manualOrientation,
  );
  const [cssLandscapeForced, setCssLandscapeForced] = useState<boolean>(
    initialPersisted.cssLandscapeForced,
  );
  const [isScreenLandscape, setIsScreenLandscape] = useState<boolean>(
    () => initialPersisted.manualOrientation === "landscape" || detectCurrentlyLandscape(),
  );

  const unmountingRef = useRef(false);
  const manualOrientationRef = useRef(manualOrientation);
  manualOrientationRef.current = manualOrientation;
  const pseudoFullscreenRef = useRef(pseudoFullscreen);
  pseudoFullscreenRef.current = pseudoFullscreen;
  const cssLandscapeForcedRef = useRef(cssLandscapeForced);
  cssLandscapeForcedRef.current = cssLandscapeForced;

  useEffect(() => {
    unmountingRef.current = false;
    return () => {
      unmountingRef.current = true;
    };
  }, []);

  // Re-apply persisted landscape lock/layout whenever a new player mounts inside the same watch scope.
  useEffect(() => {
    if (!persistScope) return;
    const saved = getPersistedLandscapeState(persistScope);
    if (saved.manualOrientation === "landscape") {
      setManualOrientation("landscape");
      const currentlyWide = detectCurrentlyLandscape();
      if (saved.pseudoFullscreen) {
        setPseudoFullscreen(true);
      }
      if (saved.cssLandscapeForced && !currentlyWide) {
        setCssLandscapeForced(true);
      } else if (!saved.pseudoFullscreen && !getFullscreenElement()) {
        setPseudoFullscreen(true);
      }
      void lockScreenOrientation("landscape").then((locked) => {
        if (!unmountingRef.current && !locked && !detectCurrentlyLandscape()) {
          setCssLandscapeForced(true);
          setPersistedLandscapeState(persistScope, {
            manualOrientation: "landscape",
            pseudoFullscreen: true,
            cssLandscapeForced: true,
          });
        }
      });
    }
  }, [persistScope]);

  const fullscreen = nativeFullscreen || pseudoFullscreen;
  const mobileViewport = isMobileDeviceViewport();
  // On portrait/mobile screens, landscape reflects CSS forced rotation or landscape screen orientation.
  // On desktop wide screens, landscape activates once fullscreen/expanded or manually toggled so the button starts as "Landscape" and actually expands the player.
  const effectiveLandscape =
    cssLandscapeForced ||
    manualOrientation === "landscape" ||
    (mobileViewport || !isScreenLandscape
      ? manualOrientation !== "portrait" && isScreenLandscape
      : fullscreen);

  const syncPersisted = useCallback(
    (next: PersistedLandscapeState) => {
      if (!persistScope) return;
      setPersistedLandscapeState(persistScope, next);
    },
    [persistScope],
  );

  const toggleFullscreen = useCallback(async () => {
    if (getFullscreenElement()) {
      setPseudoFullscreen(false);
      setCssLandscapeForced(false);
      setManualOrientation("auto");
      syncPersisted(DEFAULT_PERSISTED_LANDSCAPE);
      await exitLandscapeFullscreen();
      return;
    }
    if (pseudoFullscreen) {
      setPseudoFullscreen(false);
      setCssLandscapeForced(false);
      setManualOrientation("auto");
      syncPersisted(DEFAULT_PERSISTED_LANDSCAPE);
      unlockScreenOrientation();
      return;
    }
    const entered = await enterLandscapeFullscreen(containerRef.current, videoRef?.current);
    if (!entered) {
      setPseudoFullscreen(true);
      await lockLandscapeScreenOrientation();
    }
    setManualOrientation("landscape");
    syncPersisted({
      manualOrientation: "landscape",
      pseudoFullscreen: !entered,
      cssLandscapeForced: false,
    });
  }, [containerRef, pseudoFullscreen, syncPersisted, videoRef]);

  const toggleOrientation = useCallback(async (): Promise<"landscape" | "portrait"> => {
    const nextTarget: "landscape" | "portrait" = effectiveLandscape ? "portrait" : "landscape";
    setManualOrientation(nextTarget);

    if (nextTarget === "landscape") {
      let nextPseudo = pseudoFullscreen;
      // Request fullscreen on container if not active so native orientation.lock can succeed on mobile browsers.
      if (!getFullscreenElement() && !pseudoFullscreen && containerRef.current) {
        const entered = await enterLandscapeFullscreen(containerRef.current, videoRef?.current);
        if (!entered) {
          nextPseudo = true;
          setPseudoFullscreen(true);
        }
      }
      const locked = await lockScreenOrientation("landscape");
      const nextCssForced = !locked && !detectCurrentlyLandscape();
      setCssLandscapeForced(nextCssForced);
      setIsScreenLandscape(detectCurrentlyLandscape() || locked);
      syncPersisted({
        manualOrientation: "landscape",
        pseudoFullscreen: nextPseudo || !getFullscreenElement(),
        cssLandscapeForced: nextCssForced,
      });
      return "landscape";
    }

    setCssLandscapeForced(false);
    setPseudoFullscreen(false);
    syncPersisted(DEFAULT_PERSISTED_LANDSCAPE);
    const lockedPortrait = await lockScreenOrientation("portrait");
    if (!lockedPortrait) {
      unlockScreenOrientation();
    }
    if (getFullscreenElement()) {
      await exitLandscapeFullscreen();
    }
    setIsScreenLandscape(false);
    return "portrait";
  }, [containerRef, effectiveLandscape, pseudoFullscreen, syncPersisted, videoRef]);

  useEffect(() => {
    if (!pseudoFullscreen && !cssLandscapeForced) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPseudoFullscreen(false);
        setCssLandscapeForced(false);
        setManualOrientation("auto");
        syncPersisted(DEFAULT_PERSISTED_LANDSCAPE);
        unlockScreenOrientation();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pseudoFullscreen, cssLandscapeForced, syncPersisted]);

  useEffect(() => {
    const onResizeOrOrient = () => {
      const next = detectCurrentlyLandscape();
      setIsScreenLandscape(next);
      if (next && cssLandscapeForced) {
        setCssLandscapeForced(false);
        if (manualOrientationRef.current === "landscape") {
          syncPersisted({
            manualOrientation: "landscape",
            pseudoFullscreen: pseudoFullscreenRef.current,
            cssLandscapeForced: false,
          });
        }
      }
    };
    window.addEventListener("resize", onResizeOrOrient);
    window.addEventListener("orientationchange", onResizeOrOrient);
    const screenOrient =
      typeof screen !== "undefined"
        ? (screen.orientation as ScreenOrientation | undefined)
        : undefined;
    screenOrient?.addEventListener?.("change", onResizeOrOrient);
    const v = videoRef?.current ?? null;
    const onFs = () => {
      const fs = Boolean(getFullscreenElement());
      setNativeFullscreen(fs);
      if (fs) {
        setPseudoFullscreen(false);
        setManualOrientation("landscape");
        syncPersisted({
          manualOrientation: "landscape",
          pseudoFullscreen: false,
          cssLandscapeForced: false,
        });
        void lockLandscapeScreenOrientation();
      } else {
        // When unmounting during an episode switch in watch scope, preserve persisted landscape intent.
        if (
          persistScope &&
          unmountingRef.current &&
          getPersistedLandscapeState(persistScope).manualOrientation === "landscape"
        ) {
          return;
        }
        setCssLandscapeForced(false);
        setManualOrientation("auto");
        syncPersisted(DEFAULT_PERSISTED_LANDSCAPE);
        unlockScreenOrientation();
      }
    };
    const onWebkitBegin = () => {
      setNativeFullscreen(true);
      setPseudoFullscreen(false);
      void lockLandscapeScreenOrientation();
    };
    const onWebkitEnd = () => {
      setNativeFullscreen(false);
      if (
        persistScope &&
        unmountingRef.current &&
        getPersistedLandscapeState(persistScope).manualOrientation === "landscape"
      ) {
        return;
      }
      setCssLandscapeForced(false);
      setManualOrientation("auto");
      syncPersisted(DEFAULT_PERSISTED_LANDSCAPE);
      unlockScreenOrientation();
    };
    document.addEventListener("fullscreenchange", onFs);
    document.addEventListener("webkitfullscreenchange", onFs);
    v?.addEventListener("webkitbeginfullscreen", onWebkitBegin);
    v?.addEventListener("webkitendfullscreen", onWebkitEnd);
    return () => {
      window.removeEventListener("resize", onResizeOrOrient);
      window.removeEventListener("orientationchange", onResizeOrOrient);
      screenOrient?.removeEventListener?.("change", onResizeOrOrient);
      document.removeEventListener("fullscreenchange", onFs);
      document.removeEventListener("webkitfullscreenchange", onFs);
      v?.removeEventListener("webkitbeginfullscreen", onWebkitBegin);
      v?.removeEventListener("webkitendfullscreen", onWebkitEnd);
      if (
        !persistScope ||
        getPersistedLandscapeState(persistScope).manualOrientation !== "landscape"
      ) {
        unlockScreenOrientation();
      }
    };
  }, [videoRef, cssLandscapeForced, persistScope, syncPersisted]);

  return {
    fullscreen,
    pseudoFullscreen,
    isLandscape: effectiveLandscape,
    manualOrientation,
    cssLandscapeForced,
    toggleFullscreen,
    toggleOrientation,
  };
}
