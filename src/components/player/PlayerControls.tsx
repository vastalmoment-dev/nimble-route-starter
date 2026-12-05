import type { Level } from "hls.js";
import {
  FastForward,
  Keyboard,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  Server,
  Settings,
  SkipBack,
  SkipForward,
  Smartphone,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { CSSProperties, RefObject } from "react";
import { useT } from "@/lib/i18n";
import type { StreamSource, SubtitleTrack } from "@/lib/stream/resolver";
import { cn } from "@/lib/utils";
import { CtrlButton, formatTime, type AudioTrackOption } from "./PlayerUiPrimitives";
import { ServersPopupMenu, SubtitleSettingsMenu } from "./SubtitleSettingsMenu";

export function PlayerControls({
  bottomControlsRef,
  cssLandscapeForced,
  showUi,
  revealGuard,
  duration,
  current,
  pct,
  bufPct,
  playing,
  muted,
  volume,
  pipActive,
  fullscreen,
  isLandscape,
  autoNext,
  autoSkipIntro,
  showSkipIntro,
  showSkipOutro,
  menu,
  setMenu,
  hasServerMenu,
  activeSources,
  sourceIndex,
  currentSourceLabel,
  onSelectSource,
  onSwitchEmbed,
  audioTracks,
  audioTrackIndex,
  onChooseAudioTrack,
  levels,
  level,
  currentQuality,
  levelLabel,
  onChooseLevel,
  subtitles,
  subTrack,
  onSelectSubTrack,
  subOffset,
  onChangeSubOffset,
  rate,
  onChooseRate,
  shortcutsOpen,
  onToggleShortcuts,
  onOpenShortcuts,
  onSeek,
  onTogglePlay,
  onSeekBy,
  onPrev,
  onNext,
  onSkipIntro,
  onSkipOutro,
  onToggleMute,
  onVolumeChange,
  onToggleAutoNext,
  onToggleAutoSkipIntro,
  onTogglePip,
  onToggleOrientation,
  onToggleFullscreen,
}: {
  bottomControlsRef: RefObject<HTMLDivElement | null>;
  cssLandscapeForced: boolean;
  showUi: boolean;
  revealGuard: boolean;
  duration: number;
  current: number;
  pct: number;
  bufPct: number;
  playing: boolean;
  muted: boolean;
  volume: number;
  pipActive: boolean;
  fullscreen: boolean;
  isLandscape: boolean;
  autoNext: boolean;
  autoSkipIntro?: boolean | undefined;
  showSkipIntro: boolean;
  showSkipOutro: boolean;
  menu: null | "settings" | "servers";
  setMenu: (
    updater: (prev: null | "settings" | "servers") => null | "settings" | "servers",
  ) => void;
  hasServerMenu: boolean;
  activeSources: StreamSource[];
  sourceIndex: number;
  currentSourceLabel: string;
  onSelectSource: (idx: number) => void;
  onSwitchEmbed?: (() => void) | undefined;
  audioTracks: AudioTrackOption[];
  audioTrackIndex: number;
  onChooseAudioTrack: (idx: number) => void;
  levels: Level[];
  level: number;
  currentQuality: string;
  levelLabel: (l: Level) => string;
  onChooseLevel: (lvl: number) => void;
  subtitles: SubtitleTrack[];
  subTrack: number;
  onSelectSubTrack: (idx: number) => void;
  subOffset: number;
  onChangeSubOffset: (updater: (prev: number) => number) => void;
  rate: number;
  onChooseRate: (rate: number) => void;
  shortcutsOpen: boolean;
  onToggleShortcuts: () => void;
  onOpenShortcuts: () => void;
  onSeek: (nextTime: number) => void;
  onTogglePlay: () => void;
  onSeekBy: (delta: number) => void;
  onPrev?: (() => void) | null | undefined;
  onNext?: (() => void) | null | undefined;
  onSkipIntro: () => void;
  onSkipOutro: () => void;
  onToggleMute: () => void;
  onVolumeChange: (nextVolume: number) => void;
  onToggleAutoNext: () => void;
  onToggleAutoSkipIntro?: (() => void) | undefined;
  onTogglePip: () => void;
  onToggleOrientation: () => void;
  onToggleFullscreen: () => void;
}) {
  const { t } = useT();
  const effectiveMuted = muted || volume <= 0.001;
  const VolumeIcon = effectiveMuted ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  return (
    <div
      ref={bottomControlsRef}
      data-testid="player-bottom-controls"
      aria-hidden={!showUi}
      onClick={(e) => e.stopPropagation()}
      className={cn(
        "absolute inset-x-0 bottom-0 z-10 space-y-0.5 bg-player-bottom px-2 pb-1 pt-2 transition-opacity duration-300 sm:space-y-2 sm:px-6 sm:pb-4 sm:pt-16 [@media(max-height:500px)]:space-y-0.5 [@media(max-height:500px)]:pb-1 [@media(max-height:500px)]:pt-2",
        cssLandscapeForced && "space-y-0.5 pb-1 pt-2",
        showUi && !revealGuard
          ? "opacity-100"
          : showUi
            ? "pointer-events-none opacity-100"
            : "pointer-events-none opacity-0",
      )}
    >
      <div className="group/seek relative flex h-4 items-center sm:h-6">
        <div className="pointer-events-none absolute inset-x-0 h-1 rounded-full bg-foreground/20">
          <div className="h-full rounded-full bg-foreground/25" style={{ width: `${bufPct}%` }} />
        </div>
        <input
          type="range"
          min={0}
          max={duration || 0}
          step={0.1}
          value={current}
          aria-label={t("player.seek")}
          tabIndex={showUi ? 0 : -1}
          onChange={(e) => onSeek(Number(e.target.value))}
          className="range-brand relative h-full w-full cursor-pointer"
          style={{ "--fill": `${pct}%` } as CSSProperties}
        />
      </div>
      <div className="flex items-center justify-between gap-1 sm:gap-2">
        <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:gap-1.5 sm:overflow-visible">
          {onPrev && (
            <CtrlButton
              label={t("player.prevEpisode")}
              shortcutHint={t("player.prevEpisode")}
              onClick={onPrev}
            >
              <SkipBack />
            </CtrlButton>
          )}
          <CtrlButton
            label={playing ? t("player.pause") : t("player.play")}
            shortcutHint={`${playing ? t("player.pause") : t("player.play")} (Space / K)`}
            keyShortcuts="Space k"
            onClick={onTogglePlay}
          >
            <span
              key={playing ? "pause" : "play"}
              data-testid="player-bottom-play-icon"
              className="player-icon-pop inline-flex items-center justify-center"
            >
              {playing ? <Pause className="fill-current" /> : <Play className="fill-current" />}
            </span>
          </CtrlButton>
          <CtrlButton
            label={t("player.back10")}
            shortcutHint={`${t("player.back10")} (← / J)`}
            keyShortcuts="ArrowLeft j"
            onClick={() => onSeekBy(-10)}
          >
            <RotateCcw />
          </CtrlButton>
          <CtrlButton
            label={t("player.forward10")}
            shortcutHint={`${t("player.forward10")} (→ / L)`}
            keyShortcuts="ArrowRight l"
            onClick={() => onSeekBy(10)}
          >
            <RotateCw />
          </CtrlButton>
          {onNext && (
            <CtrlButton
              label={t("player.nextEpisode")}
              shortcutHint={`${t("player.nextEpisode")} (Shift+N)`}
              keyShortcuts="Shift+N"
              onClick={onNext}
            >
              <SkipForward />
            </CtrlButton>
          )}
          {(showSkipOutro || showSkipIntro) && (
            <button
              type="button"
              aria-keyshortcuts="s"
              title={`${showSkipOutro ? t("player.skipOutro") : t("player.skipIntro")} (S)`}
              onClick={showSkipOutro ? onSkipOutro : onSkipIntro}
              className="hidden h-7 items-center gap-1 whitespace-nowrap rounded-full border border-foreground/15 bg-foreground/10 px-2.5 text-[11px] font-medium text-foreground/90 transition hover:border-cerulean/60 hover:bg-cerulean/20 sm:inline-flex"
            >
              <FastForward className="size-3 shrink-0" />
              <span>{showSkipOutro ? t("player.skipOutro") : t("player.skipIntro")}</span>
            </button>
          )}
          <div className="group/vol flex items-center">
            <CtrlButton
              testId="player-mute-toggle"
              label={effectiveMuted ? t("player.unmute") : t("player.mute")}
              shortcutHint={`${effectiveMuted ? t("player.unmute") : t("player.mute")} (M)`}
              keyShortcuts="m"
              ariaPressed={effectiveMuted}
              onClick={onToggleMute}
            >
              <VolumeIcon />
            </CtrlButton>
            <input
              type="range"
              min={0}
              max={1}
              step={0.02}
              value={effectiveMuted ? 0 : volume}
              aria-label={t("player.volume")}
              onChange={(e) => onVolumeChange(Number(e.target.value))}
              className="range-brand hidden w-0 transition-all duration-300 group-hover/vol:w-24 group-focus-within/vol:w-24 focus:w-24 sm:block"
              style={{ "--fill": `${(effectiveMuted ? 0 : volume) * 100}%` } as CSSProperties}
            />
          </div>
          <span className="ml-0.5 shrink-0 whitespace-nowrap text-[11px] tabular-nums text-foreground/85 sm:ml-1 sm:text-sm">
            {formatTime(current)}{" "}
            <span className="text-muted-foreground">/ {formatTime(duration)}</span>
          </span>
        </div>

        <div className="ml-1 flex shrink-0 items-center gap-0.5 sm:ml-auto sm:gap-1.5">
          {onNext && (
            <button
              type="button"
              onClick={onToggleAutoNext}
              aria-pressed={autoNext}
              title={t("player.autoNextTitle")}
              className={cn(
                "hidden h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 text-[11px] font-semibold leading-none transition [@media(max-height:500px)]:h-6 [@media(max-height:500px)]:px-2 [@media(max-height:500px)]:text-[10px] md:inline-flex",
                autoNext
                  ? "border-cerulean/50 bg-cerulean/20 text-foreground"
                  : "border-foreground/15 bg-foreground/5 text-muted-foreground hover:text-foreground",
              )}
            >
              <span>{autoNext ? t("player.autoNextOn") : t("player.autoNextOff")}</span>
            </button>
          )}

          {menu && (
            <div
              aria-hidden="true"
              className="fixed inset-0 z-30 bg-scrim/40 sm:hidden"
              onClick={(e) => {
                e.stopPropagation();
                setMenu(() => null);
              }}
            />
          )}

          {hasServerMenu && (
            <div className="relative">
              <CtrlButton
                label={t("player.switchServer")}
                shortcutHint={t("player.switchServer")}
                onClick={() => setMenu((m) => (m === "servers" ? null : "servers"))}
              >
                <Server className={cn(menu === "servers" && "text-cerulean")} />
              </CtrlButton>
              {menu === "servers" && (
                <ServersPopupMenu
                  cssLandscapeForced={cssLandscapeForced}
                  activeSources={activeSources}
                  sourceIndex={sourceIndex}
                  onSelectSource={onSelectSource}
                  onSwitchEmbed={onSwitchEmbed}
                  onClose={() => setMenu(() => null)}
                />
              )}
            </div>
          )}

          <div className="hidden sm:block">
            <CtrlButton
              label={t("player.shortcuts")}
              shortcutHint={`${t("player.shortcuts")} (?)`}
              keyShortcuts="?"
              onClick={onToggleShortcuts}
            >
              <Keyboard />
            </CtrlButton>
          </div>
          <div className="relative">
            <CtrlButton
              label={t("player.settings")}
              onClick={() => setMenu((m) => (m === "settings" ? null : "settings"))}
            >
              <Settings className={cn("transition", menu === "settings" && "rotate-45")} />
            </CtrlButton>
            {menu === "settings" && (
              <SubtitleSettingsMenu
                cssLandscapeForced={cssLandscapeForced}
                hasServerMenu={hasServerMenu}
                activeSources={activeSources}
                sourceIndex={sourceIndex}
                currentSourceLabel={currentSourceLabel}
                onSelectSource={onSelectSource}
                onSwitchEmbed={onSwitchEmbed}
                audioTracks={audioTracks}
                audioTrackIndex={audioTrackIndex}
                onChooseAudioTrack={onChooseAudioTrack}
                levels={levels}
                level={level}
                currentQuality={currentQuality}
                levelLabel={levelLabel}
                onChooseLevel={onChooseLevel}
                subtitles={subtitles}
                subTrack={subTrack}
                onSelectSubTrack={onSelectSubTrack}
                subOffset={subOffset}
                onChangeSubOffset={onChangeSubOffset}
                rate={rate}
                onChooseRate={onChooseRate}
                hasNext={Boolean(onNext)}
                autoNext={autoNext}
                onToggleAutoNext={onToggleAutoNext}
                autoSkipIntro={autoSkipIntro}
                onToggleAutoSkipIntro={onToggleAutoSkipIntro}
                isLandscape={isLandscape}
                onToggleOrientation={onToggleOrientation}
                shortcutsOpen={shortcutsOpen}
                onOpenShortcuts={onOpenShortcuts}
                onClose={() => setMenu(() => null)}
              />
            )}
          </div>
          <div className="hidden sm:block">
            <CtrlButton label={t("player.pip")} onClick={onTogglePip}>
              <PictureInPicture2 className={cn(pipActive && "text-cerulean")} />
            </CtrlButton>
          </div>
          <CtrlButton
            testId="player-rotate-toggle"
            label={isLandscape ? t("player.exitLandscape") : t("player.rotateLandscape")}
            shortcutHint={`${isLandscape ? t("player.exitLandscape") : t("player.rotateLandscape")} (R)`}
            keyShortcuts="r"
            ariaPressed={isLandscape}
            wide
            onClick={onToggleOrientation}
          >
            <Smartphone
              className={cn("transition-transform", isLandscape && "-rotate-90 text-cerulean")}
            />
            <span className="hidden whitespace-nowrap text-[11px] font-semibold leading-none sm:inline sm:text-xs">
              {isLandscape ? t("player.portraitShort") : t("player.landscapeShort")}
            </span>
          </CtrlButton>
          <CtrlButton
            testId="player-fullscreen-toggle"
            label={fullscreen ? t("player.exitFullScreen") : t("player.fullScreen")}
            shortcutHint={`${fullscreen ? t("player.exitFullScreen") : t("player.fullScreen")} (F)`}
            keyShortcuts="f"
            onClick={onToggleFullscreen}
          >
            {fullscreen ? <Minimize /> : <Maximize />}
          </CtrlButton>
        </div>
      </div>
    </div>
  );
}
