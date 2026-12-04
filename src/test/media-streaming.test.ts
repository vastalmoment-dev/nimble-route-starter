import { describe, expect, it, vi } from "vitest";
import { inferSectionFromMeta, mapCinemetaItem, parseCinemetaId } from "@/lib/catalog/cinemeta";
import { handleMediaProxyRequest, rewriteMediaPlaylist } from "@/lib/stream/media-proxy";
import { canStreamSource } from "@/lib/stream/resolver";

describe("Media streaming & live catalog helpers", () => {
  it("rewrites upstream HLS stream paths to local /api/media/hls and signed segment proxies", () => {
    const master = [
      "#EXTM3U",
      "#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1920x1080",
      "/_stream?id=abcDEF123456",
      "https://vidsrc.buzz/_stream?id=xyz987654321",
      "https://cdn.example.com/chunk-001.ts",
    ].join("\n");

    const rewritten = rewriteMediaPlaylist(master, "https://vidsrc.buzz/_stream?id=master");
    expect(rewritten).toContain("/api/media/hls?id=abcDEF123456");
    expect(rewritten).toContain("/api/media/hls?id=xyz987654321");
    expect(rewritten).toContain("/api/media/segment?token=");
    expect(rewritten).not.toContain("vidsrc.buzz");
  });

  it("validates proxy methods, IDs, and subtitle refs safely", async () => {
    const ignored = await handleMediaProxyRequest(new Request("http://localhost:3000/cartoons"));
    expect(ignored).toBeNull();

    const wrongMethod = await handleMediaProxyRequest(
      new Request("http://localhost:3000/api/media/hls?id=abcDEF123456", { method: "POST" }),
    );
    expect(wrongMethod?.status).toBe(405);

    const invalidId = await handleMediaProxyRequest(
      new Request("http://localhost:3000/api/media/hls?id=../etc/passwd"),
    );
    expect(invalidId?.status).toBe(400);

    const shortId = await handleMediaProxyRequest(
      new Request("http://localhost:3000/api/media/hls?id=abc"),
    );
    expect(shortId?.status).toBe(400);

    const invalidSub = await handleMediaProxyRequest(
      new Request("http://localhost:3000/api/media/sub?ref=http://127.0.0.1/bad"),
    );
    expect(invalidSub?.status).toBe(400);
  });

  it("enables native streaming and downloads for anime, cartoons, and movies", () => {
    expect(canStreamSource("anilist")).toBe(true);
    expect(canStreamSource("cinemeta")).toBe(true);
    expect(canStreamSource("tmdb")).toBe(true);
    expect(canStreamSource("tvmaze")).toBe(true);
  });

  it("parses Cinemeta IDs and routes Bad Guys, Boss Baby, TMNT, Bollywood, Tollywood, and K-Dramas", () => {
    expect(parseCinemetaId("movie-tt8115900")).toEqual({ type: "movie", imdbId: "tt8115900" });
    expect(parseCinemetaId("series-tt7741824")).toEqual({ type: "series", imdbId: "tt7741824" });
    expect(parseCinemetaId("bad-id")).toBeNull();

    const badGuys = mapCinemetaItem({
      id: "tt8115900",
      type: "movie",
      name: "The Bad Guys",
      genres: ["Animation", "Comedy"],
    });
    expect(badGuys?.section).toBe("cartoons");
    expect(badGuys?.mediaType).toBe("movie");

    const bossBaby = mapCinemetaItem({
      id: "tt7741824",
      type: "series",
      name: "The Boss Baby: Back in Business",
      genres: ["Animation", "Family"],
    });
    expect(bossBaby?.section).toBe("cartoons");
    expect(bossBaby?.mediaType).toBe("tv");

    const tmnt = mapCinemetaItem({
      id: "tt0131613",
      type: "series",
      name: "Teenage Mutant Ninja Turtles",
      genres: ["Animation", "Action"],
    });
    expect(tmnt?.section).toBe("cartoons");

    expect(
      inferSectionFromMeta({
        id: "tt8178634",
        type: "movie",
        name: "RRR",
        language: "Telugu",
        country: "India",
        genres: ["Action"],
      }),
    ).toBe("tollywood");

    expect(
      inferSectionFromMeta({
        id: "tt15354916",
        type: "movie",
        name: "Jawan",
        language: "Hindi",
        country: "India",
        genres: ["Action"],
      }),
    ).toBe("bollywood");

    expect(
      inferSectionFromMeta({
        id: "tt10919420",
        type: "series",
        name: "Squid Game",
        country: "South Korea",
        genres: ["Drama"],
      }),
    ).toBe("k-dramas");
  });

  it("returns 502 JSON on upstream 403 or HTML challenge and strips cf-*/x-forwarded-* headers", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("Forbidden", { status: 403 }))
      .mockResolvedValueOnce(
        new Response("<!DOCTYPE html><html><title>Just a moment...</title></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
      );

    try {
      const req1 = new Request("http://localhost:3000/api/media/hls?id=abcDEF123456", {
        headers: {
          "cf-connecting-ip": "1.2.3.4",
          "cf-ray": "abc123",
          "x-forwarded-for": "1.2.3.4",
        },
      });
      const res403 = await handleMediaProxyRequest(req1);
      expect(res403?.status).toBe(502);
      const body1 = (await res403?.json()) as {
        ok: boolean;
        upstreamStatus: number;
        blocked: boolean;
      };
      expect(body1.ok).toBe(false);
      expect(body1.upstreamStatus).toBe(403);
      expect(body1.blocked).toBe(true);

      const sentHeaders = fetchSpy.mock.calls[0]?.[1]?.headers as Record<string, string>;
      expect(sentHeaders["cf-connecting-ip"]).toBeUndefined();
      expect(sentHeaders["cf-ray"]).toBeUndefined();
      expect(sentHeaders["x-forwarded-for"]).toBeUndefined();
      expect(sentHeaders["Referer"]).toBe("https://vidsrc.buzz/");
      expect(sentHeaders["Accept-Language"]).toBeTruthy();

      const resChallenge = await handleMediaProxyRequest(
        new Request("http://localhost:3000/api/media/hls?id=abcDEF123456"),
      );
      expect(resChallenge?.status).toBe(502);
      const body2 = (await resChallenge?.json()) as { ok: boolean; blocked: boolean };
      expect(body2.ok).toBe(false);
      expect(body2.blocked).toBe(true);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("builds sandbox-safe embed list with bingeapi.st first and frembed.one first in French mode", async () => {
    const { buildMediaEmbedFallbacks } = await import("@/lib/stream/media.functions");
    const fallbacks = buildMediaEmbedFallbacks({
      mediaType: "tv",
      imdbId: "tt0944947",
      tmdbId: "1399",
      season: 2,
      episode: 5,
      lang: "en",
    });
    const labels = fallbacks.map((f) => f.label);
    expect(labels).toEqual([
      "bingeapi.st",
      "primesrc.me",
      "vidcore.io",
      "vidsrc.pm",
      "vidfast.pro",
      "vidsrc.su",
      "vidnest.fun",
      "vidlink.pro",
    ]);
    expect(labels).not.toContain("2embed");
    expect(labels).not.toContain("vidsrc.me");
    expect(labels).not.toContain("vidsrc.cc");
    expect(labels).not.toContain("vidsrc.xyz");
    expect(labels).not.toContain("embed.su");
    expect(fallbacks.find((f) => f.label === "bingeapi.st")?.url).toBe(
      "https://bingeapi.st/embed/tv/1399/2/5",
    );
    expect(fallbacks.find((f) => f.label === "primesrc.me")?.url).toBe(
      "https://primesrc.me/embed/tv?tmdb=1399&s=2&e=5",
    );
    expect(fallbacks.find((f) => f.label === "vidfast.pro")?.url).toBe(
      "https://vidfast.pro/tv/1399/2/5",
    );
    expect(fallbacks.find((f) => f.label === "vidsrc.su")?.url).toBe(
      "https://vidsrc.su/embed/tv/1399/2/5",
    );

    const frenchMovie = buildMediaEmbedFallbacks({
      mediaType: "movie",
      imdbId: "tt10364034",
      tmdbId: "496450",
      season: 1,
      episode: 1,
      lang: "fr",
    });
    expect(frenchMovie[0]).toEqual({
      label: "frembed.one · VF/VOSTFR",
      url: "https://frembed.one/api/film.php?id=496450",
    });
    expect(frenchMovie[1]).toEqual({
      label: "bingeapi.st",
      url: "https://bingeapi.st/embed/movie/496450",
    });

    const frenchSeries = buildMediaEmbedFallbacks({
      mediaType: "tv",
      imdbId: "tt2580046",
      tmdbId: "65334",
      season: 1,
      episode: 3,
      lang: "fr",
    });
    expect(frenchSeries[0]).toEqual({
      label: "frembed.one · VF/VOSTFR",
      url: "https://frembed.one/api/serie.php?id=65334&sa=1&epi=3",
    });
    expect(frenchSeries[1]?.label).toBe("bingeapi.st");

    const imdbOnly = buildMediaEmbedFallbacks({
      mediaType: "movie",
      imdbId: "tt24083908",
      season: 1,
      episode: 1,
    });
    expect(imdbOnly[0]?.url).toBe("https://bingeapi.st/embed/movie/tt24083908");
    expect(imdbOnly[1]?.url).toBe("https://primesrc.me/embed/movie?imdb=tt24083908");

    const imdbOnlyTv = buildMediaEmbedFallbacks({
      mediaType: "tv",
      imdbId: "tt10919420",
      season: 1,
      episode: 1,
    });
    expect(imdbOnlyTv[0]?.label).toBe("bingeapi.st");
    expect(imdbOnlyTv[1]?.label).toBe("primesrc.me");
  });

  it("proxies signed subtitle URLs and converts SRT timestamps into WEBVTT", async () => {
    const { signSubtitleProxyUrl } = await import("@/lib/stream/media-proxy");
    const signedPath = signSubtitleProxyUrl("https://subs.example.com/aot-ep1-fr.srt");
    expect(signedPath).toMatch(/^\/api\/media\/sub\?token=/);

    const srtSample = "1\r\n00:00:01,500 --> 00:00:04,250\r\nBonjour tout le monde!\r\n";
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(srtSample, { status: 200 }));

    try {
      const res = await handleMediaProxyRequest(new Request(`http://localhost:3000${signedPath}`));
      expect(res?.status).toBe(200);
      expect(res?.headers.get("content-type")).toContain("text/vtt");
      const vtt = await res?.text();
      expect(vtt).toMatch(/^WEBVTT\n\n/);
      expect(vtt).toContain("00:00:01.500 --> 00:00:04.250");
      expect(vtt).toContain("Bonjour tout le monde!");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("rejects Hindi/foreign dubs for cartoons/Hollywood in EN mode while preserving them for Bollywood", async () => {
    const { detectExplicitServerLanguage, filterServersByLanguage } =
      await import("@/lib/stream/media.functions");

    expect(detectExplicitServerLanguage("VRH1-Hindi", null)).toBe("hi");
    expect(detectExplicitServerLanguage("VRS2", "English")).toBe("en");
    expect(detectExplicitServerLanguage("Frembed-VFF", "fr")).toBe("fr");
    expect(detectExplicitServerLanguage("VRH1", "")).toBeNull();

    const sampleServers = [
      { ref: "1", name: "VRH1-Hindi", lang: "Hindi" },
      { ref: "2", name: "VRS1-French", lang: "French" },
      { ref: "3", name: "VRS2-English", lang: "English" },
      { ref: "4", name: "XPK", lang: "" },
    ];

    const cartoonEn = filterServersByLanguage(sampleServers, "en", "cartoons");
    expect(cartoonEn.map((s) => s.ref)).toEqual(["3", "4"]);

    const hindiOnly = [{ ref: "1", name: "VRH1-Hindi", lang: "Hindi" }];
    expect(filterServersByLanguage(hindiOnly, "en", "cartoons")).toEqual([]);
    expect(filterServersByLanguage(hindiOnly, "en", "bollywood").map((s) => s.ref)).toEqual(["1"]);
  });

  it("keeps 403/timeout/Cloudflare-challenged embed servers while dropping confirmed 404/XFO blockers", async () => {
    const { filterAndRankEmbeds } = await import("@/lib/stream/embed-probe");
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("Cloudflare Forbidden", { status: 403 }))
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 }))
      .mockResolvedValueOnce(
        new Response(
          "<html><body><iframe src='player'></iframe>" + "x".repeat(200) + "</body></html>",
          {
            status: 200,
          },
        ),
      );

    try {
      const ranked = await filterAndRankEmbeds([
        { label: "bingeapi.st", url: "https://bingeapi.st/embed/movie/123" },
        { label: "dead-host", url: "https://dead.example/embed/movie/123" },
        { label: "primesrc.me", url: "https://primesrc.me/embed/movie?tmdb=123" },
      ]);
      expect(ranked).toEqual([
        {
          label: "bingeapi.st",
          url: "https://bingeapi.st/embed/movie/123",
          available: false,
        },
        {
          label: "primesrc.me",
          url: "https://primesrc.me/embed/movie?tmdb=123",
          available: true,
        },
      ]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("expands French embed servers even for IMDb-only titles and passes season to anime-sama FR resolver", async () => {
    const { buildMediaEmbedFallbacks } = await import("@/lib/stream/media.functions");
    const { resolveAnimeSamaEmbeds } = await import("@/lib/stream/anime-fr");

    const frImdbOnly = buildMediaEmbedFallbacks({
      mediaType: "tv",
      imdbId: "tt10919420",
      season: 2,
      episode: 4,
      lang: "fr",
    });
    const labels = frImdbOnly.map((f) => f.label);
    expect(labels[0]).toBe("frembed.one · VF/VOSTFR");
    expect(labels).toContain("frembed.com · VF/VOSTFR");
    expect(labels).toContain("frembed.pics · VF/VOSTFR");
    expect(labels).toContain("fsapi.xyz · VF/Multi");
    expect(labels).not.toContain("nontongo.win · VF/Multi");

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : "";
      if (url.includes("/template-php/defaut/fetch.php")) {
        return new Response(
          '<a href="https://anime-sama.to/catalogue/jujutsu-kaisen/"><h3>Jujutsu Kaisen</h3></a>',
          { status: 200 },
        );
      }
      if (url.endsWith("/catalogue/jujutsu-kaisen/")) {
        return new Response(
          `<script>
            panneauAnime("Saison 1", "saison1/vostfr");
            panneauAnime("Saison 2", "saison2/vostfr");
          </script>`,
          { status: 200 },
        );
      }
      if (url.endsWith("/saison2/vf/")) {
        return new Response(
          `<script>
            var epsJeton = "tok123";
            var eps1 = ["https://vidmoly.to/embed-s2ep3vf.html"];
          </script>`,
          { status: 200 },
        );
      }
      if (url.includes("vidmoly.to/embed-s2ep3vf.html")) {
        return new Response("<html><body>" + "ok".repeat(120) + "</body></html>", { status: 200 });
      }
      return new Response("", { status: 404 });
    });

    try {
      const embeds = await resolveAnimeSamaEmbeds({
        titles: ["Jujutsu Kaisen"],
        episode: 1,
        season: 2,
        variant: "vf",
      });
      expect(embeds.some((e) => e.url.includes("vidmoly.to/embed-s2ep3vf.html"))).toBe(true);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("distinguishes uk (Ukrainian) from en, filters foreign EXT-X-MEDIA audio manifests, and prioritizes VF movie embeds in FR mode", async () => {
    const { detectExplicitServerLanguage, inspectManifestAudioLanguages, resolveMediaStream } =
      await import("@/lib/stream/media.functions");

    expect(detectExplicitServerLanguage("Server 1 · UKR", null)).toBe("uk");
    expect(detectExplicitServerLanguage("Audio", "uk")).toBe("uk");
    expect(detectExplicitServerLanguage("Server 2", "Polish Lektor")).toBe("pl");
    expect(
      detectExplicitServerLanguage(
        undefined,
        undefined,
        "https://cdn.example.net/streams/hindi/movie-1080p.m3u8",
      ),
    ).toBe("hi");

    const hindiManifest = [
      "#EXTM3U",
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Hindi",LANGUAGE="hi",DEFAULT=YES',
      "#EXT-X-STREAM-INF:BANDWIDTH=2000000",
      "video.m3u8",
    ].join("\n");
    const englishManifest = [
      "#EXTM3U",
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="eng",DEFAULT=YES',
      "#EXT-X-STREAM-INF:BANDWIDTH=2000000",
      "video.m3u8",
    ].join("\n");
    const ukManifest = [
      "#EXTM3U",
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Ukrainian",LANGUAGE="uk",DEFAULT=YES',
      "#EXT-X-STREAM-INF:BANDWIDTH=2000000",
      "video.m3u8",
    ].join("\n");

    const hiCheck = inspectManifestAudioLanguages(hindiManifest);
    expect(hiCheck.isAllowedFor("en", "hollywood")).toBe(false);
    expect(hiCheck.isAllowedFor("en", "bollywood")).toBe(true);
    expect(inspectManifestAudioLanguages(ukManifest).isAllowedFor("en", "hollywood")).toBe(false);
    expect(inspectManifestAudioLanguages(englishManifest).isAllowedFor("en", "hollywood")).toBe(
      true,
    );

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://vidsrc.buzz/embed/movie/496450") {
        const qJson = JSON.stringify({
          t: "tok123",
          ssr: {
            servers: [
              { ref: "ref-hi", name: "VRH1", lang: "" },
              { ref: "ref-en", name: "VRS2", lang: "" },
            ],
          },
        });
        return new Response(`<html><script>var Q = ${qJson}; var $=null;</script></html>`, {
          status: 200,
        });
      }
      if (url.includes("/pl/api.php?a=play&ref=ref-hi")) {
        return new Response(
          JSON.stringify({ url: "https://vidsrc.buzz/_stream?id=hindiStream11" }),
          {
            status: 200,
          },
        );
      }
      if (url.includes("/pl/api.php?a=play&ref=ref-en")) {
        return new Response(
          JSON.stringify({ url: "https://vidsrc.buzz/_stream?id=englishStream22" }),
          { status: 200 },
        );
      }
      if (url.includes("_stream?id=hindiStream11")) {
        return new Response(hindiManifest, { status: 200 });
      }
      if (url.includes("_stream?id=englishStream22")) {
        return new Response(englishManifest, { status: 200 });
      }
      if (url.includes("/pl/api.php?a=subs")) {
        return new Response(JSON.stringify({ subs: [] }), { status: 200 });
      }
      return new Response(`<html><title>Player</title><body>${"x".repeat(200)}</body></html>`, {
        status: 200,
      });
    });

    try {
      const enRes = await resolveMediaStream({
        mediaType: "movie",
        tmdbId: "496450",
        imdbId: "tt10364034",
        section: "hollywood",
        lang: "en",
        season: 1,
        episode: 1,
      });
      expect(enRes.ok).toBe(true);
      expect(enRes.sources).toHaveLength(1);
      expect(enRes.sources?.[0]?.url).toContain("englishStream22");

      const frRes = await resolveMediaStream({
        mediaType: "movie",
        tmdbId: "496450",
        imdbId: "tt10364034",
        section: "hollywood",
        lang: "fr",
        season: 1,
        episode: 1,
      });
      const firstNonVfIndex = (frRes.embedFallbacks ?? []).findIndex(
        (fb) => !fb.label.includes("VF"),
      );
      const lastVfIndex = (frRes.embedFallbacks ?? []).reduce(
        (acc, fb, i) => (fb.label.includes("VF") ? i : acc),
        -1,
      );
      expect(lastVfIndex).toBeGreaterThan(0);
      expect(firstNonVfIndex).toBeGreaterThan(lastVfIndex);
      expect(frRes.hasFrenchAudio).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
