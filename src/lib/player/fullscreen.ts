import { useCallback, useEffect, useState, type RefObject } from "react";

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

export function useLandscapeFullscreen(
  containerRef: RefObject<HTMLElement | null>,
  videoRef?: RefObject<HTMLVideoElement | null>,
) {
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);
  const [manualOrientation, setManualOrientation] = useState<PlayerOrientationMode>("auto");
  const [cssLandscapeForced, setCssLandscapeForced] = useState(false);
  const [isScreenLandscape, setIsScreenLandscape] = useState<boolean>(detectCurrentlyLandscape);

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

  const toggleFullscreen = useCallback(async () => {
    if (getFullscreenElement()) {
      setPseudoFullscreen(false);
      setCssLandscapeForced(false);
      setManualOrientation("auto");
      await exitLandscapeFullscreen();
      return;
    }
    if (pseudoFullscreen) {
      setPseudoFullscreen(false);
      setCssLandscapeForced(false);
      setManualOrientation("auto");
      unlockScreenOrientation();
      return;
    }
    const entered = await enterLandscapeFullscreen(containerRef.current, videoRef?.current);
    if (!entered) {
      setPseudoFullscreen(true);
      await lockLandscapeScreenOrientation();
    }
  }, [containerRef, pseudoFullscreen, videoRef]);

  const toggleOrientation = useCallback(async (): Promise<"landscape" | "portrait"> => {
    const nextTarget: "landscape" | "portrait" = effectiveLandscape ? "portrait" : "landscape";
    setManualOrientation(nextTarget);

    if (nextTarget === "landscape") {
      // Request fullscreen on container if not active so native orientation.lock can succeed on mobile browsers.
      if (!getFullscreenElement() && !pseudoFullscreen && containerRef.current) {
        const entered = await enterLandscapeFullscreen(containerRef.current, videoRef?.current);
        if (!entered) setPseudoFullscreen(true);
      }
      const locked = await lockScreenOrientation("landscape");
      if (!locked && !detectCurrentlyLandscape()) {
        setCssLandscapeForced(true);
      } else {
        setCssLandscapeForced(false);
      }
      setIsScreenLandscape(detectCurrentlyLandscape() || locked);
      return "landscape";
    }

    setCssLandscapeForced(false);
    setPseudoFullscreen(false);
    const lockedPortrait = await lockScreenOrientation("portrait");
    if (!lockedPortrait) {
      unlockScreenOrientation();
    }
    if (getFullscreenElement()) {
      await exitLandscapeFullscreen();
    }
    setIsScreenLandscape(false);
    return "portrait";
  }, [containerRef, effectiveLandscape, pseudoFullscreen, videoRef]);

  useEffect(() => {
    if (!pseudoFullscreen && !cssLandscapeForced) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPseudoFullscreen(false);
        setCssLandscapeForced(false);
        setManualOrientation("auto");
        unlockScreenOrientation();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pseudoFullscreen, cssLandscapeForced]);

  useEffect(() => {
    const onResizeOrOrient = () => {
      const next = detectCurrentlyLandscape();
      setIsScreenLandscape(next);
      if (next && cssLandscapeForced) {
        setCssLandscapeForced(false);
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
        void lockLandscapeScreenOrientation();
      } else {
        setCssLandscapeForced(false);
        setManualOrientation("auto");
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
      setCssLandscapeForced(false);
      setManualOrientation("auto");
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
      unlockScreenOrientation();
    };
  }, [videoRef, cssLandscapeForced]);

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
