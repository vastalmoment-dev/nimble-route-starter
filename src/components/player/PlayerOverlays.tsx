import {
  ArrowLeft,
  FastForward,
  Keyboard,
  Loader2,
  MonitorPlay,
  Pause,
  Play,
  RefreshCw,
  Server,
  SkipForward,
  X,
} from "lucide-react";
import type { CSSProperties, ReactNode, RefObject } from "react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export function PlayerPosterSkeleton({
  poster,
  waitingOrSwitching,
  compact,
}: {
  poster?: string | null | undefined;
  waitingOrSwitching: boolean;
  compact: boolean;
}) {
  return (
    <div
      data-testid="player-poster-skeleton"
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden bg-surface"
    >
      {poster && (
        <img
          src={poster}
          alt=""
          className="size-full scale-105 object-cover opacity-55 blur-[2px]"
        />
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-scrim/90 via-scrim/35 to-scrim/60" />
      {!waitingOrSwitching && !compact && (
        <span className="relative z-10 inline-flex size-12 items-center justify-center rounded-full border border-foreground/15 bg-scrim/75 shadow-card backdrop-blur-md">
          <Loader2 className="size-6 animate-spin text-cerulean" />
        </span>
      )}
    </div>
  );
}

export function PlayerSubtitlesOverlay({
  captionText,
  showUi,
  controlsTouchBottom,
}: {
  captionText: string;
  showUi: boolean;
  controlsTouchBottom: boolean;
}) {
  return (
    <div
      data-testid="video-subtitles"
      className={cn(
        "pointer-events-none absolute inset-x-4 z-10 flex justify-center text-center transition-[bottom] duration-200",
        showUi && controlsTouchBottom ? "bottom-20 sm:bottom-24" : "bottom-3 sm:bottom-5",
      )}
    >
      <span className="max-w-3xl whitespace-pre-line rounded-md bg-scrim/80 px-3 py-1 text-sm font-medium leading-snug text-foreground shadow-lg sm:text-base md:text-lg">
        {captionText}
      </span>
    </div>
  );
}

export function PlayerBufferingStatus({ switchingMessage }: { switchingMessage: string | null }) {
  const { t } = useT();
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={switchingMessage ?? t("common.loading")}
      data-testid="player-buffering-status"
      className="pointer-events-none absolute inset-0 z-[5] flex items-center justify-center p-4"
    >
      {switchingMessage ? (
        <span className="inline-flex items-center gap-2 rounded-full border border-foreground/15 bg-scrim/85 px-3.5 py-1.5 text-xs font-semibold text-foreground shadow-card backdrop-blur-md">
          <Loader2 className="size-3.5 animate-spin text-cerulean" />
          <span>{switchingMessage}</span>
        </span>
      ) : (
        <span className="inline-flex size-12 items-center justify-center rounded-full border border-foreground/15 bg-scrim/75 shadow-card backdrop-blur-md">
          <Loader2
            data-testid="player-buffering-spinner"
            className="size-6 animate-spin text-cerulean"
          />
        </span>
      )}
    </div>
  );
}

export function PlayerErrorOverlay({
  error,
  hasMultipleSources,
  hasSwitchEmbed,
  onRetry,
  onTryNextServer,
  onSwitchEmbed,
}: {
  error: string;
  hasMultipleSources: boolean;
  hasSwitchEmbed: boolean;
  onRetry: () => void;
  onTryNextServer: () => void;
  onSwitchEmbed?: (() => void) | undefined;
}) {
  const { t } = useT();
  return (
    <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-scrim/85 p-6 text-center backdrop-blur-sm">
      <p className="font-display text-lg font-semibold">{error}</p>
      <p className="text-sm text-muted-foreground">{t("player.errorHint")}</p>
      <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-full bg-brand-gradient px-4 py-2 text-xs font-semibold text-primary-foreground transition hover:brightness-110"
        >
          <RefreshCw className="size-3.5" /> {t("player.retryStream")}
        </button>
        {hasMultipleSources && (
          <button
            type="button"
            onClick={onTryNextServer}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-foreground/20 bg-surface px-4 py-2 text-xs font-semibold text-foreground transition hover:border-cerulean/60"
          >
            <Server className="size-3.5" /> {t("player.tryNextServer")}
          </button>
        )}
        {hasSwitchEmbed && onSwitchEmbed && (
          <button
            type="button"
            onClick={onSwitchEmbed}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-foreground/20 bg-surface px-4 py-2 text-xs font-semibold text-foreground transition hover:border-cerulean/60"
          >
            <MonitorPlay className="size-3.5" /> {t("watch.server3Embed")}
          </button>
        )}
      </div>
    </div>
  );
}

export function PlayerSkipButton({
  kind,
  showUi,
  controlsTouchBottom,
  onSkip,
}: {
  kind: "intro" | "outro";
  showUi: boolean;
  controlsTouchBottom: boolean;
  onSkip: () => void;
}) {
  const { t } = useT();
  const isOutro = kind === "outro";
  return (
    <button
      type="button"
      data-testid={isOutro ? "skip-outro-button" : "skip-intro-button"}
      onClick={(e) => {
        e.stopPropagation();
        onSkip();
      }}
      className={cn(
        "absolute right-2.5 z-20 inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-foreground/20 bg-scrim/80 px-2.5 py-1 font-display text-[11px] font-semibold leading-none text-foreground shadow-card backdrop-blur-md transition-[bottom,background-color,border-color] duration-200 hover:border-cerulean hover:bg-brand-gradient hover:text-primary-foreground before:absolute before:-inset-1.5 before:content-[''] sm:right-5 sm:gap-1.5 sm:px-3 sm:py-1.5 sm:text-xs",
        showUi && controlsTouchBottom ? "bottom-[4.5rem] sm:bottom-20" : "bottom-3 sm:bottom-5",
      )}
    >
      <FastForward className="size-3 shrink-0 sm:size-3.5" />
      <span>{isOutro ? t("player.skipOutro") : t("player.skipIntro")}</span>
    </button>
  );
}

export function PlayerShortcutsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useT();
  return (
    <div
      role="dialog"
      aria-label={t("player.shortcuts")}
      onClick={(e) => e.stopPropagation()}
      className="absolute inset-0 z-30 flex items-center justify-center bg-scrim/75 p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-md rounded-2xl border border-foreground/15 bg-popover/95 p-5 shadow-card backdrop-blur-xl">
        <div className="mb-4 flex items-center justify-between border-b border-foreground/10 pb-3">
          <div className="flex items-center gap-2">
            <Keyboard className="size-4 text-cerulean" />
            <h2 className="font-display text-sm font-semibold">{t("player.shortcutsTitle")}</h2>
          </div>
          <button
            type="button"
            aria-label={t("player.closeShortcuts")}
            onClick={onClose}
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full p-1 text-muted-foreground transition hover:bg-foreground/10 hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">{t("player.shortcutPlayPause")}</dt>
            <dd className="font-mono text-[11px] font-semibold text-foreground">Space / K</dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">{t("player.shortcutMute")}</dt>
            <dd className="font-mono text-[11px] font-semibold text-foreground">M</dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">{t("player.shortcutSeek")}</dt>
            <dd className="font-mono text-[11px] font-semibold text-foreground">J / L</dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">{t("player.shortcutArrows")}</dt>
            <dd className="font-mono text-[11px] font-semibold text-foreground">← / →</dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">{t("player.shortcutVolume")}</dt>
            <dd className="font-mono text-[11px] font-semibold text-foreground">↑ / ↓</dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">{t("player.shortcutFullscreen")}</dt>
            <dd className="font-mono text-[11px] font-semibold text-foreground">F</dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">{t("player.landscapeShort")}</dt>
            <dd className="font-mono text-[11px] font-semibold text-foreground">R</dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">{t("player.shortcutSubtitles")}</dt>
            <dd className="font-mono text-[11px] font-semibold text-foreground">C</dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">{t("player.shortcutSkipIntro")}</dt>
            <dd className="font-mono text-[11px] font-semibold text-foreground">S</dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">{t("player.shortcutJump")}</dt>
            <dd className="font-mono text-[11px] font-semibold text-foreground">0 – 9</dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">{t("player.shortcutNext")}</dt>
            <dd className="font-mono text-[11px] font-semibold text-foreground">Shift + N</dd>
          </div>
        </dl>
      </div>
    </div>
  );
}

export function PlayerUpNextOverlay({
  upNextIn,
  nextLabel,
  onPlayNext,
  onStay,
}: {
  upNextIn: number | null;
  nextLabel?: string | null | undefined;
  onPlayNext: () => void;
  onStay: () => void;
}) {
  const { t } = useT();
  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="absolute bottom-[4.5rem] right-2.5 z-20 w-56 max-w-[calc(100%-1.25rem)] rounded-xl border border-foreground/15 bg-popover/95 p-2.5 shadow-card backdrop-blur-xl sm:bottom-20 sm:right-5 sm:w-64 sm:p-3.5 [@media(max-height:500px)]:bottom-14 [@media(max-height:500px)]:right-3 [@media(max-height:500px)]:w-56 [@media(max-height:500px)]:p-2.5"
    >
      <p className="text-[11px] font-bold uppercase tracking-wider text-cerulean">
        {upNextIn !== null ? `${t("player.upNextIn")} ${upNextIn}s` : t("player.episodeFinished")}
      </p>
      <p className="mt-1 truncate font-display text-xs font-semibold sm:text-sm">
        {nextLabel || t("player.nextEpisode")}
      </p>
      <div className="mt-2.5 flex items-center gap-1.5 sm:mt-3 sm:gap-2">
        <button
          type="button"
          onClick={onPlayNext}
          className="inline-flex min-h-[36px] flex-1 items-center justify-center gap-1.5 rounded-full bg-brand-gradient px-3 py-1 text-xs font-semibold text-primary-foreground transition hover:brightness-110 sm:min-h-[40px]"
        >
          <SkipForward className="size-3.5" />
          <span>{t("player.playNext")}</span>
        </button>
        <button
          type="button"
          onClick={onStay}
          className="min-h-[36px] rounded-full border border-foreground/15 px-3 py-1 text-xs font-medium text-foreground/80 transition hover:bg-foreground/10 hover:text-foreground sm:min-h-[40px]"
        >
          {t("player.stay")}
        </button>
      </div>
    </div>
  );
}

export function PlayerTopBar({
  topBarRef,
  cssLandscapeForced,
  showUi,
  revealGuard,
  title,
  subtitle,
  topRight,
  onBack,
}: {
  topBarRef: RefObject<HTMLDivElement | null>;
  cssLandscapeForced: boolean;
  showUi: boolean;
  revealGuard: boolean;
  title: string;
  subtitle?: string | null | undefined;
  topRight?: ReactNode | undefined;
  onBack: () => void;
}) {
  const { t } = useT();
  return (
    <div
      ref={topBarRef}
      className={cn(
        "absolute inset-x-0 top-0 z-10 flex flex-wrap items-center gap-2 bg-player-top px-3 py-2.5 transition-opacity duration-300 sm:gap-3 sm:p-6 [@media(max-height:500px)]:py-2",
        cssLandscapeForced && "py-2",
        showUi && !revealGuard
          ? "opacity-100"
          : showUi
            ? "pointer-events-none opacity-100"
            : "pointer-events-none opacity-0",
      )}
    >
      <button
        type="button"
        onClick={onBack}
        aria-label={t("common.back")}
        className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full p-2 transition hover:bg-foreground/15"
      >
        <ArrowLeft className="size-6" />
      </button>
      <div className="min-w-0 flex-1">
        <p className="truncate font-display text-sm font-semibold sm:text-lg">{title}</p>
        {subtitle && (
          <p className="truncate text-xs text-muted-foreground sm:text-sm">{subtitle}</p>
        )}
      </div>
      {topRight && (
        <div
          className="flex w-full min-w-0 flex-nowrap items-center justify-start gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&>*]:shrink-0 [&::-webkit-scrollbar]:hidden sm:w-auto sm:shrink-0 sm:flex-wrap sm:justify-end sm:gap-2 sm:overflow-visible sm:pb-0"
          onClick={(e) => e.stopPropagation()}
        >
          {topRight}
        </div>
      )}
    </div>
  );
}

export function PlayerCenterIndicators({
  compact,
  error,
  centerPulse,
  playing,
  waiting,
  showUi,
  revealGuard,
  isCompactStage,
  centerTopStyle,
  centerOffsetClass,
  onTogglePlay,
  isGestureGuarded,
}: {
  compact: boolean;
  error: string | null;
  centerPulse: { kind: "play" | "pause"; key: number } | null;
  playing: boolean;
  waiting: boolean;
  showUi: boolean;
  revealGuard: boolean;
  isCompactStage: boolean;
  centerTopStyle: CSSProperties | undefined;
  centerOffsetClass: string;
  onTogglePlay: () => void;
  isGestureGuarded: () => boolean;
}) {
  const { t } = useT();
  if (compact || error) return null;

  return (
    <>
      {centerPulse && (
        <div
          key={centerPulse.key}
          data-testid="center-play-pause-pulse"
          aria-hidden="true"
          style={centerTopStyle}
          className={cn(
            "player-center-pulse pointer-events-none absolute left-1/2 z-20 flex items-center justify-center rounded-full border border-foreground/20 bg-scrim/70 text-foreground shadow-card backdrop-blur-md",
            isCompactStage ? "size-11" : "size-14 sm:size-20",
            centerOffsetClass,
          )}
        >
          {centerPulse.kind === "play" ? (
            <Play
              className={cn(
                "translate-x-0.5 fill-current",
                isCompactStage ? "size-5" : "size-6 sm:size-8",
              )}
            />
          ) : (
            <Pause className={cn("fill-current", isCompactStage ? "size-5" : "size-6 sm:size-8")} />
          )}
        </div>
      )}

      {!playing && !waiting && (
        <button
          type="button"
          data-testid="center-play-button"
          onClick={(e) => {
            e.stopPropagation();
            if (isGestureGuarded()) return;
            onTogglePlay();
          }}
          aria-label={t("player.play")}
          style={centerTopStyle}
          className={cn(
            "absolute left-1/2 z-[12] flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-brand-gradient shadow-glow transition hover:scale-105",
            isCompactStage ? "size-11" : "size-14 sm:size-20",
            centerOffsetClass,
            revealGuard && "pointer-events-none",
          )}
        >
          <Play
            className={cn(
              "translate-x-0.5 fill-current",
              isCompactStage ? "size-5" : "size-6 sm:size-8",
            )}
          />
        </button>
      )}

      {playing && showUi && !waiting && !centerPulse && (
        <button
          type="button"
          data-testid="center-pause-button"
          onClick={(e) => {
            e.stopPropagation();
            if (isGestureGuarded()) return;
            onTogglePlay();
          }}
          aria-label={t("player.pause")}
          style={centerTopStyle}
          className={cn(
            "absolute left-1/2 z-[12] flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-foreground/25 bg-scrim/70 text-foreground shadow-card backdrop-blur-md transition hover:scale-105 hover:border-cerulean/70",
            isCompactStage ? "size-11" : "size-14 sm:size-20",
            centerOffsetClass,
            revealGuard && "pointer-events-none",
          )}
        >
          <Pause className={cn("fill-current", isCompactStage ? "size-5" : "size-6 sm:size-8")} />
        </button>
      )}
    </>
  );
}
