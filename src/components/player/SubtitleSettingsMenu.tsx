import type { Level } from "hls.js";
import { Captions, Gauge, MonitorPlay, Server, Settings, Smartphone, X } from "lucide-react";
import { useT } from "@/lib/i18n";
import type { StreamSource, SubtitleTrack } from "@/lib/stream/resolver";
import { cn } from "@/lib/utils";
import { MenuItem, SPEEDS, type AudioTrackOption } from "./PlayerUiPrimitives";

export function ServersPopupMenu({
  cssLandscapeForced,
  activeSources,
  sourceIndex,
  onSelectSource,
  onSwitchEmbed,
  onClose,
}: {
  cssLandscapeForced: boolean;
  activeSources: StreamSource[];
  sourceIndex: number;
  onSelectSource: (idx: number) => void;
  onSwitchEmbed?: (() => void) | undefined;
  onClose: () => void;
}) {
  const { lang, t } = useT();
  return (
    <div
      role="menu"
      aria-label={t("player.streamServers")}
      className={cn(
        "fixed inset-x-3 bottom-24 z-40 max-h-[min(60dvh,18rem)] overflow-y-auto rounded-xl border border-foreground/10 bg-popover/95 p-2 text-sm shadow-card backdrop-blur-xl [@media(max-height:500px)]:bottom-16 [@media(max-height:500px)]:max-h-[calc(100dvh-5rem)] sm:absolute sm:inset-x-auto sm:bottom-12 sm:right-0 sm:z-auto sm:max-h-72 sm:w-56",
        cssLandscapeForced && "inset-x-auto bottom-16 right-0 max-h-[calc(100%-5rem)] w-56",
      )}
    >
      <div className="flex items-center justify-between px-2 pb-1 pt-1">
        <p className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
          {t("player.streamServers")}
        </p>
        <button
          type="button"
          aria-label={lang === "fr" ? "Fermer" : "Close"}
          onClick={onClose}
          className="flex size-7 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground sm:hidden"
        >
          <X className="size-3.5" />
        </button>
      </div>
      {activeSources.map((src, idx) => (
        <MenuItem
          key={`${src.url}-${idx}`}
          active={idx === sourceIndex}
          onClick={() => onSelectSource(idx)}
        >
          <span className="truncate">{src.label}</span>
        </MenuItem>
      ))}
      {onSwitchEmbed && (
        <>
          <div className="my-1.5 h-px bg-foreground/10" />
          <MenuItem
            active={false}
            onClick={() => {
              onClose();
              onSwitchEmbed();
            }}
          >
            <span className="flex items-center gap-1.5">
              <MonitorPlay className="size-3.5 text-cerulean" />
              {t("watch.server3Embed")}
            </span>
          </MenuItem>
        </>
      )}
    </div>
  );
}

export function SubtitleSettingsMenu({
  cssLandscapeForced,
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
  hasNext,
  autoNext,
  onToggleAutoNext,
  autoSkipIntro,
  onToggleAutoSkipIntro,
  isLandscape,
  onToggleOrientation,
  shortcutsOpen,
  onOpenShortcuts,
  onClose,
}: {
  cssLandscapeForced: boolean;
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
  hasNext: boolean;
  autoNext: boolean;
  onToggleAutoNext: () => void;
  autoSkipIntro?: boolean | undefined;
  onToggleAutoSkipIntro?: (() => void) | undefined;
  isLandscape: boolean;
  onToggleOrientation: () => void;
  shortcutsOpen: boolean;
  onOpenShortcuts: () => void;
  onClose: () => void;
}) {
  const { lang, t } = useT();
  return (
    <div
      className={cn(
        "fixed inset-x-3 bottom-24 z-40 max-h-[min(65dvh,22rem)] overflow-y-auto rounded-xl border border-foreground/10 bg-popover/95 p-2 text-sm shadow-card backdrop-blur-xl [@media(max-height:500px)]:bottom-16 [@media(max-height:500px)]:max-h-[calc(100dvh-5rem)] sm:absolute sm:inset-x-auto sm:bottom-12 sm:right-0 sm:z-auto sm:max-h-72 sm:w-60",
        cssLandscapeForced && "inset-x-auto bottom-16 right-0 max-h-[calc(100%-5rem)] w-60",
      )}
    >
      <div className="mb-1 flex items-center justify-between border-b border-foreground/10 px-2 pb-1.5 sm:hidden">
        <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <Settings className="size-3.5 text-cerulean" /> {t("player.settings")}
        </span>
        <button
          type="button"
          aria-label={lang === "fr" ? "Fermer" : "Close"}
          onClick={onClose}
          className="flex size-7 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      </div>
      {hasServerMenu && (
        <>
          <p className="flex items-center gap-1.5 px-2 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
            <Server className="size-3" /> {t("player.server")} · {currentSourceLabel}
          </p>
          {activeSources.map((src, idx) => (
            <MenuItem
              key={`settings-${src.url}-${idx}`}
              active={idx === sourceIndex}
              onClick={() => onSelectSource(idx)}
            >
              <span className="truncate">{src.label}</span>
            </MenuItem>
          ))}
          {onSwitchEmbed && (
            <MenuItem
              active={false}
              onClick={() => {
                onClose();
                onSwitchEmbed();
              }}
            >
              <span>{t("watch.server3Embed")}</span>
            </MenuItem>
          )}
          <div className="my-1.5 h-px bg-foreground/10" />
        </>
      )}
      {audioTracks.length > 1 && (
        <>
          <p className="px-2 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
            {t("player.audioTrack")}
          </p>
          {audioTracks.map((tr) => (
            <MenuItem
              key={`audio-${tr.id}`}
              active={audioTrackIndex === tr.id}
              onClick={() => onChooseAudioTrack(tr.id)}
            >
              <span className="truncate">{tr.name}</span>
            </MenuItem>
          ))}
          <div className="my-1.5 h-px bg-foreground/10" />
        </>
      )}
      {levels.length > 0 && (
        <>
          <p className="px-2 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
            {t("player.quality")} · {currentQuality}
          </p>
          <MenuItem active={level === -1} onClick={() => onChooseLevel(-1)}>
            {t("player.auto")}
          </MenuItem>
          {levels
            .map((l, i) => ({ l, i }))
            .sort((a, b) => (b.l.height || b.l.bitrate) - (a.l.height || a.l.bitrate))
            .map(({ l, i }) => (
              <MenuItem key={i} active={level === i} onClick={() => onChooseLevel(i)}>
                {levelLabel(l)}
              </MenuItem>
            ))}
          <div className="my-1.5 h-px bg-foreground/10" />
        </>
      )}
      {subtitles.length > 0 && (
        <>
          <p className="flex items-center gap-1.5 px-2 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
            <Captions className="size-3" /> {t("player.subtitles")} (C)
          </p>
          <MenuItem active={subTrack === -1} onClick={() => onSelectSubTrack(-1)}>
            {t("player.off")}
          </MenuItem>
          {subtitles.map((track, i) => (
            <MenuItem key={track.url} active={subTrack === i} onClick={() => onSelectSubTrack(i)}>
              <span className="truncate">{track.label}</span>
            </MenuItem>
          ))}
          {subTrack >= 0 && (
            <div className="mt-1 flex items-center justify-between gap-1 px-2 py-1 text-xs">
              <span className="text-muted-foreground">{t("player.subtitleSync")}</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onChangeSubOffset((o) => Math.round((o - 0.25) * 100) / 100)}
                  className="min-h-[32px] rounded border border-foreground/15 px-1.5 py-0.5 text-[11px] font-semibold hover:bg-foreground/10"
                >
                  -0.25s
                </button>
                <button
                  type="button"
                  onClick={() => onChangeSubOffset(() => 0)}
                  className="min-h-[32px] rounded border border-foreground/15 px-1.5 py-0.5 text-[11px] tabular-nums hover:bg-foreground/10"
                >
                  {subOffset === 0 ? "0s" : `${subOffset > 0 ? "+" : ""}${subOffset}s`}
                </button>
                <button
                  type="button"
                  onClick={() => onChangeSubOffset((o) => Math.round((o + 0.25) * 100) / 100)}
                  className="min-h-[32px] rounded border border-foreground/15 px-1.5 py-0.5 text-[11px] font-semibold hover:bg-foreground/10"
                >
                  +0.25s
                </button>
              </div>
            </div>
          )}
          <div className="my-1.5 h-px bg-foreground/10" />
        </>
      )}
      <p className="flex items-center gap-1.5 px-2 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
        <Gauge className="size-3" /> {t("player.speed")}
      </p>
      <div className="grid grid-cols-3 gap-1 px-1 pb-1">
        {SPEEDS.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => onChooseRate(s)}
            className={cn(
              "min-h-[36px] rounded-md py-1.5 text-xs transition",
              rate === s ? "bg-brand-gradient font-semibold" : "hover:bg-foreground/10",
            )}
          >
            {s}×
          </button>
        ))}
      </div>
      {hasNext && (
        <>
          <div className="my-1.5 h-px bg-foreground/10" />
          <MenuItem active={autoNext} onClick={onToggleAutoNext}>
            <span>{t("player.autoPlayNextMenu")}</span>
          </MenuItem>
        </>
      )}
      {onToggleAutoSkipIntro && (
        <>
          <div className="my-1.5 h-px bg-foreground/10" />
          <MenuItem active={Boolean(autoSkipIntro)} onClick={onToggleAutoSkipIntro}>
            <span>{t("player.autoSkipIntro")}</span>
          </MenuItem>
        </>
      )}
      <div className="my-1.5 h-px bg-foreground/10" />
      <MenuItem active={isLandscape} onClick={onToggleOrientation}>
        <span className="flex items-center gap-2">
          <Smartphone
            className={cn(
              "size-3.5 transition-transform",
              isLandscape && "-rotate-90 text-cerulean",
            )}
          />
          <span>{isLandscape ? t("player.exitLandscape") : t("player.rotateLandscape")}</span>
        </span>
      </MenuItem>
      <div className="my-1.5 h-px bg-foreground/10" />
      <MenuItem
        active={shortcutsOpen}
        onClick={() => {
          onClose();
          onOpenShortcuts();
        }}
      >
        <span>{t("player.shortcuts")} (?)</span>
      </MenuItem>
    </div>
  );
}
