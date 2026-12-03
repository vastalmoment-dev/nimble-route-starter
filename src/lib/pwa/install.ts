import { useCallback, useEffect, useState } from "react";

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
  prompt(): Promise<void>;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
const promptListeners = new Set<() => void>();
let initialized = false;

function notifyListeners() {
  for (const listener of promptListeners) {
    listener();
  }
}

export function initPwaInstallListener(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    notifyListeners();
  });

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    notifyListeners();
  });
}

export function detectStandaloneDisplay(): boolean {
  if (typeof window === "undefined") return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) return true;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia("(display-mode: standalone)").matches;
  }
  return false;
}

export function detectIosSafari(): boolean {
  if (typeof window === "undefined") return false;
  const ua = window.navigator.userAgent || "";
  const isIos = /iPad|iPhone|iPod/i.test(ua);
  const isWebKit = /WebKit/i.test(ua);
  const isCriOS = /CriOS|FxiOS|EdgiOS/i.test(ua);
  return isIos && isWebKit && !isCriOS;
}

export function usePwaInstall() {
  const [canInstall, setCanInstall] = useState(false);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIosSafari, setIsIosSafari] = useState(false);

  useEffect(() => {
    initPwaInstallListener();
    setCanInstall(Boolean(deferredPrompt));
    setIsInstalled(detectStandaloneDisplay());
    setIsIosSafari(detectIosSafari());

    const update = () => {
      setCanInstall(Boolean(deferredPrompt));
      setIsInstalled(detectStandaloneDisplay());
    };
    promptListeners.add(update);

    const mediaQuery =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(display-mode: standalone)")
        : null;
    const onMediaChange = () => setIsInstalled(detectStandaloneDisplay());
    mediaQuery?.addEventListener?.("change", onMediaChange);

    return () => {
      promptListeners.delete(update);
      mediaQuery?.removeEventListener?.("change", onMediaChange);
    };
  }, []);

  const promptInstall = useCallback(async (): Promise<"accepted" | "dismissed" | "unavailable"> => {
    const promptEvent = deferredPrompt;
    if (!promptEvent) return "unavailable";
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      deferredPrompt = null;
      notifyListeners();
      if (choice.outcome === "accepted") {
        setIsInstalled(true);
      }
      return choice.outcome;
    } catch {
      return "unavailable";
    }
  }, []);

  return {
    canInstall,
    isInstalled,
    isIosSafari,
    promptInstall,
  };
}
