import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { MediaItem } from "@/lib/catalog/types";
import { LanguageProvider } from "@/lib/i18n";
import { siteLanguage } from "@/lib/i18n/language";
import { playbackProgress } from "@/lib/player/progress";
import {
  AUTO_NEXT_STORAGE_KEY,
  SETTINGS_STORAGE_KEY,
  resolvePreferredAnimeAudio,
  userSettings,
} from "@/lib/settings/store";
import { watchlist } from "@/lib/watchlist/store";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    params,
    search,
    children,
    className,
    onClick,
    ...rest
  }: {
    to?: string;
    params?: Record<string, string | number | undefined>;
    search?: Record<string, string | number | undefined>;
    children?: ReactNode;
    className?: string;
    onClick?: () => void;
    [key: string]: unknown;
  }) => {
    let href = typeof to === "string" ? to : "#";
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined) href = href.replace(`$${k}`, String(v));
      }
    }
    if (search) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(search)) {
        if (v !== undefined) qs.set(k, String(v));
      }
      const encoded = qs.toString();
      if (encoded) href += `?${encoded}`;
    }
    return (
      <a href={href} className={className} onClick={onClick} {...rest}>
        {children}
      </a>
    );
  },
}));

import { SectionPage } from "@/components/media/SectionPage";
import { Shelf } from "@/components/media/Shelf";
import { ShowDetailBody } from "@/components/media/ShowDetailBody";
import { WatchlistPage } from "@/components/media/WatchlistPage";
import { SettingsPage } from "@/components/settings/SettingsPage";
import VideoPlayer from "@/components/player/VideoPlayer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MediaModalProvider } from "@/components/media/MediaModalContext";

const ANIME_ITEM: MediaItem = {
  key: "anilist:16498",
  id: "16498",
  source: "anilist",
  section: "anime",
  title: "Attack on Titan",
  poster: "https://example.com/aot.jpg",
  genres: ["Action", "Drama"],
  description: "Humanity fights Titans.",
  mediaType: "tv",
};

const SECOND_ANIME_ITEM: MediaItem = {
  key: "anilist:21",
  id: "21",
  source: "anilist",
  section: "anime",
  title: "One Piece",
  poster: "https://example.com/op.jpg",
  genres: ["Action", "Adventure"],
  description: "Pirate adventure.",
  mediaType: "tv",
};

const MOVIE_ITEM: MediaItem = {
  key: "cinemeta:movie-tt0133093",
  id: "movie-tt0133093",
  source: "cinemeta",
  section: "hollywood",
  title: "The Matrix",
  poster: "https://example.com/matrix.jpg",
  genres: ["Sci-Fi", "Action"],
  description: "Neo wakes up.",
  mediaType: "movie",
};

function resetAllLocalState() {
  window.localStorage.clear();
  siteLanguage.set("en");
  userSettings.reset();
  playbackProgress.clearHistory("all");
  watchlist.clear();
}

describe("Browser-only user settings store & Dub-first preference", () => {
  beforeEach(resetAllLocalState);
  afterEach(resetAllLocalState);

  it("persists Dub-first default strictly in browser localStorage and resolves anime audio accordingly", () => {
    expect(userSettings.get().defaultAnimeAudio).toBe("sub");
    expect(resolvePreferredAnimeAudio({ settings: userSettings.get() })).toBe("sub");

    // Simulate previously watching episode 1 in sub at an earlier timestamp
    const earlier = Date.now() - 60_000;

    // Now switch global setting to Dub first
    const updated = userSettings.update({
      defaultAnimeAudio: "dub",
      defaultAnimeAudioUpdatedAt: earlier + 30_000,
    });
    expect(updated.defaultAnimeAudio).toBe("dub");

    const storedRaw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    expect(storedRaw).toBeTruthy();
    expect(JSON.parse(storedRaw!).defaultAnimeAudio).toBe("dub");

    // Global Dub preference overrides stale per-show sub timestamp
    expect(
      resolvePreferredAnimeAudio({
        lastWatched: { season: 1, episode: 1, audio: "sub", updatedAt: earlier },
        settings: updated,
      }),
    ).toBe("dub");

    // Fresh explicit URL param or newer per-show switch still wins when intentional
    expect(
      resolvePreferredAnimeAudio({
        explicitAudio: "sub",
        lastWatched: { season: 1, episode: 1, audio: "sub", updatedAt: earlier },
        settings: updated,
      }),
    ).toBe("sub");
    expect(
      resolvePreferredAnimeAudio({
        lastWatched: { season: 1, episode: 2, audio: "sub", updatedAt: earlier + 45_000 },
        settings: updated,
      }),
    ).toBe("sub");

    // Reset restores defaults cleanly
    const reset = userSettings.reset();
    expect(reset.defaultAnimeAudio).toBe("sub");
    expect(reset.skipIntroSeconds).toBe(85);
  });

  it("syncs autoPlayNext with shadow:auto-next and VideoPlayer toggles", () => {
    userSettings.update({ autoPlayNext: false });
    expect(window.localStorage.getItem(AUTO_NEXT_STORAGE_KEY)).toBe("false");

    render(
      <VideoPlayer
        stream={{
          url: "https://example.com/ep1.mp4",
          type: "mp4",
          provider: "SHADOW Stream",
          isDemo: false,
        }}
        title="Attack on Titan"
        subtitle="Episode 1"
        onBack={() => {}}
        onNext={() => {}}
      />,
    );

    const autoNextBtn = screen.getByRole("button", { name: /auto next: off/i });
    fireEvent.click(autoNextBtn);
    expect(userSettings.get().autoPlayNext).toBe(true);
    expect(window.localStorage.getItem(AUTO_NEXT_STORAGE_KEY)).toBe("true");
  });
});

describe("Continue Watching tracking & selective/full watch history deletion", () => {
  beforeEach(resetAllLocalState);
  afterEach(resetAllLocalState);

  it("removes a specific anime across Continue Watching, last-watched, and episode progress without touching movies or other anime", () => {
    playbackProgress.save({
      source: "anilist",
      id: ANIME_ITEM.id,
      season: 1,
      episode: 3,
      currentTime: 245,
      duration: 1420,
      audio: "dub",
      item: ANIME_ITEM,
    });
    playbackProgress.save({
      source: "anilist",
      id: ANIME_ITEM.id,
      season: 1,
      episode: 4,
      currentTime: 120,
      duration: 1420,
      audio: "dub",
      item: ANIME_ITEM,
    });
    playbackProgress.save({
      source: "anilist",
      id: SECOND_ANIME_ITEM.id,
      season: 1,
      episode: 10,
      currentTime: 500,
      duration: 1420,
      audio: "sub",
      item: SECOND_ANIME_ITEM,
    });
    playbackProgress.save({
      source: "cinemeta",
      id: MOVIE_ITEM.id,
      season: 1,
      episode: 1,
      currentTime: 1800,
      duration: 8160,
      item: MOVIE_ITEM,
    });

    expect(playbackProgress.getContinueWatchingSnapshot()).toHaveLength(3);

    // Delete specific anime
    playbackProgress.removeShowHistory("anilist", ANIME_ITEM.id);

    const remaining = playbackProgress.getContinueWatchingSnapshot();
    expect(remaining).toHaveLength(2);
    expect(remaining.some((e) => e.item.id === ANIME_ITEM.id)).toBe(false);
    expect(playbackProgress.getLastWatched("anilist", ANIME_ITEM.id)).toBeNull();
    expect(playbackProgress.get("anilist", ANIME_ITEM.id, 1, 3)).toBeNull();
    expect(playbackProgress.get("anilist", ANIME_ITEM.id, 1, 4)).toBeNull();

    // Other anime and movie remain intact
    expect(playbackProgress.getLastWatched("anilist", SECOND_ANIME_ITEM.id)?.episode).toBe(10);
    expect(playbackProgress.get("cinemeta", MOVIE_ITEM.id, 1, 1)?.currentTime).toBe(1800);

    // Scoped anime wipe keeps movies
    playbackProgress.clearHistory("anime");
    const afterAnimeClear = playbackProgress.getContinueWatchingSnapshot();
    expect(afterAnimeClear).toHaveLength(1);
    expect(afterAnimeClear[0]?.item.id).toBe(MOVIE_ITEM.id);

    // Full history wipe clears everything
    playbackProgress.clearHistory("all");
    expect(playbackProgress.getContinueWatchingSnapshot()).toHaveLength(0);
    expect(playbackProgress.get("cinemeta", MOVIE_ITEM.id, 1, 1)).toBeNull();
  });
});

describe("SettingsPage UI & Homepage Continue Watching shelf controls", () => {
  beforeEach(resetAllLocalState);
  afterEach(resetAllLocalState);

  it("lets the user set Dub first, delete a single anime from watch history, and clear all history on SettingsPage", () => {
    playbackProgress.save({
      source: "anilist",
      id: ANIME_ITEM.id,
      season: 1,
      episode: 5,
      currentTime: 300,
      duration: 1420,
      audio: "sub",
      item: ANIME_ITEM,
    });
    playbackProgress.save({
      source: "cinemeta",
      id: MOVIE_ITEM.id,
      season: 1,
      episode: 1,
      currentTime: 900,
      duration: 7200,
      item: MOVIE_ITEM,
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <LanguageProvider>
          <SettingsPage />
        </LanguageProvider>
      </QueryClientProvider>,
    );

    // Switch default anime audio to Dub first
    const dubButton = screen.getByRole("button", { name: /DUB · Load in Dub first/i });
    fireEvent.click(dubButton);
    expect(userSettings.get().defaultAnimeAudio).toBe("dub");

    // Both history entries render
    expect(screen.getByText("Attack on Titan")).toBeInTheDocument();
    expect(screen.getByText("The Matrix")).toBeInTheDocument();

    // Delete Attack on Titan only
    const deleteAot = screen.getByRole("button", {
      name: /Delete watch history for Attack on Titan/i,
    });
    fireEvent.click(deleteAot);

    expect(screen.queryByText("Attack on Titan")).toBeNull();
    expect(screen.getByText("The Matrix")).toBeInTheDocument();

    // Clear remaining history
    const clearAll = screen.getByRole("button", { name: /Clear All History/i });
    fireEvent.click(clearAll);

    expect(screen.queryByText("The Matrix")).toBeNull();
    expect(playbackProgress.getContinueWatchingSnapshot()).toHaveLength(0);
  });

  it("displays Continue Watching cards on the homepage shelf with Dub-first watch links and per-card removal", () => {
    userSettings.update({ defaultAnimeAudio: "dub" });
    playbackProgress.save({
      source: "anilist",
      id: ANIME_ITEM.id,
      season: 1,
      episode: 2,
      currentTime: 180,
      duration: 1420,
      item: ANIME_ITEM,
    });
    playbackProgress.save({
      source: "cinemeta",
      id: MOVIE_ITEM.id,
      season: 1,
      episode: 1,
      currentTime: 600,
      duration: 7200,
      item: MOVIE_ITEM,
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const onRemove = vi.fn((item: MediaItem) => {
      playbackProgress.removeShowHistory(item.source, item.id);
    });

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <LanguageProvider>
          <MediaModalProvider>
            <Shelf
              testId="continue-watching-shelf"
              title="Continue Watching"
              items={playbackProgress.getContinueWatchingSnapshot().map((e) => e.item)}
              onRemoveItem={onRemove}
            />
          </MediaModalProvider>
        </LanguageProvider>
      </QueryClientProvider>,
    );

    const removeBtn = screen.getByRole("button", {
      name: /Remove Attack on Titan from Continue Watching/i,
    });
    act(() => {
      fireEvent.click(removeBtn);
    });

    expect(onRemove).toHaveBeenCalledWith(expect.objectContaining({ id: ANIME_ITEM.id }));
    expect(playbackProgress.getContinueWatchingSnapshot()).toHaveLength(1);
    expect(playbackProgress.getContinueWatchingSnapshot()[0]?.item.id).toBe(MOVIE_ITEM.id);

    rerender(
      <QueryClientProvider client={queryClient}>
        <LanguageProvider>
          <MediaModalProvider>
            <Shelf
              testId="continue-watching-shelf"
              title="Continue Watching"
              items={playbackProgress.getContinueWatchingSnapshot().map((e) => e.item)}
              onRemoveItem={onRemove}
            />
          </MediaModalProvider>
        </LanguageProvider>
      </QueryClientProvider>,
    );
    expect(screen.queryByRole("button", { name: /Remove Attack on Titan/i })).toBeNull();
  });

  it("renders SectionPage home with live Continue Watching shelf from localStorage", async () => {
    playbackProgress.save({
      source: "cinemeta",
      id: MOVIE_ITEM.id,
      season: 1,
      episode: 1,
      currentTime: 600,
      duration: 7200,
      item: MOVIE_ITEM,
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData(["section", "home", "en"], {
      section: "home",
      featured: [MOVIE_ITEM],
      shelves: [{ id: "trending", title: "Trending Now", items: [ANIME_ITEM] }],
    });

    render(
      <QueryClientProvider client={queryClient}>
        <LanguageProvider>
          <MediaModalProvider>
            <SectionPage section="home" />
          </MediaModalProvider>
        </LanguageProvider>
      </QueryClientProvider>,
    );

    const shelf = await screen.findByTestId("continue-watching-shelf");
    expect(shelf).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Clear History/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /History & Settings/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Clear History/i }));
    expect(playbackProgress.getContinueWatchingSnapshot()).toHaveLength(0);
    expect(screen.queryByTestId("continue-watching-shelf")).toBeNull();
  });

  it("flushes progress immediately on seeked and removes finished movies from Continue Watching on ended", () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});

    const onTimeProgress = vi.fn((cur: number, dur: number) => {
      playbackProgress.save({
        source: MOVIE_ITEM.source,
        id: MOVIE_ITEM.id,
        season: 1,
        episode: 1,
        currentTime: cur,
        duration: dur,
        item: MOVIE_ITEM,
      });
    });

    const { container } = render(
      <VideoPlayer
        stream={{
          url: "https://example.com/matrix.mp4",
          type: "mp4",
          provider: "SHADOW Stream",
          isDemo: false,
        }}
        title={MOVIE_ITEM.title}
        subtitle="Full Movie"
        onBack={() => {}}
        onTimeProgress={onTimeProgress}
      />,
    );

    const video = container.querySelector("video") as HTMLVideoElement;
    Object.defineProperty(video, "duration", { configurable: true, value: 1200 });

    // Immediate save on seeked (without waiting for 1500ms interval)
    video.currentTime = 450;
    fireEvent(video, new Event("seeked"));

    expect(onTimeProgress).toHaveBeenCalledWith(450, 1200);
    expect(playbackProgress.getContinueWatchingSnapshot()).toHaveLength(1);
    expect(playbackProgress.get(MOVIE_ITEM.source, MOVIE_ITEM.id, 1, 1)?.currentTime).toBe(450);

    // Reaching end saves duration (>= 97%) so finished movie drops from Continue Watching & resets resume
    video.currentTime = 1198;
    fireEvent(video, new Event("ended"));

    expect(onTimeProgress).toHaveBeenLastCalledWith(1200, 1200);
    expect(playbackProgress.getContinueWatchingSnapshot()).toHaveLength(0);
    expect(playbackProgress.get(MOVIE_ITEM.source, MOVIE_ITEM.id, 1, 1)).toBeNull();

    vi.restoreAllMocks();
  });

  it("clears non-anime lastWatched & progress entries with clearHistory('other') even when absent from Continue Watching", () => {
    playbackProgress.save({
      source: ANIME_ITEM.source,
      id: ANIME_ITEM.id,
      season: 1,
      episode: 2,
      currentTime: 300,
      duration: 1420,
      item: ANIME_ITEM,
    });
    // Save movie progress without item metadata (not in continueCacheList)
    playbackProgress.save({
      source: MOVIE_ITEM.source,
      id: MOVIE_ITEM.id,
      season: 1,
      episode: 1,
      currentTime: 900,
      duration: 7200,
    });

    expect(playbackProgress.getLastWatched(MOVIE_ITEM.source, MOVIE_ITEM.id)).not.toBeNull();

    playbackProgress.clearHistory("other");

    expect(playbackProgress.getLastWatched(MOVIE_ITEM.source, MOVIE_ITEM.id)).toBeNull();
    expect(playbackProgress.get(MOVIE_ITEM.source, MOVIE_ITEM.id, 1, 1)).toBeNull();
    // Anime history remains untouched
    expect(playbackProgress.getLastWatched(ANIME_ITEM.source, ANIME_ITEM.id)?.episode).toBe(2);
    expect(playbackProgress.getContinueWatchingSnapshot()).toHaveLength(1);
  });

  it("renders WatchlistPage Watch History tab with formatted progress, Resume links, and removal controls", () => {
    playbackProgress.save({
      source: ANIME_ITEM.source,
      id: ANIME_ITEM.id,
      season: 1,
      episode: 5,
      currentTime: 300,
      duration: 1200,
      audio: "sub",
      item: ANIME_ITEM,
    });
    playbackProgress.save({
      source: MOVIE_ITEM.source,
      id: MOVIE_ITEM.id,
      season: 1,
      episode: 1,
      currentTime: 1800,
      duration: 7200,
      item: MOVIE_ITEM,
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <LanguageProvider>
          <MediaModalProvider>
            <WatchlistPage initialTab="history" />
          </MediaModalProvider>
        </LanguageProvider>
      </QueryClientProvider>,
    );

    const list = screen.getByTestId("watch-history-tab-list");
    expect(list).toBeInTheDocument();
    expect(screen.getByText("Attack on Titan")).toBeInTheDocument();
    expect(screen.getByText("The Matrix")).toBeInTheDocument();
    expect(screen.getByText("5:00 / 20:00")).toBeInTheDocument();
    expect(screen.getAllByText("25%")).toHaveLength(2);

    const resumeLinks = screen.getAllByRole("link", { name: /Resume/i });
    expect(resumeLinks[0]?.getAttribute("href")).toContain("/watch/cinemeta/movie-tt0133093");

    // Delete single entry
    fireEvent.click(
      screen.getByRole("button", { name: /Delete watch history for Attack on Titan/i }),
    );
    expect(screen.queryByText("Attack on Titan")).toBeNull();
    expect(screen.getByText("The Matrix")).toBeInTheDocument();

    // Clear all remaining history
    fireEvent.click(screen.getByRole("button", { name: /Clear History/i }));
    expect(screen.queryByTestId("watch-history-tab-list")).toBeNull();
    expect(playbackProgress.getContinueWatchingSnapshot()).toHaveLength(0);
  });

  it("displays per-episode watch percentage and Watched badge inside ShowDetailBody", () => {
    playbackProgress.save({
      source: ANIME_ITEM.source,
      id: ANIME_ITEM.id,
      season: 1,
      episode: 1,
      currentTime: 630,
      duration: 1400,
      audio: "sub",
      item: ANIME_ITEM,
    });
    playbackProgress.save({
      source: ANIME_ITEM.source,
      id: ANIME_ITEM.id,
      season: 1,
      episode: 2,
      currentTime: 1380,
      duration: 1400,
      audio: "sub",
      item: ANIME_ITEM,
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData(["detail", "anilist", ANIME_ITEM.id, "en"], {
      ...ANIME_ITEM,
      seasons: [1],
      episodes: [
        { id: "ep-1", number: 1, season: 1, title: "Episode 1" },
        { id: "ep-2", number: 2, season: 1, title: "Episode 2" },
      ],
      cast: [],
      relations: [],
    });

    render(
      <QueryClientProvider client={queryClient}>
        <LanguageProvider>
          <MediaModalProvider>
            <ShowDetailBody item={ANIME_ITEM} mode="page" />
          </MediaModalProvider>
        </LanguageProvider>
      </QueryClientProvider>,
    );

    const episodeList = screen.getByTestId("ordered-episode-list");
    expect(episodeList).toBeInTheDocument();
    expect(screen.getByText("45%")).toBeInTheDocument();
    expect(screen.getByText("Watched")).toBeInTheDocument();
  });
});
