import { describe, expect, it, vi } from "vitest";
import { handleAniLastProxyRequest, rewriteHlsPlaylist } from "@/lib/stream/anilast-proxy";
import { canStreamSource } from "@/lib/stream/resolver";

describe("AniLast anime integration", () => {
  it("rewrites AniLast proxy paths and external segment URIs inside HLS playlists to local proxy routes", () => {
    const master = [
      "#EXTM3U",
      '#EXT-X-KEY:METHOD=AES-128,URI="https://cdn.example.com/key.bin"',
      "#EXT-X-STREAM-INF:BANDWIDTH=2300316,RESOLUTION=1920x1080",
      "/api/proxy/hls?url=https%3A%2F%2Fexample.com%2F1080.m3u8",
      "https://anilast.xyz/api/proxy/hls?url=https%3A%2F%2Fexample.com%2F720.m3u8",
      "seg-001.ts",
    ].join("\n");

    const rewritten = rewriteHlsPlaylist(master, "https://cdn.example.com/hls/master.m3u8");
    expect(rewritten).toContain("/api/anilast/hls?url=https%3A%2F%2Fexample.com%2F1080.m3u8");
    expect(rewritten).toContain("/api/anilast/hls?url=https%3A%2F%2Fexample.com%2F720.m3u8");
    expect(rewritten).toContain("/api/media/segment?token=");
    expect(rewritten).not.toContain("/api/proxy/hls");
    expect(rewritten).not.toContain("https://cdn.example.com/key.bin");
  });

  it("validates proxy paths and target URLs safely", async () => {
    const ignored = await handleAniLastProxyRequest(new Request("http://localhost:3000/anime"));
    expect(ignored).toBeNull();

    const wrongMethod = await handleAniLastProxyRequest(
      new Request("http://localhost:3000/api/anilast/hls?url=https://example.com/a.m3u8", {
        method: "POST",
      }),
    );
    expect(wrongMethod?.status).toBe(405);

    const invalidScheme = await handleAniLastProxyRequest(
      new Request("http://localhost:3000/api/anilast/hls?url=javascript:alert(1)"),
    );
    expect(invalidScheme?.status).toBe(400);

    const missingTarget = await handleAniLastProxyRequest(
      new Request("http://localhost:3000/api/anilast/subtitle"),
    );
    expect(missingTarget?.status).toBe(400);
  });

  it("enables native anime streaming/downloads without exposing anilast embed URLs", async () => {
    expect(canStreamSource("anilist")).toBe(true);
    const mod = await import("@/lib/stream/anilast.functions");
    expect("buildAniLastEmbedUrl" in mod).toBe(false);
  });

  it("validates image proxy parameters and restricts image hostnames", async () => {
    const missingParams = await handleAniLastProxyRequest(
      new Request("http://localhost:3000/api/anilast/image"),
    );
    expect(missingParams?.status).toBe(400);

    const disallowedHost = await handleAniLastProxyRequest(
      new Request("http://localhost:3000/api/anilast/image?url=https://127.0.0.1/secret.png"),
    );
    expect(disallowedHost?.status).toBe(400);

    const nonNumericId = await handleAniLastProxyRequest(
      new Request("http://localhost:3000/api/anilast/image?id=../etc/passwd"),
    );
    expect(nonNumericId?.status).toBe(400);
  });

  it("returns 502 JSON when upstream returns 503/HTML and builds anime embed fallbacks with AniList/MAL IDs", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("Service Unavailable", { status: 503 }));

    try {
      const res = await handleAniLastProxyRequest(
        new Request(
          "http://localhost:3000/api/anilast/hls?url=https%3A%2F%2Fexample.com%2Fep1.m3u8",
          {
            headers: { "cf-ray": "ray-xyz", "x-forwarded-for": "1.2.3.4" },
          },
        ),
      );
      expect(res?.status).toBe(502);
      const json = (await res?.json()) as {
        ok: boolean;
        upstreamStatus: number;
        blocked: boolean;
      };
      expect(json.ok).toBe(false);
      expect(json.upstreamStatus).toBe(503);
      expect(json.blocked).toBe(true);

      const sentHeaders = fetchSpy.mock.calls[0]?.[1]?.headers as Record<string, string>;
      expect(sentHeaders["cf-ray"]).toBeUndefined();
      expect(sentHeaders["x-forwarded-for"]).toBeUndefined();
      expect(sentHeaders["Referer"]).toBe("https://anilast.xyz/");
      expect(sentHeaders["Origin"]).toBe("https://anilast.xyz");
    } finally {
      fetchSpy.mockRestore();
    }

    const { buildAnimeEmbedFallbacks } = await import("@/lib/stream/anilast.functions");
    const embeds = buildAnimeEmbedFallbacks({
      anilistId: "21",
      malId: 21,
      episode: 12,
      audio: "sub",
    });
    const urls = embeds.map((e) => e.url);
    expect(urls).toContain("https://vidlink.pro/anime/21/12/sub");
    expect(urls).toContain("https://vidnest.fun/anime/21/12/sub");
    expect(urls).toContain("https://vidsrc.su/embed/anime/21/12/sub");
    expect(urls).toContain("https://megaplay.buzz/stream/mal/21/12/sub");
    expect(urls).toContain("https://vidcore.io/embed/anime/21/12");
    expect(urls.some((u) => u.includes("vidsrc.cc") || u.includes("vidsrc.icu"))).toBe(false);

    const dubEmbeds = buildAnimeEmbedFallbacks({
      anilistId: "21",
      malId: 21,
      episode: 12,
      audio: "dub",
    });
    expect(dubEmbeds.find((e) => e.label === "vidcore.io")?.url).toBe(
      "https://vidcore.io/embed/anime/21/12?dub=true",
    );
  });

  it("filters out 404, X-Frame-Options blocked, Cloudflare-challenged, and sandbox-blocked embed servers", async () => {
    const { filterAvailableEmbeds } = await import("@/lib/stream/embed-probe");
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 }))
      .mockResolvedValueOnce(
        new Response(`<html><body>${"x".repeat(200)}</body></html>`, {
          status: 200,
          headers: { "x-frame-options": "SAMEORIGIN" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          `<html><title>Just a moment...</title><body>${"x".repeat(200)}</body></html>`,
          {
            status: 200,
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          `<html><body><h4>Sandbox not allowed</h4><p>Remove sandbox from the iframe to play.</p>${"x".repeat(120)}</body></html>`,
          {
            status: 200,
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(`<html><title>Player</title><body>${"x".repeat(200)}</body></html>`, {
          status: 200,
        }),
      );

    try {
      const filtered = await filterAvailableEmbeds([
        { label: "dead", url: "https://dead.example/embed/1" },
        { label: "blocked-xfo", url: "https://xfo.example/embed/1" },
        { label: "cf-challenge", url: "https://cf.example/embed/1" },
        { label: "sandbox-blocked", url: "https://sbx.example/embed/1" },
        { label: "healthy", url: "https://healthy.example/embed/1" },
      ]);
      expect(filtered).toHaveLength(1);
      expect(filtered[0]).toEqual({
        label: "healthy",
        url: "https://healthy.example/embed/1",
        available: true,
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("routes French anime DUB (VF) via anime-sama instead of English dub and detects seasons cleanly", async () => {
    const { detectAnimeSeasonFromTitles, resolveAnimeSamaEmbeds } =
      await import("@/lib/stream/anime-fr");
    expect(detectAnimeSeasonFromTitles(["Attack on Titan Season 3"])).toBe(3);
    expect(detectAnimeSeasonFromTitles(["Jujutsu Kaisen 2nd Season"])).toBe(2);
    expect(detectAnimeSeasonFromTitles(["Demon Slayer"])).toBe(1);

    const catalogSearchHtml = `<a href="https://anime-sama.to/catalogue/naruto-shippuden/"><h3>Naruto Shippuden</h3></a>`;
    const catalogPageHtml = `<script>panneauAnime("Saison 1", "saison1/vostfr");</script>`;
    const episodePageHtml = `
      <script>
        var epsJeton = "tok_abc";
        var eps1 = ["lien:101", "lien:102"];
        var eps2 = ["lien:201", "lien:202"];
      </script>
    `;

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/template-php/defaut/fetch.php")) {
        return new Response(catalogSearchHtml, { status: 200 });
      }
      if (url === "https://anime-sama.to/catalogue/naruto-shippuden/") {
        return new Response(catalogPageHtml, { status: 200 });
      }
      if (url === "https://anime-sama.to/catalogue/naruto-shippuden/saison1/vf/") {
        return new Response(episodePageHtml, { status: 200 });
      }
      if (url.includes("/api/lien.php?j=tok_abc&l=102")) {
        return new Response(JSON.stringify({ u: "https://ansembed.net/e/vf102" }), {
          status: 200,
        });
      }
      if (url.includes("/api/lien.php?j=tok_abc&l=202")) {
        return new Response(JSON.stringify({ u: "https://deadmirror.example/e/vf202" }), {
          status: 200,
        });
      }
      if (url === "https://ansembed.net/e/vf102") {
        return new Response(
          `<html><title>VF Player</title><body>${"x".repeat(200)}</body></html>`,
          {
            status: 200,
          },
        );
      }
      if (url === "https://deadmirror.example/e/vf202") {
        return new Response("Not Found", { status: 404 });
      }
      return new Response("Unexpected", { status: 404 });
    });

    try {
      const vfEmbeds = await resolveAnimeSamaEmbeds({
        titles: ["Naruto: Shippuden"],
        episode: 2,
        variant: "vf",
      });
      expect(vfEmbeds).toEqual([
        {
          label: "VF · Lecteur 1",
          url: "https://ansembed.net/e/vf102",
          available: true,
        },
      ]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("falls back to English DUB + French subtitles when FR VF is unavailable, and ensures EN subs in EN SUB mode", async () => {
    const { resolveAnimeStream } = await import("@/lib/stream/anilast.server");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("graphql.anilist.co")) {
        return new Response(
          JSON.stringify({
            data: {
              Media: {
                idMal: 555,
                format: "TV",
                title: { english: "Sample Anime", romaji: "Sample Anime", native: "Sample" },
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("api.ani.zip/mappings")) {
        return new Response(JSON.stringify({ mappings: { imdb_id: "tt1234567" } }), {
          status: 200,
        });
      }
      if (url.includes("anime-sama.to")) {
        return new Response("Not Found", { status: 404 });
      }
      if (url.includes("/api/anime/stream/")) {
        return new Response(
          JSON.stringify({
            url: "/api/proxy/hls?url=https%3A%2F%2Fcdn.example.com%2Fdub%2Fmaster.m3u8",
            type: "hls",
            subtitles: [],
          }),
          { status: 200 },
        );
      }
      if (url.includes("opensubtitles-v3.strem.io")) {
        return new Response(
          JSON.stringify({
            subtitles: [
              { url: "https://subs.example.com/fr.srt", lang: "fre", label: "French" },
              { url: "https://subs.example.com/en-backup.srt", lang: "eng", label: "English" },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    try {
      const frFallback = await resolveAnimeStream({
        anilistId: "99991",
        malId: 555,
        episode: 1,
        audio: "dub",
        lang: "fr",
        title: "Sample Anime",
      });
      expect(frFallback.ok).toBe(true);
      expect(frFallback.isFrenchAudio).toBe(false);
      expect(frFallback.dubFallbackToEnglish).toBe(true);
      expect(frFallback.hasFrenchSubtitles).toBe(true);
      expect(frFallback.subtitles[0]?.lang.toLowerCase()).toMatch(/fr/);

      const enSub = await resolveAnimeStream({
        anilistId: "99991",
        malId: 555,
        episode: 1,
        audio: "sub",
        lang: "en",
        title: "Sample Anime",
      });
      expect(enSub.ok).toBe(true);
      expect(enSub.subtitles.some((s) => /^(en|eng)\b/i.test(s.lang))).toBe(true);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("streams disguised MPEG-TS segments (.html/.css/.js and 252-byte PNG prefixed) as video/mp2t while blocking real HTML challenges", async () => {
    const { handleMediaProxyRequest, signMediaProxyUrl } = await import("@/lib/stream/media-proxy");

    const tsBytes = new Uint8Array(600);
    tsBytes[0] = 0x47;
    tsBytes[1] = 0x40;
    tsBytes[2] = 0x00;
    tsBytes[3] = 0x11;

    const pngPrefixed = new Uint8Array(600);
    pngPrefixed[0] = 0x89;
    pngPrefixed[1] = 0x50;
    pngPrefixed[2] = 0x4e;
    pngPrefixed[3] = 0x47;
    pngPrefixed[252] = 0x47;
    pngPrefixed[253] = 0x40;

    const segHtmlUrl = signMediaProxyUrl(
      "https://shadowcdn.lol/hls/seg-2.html",
      "https://megaplay.buzz/",
    );
    const segPngUrl = signMediaProxyUrl(
      "https://cdn.example.net/seg-3.png",
      "https://megaplay.buzz/",
    );
    const segChallengeUrl = signMediaProxyUrl(
      "https://shadowcdn.lol/hls/seg-4.html",
      "https://megaplay.buzz/",
    );

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(tsBytes, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(pngPrefixed, {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
      )
      .mockResolvedValueOnce(
        new Response("<!DOCTYPE html><html><title>Just a moment...</title></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
      );

    try {
      const resHtmlTs = await handleMediaProxyRequest(
        new Request(`http://localhost:3000${segHtmlUrl}`),
      );
      expect(resHtmlTs?.status).toBe(200);
      expect(resHtmlTs?.headers.get("content-type")).toBe("video/mp2t");
      const outHtmlTs = new Uint8Array(await resHtmlTs!.arrayBuffer());
      expect(outHtmlTs.byteLength).toBe(600);
      expect(outHtmlTs[0]).toBe(0x47);

      const resPngStripped = await handleMediaProxyRequest(
        new Request(`http://localhost:3000${segPngUrl}`),
      );
      expect(resPngStripped?.status).toBe(200);
      expect(resPngStripped?.headers.get("content-type")).toBe("video/mp2t");
      const outStripped = new Uint8Array(await resPngStripped!.arrayBuffer());
      expect(outStripped.byteLength).toBe(600 - 252);
      expect(outStripped[0]).toBe(0x47);

      const resChallenge = await handleMediaProxyRequest(
        new Request(`http://localhost:3000${segChallengeUrl}`),
      );
      expect(resChallenge?.status).toBe(502);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("proxies disguised /api/anilast/hls binary segments (.jpg/.js/.html) without corrupting binary payloads and probes MegaPlay with anilast Referer", async () => {
    const rawTs = new Uint8Array([0x47, 0x40, 0x00, 0x10, 0xff, 0xfe]);
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(rawTs, {
          status: 200,
          headers: { "content-type": "application/javascript" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(`<html><title>Player</title><body>${"x".repeat(200)}</body></html>`, {
          status: 200,
        }),
      );

    try {
      const segRes = await handleAniLastProxyRequest(
        new Request(
          "http://localhost:3000/api/anilast/hls?url=https%3A%2F%2Fcdn.example.com%2Fseg-1.js",
        ),
      );
      expect(segRes?.status).toBe(200);
      expect(segRes?.headers.get("content-type")).toBe("video/mp2t");
      const bytes = new Uint8Array(await segRes!.arrayBuffer());
      expect(Array.from(bytes)).toEqual(Array.from(rawTs));

      const { probeSingleEmbed } = await import("@/lib/stream/embed-probe");
      const ok = await probeSingleEmbed("https://megaplay.buzz/stream/mal/34572/3/sub");
      expect(ok).toBe(true);
      const sentHeaders = fetchSpy.mock.calls[1]?.[1]?.headers as Record<string, string>;
      expect(sentHeaders["Referer"]).toBe("https://anilast.xyz/");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("rewrites /api/proxy/subtitle URLs to /api/anilast/subtitle, deduplicates identical upstream tracks, and normalizes image/jpeg TS segments", async () => {
    const crypto = await import("node:crypto");
    const { resolveAnimeStream } = await import("@/lib/stream/anilast.server");
    const { handleMediaProxyRequest, signMediaProxyUrl } = await import("@/lib/stream/media-proxy");

    const key = Buffer.alloc(32, 0);
    Buffer.from("i?LMTAx0Q6,:}50U", "utf8").copy(key);
    const iv = Buffer.alloc(16, 0);
    Buffer.from("W0;27ToaUpl_P%'c", "utf8").copy(iv);
    const cipher = crypto.createCipheriv("aes-256-cbc", key, iv);
    const encPayload = Buffer.concat([
      cipher.update(JSON.stringify({ file: "https://cdn.example.net/bc/ep3/master.m3u8" }), "utf8"),
      cipher.final(),
    ]).toString("base64url");

    const jpegTsBytes = new Uint8Array(600);
    jpegTsBytes[0] = 0x47;
    jpegTsBytes[1] = 0x40;
    jpegTsBytes[2] = 0x00;
    jpegTsBytes[3] = 0x11;
    const segJpegUrl = signMediaProxyUrl(
      "https://cdn.example.net/seg-3.jpg",
      "https://megaplay.buzz/",
    );

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("api.ani.zip") || url.includes("arm.haglund.dev")) {
        return new Response(JSON.stringify({ mappings: { mal_id: 34572, imdb_id: "tt7441658" } }), {
          status: 200,
        });
      }
      if (url.includes("anilast.xyz/api/anime/stream/34572/3")) {
        return new Response(
          JSON.stringify({
            provider: "aniwaves",
            type: "hls",
            url: "/api/proxy/hls?url=https%3A%2F%2Fbackup.example.net%2F720p%2Fplaylist.m3u8",
            subtitles: [
              {
                url: "/api/proxy/subtitle?url=https%3A%2F%2Fsubs.example.net%2Fshared-en.vtt",
                lang: "en",
                label: "English (AniLast)",
              },
              {
                url: "/api/proxy/subtitle?url=https%3A%2F%2Fsubs.example.net%2Fes-only.vtt",
                lang: "es",
                label: "Spanish",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === "https://megaplay.buzz/stream/mal/34572/3/sub") {
        return new Response(
          `<html><title>File 777333</title><div id="megaplay-player" data-id="777333"></div><script>const settings = { type: "sub" };</script></html>`,
          { status: 200 },
        );
      }
      if (url.startsWith("https://megaplay.buzz/stream/getSources?id=777333")) {
        return new Response(
          JSON.stringify({
            enc: encPayload,
            tracks: [
              {
                file: "https://subs.example.net/shared-en.vtt",
                label: "English",
                kind: "captions",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("https://cdn.example.net/bc/ep3/master.m3u8")) {
        return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000\n1080.m3u8\n", {
          status: 200,
        });
      }
      if (url === "https://cdn.example.net/seg-3.jpg") {
        return new Response(jpegTsBytes, {
          status: 200,
          headers: { "content-type": "image/jpeg" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    try {
      const resolved = await resolveAnimeStream({
        anilistId: "97940",
        malId: 34572,
        episode: 3,
        audio: "sub",
        lang: "en",
        title: "Black Clover",
      });
      expect(resolved.ok).toBe(true);
      expect(resolved.subtitles.some((s) => s.url.startsWith("/api/proxy/subtitle"))).toBe(false);
      // MegaPlay /api/media/sub track is kept and deduplicated with AniLast's identical upstream URL
      const englishTracks = resolved.subtitles.filter((s) => s.lang === "en");
      expect(englishTracks).toHaveLength(1);
      expect(englishTracks[0]?.url).toContain("/api/media/sub?token=");
      // AniLast's Spanish track is rewritten to /api/anilast/subtitle
      const spanishTrack = resolved.subtitles.find((s) => s.lang === "es");
      expect(spanishTrack?.url).toBe(
        "/api/anilast/subtitle?url=https%3A%2F%2Fsubs.example.net%2Fes-only.vtt",
      );

      const segRes = await handleMediaProxyRequest(
        new Request(`http://localhost:3000${segJpegUrl}`),
      );
      expect(segRes?.status).toBe(200);
      expect(segRes?.headers.get("content-type")).toBe("video/mp2t");
      const outBytes = new Uint8Array(await segRes!.arrayBuffer());
      expect(outBytes[0]).toBe(0x47);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("preserves HTTP 429 + Retry-After in proxies and recovers cleanly across rate-limited HLS segment downloads", async () => {
    const { handleMediaProxyRequest, signMediaProxyUrl } = await import("@/lib/stream/media-proxy");
    const { downloadStream } = await import("@/lib/download/downloader");

    const signedSeg = signMediaProxyUrl(
      "https://cdn.example.net/seg-1.jpg",
      "https://megaplay.buzz/",
    );
    const tsBytes = new Uint8Array([0x47, 0x40, 0x00, 0x11]);
    let segCalls = 0;

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      const decoded = decodeURIComponent(url);
      if (url === "https://cdn.example.net/seg-1.jpg") {
        return new Response("Rate Limited", { status: 429, headers: { "retry-after": "2" } });
      }
      if (url.startsWith("/api/proxy-download") && decoded.includes("dl.example.net/master.m3u8")) {
        return new Response("#EXTM3U\n#EXTINF:4.0,\nseg1.ts\n#EXT-X-ENDLIST\n", { status: 200 });
      }
      if (url.startsWith("/api/proxy-download") && decoded.includes("dl.example.net/seg1.ts")) {
        segCalls++;
        if (segCalls === 1) {
          return new Response("Too Many Requests", {
            status: 429,
            headers: { "retry-after": "0" },
          });
        }
        return new Response(tsBytes, { status: 200, headers: { "content-type": "video/mp2t" } });
      }
      return new Response("Not Found", { status: 404 });
    });

    try {
      const proxyRes = await handleMediaProxyRequest(
        new Request(`http://localhost:3000${signedSeg}`),
      );
      expect(proxyRes?.status).toBe(429);
      expect(proxyRes?.headers.get("retry-after")).toBe("2");

      const downloaded = await downloadStream(
        {
          url: "https://dl.example.net/master.m3u8",
          type: "hls",
          provider: "SHADOW Stream",
          isDemo: false,
        },
        {
          filename: "Black_Clover_E3_SUB",
          skipSaveFile: true,
        },
      );
      expect(segCalls).toBe(2);
      expect(downloaded.ext).toBe("ts");
      expect(downloaded.blob.size).toBe(4);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("sniffs disguised extensionless HLS playlists, strips arbitrary-offset MPEG-TS prefixes, validates tokens without env secrets, and binds per-server subtitles", async () => {
    const { handleMediaProxyRequest, signMediaProxyUrl, verifyMediaProxyToken } =
      await import("@/lib/stream/media-proxy");
    const { resolveAnimeStream } = await import("@/lib/stream/anilast.server");

    // 1. Deterministic HMAC secret verification even when env secrets are unset
    const signed = signMediaProxyUrl(
      "https://cdn.example.net/stream/720/playlist",
      "https://megaplay.buzz/",
    );
    const token = decodeURIComponent(signed.split("token=")[1]!);
    expect(verifyMediaProxyToken(token)?.u).toBe("https://cdn.example.net/stream/720/playlist");

    // 2. Arbitrary 64-byte prefix + 3 MPEG-TS sync bytes (0x47 every 188 bytes)
    const offset = 64;
    const customPrefixTs = new Uint8Array(offset + 564);
    customPrefixTs[0] = 0xaa;
    customPrefixTs[offset] = 0x47;
    customPrefixTs[offset + 188] = 0x47;
    customPrefixTs[offset + 376] = 0x47;
    const signedOffsetSeg = signMediaProxyUrl(
      "https://cdn.example.net/seg-offset.bin",
      "https://megaplay.buzz/",
    );

    const disguisedVariant = [
      "#EXTM3U",
      "#EXT-X-TARGETDURATION:4",
      "#EXTINF:4.0,",
      "chunk-01.png",
      "#EXT-X-ENDLIST",
    ].join("\n");

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://cdn.example.net/stream/720/playlist") {
        return new Response(disguisedVariant, {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        });
      }
      if (url === "https://cdn.example.net/seg-offset.bin") {
        return new Response(customPrefixTs, {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        });
      }
      if (
        url ===
        "https://anilast.xyz/api/proxy/hls?url=https%3A%2F%2Fcdn.example.net%2Fanilast-variant"
      ) {
        return new Response(disguisedVariant, {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        });
      }
      if (url.includes("api.ani.zip") || url.includes("arm.haglund.dev")) {
        return new Response(JSON.stringify({ mappings: { mal_id: 34572 } }), { status: 200 });
      }
      if (url === "https://megaplay.buzz/stream/mal/34572/5/sub") {
        return new Response(
          `<html><div data-id="555001"></div><script>const settings = { type: "sub" };</script></html>`,
          { status: 200 },
        );
      }
      if (url.startsWith("https://megaplay.buzz/stream/getSources?id=555001")) {
        return new Response(
          JSON.stringify({
            sources: { file: "https://cdn.example.net/mp-ep5/master.m3u8" },
            tracks: [
              {
                file: "https://subs.example.net/megaplay-en.vtt",
                label: "English (MP)",
                kind: "captions",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("https://cdn.example.net/mp-ep5/master.m3u8")) {
        return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:10\n", { status: 200 });
      }
      if (url.includes("anilast.xyz/api/anime/stream/")) {
        return new Response(
          JSON.stringify({
            provider: "backup-cdn",
            type: "hls",
            url: "/api/proxy/hls?url=https%3A%2F%2Fbackup.example.net%2Fep5.m3u8",
            subtitles: [
              {
                url: "/api/proxy/subtitle?url=https%3A%2F%2Fsubs.example.net%2Fbackup-en.vtt",
                lang: "en",
                label: "English (Backup)",
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    try {
      const playlistRes = await handleMediaProxyRequest(
        new Request(`http://localhost:3000${signed}`),
      );
      expect(playlistRes?.status).toBe(200);
      expect(playlistRes?.headers.get("content-type")).toContain("mpegurl");
      const rewrittenPlaylist = await playlistRes!.text();
      expect(rewrittenPlaylist).toContain("/api/media/segment?token=");
      expect(rewrittenPlaylist).not.toContain("\nchunk-01.png");

      const anilastRes = await handleAniLastProxyRequest(
        new Request(
          "http://localhost:3000/api/anilast/hls?url=https%3A%2F%2Fcdn.example.net%2Fanilast-variant",
        ),
      );
      expect(anilastRes?.status).toBe(200);
      expect(anilastRes?.headers.get("content-type")).toContain("mpegurl");
      const rewrittenAniLast = await anilastRes!.text();
      expect(rewrittenAniLast).toContain("/api/media/segment?token=");

      const strippedRes = await handleMediaProxyRequest(
        new Request(`http://localhost:3000${signedOffsetSeg}`),
      );
      expect(strippedRes?.status).toBe(200);
      expect(strippedRes?.headers.get("content-type")).toBe("video/mp2t");
      const outTs = new Uint8Array(await strippedRes!.arrayBuffer());
      expect(outTs.byteLength).toBe(564);
      expect(outTs[0]).toBe(0x47);
      expect(outTs[188]).toBe(0x47);

      const anime = await resolveAnimeStream({
        anilistId: "97940",
        malId: 34572,
        episode: 5,
        audio: "sub",
        lang: "en",
        title: "Black Clover",
      });
      expect(anime.ok).toBe(true);
      expect(anime.sources?.length).toBeGreaterThanOrEqual(2);
      expect(anime.sources?.[0]?.subtitles?.[0]?.label).toBe("English (MP)");
      expect(anime.sources?.[1]?.subtitles?.[0]?.label).toBe("English (Backup)");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("converts ASS subtitles via /api/anilast/subtitle, shifts parseVtt X-TIMESTAMP-MAP cues, and strips disguised /api/anilast/hls TS prefixes", async () => {
    const { parseVtt } = await import("@/lib/player/subtitles");

    const assPayload = [
      "[Script Info]",
      "Title: Sample",
      "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      "Dialogue: 0,0:00:01,50,0:00:04,00,Default,,0,0,0,,{\\i1}Hello\\NWorld{\\i0}",
    ].join("\n");

    const vttWithOffset = [
      "WEBVTT",
      "X-TIMESTAMP-MAP=MPEGTS:0,LOCAL:00:00:10.000",
      "",
      "00:00:02.000 --> 00:00:05.000",
      "Synced Line",
    ].join("\n");

    const prefixedTs = new Uint8Array(64 + 188 * 3);
    prefixedTs[0] = 0x89;
    prefixedTs[64] = 0x47;
    prefixedTs[64 + 188] = 0x47;
    prefixedTs[64 + 376] = 0x47;

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(assPayload, { status: 200, headers: { "content-type": "text/plain" } }),
      )
      .mockResolvedValueOnce(
        new Response(prefixedTs, {
          status: 200,
          headers: { "content-type": "image/png", "content-length": String(prefixedTs.byteLength) },
        }),
      );

    try {
      const subRes = await handleAniLastProxyRequest(
        new Request(
          "http://localhost:3000/api/anilast/subtitle?url=https%3A%2F%2Fsubs.example.net%2Fep1.ass",
        ),
      );
      expect(subRes?.status).toBe(200);
      expect(subRes?.headers.get("content-type")).toContain("text/vtt");
      const subText = await subRes!.text();
      expect(subText).toMatch(/^WEBVTT/);
      expect(subText).toContain("00:00:01.500");
      expect(subText).toContain("Hello\nWorld");

      const hlsRes = await handleAniLastProxyRequest(
        new Request(
          "http://localhost:3000/api/anilast/hls?url=https%3A%2F%2Fcdn.example.net%2Fseg.png",
        ),
      );
      expect(hlsRes?.status).toBe(200);
      expect(hlsRes?.headers.get("content-type")).toBe("video/mp2t");
      expect(hlsRes?.headers.get("content-length")).toBeNull();
      const outBytes = new Uint8Array(await hlsRes!.arrayBuffer());
      expect(outBytes.byteLength).toBe(188 * 3);
      expect(outBytes[0]).toBe(0x47);
    } finally {
      fetchSpy.mockRestore();
    }

    const cues = parseVtt(vttWithOffset);
    expect(cues).toHaveLength(1);
    expect(cues[0]?.start).toBeCloseTo(12, 2);
    expect(cues[0]?.end).toBeCloseTo(15, 2);
    expect(cues[0]?.text).toBe("Synced Line");
  });
});
