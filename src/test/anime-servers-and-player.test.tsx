const { paheSearchMock, paheInfoMock, paheSourcesMock, hiSearchMock, hiInfoMock, hiSourcesMock } =
  vi.hoisted(() => ({
    paheSearchMock: vi.fn(),
    paheInfoMock: vi.fn(),
    paheSourcesMock: vi.fn(),
    hiSearchMock: vi.fn(),
    hiInfoMock: vi.fn(),
    hiSourcesMock: vi.fn(),
  }));

vi.mock("@consumet/extensions/dist/providers/anime/animepahe", () => {
  return {
    default: class MockAnimePahe {
      search = paheSearchMock;
      fetchAnimeInfo = paheInfoMock;
      fetchEpisodeSources = paheSourcesMock;
    },
  };
});

vi.mock("@consumet/extensions/dist/providers/anime/hianime", () => {
  return {
    default: class MockHianime {
      search = hiSearchMock;
      fetchAnimeInfo = hiInfoMock;
      fetchEpisodeSources = hiSourcesMock;
    },
  };
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downloads } from "@/lib/download/store";
import { siteLanguage } from "@/lib/i18n/language";
import {
  expandAnimeSearchTerms,
  extractDirectStreamsAndSubsFromEmbeds,
  resolveVoiranimeEmbeds,
  resolveVostfreeEmbeds,
} from "@/lib/stream/anime-fr";
import { resolveAnimeStream, type AniLastStreamResult } from "@/lib/stream/anilast.functions";
import { verifyMediaProxyToken } from "@/lib/stream/media-proxy";
import {
  createFetchAxiosAdapter,
  resolveAnimePaheServer,
  resolveHianimeOrAllAnimeServer,
} from "@/lib/stream/consumet-anime";

const getAniLastAnimeStreamMock =
  vi.fn<
    (opts: { data: Parameters<typeof resolveAnimeStream>[0] }) => Promise<AniLastStreamResult>
  >();

vi.mock("@/lib/stream/anilast.functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stream/anilast.functions")>();
  return {
    ...actual,
    getAniLastAnimeStream: (opts: { data: Parameters<typeof actual.resolveAnimeStream>[0] }) =>
      getAniLastAnimeStreamMock(opts),
  };
});

function encodeAllAnimeHex(plain: string): string {
  let hex = "--";
  for (let i = 0; i < plain.length; i++) {
    hex += (plain.charCodeAt(i) ^ 56).toString(16).padStart(2, "0");
  }
  return hex;
}

describe("Consumet AnimePahe + HiAnime/AllAnime backup providers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("blocks SSRF private URLs and strips sensitive headers in createFetchAxiosAdapter", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    const adapter = createFetchAxiosAdapter(3000);
    await expect(
      adapter({
        url: "http://127.0.0.1:8080/internal",
        headers: {} as never,
      } as never),
    ).rejects.toThrow(/Blocked or invalid upstream URL/i);

    const okRes = await adapter({
      url: "https://api.example.com/search?q=frieren",
      headers: {
        Cookie: "secret=123",
        Authorization: "Bearer xyz",
        "CF-Connecting-IP": "1.2.3.4",
        Referer: "https://animepahe.ru/",
      } as never,
    } as never);

    expect(okRes.status).toBe(200);
    const sentHeaders = fetchSpy.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(sentHeaders["Cookie"]).toBeUndefined();
    expect(sentHeaders["Authorization"]).toBeUndefined();
    expect(sentHeaders["CF-Connecting-IP"]).toBeUndefined();
    expect(sentHeaders["Referer"]).toBe("https://animepahe.ru/");
  });

  it("resolves AnimePahe HLS streams and direct Kwik MP4 download URLs", async () => {
    paheSearchMock.mockResolvedValue({
      results: [{ id: "pahe-solo-1", title: "Solo Leveling" }],
    });
    paheInfoMock.mockResolvedValue({
      id: "pahe-solo-1",
      title: "Solo Leveling",
      episodes: [{ id: "ep-1-session", number: 1 }],
    });
    paheSourcesMock.mockResolvedValue({
      headers: { Referer: "https://kwik.cx/" },
      sources: [
        { url: "https://cdn.kwik.example.com/solo-ep1-1080.m3u8", quality: "1080p", isM3U8: true },
      ],
      download: [{ url: "https://eu-cdn.kwik.example.com/solo-ep1-1080.mp4", quality: "1080p" }],
    });

    const res = await resolveAnimePaheServer({
      titles: ["Solo Leveling"],
      episode: 1,
      audio: "sub",
    });

    expect(res.ok).toBe(true);
    expect(res.provider).toBe("AnimePahe");
    expect(res.streamType).toBe("hls");
    expect(res.streamUrl).toContain("/api/media/segment?token=");
    expect(res.downloadType).toBe("mp4");
    expect(res.downloadUrl).toContain("/api/media/segment?token=");
  });

  it("falls back transparently from HiAnime to AllAnime GraphQL clock.json when HiAnime fails", async () => {
    hiSearchMock.mockRejectedValue(new Error("HiAnime 503"));

    const encodedPath = encodeAllAnimeHex("/apivtwo/clock?id=abc123");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://api.allanime.day/api") {
        const body = typeof init?.body === "string" ? init.body : undefined;
        if (body?.includes("shows(")) {
          return new Response(
            JSON.stringify({
              data: {
                shows: {
                  edges: [
                    {
                      _id: "all-show-99",
                      name: "Frieren: Beyond Journey's End",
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
                sourceUrls: [{ sourceUrl: encodedPath, priority: 10, sourceName: "Default" }],
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url === "https://allanime.day/apivtwo/clock.json?id=abc123") {
        return new Response(
          JSON.stringify({
            links: [
              {
                link: "https://cdn.allanime.example.com/frieren-ep4.mp4",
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

    const res = await resolveHianimeOrAllAnimeServer({
      titles: ["Frieren: Beyond Journey's End"],
      episode: 4,
      audio: "dub",
    });

    expect(res.ok).toBe(true);
    expect(res.provider).toBe("AllAnime");
    expect(res.streamType).toBe("mp4");
    expect(res.streamUrl).toContain("/api/media/segment?token=");
    expect(res.downloadType).toBe("mp4");
  });
});

describe("French anime multi-title search & Sibnet/Sendvid/Vidmoly extraction", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("matches Vostfree & Voiranime across Romaji, English, and French titles and extracts Sibnet/Sendvid/Vidmoly", async () => {
    const expanded = expandAnimeSearchTerms([
      "Attack on Titan Season 2",
      "Shingeki no Kyojin",
      "L'Attaque des Titans",
    ]);
    expect(expanded).toContain("Attack on Titan");
    expect(expanded).toContain("Shingeki no Kyojin");
    expect(expanded).toContain("L'Attaque des Titans");

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://ipv4.vostfree.ws/") {
        return new Response(
          `<a href="https://ipv4.vostfree.ws/101-lattaque-des-titans-vostfr.html">L'Attaque des Titans VOSTFR</a>`,
          { status: 200 },
        );
      }
      if (url === "https://ipv4.vostfree.ws/101-lattaque-des-titans-vostfr.html") {
        return new Response(
          `
          <select><option value="buttons_1">Episode 1</option></select>
          <div id="buttons_1">
            <div id="player_1" class="new_player_sendvid">Sendvid</div>
            <div id="player_2" class="new_player_vidmoly">Vidmoly</div>
            <div id="player_3" class="new_player_sibnet">Sibnet</div>
          </div>
          <div id="content_player_1">sv12345</div>
          <div id="content_player_2">vm67890</div>
          <div id="content_player_3">998877</div>
          `,
          { status: 200 },
        );
      }
      if (url.startsWith("https://v5.voiranime.com/?s=")) {
        return new Response(
          `<a href="https://v5.voiranime.com/anime/shingeki-no-kyojin/">Shingeki no Kyojin VOSTFR</a>`,
          { status: 200 },
        );
      }
      if (url === "https://v5.voiranime.com/anime/shingeki-no-kyojin/") {
        return new Response(
          `<a href="https://v5.voiranime.com/anime/shingeki-no-kyojin/shingeki-no-kyojin-01/">Episode 1</a>`,
          { status: 200 },
        );
      }
      if (url === "https://v5.voiranime.com/anime/shingeki-no-kyojin/shingeki-no-kyojin-01/") {
        return new Response(
          `<iframe src="https://video.sibnet.ru/shell.php?videoid=555444"></iframe>`,
          { status: 200 },
        );
      }
      if (url === "https://sendvid.com/embed/sv12345") {
        return new Response(
          `<html><title>Sendvid</title><video><source src="https://cdn.sendvid.example.com/aot1.mp4" /></video>${"x".repeat(160)}</html>`,
          { status: 200 },
        );
      }
      if (url === "https://vidmoly.to/embed-vm67890.html") {
        return new Response(
          `<html><title>Vidmoly</title><script>jwplayer("v").setup({file:"https://cdn.vidmoly.example.com/aot1/master.m3u8"});</script>${"x".repeat(160)}</html>`,
          { status: 200 },
        );
      }
      if (url.startsWith("https://video.sibnet.ru/shell.php")) {
        return new Response(
          `<html><title>Sibnet</title><script>player.src([{src: "/v/abc/sibnet-ep1.mp4", type: "video/mp4"}]);</script>${"x".repeat(160)}</html>`,
          { status: 200 },
        );
      }
      if (url === "https://cdn.sendvid.example.com/aot1.mp4") {
        return new Response("", { status: 200, headers: { "content-type": "video/mp4" } });
      }
      if (url === "https://cdn.vidmoly.example.com/aot1/master.m3u8") {
        return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1500000\n720.m3u8\n", {
          status: 200,
        });
      }
      if (url === "https://video.sibnet.ru/v/abc/sibnet-ep1.mp4") {
        return new Response("", { status: 200, headers: { "content-type": "video/mp4" } });
      }
      return new Response("Not Found", { status: 404 });
    });

    const vostfree = await resolveVostfreeEmbeds({
      titles: ["Attack on Titan", "Shingeki no Kyojin", "L'Attaque des Titans"],
      episode: 1,
      variant: "vostfr",
    });
    expect(vostfree.map((v) => v.url)).toEqual([
      "https://sendvid.com/embed/sv12345",
      "https://vidmoly.to/embed-vm67890.html",
      "https://video.sibnet.ru/shell.php?videoid=998877",
    ]);

    const voiranime = await resolveVoiranimeEmbeds({
      titles: ["Attack on Titan", "Shingeki no Kyojin"],
      episode: 1,
      variant: "vostfr",
    });
    expect(voiranime).toHaveLength(1);
    expect(voiranime[0]?.url).toBe("https://video.sibnet.ru/shell.php?videoid=555444");

    const extracted = await extractDirectStreamsAndSubsFromEmbeds(vostfree, {
      langLabel: "VOSTFR",
      streamLang: "ja",
    });
    expect(extracted.sources.length).toBeGreaterThanOrEqual(2);
    expect(extracted.upstreamUrls).toContain("https://cdn.sendvid.example.com/aot1.mp4");
    expect(extracted.upstreamUrls).toContain("https://cdn.vidmoly.example.com/aot1/master.m3u8");
    expect(extracted.upstreamUrls).toContain("https://video.sibnet.ru/v/abc/sibnet-ep1.mp4");
  });
});

describe("resolveAnimeStream numbered servers for EN & FR", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("populates Server 1 (Default), Server 2 (AnimePahe MP4), and Server 3 (HiAnime/AllAnime) for English", async () => {
    paheSearchMock.mockResolvedValue({
      results: [{ id: "pahe-kaisen", title: "Jujutsu Kaisen" }],
    });
    paheInfoMock.mockResolvedValue({
      id: "pahe-kaisen",
      title: "Jujutsu Kaisen",
      episodes: [{ id: "pahe-ep-7", number: 7 }],
    });
    paheSourcesMock.mockResolvedValue({
      headers: { Referer: "https://kwik.cx/" },
      sources: [{ url: "https://cdn.kwik.example/jjk7.m3u8", quality: "1080p", isM3U8: true }],
      download: [{ url: "https://cdn.kwik.example/jjk7.mp4", quality: "1080p" }],
    });

    hiSearchMock.mockResolvedValue({
      results: [{ id: "hi-jjk", title: "Jujutsu Kaisen" }],
    });
    hiInfoMock.mockResolvedValue({
      id: "hi-jjk",
      episodes: [{ id: "hi-ep-7", number: 7, isSubbed: true }],
    });
    hiSourcesMock.mockResolvedValue({
      headers: { Referer: "https://megacloud.blog/" },
      sources: [
        { url: "https://cdn.hianime.example/jjk7/master.m3u8", quality: "1080p", isM3U8: true },
      ],
      subtitles: [{ url: "https://subs.hianime.example/en.vtt", lang: "English" }],
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("api.ani.zip")) {
        return new Response(
          JSON.stringify({ mappings: { mal_id: 40748, imdb_id: "tt12343534" } }),
          {
            status: 200,
          },
        );
      }
      if (url.includes("anilast.xyz/api/anime/stream/")) {
        return new Response(
          JSON.stringify({
            provider: "aniwaves",
            type: "hls",
            url: "/api/proxy/hls?url=https%3A%2F%2Fprimary.example.com%2Fjjk7.m3u8",
            subtitles: [{ url: "https://subs.example.com/en.vtt", lang: "en", label: "English" }],
          }),
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const result = await resolveAnimeStream({
      anilistId: "113415",
      malId: 40748,
      episode: 7,
      audio: "sub",
      lang: "en",
      title: "Jujutsu Kaisen",
    });

    expect(result.ok).toBe(true);
    expect(result.servers?.map((s) => s.name).slice(0, 3)).toEqual([
      "Server 1 (Default)",
      "Server 2 (AnimePahe)",
      "Server 3 (HiAnime)",
    ]);
    const paheSrv = result.servers?.find((s) => s.id === "animepahe");
    expect(paheSrv?.downloadType).toBe("mp4");
    expect(paheSrv?.downloadUrl).toContain("/api/media/segment?token=");

    const preferredPahe = await resolveAnimeStream({
      anilistId: "113415",
      malId: 40748,
      episode: 7,
      audio: "sub",
      lang: "en",
      title: "Jujutsu Kaisen",
      preferredServerId: "animepahe",
    });
    const prefTok = decodeURIComponent(preferredPahe.streamUrl!.split("token=")[1]!);
    const paheTok = decodeURIComponent(paheSrv!.downloadUrl!.split("token=")[1]!);
    expect(verifyMediaProxyToken(prefTok)?.u).toBe("https://cdn.kwik.example/jjk7.mp4");
    expect(verifyMediaProxyToken(paheTok)?.u).toBe("https://cdn.kwik.example/jjk7.mp4");
  });

  it("populates French VF servers 1..4 (Default, Anime-Sama, Vostfree, Voiranime)", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("api.ani.zip")) {
        return new Response(
          JSON.stringify({
            titles: { fr: "Jujutsu Kaisen", en: "Jujutsu Kaisen", "x-jat": "Jujutsu Kaisen" },
            mappings: { mal_id: 40748, imdb_id: "tt12343534" },
          }),
          { status: 200 },
        );
      }
      if (url.includes("anime-sama.to/template-php/defaut/fetch.php")) {
        return new Response(
          `<a href="https://anime-sama.to/catalogue/jujutsu-kaisen/"><h3>Jujutsu Kaisen</h3></a>`,
          { status: 200 },
        );
      }
      if (url === "https://anime-sama.to/catalogue/jujutsu-kaisen/") {
        return new Response(`<script>panneauAnime("Saison 1", "saison1/vf");</script>`, {
          status: 200,
        });
      }
      if (url === "https://anime-sama.to/catalogue/jujutsu-kaisen/saison1/vf/") {
        return new Response(`<script>var epsJeton = "tok1"; var eps1 = ["lien:11"];</script>`, {
          status: 200,
        });
      }
      if (url.includes("/api/lien.php?j=tok1&l=11")) {
        return new Response(JSON.stringify({ u: "https://ansembed.net/e/jjk-vf-1" }), {
          status: 200,
        });
      }
      if (url === "https://ipv4.vostfree.ws/") {
        return new Response(
          `<a href="https://ipv4.vostfree.ws/77-jujutsu-kaisen-vf.html">Jujutsu Kaisen VF</a>`,
          { status: 200 },
        );
      }
      if (url === "https://ipv4.vostfree.ws/77-jujutsu-kaisen-vf.html") {
        return new Response(
          `<div id="buttons_1"><div id="player_1" class="new_player_sibnet">S</div></div><div id="content_player_1">445566</div>`,
          { status: 200 },
        );
      }
      if (url.startsWith("https://v5.voiranime.com/?s=")) {
        return new Response(
          `<a href="https://v5.voiranime.com/anime/jujutsu-kaisen-vf/">Jujutsu Kaisen VF</a>`,
          { status: 200 },
        );
      }
      if (url === "https://v5.voiranime.com/anime/jujutsu-kaisen-vf/") {
        return new Response(
          `<a href="https://v5.voiranime.com/anime/jujutsu-kaisen-vf/ep-1/">Episode 1</a>`,
          { status: 200 },
        );
      }
      if (url === "https://v5.voiranime.com/anime/jujutsu-kaisen-vf/ep-1/") {
        return new Response(`<iframe src="https://sendvid.com/embed/va9988"></iframe>`, {
          status: 200,
        });
      }
      if (
        url === "https://ansembed.net/e/jjk-vf-1" ||
        url.includes("video.sibnet.ru") ||
        url.includes("sendvid.com")
      ) {
        return new Response(`<html><title>VF</title><body>${"z".repeat(200)}</body></html>`, {
          status: 200,
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const vfRes = await resolveAnimeStream({
      anilistId: "113415",
      malId: 40748,
      episode: 1,
      audio: "dub",
      lang: "fr",
      title: "Jujutsu Kaisen",
    });

    expect(vfRes.isFrenchAudio).toBe(true);
    expect(vfRes.servers?.map((s) => s.name)).toEqual([
      "Server 1 (Default)",
      "Server 2 (Anime-Sama)",
      "Server 3 (Vostfree)",
      "Server 4 (Voiranime)",
    ]);
  });
});

describe("WatchPage Player Control Bar, Server Dropdown, Dynamic Download, and Auto-Fallback", () => {
  beforeEach(() => {
    siteLanguage.set("en");
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    if (!Element.prototype.hasPointerCapture) {
      Element.prototype.hasPointerCapture = () => false;
    }
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = () => {};
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    getAniLastAnimeStreamMock.mockReset();
    siteLanguage.set("en");
  });

  it("renders 4 Language Tabs, Server Dropdown with dynamic DownloadButton, and auto-falls back from Server 1 to Server 2", async () => {
    const startSpy = vi.spyOn(downloads, "start").mockResolvedValue(undefined);
    console.error("STEP 1: importing routeTree");
    const { routeTree } = await import("@/routeTree.gen");
    console.error("STEP 2: routeTree imported");

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url =
        typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
      if (url.includes("graphql.anilist.co")) {
        return new Response(
          JSON.stringify({
            data: {
              Media: {
                id: 154587,
                idMal: 52991,
                format: "TV",
                title: { english: "Frieren", romaji: "Sousou no Frieren" },
                coverImage: { large: null, medium: null },
                genres: ["Fantasy"],
                episodes: 28,
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/presence")) {
        return new Response(JSON.stringify({ ok: true, count: 3 }), { status: 200 });
      }
      return new Response("", { status: 404 });
    });

    getAniLastAnimeStreamMock.mockImplementation(async ({ data }) => {
      if (data.lang === "fr" && data.audio === "dub") {
        return {
          ok: false,
          streamUrl: null,
          type: "hls",
          provider: "SHADOW Stream",
          quality: null,
          subtitles: [],
          isFrenchAudio: true,
          embedUrl: "https://ansembed.net/e/frieren-vf-1",
          embedFallbacks: [
            { label: "Anime-Sama", url: "https://ansembed.net/e/frieren-vf-1", available: true },
          ],
          servers: [
            {
              id: "fr-primary",
              serverNumber: 1,
              name: "Server 1 (Default)",
              provider: "SHADOW French",
              badge: "Default",
              kind: "embed",
              streamUrl: null,
              streamType: null,
              embedUrl: "https://dead-vf.example/embed/1",
              downloadUrl: null,
              downloadType: null,
              subtitles: [],
              available: false, // Server 1 lacks VF episode -> auto-fallback to Server 2!
            },
            {
              id: "anime-sama",
              serverNumber: 2,
              name: "Server 2 (Anime-Sama)",
              provider: "Anime-Sama",
              badge: "Backup",
              kind: "embed",
              streamUrl: null,
              streamType: null,
              embedUrl: "https://ansembed.net/e/frieren-vf-1",
              downloadUrl: "https://cdn.fr.example/frieren-vf-1.mp4",
              downloadType: "mp4",
              subtitles: [],
              available: true,
            },
          ],
        };
      }

      return {
        ok: true,
        streamUrl: "https://primary.example/frieren-sub.mp4",
        type: "mp4",
        provider: "SHADOW Stream",
        quality: "1080p",
        subtitles: [],
        sources: [
          { url: "https://primary.example/frieren-sub.mp4", type: "mp4", label: "Server 1" },
        ],
        servers: [
          {
            id: "primary",
            serverNumber: 1,
            name: "Server 1 (Default)",
            provider: "SHADOW Stream",
            badge: "Default",
            kind: "stream",
            streamUrl: "https://primary.example/frieren-sub.mp4",
            streamType: "mp4",
            embedUrl: "https://vidcore.io/embed/anime/154587/1",
            downloadUrl: "https://primary.example/frieren-sub.mp4",
            downloadType: "mp4",
            subtitles: [],
            available: true,
          },
          {
            id: "animepahe",
            serverNumber: 2,
            name: "Server 2 (AnimePahe)",
            provider: "AnimePahe",
            badge: "Fast",
            kind: "stream",
            streamUrl: "https://pahe.example/frieren-sub.m3u8",
            streamType: "hls",
            embedUrl: null,
            downloadUrl: "https://kwik.example/frieren-sub-direct.mp4",
            downloadType: "mp4",
            subtitles: [],
            available: true,
          },
          {
            id: "hianime",
            serverNumber: 3,
            name: "Server 3 (HiAnime)",
            provider: "HiAnime",
            badge: "Backup",
            kind: "embed",
            streamUrl: null,
            streamType: null,
            embedUrl: "https://megaplay.buzz/stream/mal/52991/1/sub",
            downloadUrl: null,
            downloadType: null,
            subtitles: [],
            available: true,
          },
        ],
      };
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createRouter({
      routeTree,
      context: { queryClient: qc },
      history: createMemoryHistory({ initialEntries: ["/watch/anilist/154587?ep=1&audio=sub"] }),
    });
    console.error("STEP 3: router.load");
    await router.load();
    console.error("STEP 4: render");

    render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    console.error("STEP 5: find anime-control-bar");
    const controlBar = await screen.findByTestId("anime-control-bar");
    expect(controlBar).toBeTruthy();

    // 4 Language Tabs
    expect(screen.getByRole("tab", { name: "English Sub" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "English Dub" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "French (VOSTFR)" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "French (VF)" })).toBeTruthy();

    console.error("STEP 6: find anime-stream-stage");
    // Server 1 stream renders in responsive 16:9 container
    const streamStage = await screen.findByTestId("anime-stream-stage");
    expect(streamStage.className).toContain("aspect-video");
    await waitFor(() => {
      expect(streamStage.querySelector("video")).toBeTruthy();
    });

    console.error("STEP 7: click download");
    // Clicking Download uses Server 1's direct stream
    const dlButton = screen.getByRole("button", { name: /Download SUB/i });
    fireEvent.click(dlButton);
    expect(startSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        preferredServerId: "primary",
        directStream: expect.objectContaining({
          url: "https://primary.example/frieren-sub.mp4",
        }),
      }),
    );

    console.error("STEP 8: fire video error");
    // Trigger stream error on Server 1 -> auto-falls back to Server 2 (AnimePahe)
    const videoEl = streamStage.querySelector("video") as HTMLVideoElement;
    await act(async () => {
      fireEvent(videoEl, new Event("error"));
    });

    console.error("STEP 9: check combobox Server 2");
    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: /Select streaming server/i }).textContent,
      ).toContain("Server 2 (AnimePahe)");
    });

    console.error("STEP 10: download AnimePahe");
    // Clicking Download now dynamically targets AnimePahe's direct .mp4 URL
    fireEvent.click(screen.getByRole("button", { name: /Download SUB/i }));
    expect(startSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        preferredServerId: "animepahe",
        directStream: expect.objectContaining({
          url: "https://kwik.example/frieren-sub-direct.mp4",
          type: "mp4",
        }),
      }),
    );

    console.error("STEP 11: switch dropdown to Server 3");
    // Switch via dropdown to Server 3 (HiAnime embed) -> renders iframe cleanly inside 16:9 container
    const trigger = screen.getByRole("combobox", { name: /Select streaming server/i });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const server3Option = await screen.findByRole("option", { name: /Server 3 \(HiAnime\)/i });
    fireEvent.click(server3Option);

    console.error("STEP 12: check Server 3 embed");
    const embedBox = await screen.findByTestId("embed-player-container");
    expect(embedBox.className).toContain("aspect-video");
    expect(embedBox.querySelector("iframe")?.getAttribute("src")).toBe(
      "https://megaplay.buzz/stream/mal/52991/1/sub",
    );

    console.error("STEP 13: switch to French (VF)");
    // Switch to French (VF) tab where Server 1 is unavailable -> auto-selects Server 2 (Anime-Sama)
    fireEvent.click(screen.getByRole("tab", { name: "French (VF)" }));
    await waitFor(() => {
      const vfEmbed = screen.getByTestId("embed-player-container");
      expect(vfEmbed.querySelector("iframe")?.getAttribute("src")).toBe(
        "https://ansembed.net/e/frieren-vf-1",
      );
    });
    console.error("STEP 14: done");
  }, 15000);
});
