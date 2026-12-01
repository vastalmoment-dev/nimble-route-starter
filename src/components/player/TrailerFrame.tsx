import { Maximize, Minimize, Play, Smartphone } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";
import { useLandscapeFullscreen } from "@/lib/player/fullscreen";
import { cn } from "@/lib/utils";

export function stopTrailer(frame: HTMLIFrameElement | null) {
  if (!frame) return;
  try {
    frame.contentWindow?.postMessage(
      JSON.stringify({ event: "command", func: "stopVideo", args: [] }),
      "https://www.youtube-nocookie.com",
    );
  } catch {
    // The iframe window may already be detached during route teardown.
  }
  // Clearing the document also works before YouTube's API has initialized.
  frame.src = "about:blank";
}

export function TrailerFrame({
  youtubeId,
  title,
  registerStop,
  playbackLabel = "trailer",
}: {
  youtubeId: string;
  title: string;
  registerStop: (stop: () => void) => () => void;
  playbackLabel?: "trailer" | "movie";
}) {
  const { t } = useT();
  const containerRef = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [suspended, setSuspended] = useState(false);
  const { fullscreen, isLandscape, cssLandscapeForced, toggleFullscreen, toggleOrientation } =
    useLandscapeFullscreen(containerRef);

  const stop = useCallback(() => {
    stopTrailer(frame.current);
    setSuspended(true);
  }, []);

  useEffect(() => registerStop(stop), [registerStop, stop]);
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) stop();
    };
    window.addEventListener("pagehide", stop);
    document.addEventListener("visibilitychange", onVisibility);
    const element = frame.current;
    // React may replay effects while mounting; reconnect only an active player.
    if (!suspended && element?.getAttribute("src") === "about:blank") {
      element.src = `https://www.youtube-nocookie.com/embed/${youtubeId}?autoplay=1&rel=0&enablejsapi=1`;
    }
    return () => {
      window.removeEventListener("pagehide", stop);
      document.removeEventListener("visibilitychange", onVisibility);
      stopTrailer(element);
    };
  }, [stop, suspended, youtubeId]);

  if (suspended)
    return (
      <div className="flex size-full items-center justify-center">
        <Button variant="glass" size="xl" onClick={() => setSuspended(false)}>
          <Play /> Play {playbackLabel}
        </Button>
      </div>
    );
  return (
    <div
      ref={containerRef}
      data-testid="trailer-player-container"
      data-landscape={isLandscape ? "true" : "false"}
      className={cn(
        "flex flex-col overflow-hidden bg-black",
        cssLandscapeForced
          ? "fixed left-1/2 top-1/2 z-[9999] h-[100vw] w-[100dvh] -translate-x-1/2 -translate-y-1/2 rotate-90"
          : fullscreen
            ? "fixed inset-0 z-[9999] h-[100dvh] w-screen"
            : "relative size-full",
      )}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-foreground/10 bg-scrim/95 px-2.5 py-1.5 backdrop-blur-md">
        <span className="min-w-0 truncate text-[11px] font-medium text-muted-foreground">
          {title}
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            data-testid="trailer-landscape-toggle"
            onClick={() => void toggleOrientation()}
            aria-label={isLandscape ? t("player.exitLandscape") : t("player.rotateLandscape")}
            aria-pressed={isLandscape}
            title={isLandscape ? t("player.exitLandscape") : t("player.rotateLandscape")}
            className={cn(
              "inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold shadow-sm transition sm:min-h-[32px]",
              isLandscape
                ? "border-cerulean bg-cerulean/20 text-foreground"
                : "border-foreground/20 bg-surface/90 text-foreground hover:border-cerulean hover:bg-scrim",
            )}
          >
            <Smartphone
              className={cn(
                "size-3.5 transition-transform",
                isLandscape && "-rotate-90 text-cerulean",
              )}
            />
            <span>{isLandscape ? t("player.portraitShort") : t("player.landscapeShort")}</span>
          </button>
          <button
            type="button"
            data-testid="trailer-fullscreen-toggle"
            onClick={() => void toggleFullscreen()}
            aria-label={fullscreen ? t("player.exitFullScreen") : t("watch.expandLandscape")}
            title={fullscreen ? t("player.exitFullScreen") : t("watch.expandLandscape")}
            className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-full border border-foreground/20 bg-surface/90 px-2.5 py-1 text-xs font-semibold text-foreground shadow-sm transition hover:border-cerulean hover:bg-scrim sm:min-h-[32px]"
          >
            {fullscreen ? <Minimize className="size-3.5" /> : <Maximize className="size-3.5" />}
            <span>{fullscreen ? t("player.exitFullScreen") : t("watch.expandLandscape")}</span>
          </button>
        </div>
      </div>
      <div className="relative min-h-0 w-full flex-1 bg-black">
        <iframe
          ref={frame}
          className="absolute inset-0 size-full border-0"
          src={`https://www.youtube-nocookie.com/embed/${youtubeId}?autoplay=1&rel=0&enablejsapi=1`}
          title={`${title} ${playbackLabel}`}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          sandbox="allow-scripts allow-same-origin allow-forms"
          allowFullScreen
        />
      </div>
    </div>
  );
}
