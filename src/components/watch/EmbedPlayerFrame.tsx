import { Maximize, Minimize, Smartphone } from "lucide-react";
import { useRef, type HTMLAttributeReferrerPolicy } from "react";
import { useT } from "@/lib/i18n";
import { isMobileDeviceViewport, useLandscapeFullscreen } from "@/lib/player/fullscreen";
import { cn } from "@/lib/utils";

export function EmbedPlayerFrame({
  src,
  title,
  onLoad,
  onError,
  referrerPolicy = "no-referrer",
  persistScope,
  className,
}: {
  src: string;
  title: string;
  onLoad?: () => void;
  onError?: () => void;
  referrerPolicy?: HTMLAttributeReferrerPolicy;
  persistScope?: string | null;
  className?: string;
}) {
  const { t } = useT();
  const containerRef = useRef<HTMLDivElement>(null);
  const { fullscreen, isLandscape, cssLandscapeForced, toggleFullscreen, toggleOrientation } =
    useLandscapeFullscreen(containerRef, undefined, { persistScope });
  const mobileLandscapeFill = isLandscape && isMobileDeviceViewport();

  return (
    <div
      ref={containerRef}
      data-testid="embed-player-container"
      data-landscape={isLandscape ? "true" : "false"}
      className={cn(
        "group/embed relative flex min-h-[60vh] w-full flex-col overflow-hidden rounded-xl border border-foreground/10 bg-background sm:min-h-[min(72vh,680px)]",
        cssLandscapeForced
          ? "fixed left-1/2 top-1/2 z-[9999] h-[100vw] min-h-0 w-[100dvh] max-w-none -translate-x-1/2 -translate-y-1/2 rotate-90 rounded-none border-0"
          : fullscreen || mobileLandscapeFill
            ? "fixed inset-0 z-[9999] h-[100dvh] min-h-0 w-full max-w-none rounded-none border-0"
            : className,
      )}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-foreground/10 bg-scrim/95 px-2.5 py-1.5 backdrop-blur-md">
        <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-muted-foreground">
          {title}
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            data-testid="embed-landscape-toggle"
            onClick={() => void toggleOrientation()}
            aria-label={isLandscape ? t("player.exitLandscape") : t("player.rotateLandscape")}
            aria-pressed={isLandscape}
            title={isLandscape ? t("player.exitLandscape") : t("player.rotateLandscape")}
            className={cn(
              "inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-full border px-2 py-1 text-xs font-semibold shadow-sm transition sm:min-h-[32px] sm:px-2.5",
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
            <span className="hidden sm:inline">
              {isLandscape ? t("player.portraitShort") : t("player.landscapeShort")}
            </span>
          </button>
          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            aria-label={fullscreen ? t("player.exitFullScreen") : t("watch.expandLandscape")}
            title={fullscreen ? t("player.exitFullScreen") : t("watch.expandLandscape")}
            className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-full border border-foreground/20 bg-surface/90 px-2.5 py-1 text-[11px] font-semibold text-foreground shadow-sm transition hover:border-cerulean hover:bg-scrim sm:min-h-[32px] sm:px-3 sm:text-xs"
          >
            {fullscreen ? <Minimize className="size-3.5" /> : <Maximize className="size-3.5" />}
            <span>{fullscreen ? t("player.exitFullScreen") : t("watch.expandLandscape")}</span>
          </button>
        </div>
      </div>
      <div className="relative min-h-0 w-full flex-1 bg-black">
        <iframe
          key={src}
          src={src}
          title={title}
          className="absolute inset-0 size-full border-0"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
          allowFullScreen
          referrerPolicy={referrerPolicy}
          onLoad={onLoad}
          onError={onError}
        />
      </div>
    </div>
  );
}
