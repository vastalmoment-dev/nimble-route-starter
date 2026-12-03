import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GetAppPage } from "@/components/media/GetAppPage";
import { MediaModalProvider } from "@/components/media/MediaModalContext";
import { MoodPage } from "@/components/media/MoodPage";
import { NollywoodPage } from "@/components/media/NollywoodPage";
import { WatchlistPage } from "@/components/media/WatchlistPage";
import { WatchNavigationProvider } from "@/components/player/WatchNavigation";
import VideoPlayer, {
  PRIMARY_SERVER_TIMEOUT_MS,
  pickPreferredAudioTrack,
  raceSecondarySources,
} from "@/components/player/VideoPlayer";
import { EMBED_FAILOVER_TIMEOUT_MS, WatchPage } from "@/components/player/WatchPage";
import type { SectionCatalog } from "@/lib/catalog/types";
import { LanguageProvider, ensureLocaleLoaded, isLocaleLoaded } from "@/lib/i18n";
import { siteLanguage } from "@/lib/i18n/language";
import { playbackProgress } from "@/lib/player/progress";
import {
  importFromAniList,
  importFromMyAnimeList,
  loadExternalSyncProfile,
  pushProgressToAniList,
} from "@/lib/watchlist/external-sync";
import { watchlist } from "@/lib/watchlist/store";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { to?: unknown }) => (
    <a href={typeof to === "string" ? to : "#"} {...rest}>
      {children}
    </a>
  ),
  useNavigate: () => vi.fn(),
  useRouter: () => ({
    state: { location: { pathname: "/", href: "/" } },
    navigate: vi.fn(),
    subscribe: () => () => {},
  }),
  useRouterState: () => "/",
}));

describe("Architecture, PWA, lazy i18n, discovery & external watchlist sync upgrades", () => {
  beforeEach(() => {
    window.localStorage.clear();
    watchlist.clear();
    playbackProgress.clearHistory("all");
    siteLanguage.set("en");
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.localStorage.clear();
    watchlist.clear();
    playbackProgress.clearHistory("all");
    siteLanguage.set("en");
  });

  it("preserves refactored VideoPlayer and WatchPage public exports", () => {
    expect(typeof VideoPlayer).toBe("function");
    expect(typeof WatchPage).toBe("function");
    expect(typeof pickPreferredAudioTrack).toBe("function");
    expect(typeof raceSecondarySources).toBe("function");
    expect(PRIMARY_SERVER_TIMEOUT_MS).toBeGreaterThan(0);
    expect(EMBED_FAILOVER_TIMEOUT_MS).toBeGreaterThan(0);
  });

  it("provides a valid PWA manifest, PNG icon assets, and safe download-sw.js cache scoping", () => {
    const manifestPath = path.resolve(process.cwd(), "public/manifest.webmanifest");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      name: string;
      short_name: string;
      display: string;
      start_url: string;
      icons: { src: string; sizes: string; purpose?: string }[];
    };

    expect(manifest.name).toBe("SHADOW");
    expect(manifest.display).toBe("standalone");
    expect(manifest.start_url).toBe("/");
    expect(manifest.icons.some((i) => i.sizes === "192x192")).toBe(true);
    expect(manifest.icons.some((i) => i.sizes === "512x512" && i.purpose === "maskable")).toBe(
      true,
    );

    for (const iconFile of [
      "public/pwa-192x192.png",
      "public/pwa-512x512.png",
      "public/pwa-maskable-512x512.png",
      "public/apple-touch-icon.png",
    ]) {
      const buf = fs.readFileSync(path.resolve(process.cwd(), iconFile));
      expect(buf.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    }

    const swCode = fs.readFileSync(path.resolve(process.cwd(), "public/download-sw.js"), "utf8");
    const listeners: Record<string, (e: unknown) => void> = {};
    const sandbox = {
      self: {
        location: { origin: "https://shadow.example" },
        addEventListener: (name: string, fn: (e: unknown) => void) => {
          listeners[name] = fn;
        },
        skipWaiting: vi.fn(),
        clients: { claim: vi.fn(), matchAll: vi.fn().mockResolvedValue([]) },
      },
      indexedDB: {},
      caches: {
        open: vi.fn(),
        keys: vi.fn().mockResolvedValue([]),
        delete: vi.fn(),
      },
      URL,
      Request,
      Response,
      Promise,
    };
    vm.runInNewContext(swCode, sandbox);

    expect(typeof listeners["install"]).toBe("function");
    expect(typeof listeners["activate"]).toBe("function");
    expect(typeof listeners["fetch"]).toBe("function");
    expect(typeof listeners["backgroundfetchsuccess"]).toBe("function");
    expect(typeof listeners["backgroundfetchfail"]).toBe("function");
    expect(typeof listeners["backgroundfetchabort"]).toBe("function");

    const respondSpy = vi.fn();
    listeners["fetch"]?.({
      request: new Request("https://shadow.example/api/stream/anilist/1", { method: "GET" }),
      respondWith: respondSpy,
      waitUntil: vi.fn(),
    });
    expect(respondSpy).not.toHaveBeenCalled();

    const rangeSpy = vi.fn();
    listeners["fetch"]?.({
      request: new Request("https://shadow.example/assets/app.js", {
        method: "GET",
        headers: { range: "bytes=0-100" },
      }),
      respondWith: rangeSpy,
      waitUntil: vi.fn(),
    });
    expect(rangeSpy).not.toHaveBeenCalled();
  });

  it("handles native beforeinstallprompt on GetAppPage while keeping release notifications intact", async () => {
    const promptFn = vi.fn().mockResolvedValue(undefined);
    const installEvent = new Event("beforeinstallprompt") as Event & {
      prompt: () => Promise<void>;
      userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
    };
    installEvent.prompt = promptFn;
    installEvent.userChoice = Promise.resolve({ outcome: "accepted", platform: "web" });

    render(
      <LanguageProvider>
        <GetAppPage />
      </LanguageProvider>,
    );

    act(() => {
      window.dispatchEvent(installEvent);
    });

    const installBtn = await screen.findByTestId("pwa-install-button");
    fireEvent.click(installBtn);

    await waitFor(() => {
      expect(promptFn).toHaveBeenCalledTimes(1);
    });
    expect(screen.getAllByRole("button", { name: /Notify me on release/i })).toHaveLength(2);
  });

  it("lazy-loads French translations via dynamic locale import", async () => {
    const loaded = await ensureLocaleLoaded("fr");
    expect(isLocaleLoaded("fr")).toBe(true);
    expect(loaded["nav.discoverMood"]).toBe("Découvrir par Humeur");
  });

  it("supports mood discovery filters in MoodPage and format/genre filters in NollywoodPage", async () => {
    const homeCatalog: SectionCatalog = {
      section: "home",
      provider: "SHADOW Live Catalog",
      featured: [],
      shelves: [],
      items: [
        {
          key: "anilist:1",
          id: "1",
          source: "anilist",
          section: "anime",
          title: "Solo Leveling",
          poster: null,
          year: 2024,
          rating: 8.6,
          genres: ["Action", "Fantasy"],
          description: "Hunter action",
          mediaType: "tv",
        },
        {
          key: "cinemeta:movie-tt34573436",
          id: "movie-tt34573436",
          source: "cinemeta",
          section: "nollywood",
          title: "Everybody Loves Jenifa",
          poster: null,
          year: 2024,
          rating: 7.1,
          genres: ["Comedy"],
          description: "Nollywood comedy hit",
          mediaType: "movie",
        },
      ],
    };

    const nollywoodCatalog: SectionCatalog = {
      section: "nollywood",
      provider: "SHADOW Live Catalog",
      featured: [homeCatalog.items[1]!],
      shelves: [
        {
          id: "new-releases",
          title: "New in Nollywood",
          items: [homeCatalog.items[1]!],
        },
      ],
      items: [homeCatalog.items[1]!],
    };

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["section", "home", "en"], homeCatalog);
    qc.setQueryData(["section", "nollywood", "en"], nollywoodCatalog);

    render(
      <QueryClientProvider client={qc}>
        <LanguageProvider>
          <WatchNavigationProvider>
            <MediaModalProvider>
              <MoodPage />
            </MediaModalProvider>
          </WatchNavigationProvider>
        </LanguageProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Solo Leveling")).toBeTruthy();
    expect(screen.getByText("Everybody Loves Jenifa")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Comedy & Laughs" }));
    expect(screen.queryByText("Solo Leveling")).toBeNull();
    expect(screen.getByText("Everybody Loves Jenifa")).toBeTruthy();

    cleanup();

    render(
      <QueryClientProvider client={qc}>
        <LanguageProvider>
          <WatchNavigationProvider>
            <MediaModalProvider>
              <NollywoodPage />
            </MediaModalProvider>
          </WatchNavigationProvider>
        </LanguageProvider>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByTestId("nollywood-filter-comedy"));
    expect(screen.getByTestId("nollywood-filtered-grid").textContent).toContain(
      "Everybody Loves Jenifa",
    );
  });

  it("imports and syncs AniList & MyAnimeList lists offline-first without overwriting ahead local progress", async () => {
    // Seed an existing local anime ahead of remote progress (episode 12 vs remote episode 4)
    playbackProgress.save({
      source: "anilist",
      id: "21",
      season: 1,
      episode: 12,
      currentTime: 300,
      item: {
        key: "anilist:21",
        id: "21",
        source: "anilist",
        section: "anime",
        title: "One Piece",
        poster: null,
        year: 1999,
        rating: 8.8,
        genres: ["Action"],
        description: "",
        mediaType: "tv",
      },
    });

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : "";
      const bodyStr = typeof init?.body === "string" ? init.body : "";
      if (url.includes("graphql.anilist.co") && bodyStr.includes("MediaListCollection")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: {
                MediaListCollection: {
                  lists: [
                    {
                      status: "CURRENT",
                      entries: [
                        {
                          status: "CURRENT",
                          progress: 4,
                          updatedAt: 1700000000,
                          media: {
                            id: 21,
                            idMal: 21,
                            title: { english: "One Piece", romaji: "One Piece" },
                            coverImage: { large: null, extraLarge: null },
                            bannerImage: null,
                            seasonYear: 1999,
                            averageScore: 88,
                            genres: ["Action"],
                            episodes: 1100,
                            format: "TV",
                          },
                        },
                        {
                          status: "CURRENT",
                          progress: 7,
                          updatedAt: 1700000000,
                          media: {
                            id: 151807,
                            idMal: 52299,
                            title: { english: "Solo Leveling", romaji: "Ore dake Level Up" },
                            coverImage: { large: null, extraLarge: null },
                            bannerImage: null,
                            seasonYear: 2024,
                            averageScore: 84,
                            genres: ["Action"],
                            episodes: 12,
                            format: "TV",
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      if (url.includes("graphql.anilist.co") && bodyStr.includes("SaveMediaListEntry")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: { SaveMediaListEntry: { id: 1, status: "CURRENT", progress: 12 } },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      if (url.includes("api.myanimelist.net/v2/users/@me/animelist")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: [
                {
                  node: { id: 5114, title: "Fullmetal Alchemist: Brotherhood" },
                  list_status: { num_episodes_watched: 10 },
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      if (url.includes("graphql.anilist.co") && bodyStr.includes("idMal_in")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: {
                Page: {
                  media: [
                    {
                      id: 5114,
                      idMal: 5114,
                      title: { english: "Fullmetal Alchemist: Brotherhood", romaji: null },
                      coverImage: { large: null, extraLarge: null },
                      bannerImage: null,
                      seasonYear: 2009,
                      averageScore: 91,
                      genres: ["Action", "Adventure"],
                      episodes: 64,
                      format: "TV",
                    },
                  ],
                },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(new Response("{}", { status: 404 }));
    });

    const aniRes = await importFromAniList({ username: "shadow_viewer" });
    expect(aniRes.added).toBe(2);
    expect(aniRes.updated).toBe(1);
    expect(watchlist.has("anilist:151807")).toBe(true);
    // Ahead local episode 12 must NOT be downgraded to remote episode 4
    expect(playbackProgress.getLastWatched("anilist", "21")?.episode).toBe(12);
    expect(playbackProgress.getLastWatched("anilist", "151807")?.episode).toBe(7);
    expect(loadExternalSyncProfile()?.username).toBe("shadow_viewer");

    const pushRes = await pushProgressToAniList({ accessToken: "demo-oauth-token" });
    expect(pushRes.pushed).toBe(2);

    const malRes = await importFromMyAnimeList({ accessToken: "mal-oauth-token" });
    expect(malRes.added).toBe(1);
    expect(watchlist.has("anilist:5114")).toBe(true);
    expect(fetchMock).toHaveBeenCalled();

    render(
      <LanguageProvider>
        <WatchNavigationProvider>
          <MediaModalProvider>
            <WatchlistPage />
          </MediaModalProvider>
        </WatchNavigationProvider>
      </LanguageProvider>,
    );

    fireEvent.click(screen.getByTestId("watchlist-sync-toggle"));
    expect(await screen.findByTestId("watchlist-sync-panel")).toBeTruthy();
  });
});
