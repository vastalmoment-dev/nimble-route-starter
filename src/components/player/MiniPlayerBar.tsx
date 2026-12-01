import { Link, useRouter } from "@tanstack/react-router";
import { Maximize2, Pause, PictureInPicture2, Play, X } from "lucide-react";
import {
  MiniVideoSlot,
  usePlayback,
  usePlaybackLiveState,
} from "@/components/player/PlaybackContext";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export function MiniPlayerBar({ isWatchRoute }: { isWatchRoute: boolean }) {
  const { t } = useT();
  const playback = usePlayback();
  const live = usePlaybackLiveState();
  const router = useRouter();

  const session = playback?.session ?? null;
  if (isWatchRoute || !playback || !session) return null;

  const pct =
    live.duration > 0 ? Math.min(100, Math.max(0, (live.currentTime / live.duration) * 100)) : 0;

  return (
    <aside
      data-testid="mini-player-bar"
      aria-label={session.title}
      className="fixed bottom-3 left-3 z-[65] flex max-h-[84px] w-[min(calc(100vw-1.5rem),28rem)] flex-col overflow-hidden rounded-xl border border-foreground/15 bg-popover/95 shadow-card backdrop-blur-xl"
    >
      <div className="relative h-0.5 w-full bg-foreground/15">
        <div
          className="h-full bg-brand-gradient transition-[width] duration-200"
          style={{ width: `${pct}%` }}
        />
      </div>
      <div className="flex items-center gap-2.5 p-2">
        <div className="aspect-video w-24 shrink-0 overflow-hidden rounded-lg border border-foreground/10 bg-black sm:w-28">
          <MiniVideoSlot className="size-full" />
        </div>

        <div className="min-w-0 flex-1">
          <p className="truncate font-display text-xs font-semibold text-foreground sm:text-sm">
            {session.title}
          </p>
          <p className="truncate text-[11px] text-muted-foreground">
            {session.subtitle || (live.playing ? t("miniPlayer.playing") : t("miniPlayer.paused"))}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            data-testid="mini-player-toggle"
            aria-label={live.playing ? t("player.pause") : t("player.play")}
            title={live.playing ? t("player.pause") : t("player.play")}
            onClick={() => playback.togglePlay()}
            className="inline-flex size-11 items-center justify-center rounded-full text-foreground transition hover:bg-foreground/10 sm:size-9"
          >
            {live.playing ? (
              <Pause className="size-4 fill-current" />
            ) : (
              <Play className="size-4 translate-x-0.5 fill-current" />
            )}
          </button>

          <button
            type="button"
            data-testid="mini-player-pip"
            aria-label={t("miniPlayer.pip")}
            title={t("miniPlayer.pip")}
            onClick={() => void playback.togglePip()}
            className={cn(
              "inline-flex size-11 items-center justify-center rounded-full transition hover:bg-foreground/10 sm:size-9",
              live.pipActive ? "text-cerulean" : "text-foreground/80",
            )}
          >
            <PictureInPicture2 className="size-4" />
          </button>

          {session.watchTarget ? (
            <Link
              to="/watch/$source/$id"
              params={{ source: session.watchTarget.source, id: session.watchTarget.id }}
              search={session.watchTarget.search}
              data-testid="mini-player-expand"
              aria-label={t("miniPlayer.expand")}
              title={t("miniPlayer.expand")}
              className="inline-flex size-11 items-center justify-center rounded-full text-foreground/85 transition hover:bg-foreground/10 hover:text-cerulean sm:size-9"
            >
              <Maximize2 className="size-4" />
            </Link>
          ) : (
            <button
              type="button"
              data-testid="mini-player-expand"
              aria-label={t("miniPlayer.expand")}
              title={t("miniPlayer.expand")}
              onClick={() => void router.navigate({ to: session.watchHref })}
              className="inline-flex size-11 items-center justify-center rounded-full text-foreground/85 transition hover:bg-foreground/10 hover:text-cerulean sm:size-9"
            >
              <Maximize2 className="size-4" />
            </button>
          )}

          <button
            type="button"
            data-testid="mini-player-close"
            aria-label={t("miniPlayer.close")}
            title={t("miniPlayer.close")}
            onClick={() => playback.stop()}
            className="inline-flex size-11 items-center justify-center rounded-full text-muted-foreground transition hover:bg-foreground/10 hover:text-foreground sm:size-9"
          >
            <X className="size-4" />
          </button>
        </div>
      </div>
    </aside>
  );
}
