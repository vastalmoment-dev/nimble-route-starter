import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { siteLanguage } from "@/lib/i18n/language";
import { resolveAnimeStream } from "@/lib/stream/anilast.server";
import {
  decodeAllAnimeClockPath,
  resolveAllAnimeServer,
  resolveAnimePaheServer,
  resolveHianimeServer,
  resolveOnyxServer,
} from "@/lib/stream/anime-en";
import {
  buildFrenchSearchTerms,
  extractDirectStreamsFromEmbeds,
  resolveFrenchAnimeProviders,
} from "@/lib/stream/anime-fr";

const { mockPaheClient, mockGetAniLastAnimeStream } = vi.hoisted(() => ({
  mockPaheClient: {
    search: vi.fn(),
    fetchAnimeInfo: vi.fn(),
    fetchEpisodeSources: vi.fn(),
  },
  mockGetAniLastAnimeStream: vi.fn(),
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

vi.mock("@consumet/extensions/dist/providers/anime/animepahe.js", () => ({
  default: class MockAnimePahe {
    search = mockPaheClient.search;
    fetchAnimeInfo = mockPaheClient.fetchAnimeInfo;
    fetchEpisodeSources = mockPaheClient.fetchEpisodeSources;
  },
}));

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

describe("Anime WatchPage Control Bar, Server Dropdown, 4 Language Tabs, and Auto-Fallback", () => {
  beforeEach(() => {
    window.localStorage.clear();
    siteLanguage.set("en");
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders 4 language tabs, Server dropdown (S1-S3 EN / S1-S4 FR), dynamic DownloadButton, and smooth 16:9 embed/stream switching", async () => {
    const { RouterProvider, createMemoryHistory, createRouter } =
      await import("@tanstack/react-router");
    const { routeTree } = await import("@/routeTree.gen");

    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});

    mockGetAniLastAnimeStream.mockImplementation(async (opts?: { data?: { lang?: string } }) => {
      const isFr = opts?.data?.lang === "fr";
      if (isFr) {
        return {
          ok: true,
          streamUrl: "/api/media/segment?token=s1fr",
          type: "hls",
          provider: "SHADOW Server 1",
          quality: "1080p",
          subtitles: [],
          servers: [
            {
              id: "server-1",
              label: "Serveur 1 (Par défaut)",
              provider: "SHADOW Server 1",
              kind: "embed",
              streamUrl: null,
              embedUrl: "https://vidcore.io/embed/anime/97940/1",
              embedFallbacks: [
                { label: "vidcore.io", url: "https://vidcore.io/embed/anime/97940/1" },
              ],
              downloadUrl: null,
              available: true,
            },
            {
              id: "anime-sama",
              label: "Serveur 2 (Secours · Anime-Sama)",
              provider: "Anime-Sama",
              kind: "embed",
              streamUrl: null,
              embedUrl: "https://video.sibnet.ru/shell.php?videoid=5511",
              embedFallbacks: [
                { label: "Sibnet (FR)", url: "https://video.sibnet.ru/shell.php?videoid=5511" },
              ],
              downloadUrl: null,
              available: true,
            },
            {
              id: "vostfree",
              label: "Serveur 3 (Secours · Vostfree)",
              provider: "Vostfree",
              kind: "stream",
              streamUrl: "/api/media/segment?token=vost-mp4",
              streamType: "mp4",
              embedUrl: "https://sendvid.com/embed/vost123",
              embedFallbacks: [{ label: "Sendvid (FR)", url: "https://sendvid.com/embed/vost123" }],
              downloadUrl: "/api/media/segment?token=vost-mp4",
              downloadType: "mp4",
              available: true,
            },
            {
              id: "voiranime",
              label: "Serveur 4 (Rapide · Voiranime)",
              provider: "Voiranime",
              kind: "embed",
              streamUrl: null,
              embedUrl: "https://vidmoly.to/embed-voir123.html",
              embedFallbacks: [
                { label: "Vidmoly (FR)", url: "https://vidmoly.to/embed-voir123.html" },
              ],
              downloadUrl: null,
              available: true,
            },
            {
              id: "french-anime",
              label: "Serveur 5 (Secours · French-Anime)",
              provider: "French-Anime",
              kind: "embed",
              streamUrl: null,
              embedUrl: "https://sendvid.com/embed/fa555",
              embedFallbacks: [{ label: "French-Anime", url: "https://sendvid.com/embed/fa555" }],
              downloadUrl: null,
              available: true,
            },
            {
              id: "fr-mirror",
              label: "Serveur 6 (Miroir · Multi-FR)",
              provider: "Multi-FR",
              kind: "embed",
              streamUrl: null,
              embedUrl: "https://video.sibnet.ru/shell.php?videoid=9988",
              embedFallbacks: [
                { label: "Sibnet Mirror", url: "https://video.sibnet.ru/shell.php?videoid=9988" },
              ],
              downloadUrl: null,
              available: true,
            },
          ],
        };
      }

      return {
        ok: true,
        streamUrl: "/api/media/segment?token=s1hls",
        type: "hls",
        provider: "SHADOW Server 1",
        quality: "1080p",
        subtitles: [],
        servers: [
          {
            id: "server-1",
            label: "Server 1 (Default)",
            provider: "SHADOW Server 1",
            kind: "embed",
            streamUrl: null,
            embedUrl: "https://megaplay.buzz/stream/mal/34572/1/sub",
            embedFallbacks: [
              {
                label: "megaplay.buzz",
                url: "https://megaplay.buzz/stream/mal/34572/1/sub",
              },
            ],
            downloadUrl: null,
            available: true,
          },
          {
            id: "animepahe",
            label: "Server 2 (Backup · Nova)",
            provider: "SHADOW Nova",
            kind: "stream",
            streamUrl: "/api/media/segment?token=pahe-hls",
            streamType: "hls",
            downloadUrl: "/api/media/segment?token=pahe-mp4",
            downloadType: "mp4",
            available: true,
          },
          {
            id: "hianime-allanime",
            label: "Server 3 (Fast · Pulse)",
            provider: "SHADOW Pulse",
            kind: "stream",
            streamUrl: "/api/media/segment?token=hianime-hls",
            streamType: "hls",
            downloadUrl: "/api/media/segment?token=hianime-hls",
            downloadType: "hls",
            available: true,
          },
          {
            id: "animekai",
            label: "Server 4 (HD · Kai)",
            provider: "SHADOW Kai",
            kind: "stream",
            streamUrl: "/api/media/segment?token=kai-hls",
            streamType: "hls",
            downloadUrl: "/api/media/segment?token=kai-hls",
            downloadType: "hls",
            available: true,
          },
          {
            id: "aurora",
            label: "Server 5 (Backup · Aurora)",
            provider: "SHADOW Aurora",
            kind: "stream",
            streamUrl: "/api/media/segment?token=aurora-hls",
            streamType: "hls",
            downloadUrl: "/api/media/segment?token=aurora-hls",
            downloadType: "hls",
            available: true,
          },
          {
            id: "zenith",
            label: "Server 6 (Mirror · Zenith)",
            provider: "SHADOW Zenith",
            kind: "embed",
            streamUrl: null,
            embedUrl: "https://vidcore.io/embed/anime/97940/1",
            embedFallbacks: [
              { label: "vidcore.io", url: "https://vidcore.io/embed/anime/97940/1" },
            ],
            downloadUrl: null,
            available: true,
          },
        ],
      };
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("graphql.anilist.co")) {
        return new Response(
          JSON.stringify({
            data: {
              Media: {
                id: 97940,
                idMal: 34572,
                format: "TV",
                episodes: 170,
                title: {
                  english: "Black Clover",
                  romaji: "Black Clover",
                  native: "ブラッククローバー",
                },
                synonyms: ["BC", "Trèfle Noir"],
                genres: ["Action", "Fantasy"],
                coverImage: { extraLarge: null, large: null, medium: null },
                streamingEpisodes: [],
                externalLinks: [],
                relations: { edges: [] },
                characters: { edges: [] },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/presence")) {
        return new Response(JSON.stringify({ ok: true, count: 4 }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createRouter({
      routeTree,
      context: { queryClient },
      history: createMemoryHistory({ initialEntries: ["/watch/anilist/97940?ep=1&audio=sub"] }),
    });
    await router.load();

    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    const controlBar = await screen.findByTestId("player-control-bar");
    expect(controlBar).toBeTruthy();

    // Only English language tabs appear when site language is EN
    expect(screen.getByTestId("lang-tab-en-sub").textContent).toBe("English Sub");
    expect(screen.getByTestId("lang-tab-en-dub").textContent).toBe("English Dub");
    expect(screen.queryByTestId("lang-tab-fr-sub")).toBeNull();
    expect(screen.queryByTestId("lang-tab-fr-dub")).toBeNull();

    // Embed stage expands to fit embed-player-container cleanly without cropping
    const stage = screen.getByTestId("anime-player-stage");
    expect(stage.className).toContain("aspect-video");
    const embedContainer = await screen.findByTestId("embed-player-container");
    expect(stage.className).toContain("min-h-[60vh]");
    expect(stage.contains(embedContainer)).toBe(true);

    // Server dropdown defaults to "auto" and lists EN Servers 1-6
    const serverSelect = screen.getByTestId("server-select") as HTMLSelectElement;
    expect(Array.from(serverSelect.options).map((o) => o.value)).toEqual([
      "auto",
      "server-1",
      "animepahe",
      "hianime-allanime",
      "animekai",
      "aurora",
      "zenith",
    ]);
    expect(serverSelect.value).toBe("auto");

    // Switch to Server 2 (Nova) -> mounts native VideoPlayer inside same 16:9 stage with compact mobile controls & updates DownloadButton to MP4 URL
    fireEvent.change(serverSelect, { target: { value: "animepahe" } });
    await waitFor(() => {
      const videoEl = stage.querySelector("video");
      expect(videoEl).toBeTruthy();
      const dlBtn = screen.getByTestId("watch-download-button");
      expect(dlBtn.getAttribute("data-download-server")).toBe("animepahe");
      expect(dlBtn.getAttribute("data-download-url")).toBe("/api/media/segment?token=pahe-mp4");
      expect(dlBtn.textContent).toContain("MP4");
    });

    // Mobile VideoPlayer bottom controls stay pinned compactly to the bottom edge (pt-2, flex-nowrap)
    await waitFor(() => {
      const bottomControls = stage.querySelector('[data-testid="player-bottom-controls"]');
      expect(bottomControls).toBeTruthy();
      expect(bottomControls?.className).toContain("pt-2");
      expect(bottomControls?.innerHTML).toContain("flex-nowrap");
    });

    // Switch Language setting to FR -> ONLY French tabs (VOSTFR/VF) appear and FR Servers 1-6 populate in Auto mode
    await act(async () => {
      siteLanguage.set("fr");
    });
    await waitFor(() => {
      expect(screen.queryByTestId("lang-tab-en-sub")).toBeNull();
      expect(screen.queryByTestId("lang-tab-en-dub")).toBeNull();
      expect(screen.getByTestId("lang-tab-fr-sub").textContent).toBe("French (VOSTFR)");
      expect(screen.getByTestId("lang-tab-fr-dub").textContent).toBe("French (VF)");
      const frSelect = screen.getByTestId("server-select") as HTMLSelectElement;
      expect(frSelect.value).toBe("auto");
      expect(Array.from(frSelect.options).map((o) => o.value)).toEqual([
        "auto",
        "server-1",
        "anime-sama",
        "vostfree",
        "voiranime",
        "french-anime",
        "fr-mirror",
      ]);
    });
  });

  it("in Auto mode skips unavailable Server 1 and resolves directly to Server 2 while keeping Auto active", async () => {
    const { RouterProvider, createMemoryHistory, createRouter } =
      await import("@tanstack/react-router");
    const { routeTree } = await import("@/routeTree.gen");

    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});

    mockGetAniLastAnimeStream.mockResolvedValue({
      ok: true,
      streamUrl: "/api/media/segment?token=pahe-fallback",
      type: "mp4",
      provider: "SHADOW Stream",
      subtitles: [],
      servers: [
        {
          id: "server-1",
          label: "Server 1 (Default)",
          provider: "Default",
          kind: "embed",
          streamUrl: null,
          embedUrl: null,
          embedFallbacks: [],
          downloadUrl: null,
          available: false,
        },
        {
          id: "animepahe",
          label: "Server 2 (Backup · Nova)",
          provider: "SHADOW Nova",
          kind: "stream",
          streamUrl: "/api/media/segment?token=pahe-fallback",
          streamType: "mp4",
          downloadUrl: "/api/media/segment?token=pahe-fallback",
          downloadType: "mp4",
          available: true,
        },
        {
          id: "hianime-allanime",
          label: "Server 3 (Fast · Pulse)",
          provider: "SHADOW Pulse",
          kind: "stream",
          streamUrl: null,
          downloadUrl: null,
          available: false,
        },
      ],
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("graphql.anilist.co")) {
        return new Response(
          JSON.stringify({
            data: {
              Media: {
                id: 97940,
                idMal: 34572,
                format: "TV",
                episodes: 170,
                title: { english: "Black Clover", romaji: "Black Clover" },
                genres: ["Action"],
                coverImage: { extraLarge: null, large: null, medium: null },
                streamingEpisodes: [],
                externalLinks: [],
                relations: { edges: [] },
                characters: { edges: [] },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/presence")) {
        return new Response(JSON.stringify({ ok: true, count: 1 }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createRouter({
      routeTree,
      context: { queryClient },
      history: createMemoryHistory({ initialEntries: ["/watch/anilist/97940?ep=5&audio=dub"] }),
    });
    await router.load();

    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      const serverSelect = screen.getByTestId("server-select") as HTMLSelectElement;
      expect(serverSelect.value).toBe("auto");
      expect(serverSelect.options[0]?.textContent).toContain("Auto (Best)");
      expect(serverSelect.options[0]?.textContent).toContain("Nova");
      expect(serverSelect.options[1]?.textContent).toContain("Unavailable");
      expect(screen.getByTestId("watch-download-button").getAttribute("data-download-server")).toBe(
        "animepahe",
      );
    });
  });
});

describe("Backend English Backup Servers (AnimePahe + Hianime / AllAnime) & French Backup Servers", () => {
  beforeEach(() => {
    mockPaheClient.search.mockReset();
    mockPaheClient.fetchAnimeInfo.mockReset();
    mockPaheClient.fetchEpisodeSources.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("resolves AnimePahe streams and direct Kwik .mp4 downloads while strictly filtering Sub vs Dub", async () => {
    mockPaheClient.search.mockResolvedValue({
      results: [{ id: "bc-pahe-id", title: "Black Clover", type: "TV" }],
    });
    mockPaheClient.fetchAnimeInfo.mockResolvedValue({
      episodes: [{ id: "bc-ep-12", number: 12 }],
    });
    mockPaheClient.fetchEpisodeSources.mockResolvedValue({
      headers: { Referer: "https://kwik.cx/" },
      sources: [
        {
          url: "https://vault.kwik.example/12-sub.m3u8",
          quality: "1080p",
          isM3U8: true,
          isDub: false,
        },
        {
          url: "https://vault.kwik.example/12-dub.m3u8",
          quality: "720p",
          isM3U8: true,
          isDub: true,
        },
      ],
      download: [
        { url: "https://kwik.cx/f/sub-1080.mp4", quality: "1080p" },
        { url: "https://kwik.cx/f/dub-720.mp4", quality: "720p eng" },
      ],
    });

    const dubRes = await resolveAnimePaheServer({
      titles: ["Black Clover"],
      episode: 12,
      audio: "dub",
    });
    expect(dubRes).not.toBeNull();
    expect(dubRes?.source.label).toContain("Nova (DUB)");
    expect(dubRes?.provider).toBe("SHADOW Nova");
    expect(dubRes?.upstreamUrl).toBe("https://vault.kwik.example/12-dub.m3u8");
    expect(dubRes?.downloadUrl).toContain("/api/media/segment?token=");
    expect(dubRes?.downloadType).toBe("mp4");

    // Verify Dub NEVER leaks Sub if no isDub===true source exists
    mockPaheClient.fetchEpisodeSources.mockResolvedValueOnce({
      headers: { Referer: "https://kwik.cx/" },
      sources: [
        {
          url: "https://vault.kwik.example/13-sub.m3u8",
          quality: "1080p",
          isM3U8: true,
          isDub: false,
        },
      ],
      download: [{ url: "https://kwik.cx/f/sub-only.mp4", quality: "1080p" }],
    });
    const missingDub = await resolveAnimePaheServer({
      titles: ["Black Clover"],
      episode: 13,
      audio: "dub",
    });
    expect(missingDub).toBeNull();
  });

  it("decodes AllAnime XOR clock URLs and resolves AllAnime Server 3 streams", async () => {
    // Verify XOR 0x38 decoding
    const rawPath = "/apivone/clock?id=42";
    const encoded =
      "--" +
      Array.from(rawPath)
        .map((c) => (c.charCodeAt(0) ^ 0x38).toString(16).padStart(2, "0"))
        .join("");
    expect(decodeAllAnimeClockPath(encoded)).toBe(rawPath);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = requestUrl(input);
      if (url === "https://api.allanime.day/api") {
        const bodyText =
          typeof init?.body === "string"
            ? init.body
            : input instanceof Request
              ? await input.clone().text()
              : "";
        if (bodyText.includes("shows(")) {
          return new Response(
            JSON.stringify({
              data: {
                shows: {
                  edges: [
                    {
                      _id: "show-frieren",
                      name: "Sousou no Frieren",
                      englishName: "Frieren: Beyond Journey's End",
                      availableEpisodes: { sub: 28, dub: 28 },
                    },
                  ],
                },
              },
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            data: {
              episode: {
                sourceUrls: [{ sourceUrl: encoded, sourceName: "Default", priority: 10 }],
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("allanime.day/apivone/clock.json")) {
        return new Response(
          JSON.stringify({
            links: [
              {
                link: "https://cdn.allanime.example/frieren-ep4-dub.mp4",
                mp4: true,
                resolutionStr: "1080p",
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const res = await resolveAllAnimeServer({
      titles: ["Frieren: Beyond Journey's End", "Sousou no Frieren"],
      episode: 4,
      audio: "dub",
    });
    expect(res).not.toBeNull();
    expect(res?.provider).toBe("SHADOW Pulse");
    expect(res?.source.label).toContain("Pulse (DUB)");
    expect(res?.source.type).toBe("mp4");
    expect(res?.downloadUrl).toContain("/api/media/segment?token=");
  });

  it("matches French Anime-Sama, Vostfree, and Voiranime across Romaji/English/French variants and extracts Sibnet/Sendvid/Vidmoly streams", async () => {
    const terms = buildFrenchSearchTerms([
      "Frieren: Beyond Journey's End",
      "Sousou no Frieren",
      "Frieren",
    ]);
    expect(terms).toContain("Sousou no Frieren");
    expect(terms).toContain("Frieren");

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = requestUrl(input);
      // Anime-Sama search & episode scripts
      if (url.includes("anime-sama.to/template-php/defaut/fetch.php")) {
        return new Response(
          `<a href="https://anime-sama.to/catalogue/frieren/"><h3>Frieren</h3></a>`,
          { status: 200 },
        );
      }
      if (url === "https://anime-sama.to/catalogue/frieren/") {
        return new Response(`<script>panneauAnime("Saison 1", "saison1/vostfr");</script>`, {
          status: 200,
        });
      }
      if (url === "https://anime-sama.to/catalogue/frieren/saison1/vf/") {
        return new Response(`<script src="episodes.js"></script>`, { status: 200 });
      }
      if (url.startsWith("https://anime-sama.to/catalogue/frieren/saison1/vf/episodes.js")) {
        return new Response(`var eps1 = ['https://video.sibnet.ru/shell.php?videoid=88991'];`, {
          status: 200,
        });
      }
      // Vostfree search + episode page
      if (
        url.includes("vostfree.ws") &&
        typeof init?.body === "string" &&
        init.body.includes("do=search")
      ) {
        return new Response(
          `<a href="https://ipv4.vostfree.ws/101-frieren-vf.html">Frieren VF</a>`,
          { status: 200 },
        );
      }
      if (url === "https://ipv4.vostfree.ws/101-frieren-vf.html") {
        return new Response(
          `<select><option value="buttons_1">Episode 1</option></select>
           <div id="buttons_1"><div id="player_1" class="new_player_sendvid">1</div></div>
           <div id="content_player_1">https://sendvid.com/embed/sv9911</div>`,
          { status: 200 },
        );
      }
      // Voiranime search + anime page + episode page
      if (url.includes("v5.voiranime.com/?s=")) {
        return new Response(`<a href="https://v5.voiranime.com/anime/frieren-vf/">Frieren VF</a>`, {
          status: 200,
        });
      }
      if (url === "https://v5.voiranime.com/anime/frieren-vf/") {
        return new Response(
          `<a href="https://v5.voiranime.com/anime/frieren-vf/frieren-vf-01-vf/">Episode 1</a>`,
          { status: 200 },
        );
      }
      if (url === "https://v5.voiranime.com/anime/frieren-vf/frieren-vf-01-vf/") {
        return new Response(`<iframe src="https://vidmoly.to/embed-vm1122.html"></iframe>`, {
          status: 200,
        });
      }
      // Host embed HTML pages + media verification
      if (url === "https://video.sibnet.ru/shell.php?videoid=88991") {
        return new Response(
          `<script>player.src([{src: "/v/abc/88991.mp4", type: "video/mp4"}]);</script>`,
          { status: 200 },
        );
      }
      if (url === "https://video.sibnet.ru/v/abc/88991.mp4") {
        return new Response("", { status: 200, headers: { "content-type": "video/mp4" } });
      }
      if (url === "https://sendvid.com/embed/sv9911") {
        return new Response(
          `<video><source src="https://cdn.sendvid.com/sv9911.mp4" type="video/mp4"></video>`,
          { status: 200 },
        );
      }
      if (url === "https://cdn.sendvid.com/sv9911.mp4") {
        return new Response("", { status: 200, headers: { "content-type": "video/mp4" } });
      }
      if (/^https:\/\/vidmoly\.(?:to|net)\/embed-vm1122\.html$/.test(url)) {
        return new Response(
          `<script>sources: [{file: "https://cdn.vidmoly.to/hls/vm1122/master.m3u8"}]</script>`,
          { status: 200 },
        );
      }
      if (url === "https://cdn.vidmoly.to/hls/vm1122/master.m3u8") {
        return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1500000\n720.m3u8\n", {
          status: 200,
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const fr = await resolveFrenchAnimeProviders({
      titles: ["Frieren: Beyond Journey's End", "Sousou no Frieren"],
      episode: 1,
      variant: "vf",
    });
    expect(fr.animeSama.some((e) => e.url.includes("sibnet.ru"))).toBe(true);
    expect(fr.vostfree.some((e) => e.url.includes("sendvid.com"))).toBe(true);
    expect(fr.voiranime.some((e) => e.url.includes("vidmoly.to"))).toBe(true);

    const [samaStreams, vostStreams, voirStreams] = await Promise.all([
      extractDirectStreamsFromEmbeds(fr.animeSama, {
        langLabel: "VF",
        streamLang: "fr",
        serverId: "anime-sama",
        provider: "Anime-Sama",
      }),
      extractDirectStreamsFromEmbeds(fr.vostfree, {
        langLabel: "VF",
        streamLang: "fr",
        serverId: "vostfree",
        provider: "Vostfree",
      }),
      extractDirectStreamsFromEmbeds(fr.voiranime, {
        langLabel: "VF",
        streamLang: "fr",
        serverId: "voiranime",
        provider: "Voiranime",
      }),
    ]);

    expect(samaStreams[0]?.type).toBe("mp4");
    expect(samaStreams[0]?.downloadUrl).toContain("/api/media/segment?token=");
    expect(vostStreams[0]?.type).toBe("mp4");
    expect(voirStreams[0]?.type).toBe("hls");
  });

  it("populates Server 1-3 in EN and Server 1-4 in FR inside resolveAnimeStream", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("graphql.anilist.co")) {
        return new Response(
          JSON.stringify({
            data: {
              Media: {
                idMal: 34572,
                format: "TV",
                title: { english: "Black Clover", romaji: "Black Clover" },
                synonyms: ["BC"],
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("api.ani.zip/mappings")) {
        return new Response(JSON.stringify({ mappings: { imdb_id: "tt7441658", mal_id: 34572 } }), {
          status: 200,
        });
      }
      if (url.includes("animotvslash.ru/api/stream/sources/animo-ss")) {
        return new Response(
          JSON.stringify({
            lang: "sub",
            sources: [{ url: "https://cdn.animo.test/bc-1.m3u8", quality: "1080p" }],
            subtitles: [{ url: "https://cdn.animo.test/bc-1.vtt", lang: "en", label: "English" }],
          }),
          { status: 200 },
        );
      }
      if (url === "https://cdn.animo.test/bc-1.m3u8") {
        return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000\n1080.m3u8\n", {
          status: 200,
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    mockPaheClient.search.mockResolvedValue({
      results: [{ id: "bc-pahe", title: "Black Clover", type: "TV" }],
    });
    mockPaheClient.fetchAnimeInfo.mockResolvedValue({
      episodes: [{ id: "bc-1", number: 1 }],
    });
    mockPaheClient.fetchEpisodeSources.mockResolvedValue({
      headers: { Referer: "https://kwik.cx/" },
      sources: [
        { url: "https://kwik.example/1.m3u8", quality: "1080p", isM3U8: true, isDub: false },
      ],
      download: [{ url: "https://kwik.cx/f/bc-1.mp4", quality: "1080p" }],
    });

    const enRes = await resolveAnimeStream({
      anilistId: "97940",
      malId: 34572,
      episode: 1,
      audio: "sub",
      lang: "en",
      title: "Black Clover",
    });
    expect(enRes.servers?.map((s) => s.id)).toEqual([
      "server-1",
      "animepahe",
      "hianime-allanime",
      "animekai",
      "aurora",
      "zenith",
      "onyx",
      "titan",
    ]);
    expect(enRes.servers?.[0]?.available).toBe(true);
    expect(enRes.servers?.[1]?.available).toBe(true);
    expect(enRes.servers?.[1]?.downloadUrl).toContain("/api/media/segment?token=");
  });

  it("suppresses Hianime scrapeCardPage console.error on search timeout/404 and falls back to search suggestions", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      requestedUrls.push(url);
      if (url.includes("hianime.to/search")) {
        throw new Error("timeout of 4500ms exceeded");
      }
      if (url.includes("hianime.to/ajax/search/suggest")) {
        return new Response(
          JSON.stringify({
            html: `<a href="/black-clover-2404" class="nav-item"><div class="film-name" data-jname="Black Clover">Black Clover</div></a>`,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const result = await resolveHianimeServer({
      titles: ["Black Clover"],
      episode: 1,
      audio: "sub",
    });

    expect(result).toBeNull();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(requestedUrls.some((u) => u.includes("/ajax/search/suggest"))).toBe(true);
    expect(requestedUrls.some((u) => u.includes("/black-clover-2404"))).toBe(true);
  });

  it("keeps Server 2 (Nova) and Server 3 (Pulse) available with distinct backup streams and hides upstream provider names", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("graphql.anilist.co")) {
        return new Response(
          JSON.stringify({
            data: {
              Media: {
                idMal: 34572,
                format: "TV",
                title: { english: "Black Clover", romaji: "Black Clover" },
                synonyms: [],
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("api.ani.zip/mappings")) {
        return new Response(JSON.stringify({ mappings: { imdb_id: "tt7441658", mal_id: 34572 } }), {
          status: 200,
        });
      }
      if (url.includes("animotvslash.ru/api/stream/sources/animo-ss")) {
        return new Response(
          JSON.stringify({
            lang: "sub",
            sources: [{ url: "https://cdn.animo.test/s1-main.m3u8", quality: "1080p" }],
          }),
          { status: 200 },
        );
      }
      if (url.includes("animotvslash.ru/api/stream/sources/koto")) {
        return new Response(
          JSON.stringify({
            lang: "sub",
            sources: [{ url: "https://cdn.animo.test/s2-nova.m3u8", quality: "1080p" }],
          }),
          { status: 200 },
        );
      }
      if (url.includes("animotvslash.ru/api/stream/sources/kaa")) {
        return new Response(
          JSON.stringify({
            lang: "sub",
            sources: [{ url: "https://cdn.animo.test/s3-pulse.m3u8", quality: "1080p" }],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("https://cdn.animo.test/")) {
        return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000\n1080.m3u8\n", {
          status: 200,
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    mockPaheClient.search.mockRejectedValue(new Error("blocked"));

    const res = await resolveAnimeStream({
      anilistId: "97940",
      malId: 34572,
      episode: 1,
      audio: "sub",
      lang: "en",
      title: "Black Clover",
    });

    expect(res.servers?.map((s) => s.id)).toEqual([
      "server-1",
      "animepahe",
      "hianime-allanime",
      "animekai",
      "aurora",
      "zenith",
      "onyx",
      "titan",
    ]);
    expect(res.servers?.[0]?.available).toBe(true);
    expect(res.servers?.[1]?.available).toBe(true);
    expect(res.servers?.[2]?.available).toBe(true);
    expect(res.servers?.[1]?.streamUrl).toBeTruthy();
    expect(res.servers?.[2]?.streamUrl).toBeTruthy();
    expect(res.servers?.[0]?.streamUrl).not.toBe(res.servers?.[1]?.streamUrl);
    expect(res.servers?.[1]?.streamUrl).not.toBe(res.servers?.[2]?.streamUrl);

    for (const srv of res.servers ?? []) {
      expect(`${srv.label} ${srv.provider}`).not.toMatch(
        /9anime|nineanime|aniwave|animepahe|hianime|allanime/i,
      );
    }
    expect(res.servers?.[1]?.label).toBe("Server 2 (Backup · Nova)");
    expect(res.servers?.[2]?.label).toBe("Server 3 (Fast · Pulse)");
    expect(res.servers?.[6]?.label).toBe("Server 7 (Turbo · Onyx)");
    expect(res.servers?.[7]?.label).toBe("Server 8 (Ultra · Titan)");
  });

  it("resolves white-labeled Onyx server with strict Sub vs Dub separation and zero upstream naming leaks", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("/ajax/search/suggest")) {
        return new Response(
          JSON.stringify({
            html: `<a href="/watch/solo-leveling-18718" class="nav-item"><div class="film-name" data-jname="Ore dake Level Up na Ken">Solo Leveling</div></a>`,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/ajax/episode/list/18718")) {
        return new Response(
          JSON.stringify({
            html: `<a data-number="1" data-id="90001" href="/watch/solo-leveling-18718?ep=90001">1</a>`,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/ajax/episode/servers?episodeId=90001")) {
        return new Response(
          JSON.stringify({
            html: `<div class="server-item" data-type="sub" data-id="srv-sub-1">Vidstream</div>`,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/ajax/episode/sources?id=srv-sub-1")) {
        return new Response(
          JSON.stringify({ link: "https://megacloud.test/embed-2/e-1/abc123?k=1" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://megacloud.test/")) {
        return new Response(
          `<html><title>Player</title><body><div id="player"></div>${"x".repeat(160)}</body></html>`,
          {
            status: 200,
            headers: { "content-type": "text/html" },
          },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    // Dub request must NOT accidentally return the sub-only server item!
    const dubMiss = await resolveOnyxServer({
      titles: ["Solo Leveling"],
      episode: 1,
      audio: "dub",
    });
    expect(dubMiss).toBeNull();

    const subHit = await resolveOnyxServer({
      titles: ["Solo Leveling"],
      episode: 1,
      audio: "sub",
    });
    expect(subHit).not.toBeNull();
    expect(subHit?.embedUrl).toBe("https://megacloud.test/embed-2/e-1/abc123?k=1");
    expect(subHit?.embedAvailable).toBe(true);
    expect(subHit?.provider).toBe("SHADOW Onyx");
    expect(subHit?.provider).not.toMatch(/9anime|nineanime|aniwave/i);
  });

  it("populates all 8 French servers (Server 1-8) without exposing forbidden upstream branding", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("graphql.anilist.co")) {
        return new Response(
          JSON.stringify({
            data: {
              Media: {
                idMal: 34572,
                format: "TV",
                title: { english: "Black Clover", romaji: "Black Clover" },
                synonyms: [],
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("api.ani.zip/mappings")) {
        return new Response(JSON.stringify({ mappings: { imdb_id: "tt7441658", mal_id: 34572 } }), {
          status: 200,
        });
      }
      if (url.includes("animotvslash.ru/api/stream/sources/animo-ss")) {
        return new Response(
          JSON.stringify({
            lang: "sub",
            sources: [{ url: "https://cdn.animo.test/bc-fr-1.m3u8", quality: "1080p" }],
            subtitles: [
              { url: "https://cdn.animo.test/bc-fr-1.vtt", lang: "fr", label: "Français" },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("https://cdn.animo.test/")) {
        return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000\n1080.m3u8\n", {
          status: 200,
        });
      }
      if (url.includes("vidcore.io") || url.includes("vidlink.pro")) {
        return new Response(
          `<html><title>Embed</title><body><div id="embed"></div>${"x".repeat(160)}</body></html>`,
          {
            status: 200,
            headers: { "content-type": "text/html" },
          },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const frRes = await resolveAnimeStream({
      anilistId: "97940",
      malId: 34572,
      episode: 1,
      audio: "sub",
      lang: "fr",
      title: "Black Clover",
    });

    expect(frRes.servers?.map((s) => s.id)).toEqual([
      "server-1",
      "anime-sama",
      "vostfree",
      "voiranime",
      "french-anime",
      "fr-mirror",
      "fr-onyx",
      "fr-plus",
    ]);
    for (const srv of frRes.servers ?? []) {
      expect(`${srv.id} ${srv.label} ${srv.provider}`).not.toMatch(/9anime|nineanime|aniwave/i);
    }
    expect(frRes.servers?.some((s) => s.id === "fr-onyx" && s.available)).toBe(true);
    expect(frRes.servers?.some((s) => s.id === "fr-plus" && s.available)).toBe(true);
  });
});
