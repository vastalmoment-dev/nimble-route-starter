import { QueryClient } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearClientMemoryCache } from "@/lib/cache/client-cache";
import { siteLanguage } from "@/lib/i18n/language";
import { playbackProgress } from "@/lib/player/progress";

const { mockGetAniLastAnimeStream, mockGetMediaStream } = vi.hoisted(() => ({
  mockGetAniLastAnimeStream: vi.fn(),
  mockGetMediaStream: vi.fn(),
}));

vi.mock("@/lib/stream/anilast.functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stream/anilast.functions")>();
  return {
    ...actual,
    getAniLastAnimeStream: vi.fn(
      (opts: {
        data: Parameters<typeof import("@/lib/stream/anilast.server").resolveAnimeStream>[0];
      }) => mockGetAniLastAnimeStream(opts),
    ),
  };
});

vi.mock("@/lib/stream/media.functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stream/media.functions")>();
  return {
    ...actual,
    getMediaStream: vi.fn(
      (opts: {
        data: Parameters<typeof import("@/lib/stream/media.functions").resolveMediaStream>[0];
      }) => mockGetMediaStream(opts),
    ),
  };
});

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

describe("Noble Reincarnation WatchPage resume classification (EN & FR)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    clearClientMemoryCache();
    mockGetAniLastAnimeStream.mockReset();
    mockGetMediaStream.mockReset();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    clearClientMemoryCache();
    siteLanguage.set("en");
  });

  it.each(["en", "fr"] as const)(
    "routes stale Continue Watching entry cinemeta:series-tt38978132 to anime pipeline (not Hollywood movie) in lang=%s",
    async (testLang) => {
      siteLanguage.set(testLang);

      // Seed stale Continue Watching entry from an earlier partial search/catalog click
      // (section: "hollywood", empty genres, null language).
      playbackProgress.save({
        source: "cinemeta",
        id: "series-tt38978132",
        season: 1,
        episode: 1,
        currentTime: 215,
        duration: 1440,
        item: {
          key: "cinemeta:series-tt38978132",
          id: "series-tt38978132",
          source: "cinemeta",
          section: "hollywood",
          title: "Noble Reincarnation",
          poster: "https://example.com/noble.jpg",
          genres: [],
          language: null,
          description: "Partial entry",
          mediaType: "tv",
          imdbId: "tt38978132",
        },
      });

      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = requestUrl(input);
        if (url.includes("cinemeta") && url.includes("tt38978132")) {
          // Small async yield so WatchPage mounts with the stale Continue Watching entry first
          await Promise.resolve();
          return new Response(
            JSON.stringify({
              meta: {
                id: "tt38978132",
                type: "series",
                name: "Noble Reincarnation",
                language: "Japanese",
                country: "Japan",
                genres: ["Action", "Animation", "Fantasy"],
                poster: "https://example.com/noble.jpg",
                description: "Reincarnated as a noble prince with cheat abilities.",
                videos: [
                  { id: "tt38978132:1:1", season: 1, episode: 1, name: "Episode 1" },
                  { id: "tt38978132:1:2", season: 1, episode: 2, name: "Episode 2" },
                ],
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.includes("api.ani.zip/mappings?imdb_id=tt38978132")) {
          return new Response(
            JSON.stringify({
              mappings: { anilist_id: 185993, mal_id: 60427, type: "TV", imdb_id: "tt38978132" },
              titles: {
                en: "Noble Reincarnation: Born Blessed, So I'll Obtain Ultimate Power",
                "x-jat": "Kizoku Tensei: Megumareta Umare kara Saikyou no Chikara wo Eru",
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("{}", { status: 404 });
      });

      mockGetAniLastAnimeStream.mockResolvedValue({
        ok: true,
        streamUrl: "https://cdn.example.net/noble-ep1.m3u8",
        type: "hls",
        provider: "SHADOW Stream",
        isDemo: false,
        subtitles: [{ url: "/api/media/sub?ref=fr", lang: "fre", label: "Français" }],
        embedFallbacks: [],
        servers: [
          {
            id: testLang === "fr" ? "fr-onyx" : "en-hianime",
            label: testLang === "fr" ? "Onyx VF/VOSTFR" : "Server 1",
            available: true,
          },
        ],
        hasFrenchSubtitles: true,
        malId: 60427,
      });

      mockGetMediaStream.mockResolvedValue({
        ok: false,
        streamUrl: null,
        embedUrl: "https://example.com/hollywood-movie-embed",
        embedFallbacks: [
          { label: "Hollywood Movie Embed", url: "https://example.com/hollywood-movie-embed" },
        ],
      });

      const { RouterProvider, createMemoryHistory, createRouter } =
        await import("@tanstack/react-router");
      const { routeTree } = await import("@/routeTree.gen");

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const router = createRouter({
        routeTree,
        context: { queryClient },
        history: createMemoryHistory({
          initialEntries: ["/watch/cinemeta/series-tt38978132?season=1&ep=1"],
        }),
      });

      await router.load();
      render(<RouterProvider router={router} />);

      await waitFor(
        () => {
          expect(mockGetAniLastAnimeStream).toHaveBeenCalled();
        },
        { timeout: 4000 },
      );

      // Must resolve through AniList 185993 and NEVER call Hollywood movie media stream resolver
      expect(mockGetMediaStream).not.toHaveBeenCalled();
      const firstCallData = mockGetAniLastAnimeStream.mock.calls[0]?.[0]?.data;
      expect(firstCallData?.anilistId).toBe("185993");
      expect(firstCallData?.lang).toBe(testLang);
    },
  );
});
