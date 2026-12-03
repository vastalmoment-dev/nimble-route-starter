import { Loader2 } from "lucide-react";
import { lazy, Suspense, useEffect } from "react";
import {
  usePlayback,
  WatchPlayerStageSlot,
  type PlaybackCallbacks,
  type PlaybackSessionInput,
} from "@/components/player/PlaybackContext";
import { useT } from "@/lib/i18n";
import type { AudioOption } from "@/lib/stream/resolver";
import { cn } from "@/lib/utils";

const LazyVideoPlayer = lazy(() => import("@/components/player/VideoPlayer"));

const DISCORD_URL = "https://discord.gg/uKtF6Efs2";

export function WatchDiscordPrompt() {
  const { t } = useT();
  return (
    <div className="shrink-0 border-t border-foreground/10 bg-background/95 px-3 py-1.5 text-center text-xs text-muted-foreground backdrop-blur-md">
      <p className="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 leading-snug">
        <span>{t("watch.discordPrompt")}</span>
        <a
          href={DISCORD_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-[44px] items-center font-semibold text-cerulean underline decoration-cerulean/50 underline-offset-4 transition hover:text-foreground hover:decoration-foreground sm:min-h-0"
        >
          {t("watch.discordCta")}
        </a>
      </p>
    </div>
  );
}

export function WatchPosterSkeleton({
  poster,
  label,
}: {
  poster?: string | null | undefined;
  label?: string | undefined;
}) {
  const { t } = useT();
  return (
    <div
      data-testid="watch-poster-skeleton"
      role="status"
      aria-label={label || t("common.loading")}
      className="relative flex size-full flex-col items-center justify-center overflow-hidden bg-scrim p-4 text-center"
    >
      {poster && (
        <img
          src={poster}
          alt=""
          aria-hidden="true"
          className="absolute inset-0 size-full object-cover opacity-35 blur-sm"
        />
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-scrim via-scrim/60 to-scrim/40" />
      <div className="relative z-10 flex items-center justify-center">
        <Loader2
          data-testid="watch-loading-spinner"
          className="size-10 animate-spin text-cerulean sm:size-12"
          aria-hidden="true"
        />
      </div>
    </div>
  );
}

export function NativePlayerSlot({
  session,
  callbacks,
}: {
  session: PlaybackSessionInput;
  callbacks: PlaybackCallbacks;
}) {
  const playback = usePlayback();

  useEffect(() => {
    if (!playback) return;
    playback.activateSession(session, callbacks);
  }, [playback, session, callbacks]);

  if (!playback) {
    return (
      <Suspense fallback={<WatchPosterSkeleton poster={session.poster} />}>
        <LazyVideoPlayer
          key={session.sessionKey}
          stream={session.stream}
          title={session.title}
          subtitle={session.subtitle}
          poster={session.poster}
          initialTime={session.initialTime}
          onTimeProgress={callbacks.onTimeProgress}
          onBack={callbacks.onBack}
          onPrev={callbacks.onPrev}
          onNext={callbacks.onNext}
          nextLabel={session.nextLabel}
          onSwitchEmbed={callbacks.onSwitchEmbed}
          selectedSourceIndex={session.selectedSourceIndex}
          onSelectSourceIndex={callbacks.onSelectSourceIndex}
          skipIntroSeconds={session.skipIntroSeconds}
          skipLookup={session.skipLookup}
          preferSubtitles={session.preferSubtitles}
          preferredAudioLang={session.preferredAudioLang}
          hideTopBar={session.hideTopBar}
          topRight={session.topRight}
          persistLandscapeScope={session.persistLandscapeScope}
          active
          preload="auto"
        />
      </Suspense>
    );
  }

  return <WatchPlayerStageSlot className="size-full" />;
}

export function EmbedModeSync() {
  const playback = usePlayback();
  useEffect(() => {
    playback?.stop();
  }, [playback]);
  return null;
}

export function AudioToggle({
  value,
  onChange,
}: {
  value: AudioOption;
  onChange: (next: AudioOption) => void;
}) {
  const { lang, t } = useT();
  return (
    <div
      role="group"
      aria-label={t("watch.audioTrack")}
      className="inline-flex min-h-[44px] items-center rounded-full border border-foreground/15 bg-scrim/75 p-0.5 backdrop-blur-md sm:min-h-9"
    >
      {(["sub", "dub"] as const).map((opt) => (
        <button
          key={opt}
          type="button"
          onClick={() => onChange(opt)}
          title={
            lang === "fr"
              ? opt === "sub"
                ? "Audio japonais avec sous-titres français (VOSTFR)"
                : "Version française (VF)"
              : opt === "sub"
                ? "Japanese audio with English subtitles"
                : "English dubbed audio"
          }
          className={cn(
            "min-h-[38px] rounded-full px-3 py-1 text-[11px] font-bold uppercase tracking-wider transition sm:min-h-0",
            value === opt
              ? "bg-brand-gradient text-primary-foreground shadow-sm"
              : "text-foreground/75 hover:text-foreground",
          )}
        >
          {opt === "sub"
            ? lang === "fr"
              ? "SUB · VOSTFR"
              : "SUB · JP"
            : lang === "fr"
              ? "DUB · VF"
              : "DUB · EN"}
        </button>
      ))}
    </div>
  );
}
