import { CaptionsOff, MonitorPlay, Server, Subtitles } from "lucide-react";
import { DownloadButton } from "@/components/media/DownloadButton";
import { ServerPillButton } from "@/components/player/PlayerUiPrimitives";
import type {
  MediaLanguageTab,
  MediaServerLangGroup,
  MediaServerOption,
} from "@/components/watch/server-defaults";
import type { MediaItem, Source } from "@/lib/catalog/types";
import { useT, type SiteLanguage } from "@/lib/i18n";
import type { AnimeServerOption } from "@/lib/stream/anilast.functions";
import type { AudioOption, ResolvedStream, StreamSource } from "@/lib/stream/resolver";
import { cn } from "@/lib/utils";

export interface AnimeLanguageTab {
  id: string;
  lang: SiteLanguage;
  audio: AudioOption;
  label: string;
}

export function AnimeControlBar({
  languageTabs,
  lang,
  audio,
  onSelectLanguageTrack,
  effectiveAutoServer,
  activeServer,
  serverList,
  onSelectServer,
  includeSubtitles,
  onToggleIncludeSubtitles,
  downloadItem,
  source,
  season,
  ep,
  canonicalAnilistId,
  activePreferredStream,
  downloadServerId,
  downloadServerLabel,
  animeDownloadAvailable,
}: {
  languageTabs: AnimeLanguageTab[];
  lang: SiteLanguage;
  audio: AudioOption;
  onSelectLanguageTrack: (nextLang: "en" | "fr", nextAudio: AudioOption) => void;
  effectiveAutoServer: boolean;
  activeServer: AnimeServerOption | null;
  serverList: AnimeServerOption[];
  onSelectServer: (nextId: string) => void;
  includeSubtitles: boolean;
  onToggleIncludeSubtitles: () => void;
  downloadItem: MediaItem | { source: Source; id: string; section: "anime"; title: string };
  source: Source;
  season: number;
  ep: number;
  canonicalAnilistId: string | null;
  activePreferredStream: ResolvedStream | null;
  downloadServerId?: string | undefined;
  downloadServerLabel?: string | undefined;
  animeDownloadAvailable: boolean | undefined;
}) {
  const { t } = useT();
  return (
    <div
      data-testid="player-control-bar"
      className="flex w-full flex-col gap-2.5 rounded-xl border border-foreground/10 bg-surface/90 p-2.5 shadow-card backdrop-blur-md lg:flex-row lg:items-center lg:justify-between lg:px-4 lg:py-3"
    >
      <div
        role="tablist"
        aria-label={t("watch.audioTrack")}
        className="flex flex-wrap items-center gap-1.5"
      >
        {languageTabs.map((tab) => {
          const isSelected = lang === tab.lang && audio === tab.audio;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              data-testid={`lang-tab-${tab.id}`}
              onClick={() => onSelectLanguageTrack(tab.lang, tab.audio)}
              className={cn(
                "min-h-[38px] rounded-lg border px-3 py-1.5 text-xs font-semibold transition sm:min-h-[36px]",
                isSelected
                  ? "border-cerulean bg-brand-gradient text-primary-foreground shadow-sm"
                  : "border-foreground/10 bg-scrim/70 text-foreground/80 hover:border-foreground/25 hover:text-foreground",
              )}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 lg:justify-end">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 sm:flex-initial">
          <label
            htmlFor="anime-server-select"
            className="inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold text-muted-foreground"
          >
            <Server className="size-3.5 text-cerulean" aria-hidden="true" />
            <span>{t("watch.serverLabel")}</span>
          </label>
          <select
            id="anime-server-select"
            data-testid="server-select"
            value={effectiveAutoServer ? "auto" : (activeServer?.id ?? "auto")}
            onChange={(e) => onSelectServer(e.target.value)}
            className="min-h-[40px] min-w-0 flex-1 max-w-full rounded-lg border border-foreground/15 bg-scrim px-3 py-1.5 text-xs font-semibold text-foreground outline-none transition hover:border-cerulean/50 focus:border-cerulean sm:min-h-[36px] sm:flex-initial sm:max-w-[280px]"
          >
            <option value="auto">
              {t("watch.serverAuto")}
              {activeServer ? ` · ${activeServer.label}` : ""}
            </option>
            {serverList.map((srv) => {
              const isDisabled = !srv.available && srv.id !== activeServer?.id;
              return (
                <option key={srv.id} value={srv.id} disabled={isDisabled}>
                  {srv.label}
                  {!srv.available ? ` (${t("watch.serverUnavailableTag")})` : ""}
                </option>
              );
            })}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="watch-download-subs-toggle"
            onClick={onToggleIncludeSubtitles}
            title={t("detail.subsToggleHint")}
            className={cn(
              "inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-xs font-semibold transition sm:min-h-[36px]",
              includeSubtitles
                ? "border-cerulean/50 bg-cerulean/15 text-foreground"
                : "border-foreground/15 bg-scrim/70 text-foreground/85 hover:text-foreground",
            )}
          >
            {includeSubtitles ? (
              <>
                <Subtitles className="size-3.5 text-cerulean" />
                <span>{t("watch.plusSubs")}</span>
              </>
            ) : (
              <>
                <CaptionsOff className="size-3.5 text-gold" />
                <span>{t("watch.noSubs")}</span>
              </>
            )}
          </button>
          <DownloadButton
            item={downloadItem}
            season={source === "anilist" ? 1 : season}
            episode={ep}
            audio={audio}
            includeSubtitles={includeSubtitles}
            anilistId={canonicalAnilistId}
            serverId={downloadServerId}
            serverLabel={downloadServerLabel}
            preferredStream={activePreferredStream ?? undefined}
            streamAvailable={animeDownloadAvailable}
            className="min-h-[40px] rounded-lg px-3.5 text-xs sm:h-9 sm:min-h-0 [&_svg]:size-3.5"
          />
        </div>
      </div>
    </div>
  );
}

export function EmbedFallbackStrip({
  noticeText,
  showEmbedPills,
  embeds,
  safeEmbedIdx,
  activeEmbedUrl,
  onSelectEmbedIdx,
  onAdvanceEmbed,
  variant = "anime",
}: {
  noticeText: string;
  showEmbedPills: boolean;
  embeds: { label: string; url: string; available?: boolean }[];
  safeEmbedIdx: number;
  activeEmbedUrl: string | null;
  onSelectEmbedIdx: (idx: number) => void;
  onAdvanceEmbed: (badUrl: string) => void;
  variant?: "anime" | "media";
}) {
  const { t } = useT();
  return (
    <div
      className={cn(
        variant === "anime"
          ? "flex w-full flex-col gap-1.5 rounded-xl border border-foreground/10 bg-background/60 px-3 py-2 text-xs sm:flex-row sm:flex-wrap sm:items-center sm:justify-between"
          : "flex shrink-0 flex-col gap-1.5 border-b border-foreground/5 bg-background/60 px-2.5 py-1.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-center sm:gap-2 sm:px-3",
      )}
    >
      <span className="truncate text-[11px] text-muted-foreground sm:text-xs">{noticeText}</span>
      {showEmbedPills && embeds.length > 0 && (
        <div
          className={cn(
            "flex w-full min-w-0 flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&>*]:shrink-0 [&::-webkit-scrollbar]:hidden sm:w-auto sm:flex-wrap sm:overflow-visible sm:pb-0",
            variant === "media" && "justify-start sm:justify-center",
          )}
        >
          {embeds.map((fb, idx) => (
            <button
              key={fb.url}
              type="button"
              onClick={() => onSelectEmbedIdx(idx)}
              className={cn(
                "inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border py-1 text-xs font-semibold transition sm:min-h-8",
                variant === "anime" ? "min-h-[36px] px-2.5" : "min-h-[40px] px-3",
                idx === safeEmbedIdx
                  ? "border-cerulean bg-brand-gradient text-primary-foreground"
                  : "border-foreground/15 bg-surface/80 text-muted-foreground hover:text-foreground",
              )}
            >
              {fb.available !== false && (
                <span
                  className={cn(
                    "size-1.5 rounded-full",
                    idx === safeEmbedIdx ? "bg-primary-foreground" : "bg-emerald-400",
                  )}
                />
              )}
              <span>{fb.label}</span>
            </button>
          ))}
          {embeds.length > 1 && activeEmbedUrl && (
            <button
              type="button"
              onClick={() => onAdvanceEmbed(activeEmbedUrl)}
              className={cn(
                "whitespace-nowrap rounded-lg border border-foreground/15 bg-surface/60 px-2.5 py-1 text-xs font-medium text-muted-foreground transition hover:text-foreground sm:min-h-8",
                variant === "anime" ? "min-h-[36px]" : "min-h-[40px]",
              )}
            >
              {t("watch.nextServer")} →
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function MediaServerSwitcher({
  canUseNative,
  mediaSources,
  fallbackStreamUrl,
  fallbackStreamType,
  showNative,
  playerMode,
  isPending,
  selectedSourceIndex,
  embedCount,
  onSelectNativeSource,
  onSelectEmbedMode,
}: {
  canUseNative: boolean;
  mediaSources: StreamSource[];
  fallbackStreamUrl?: string | null | undefined;
  fallbackStreamType?: StreamSource["type"] | undefined;
  showNative: boolean;
  playerMode: "native" | "embed";
  isPending: boolean;
  selectedSourceIndex: number;
  embedCount: number;
  onSelectNativeSource: (idx: number) => void;
  onSelectEmbedMode: () => void;
}) {
  const { t } = useT();
  const nativeButtons = canUseNative
    ? mediaSources.length > 0
      ? mediaSources.slice(0, 2)
      : fallbackStreamUrl
        ? [{ url: fallbackStreamUrl, type: fallbackStreamType ?? "hls", label: t("watch.server1") }]
        : []
    : [];

  return (
    <div
      role="group"
      aria-label={t("player.streamServers")}
      className="inline-flex min-h-[44px] items-center rounded-lg border border-foreground/15 bg-scrim/75 p-0.5 backdrop-blur-md sm:min-h-9"
    >
      {nativeButtons.map((_, idx) => (
        <button
          key={`media-srv-${idx}`}
          type="button"
          onClick={() => onSelectNativeSource(idx)}
          className={cn(
            "min-h-[38px] whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-semibold transition sm:min-h-0",
            showNative && selectedSourceIndex === idx
              ? "bg-brand-gradient text-primary-foreground shadow-sm"
              : "text-foreground/75 hover:text-foreground",
          )}
        >
          {idx === 0 ? t("watch.server1") : t("watch.server2")}
        </button>
      ))}
      {embedCount > 0 && (
        <button
          type="button"
          onClick={onSelectEmbedMode}
          className={cn(
            "inline-flex min-h-[38px] items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-semibold transition sm:min-h-0",
            !showNative && (playerMode === "embed" || (!canUseNative && !isPending))
              ? "bg-brand-gradient text-primary-foreground shadow-sm"
              : "text-foreground/75 hover:text-foreground",
          )}
        >
          <MonitorPlay className="size-3.5" />
          <span>{t("watch.server3Embed")}</span>
        </button>
      )}
    </div>
  );
}

export function MediaControlBar({
  languageTabs,
  selectedLangGroup,
  onSelectLangGroup,
  effectiveAutoServer,
  activeServer,
  filteredServers,
  onSelectAuto,
  onSelectServer,
  includeSubtitles,
  onToggleIncludeSubtitles,
  downloadItem,
  season,
  ep,
  activePreferredStream,
  downloadServerId,
  downloadServerLabel,
  mediaDownloadAvailable,
}: {
  languageTabs: MediaLanguageTab[];
  selectedLangGroup: MediaServerLangGroup;
  onSelectLangGroup: (group: MediaServerLangGroup) => void;
  effectiveAutoServer: boolean;
  activeServer: MediaServerOption | null;
  filteredServers: MediaServerOption[];
  onSelectAuto: () => void;
  onSelectServer: (server: MediaServerOption) => void;
  includeSubtitles: boolean;
  onToggleIncludeSubtitles: () => void;
  downloadItem:
    MediaItem | { source: Source; id: string; title: string; mediaType?: "movie" | "tv" };
  season: number;
  ep: number;
  activePreferredStream: ResolvedStream | null;
  downloadServerId?: string | undefined;
  downloadServerLabel?: string | undefined;
  mediaDownloadAvailable: boolean | undefined;
}) {
  const { t } = useT();
  return (
    <div
      data-testid="player-control-bar"
      className="flex w-full flex-col gap-2.5 rounded-xl border border-foreground/10 bg-surface/90 p-2.5 shadow-card backdrop-blur-md lg:px-4 lg:py-3"
    >
      {languageTabs.length > 1 && (
        <div
          role="tablist"
          aria-label={t("watch.audioTrack")}
          className="flex flex-wrap items-center gap-1.5"
        >
          {languageTabs.map((tab) => {
            const isSelected = selectedLangGroup === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                data-testid={`media-lang-tab-${tab.id}`}
                onClick={() => onSelectLangGroup(tab.id)}
                className={cn(
                  "min-h-[36px] rounded-lg border px-3 py-1 text-xs font-semibold transition",
                  isSelected
                    ? "border-cerulean bg-brand-gradient text-primary-foreground shadow-sm"
                    : "border-foreground/10 bg-scrim/70 text-foreground/80 hover:border-foreground/25 hover:text-foreground",
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      )}

      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
        <div
          data-testid="media-server-pills"
          role="group"
          aria-label={t("player.streamServers")}
          className="flex min-w-0 flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&>*]:shrink-0 [&::-webkit-scrollbar]:hidden sm:flex-wrap sm:overflow-visible sm:pb-0"
        >
          <span className="inline-flex items-center gap-1.5 pr-1 text-xs font-semibold text-muted-foreground">
            <Server className="size-3.5 text-cerulean" aria-hidden="true" />
            <span>{t("watch.serverLabel")}</span>
          </span>
          <ServerPillButton
            testId="media-server-auto"
            active={effectiveAutoServer}
            onClick={onSelectAuto}
            title={
              activeServer
                ? `${t("watch.serverAuto")} · ${activeServer.provider}`
                : t("watch.serverAuto")
            }
          >
            <span>{t("watch.serverAuto")}</span>
            {activeServer && (
              <span className="rounded bg-foreground/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide">
                {activeServer.label}
              </span>
            )}
          </ServerPillButton>
          {filteredServers.map((srv) => {
            const isSelected = !effectiveAutoServer && activeServer?.id === srv.id;
            return (
              <ServerPillButton
                key={srv.id}
                testId={`media-server-pill-${srv.id}`}
                active={isSelected}
                disabled={!srv.available}
                title={`${srv.displayLabel} · ${srv.provider} (${srv.kind === "stream" ? t("watch.directHd") : t("watch.embedTag")})`}
                onClick={() => onSelectServer(srv)}
              >
                {srv.kind === "stream" ? (
                  <span
                    className={cn(
                      "size-1.5 rounded-full",
                      isSelected ? "bg-primary-foreground" : "bg-emerald-400",
                    )}
                    aria-hidden="true"
                  />
                ) : (
                  <MonitorPlay className="size-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>{srv.label}</span>
                <span
                  className={cn(
                    "rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide",
                    isSelected
                      ? "bg-foreground/20 text-primary-foreground"
                      : "bg-foreground/10 text-foreground/85",
                  )}
                >
                  {srv.langTag}
                </span>
              </ServerPillButton>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            data-testid="watch-download-subs-toggle"
            onClick={onToggleIncludeSubtitles}
            title={t("detail.subsToggleHint")}
            className={cn(
              "inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-xs font-semibold transition sm:min-h-[36px]",
              includeSubtitles
                ? "border-cerulean/50 bg-cerulean/15 text-foreground"
                : "border-foreground/15 bg-scrim/70 text-foreground/85 hover:text-foreground",
            )}
          >
            {includeSubtitles ? (
              <>
                <Subtitles className="size-3.5 text-cerulean" />
                <span>{t("watch.plusSubs")}</span>
              </>
            ) : (
              <>
                <CaptionsOff className="size-3.5 text-gold" />
                <span>{t("watch.noSubs")}</span>
              </>
            )}
          </button>
          <DownloadButton
            item={downloadItem}
            season={season}
            episode={ep}
            includeSubtitles={includeSubtitles}
            serverId={downloadServerId}
            serverLabel={downloadServerLabel}
            preferredStream={activePreferredStream ?? undefined}
            streamAvailable={mediaDownloadAvailable}
            className="min-h-[40px] rounded-lg px-3.5 text-xs sm:h-9 sm:min-h-0 [&_svg]:size-3.5"
          />
        </div>
      </div>
    </div>
  );
}
