import { afterEach, describe, expect, it, vi } from "vitest";
import { searchLiveMediaCatalog } from "@/lib/catalog/live-catalog";
import { resolveAnimeStream } from "@/lib/stream/anilast.server";
import { extractDirectStreamsFromEmbeds, resolveAnimeSamaEmbeds } from "@/lib/stream/anime-fr";
import { resolveMediaStream } from "@/lib/stream/media.functions";

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

describe("French Anime Servers, Subtitle Matching, and French Movie Discovery & Playback", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("matches Anime-Sama entries via subtitle aliases, HTML entities, /vf1 panels, and Cloudflare-challenged hosts", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("anime-sama.to/template-php/defaut/fetch.php")) {
        return new Response(
          [
            `<a href="https://anime-sama.to/catalogue/les-carnets-de-l-apothicaire/">
              <h3 class="asn-search-result-title">Les Carnets de l&#039;Apothicaire</h3>
              <p class="asn-search-result-subtitle">Kusuriya no Hitorigoto, The Apothecary Diaries</p>
            </a>`,
            `<a href="https://anime-sama.to/catalogue/shingeki-no-kyojin-junior-high/">
              <h3 class="asn-search-result-title">Attack on Titan: Junior High</h3>
              <p class="asn-search-result-subtitle">Shingeki! Kyojin Chuugakkou</p>
            </a>`,
            `<a href="https://anime-sama.to/catalogue/shingeki-no-kyojin/">
              <h3 class="asn-search-result-title">Shingeki no Kyojin</h3>
              <p class="asn-search-result-subtitle">Attack on Titan, L&#039;Attaque des Titans</p>
            </a>`,
            `<a href="https://anime-sama.to/catalogue/dandadan/">
              <h3 class="asn-search-result-title">Dandadan</h3>
              <p class="asn-search-result-subtitle">DAN DA DAN</p>
            </a>`,
          ].join("\n"),
          { status: 200 },
        );
      }

      if (url.endsWith("/catalogue/les-carnets-de-l-apothicaire/")) {
        return new Response(`<script>panneauAnime("Saison 1", "saison1/vostfr");</script>`, {
          status: 200,
        });
      }
      if (url.endsWith("/catalogue/les-carnets-de-l-apothicaire/saison1/vostfr/")) {
        return new Response(
          `<script>var eps1 = ["https://vk.com/video_ext.php?oid=1&id=2&hash=abc"];</script>`,
          { status: 200 },
        );
      }

      if (url.endsWith("/catalogue/shingeki-no-kyojin/")) {
        return new Response(`<script>panneauAnime("Saison 1", "saison1/vostfr");</script>`, {
          status: 200,
        });
      }
      if (url.endsWith("/catalogue/shingeki-no-kyojin/saison1/vostfr/")) {
        return new Response(`<script>var eps1 = ["https://ansembed.net/e/aot-s1-e1"];</script>`, {
          status: 200,
        });
      }

      if (url.endsWith("/catalogue/dandadan/")) {
        return new Response(`<script>panneauAnime("Saison 1", "saison1/vostfr");</script>`, {
          status: 200,
        });
      }
      // /saison1/vf returns 404 while /saison1/vf1 succeeds — real live behavior on Anime-Sama!
      if (url.endsWith("/catalogue/dandadan/saison1/vf/")) {
        return new Response("Not Found", { status: 404 });
      }
      if (url.endsWith("/catalogue/dandadan/saison1/vf1/")) {
        return new Response(
          `<script>var eps1 = ["https://vidmoly.net/embed-dandadan-vf1.html"];</script>`,
          { status: 200 },
        );
      }

      // Cloudflare 403 challenge on known streaming host should remain playable in browser iframe
      if (url.includes("vk.com/video_ext.php") || url.includes("vidmoly.net/embed-dandadan-vf1")) {
        return new Response("Just a moment... cf-ray", {
          status: 403,
          headers: { server: "cloudflare" },
        });
      }
      if (url.includes("ansembed.net/e/aot-s1-e1")) {
        return new Response(`<html><body><div id="p"></div>${"x".repeat(160)}</body></html>`, {
          status: 200,
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const apothecary = await resolveAnimeSamaEmbeds({
      titles: ["The Apothecary Diaries"],
      episode: 1,
      variant: "vostfr",
    });
    expect(apothecary.length).toBeGreaterThan(0);
    expect(apothecary[0]?.available).toBe(true);
    expect(apothecary[0]?.url).toContain("vk.com/video_ext.php");

    const aot = await resolveAnimeSamaEmbeds({
      titles: ["Attack on Titan"],
      episode: 1,
      variant: "vostfr",
    });
    expect(aot[0]?.url).toContain("ansembed.net/e/aot-s1-e1");

    const dandadanVf = await resolveAnimeSamaEmbeds({
      titles: ["Dandadan"],
      episode: 1,
      variant: "vf",
    });
    expect(dandadanVf.some((e) => e.url.includes("vidmoly.net/embed-dandadan-vf1"))).toBe(true);
    expect(dandadanVf[0]?.available).toBe(true);
  });

  it("unpacks Dean Edwards p,a,c,k,e,d embed scripts (uqload.vc) to direct HLS/MP4 without eval", async () => {
    // Packed form of: sources:[{file:"https://cdn.example.net/master.m3u8"}]
    const packedHtml = `<script>eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+c.toString(a)+'\\\\b','g'),k[c]);return p}('0:[{1:"2://3.4.5/6.7"}]',8,8,'sources|file|https|cdn|example|net|master|m3u8'.split('|'),0,{}))</script>`;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url === "https://uqload.vc/embed-packed123.html") {
        return new Response(packedHtml, { status: 200 });
      }
      if (url === "https://cdn.example.net/master.m3u8") {
        return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1500000\n720.m3u8\n", {
          status: 200,
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const streams = await extractDirectStreamsFromEmbeds(
      [{ label: "VF · Lecteur 1", url: "https://uqload.vc/embed-packed123.html", available: true }],
      { langLabel: "VF", streamLang: "fr", serverId: "anime-sama", provider: "Anime-Sama" },
    );

    expect(streams).toHaveLength(1);
    expect(streams[0]?.type).toBe("hls");
    expect(streams[0]?.url).toContain("/api/media/segment?token=");
    expect(streams[0]?.lang).toBe("fr");
  });

  it("resolves Dan Da Dan: First Encounter in French VF with active Serveur 1 and backup French servers", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = requestUrl(input);
      if (url.includes("api.ani.zip/mappings")) {
        return new Response(
          JSON.stringify({
            titles: { fr: "DAN DA DAN : First Encounter", en: "DAN DA DAN: First Encounter" },
            mappings: { mal_id: 59553, type: "MOVIE" },
          }),
          { status: 200 },
        );
      }
      if (url.includes("anime-sama.to/template-php/defaut/fetch.php")) {
        const body = typeof init?.body === "string" ? init.body : "";
        if (body.toLowerCase().includes("dan") || url.includes("anime-sama")) {
          return new Response(
            `<a href="https://anime-sama.to/catalogue/dandadan/">
              <h3>Dandadan</h3>
              <p class="asn-search-result-subtitle">DAN DA DAN</p>
            </a>`,
            { status: 200 },
          );
        }
      }
      if (url.endsWith("/catalogue/dandadan/")) {
        return new Response(`<script>panneauAnime("Saison 1", "saison1/vostfr");</script>`, {
          status: 200,
        });
      }
      if (url.endsWith("/catalogue/dandadan/saison1/vf1/")) {
        return new Response(
          `<script>var eps1 = ["https://ansembed.net/e/dandadan-vf-1", "https://sendvid.com/embed/ddvf2"];</script>`,
          { status: 200 },
        );
      }
      if (url.includes("ansembed.net/e/dandadan-vf-1")) {
        return new Response(
          `<script>var src="https://cdn.example.fr/dandadan-ep1-vf.m3u8";</script>`.padEnd(
            200,
            " ",
          ),
          { status: 200 },
        );
      }
      if (url.includes("sendvid.com/embed/ddvf2")) {
        return new Response(
          `<video><source src="https://cdn.example.fr/dandadan-ep1-vf.mp4"></video>`.padEnd(
            200,
            " ",
          ),
          { status: 200 },
        );
      }
      if (url === "https://cdn.example.fr/dandadan-ep1-vf.m3u8") {
        return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1200000\n720.m3u8\n", {
          status: 200,
        });
      }
      if (url === "https://cdn.example.fr/dandadan-ep1-vf.mp4") {
        return new Response(null, { status: 200, headers: { "content-type": "video/mp4" } });
      }
      return new Response("Not Found", { status: 404 });
    });

    const vfRes = await resolveAnimeStream({
      anilistId: "181515",
      episode: 1,
      audio: "dub",
      lang: "fr",
      isMovie: true,
      title: "DAN DA DAN: First Encounter",
    });

    expect(vfRes.ok).toBe(true);
    expect(vfRes.isFrenchAudio).toBe(true);
    expect(vfRes.dubNotAvailable).toBeFalsy();
    expect(vfRes.servers?.[0]?.id).toBe("server-1");
    expect(vfRes.servers?.[0]?.available).toBe(true);
    expect(vfRes.servers?.[1]?.id).toBe("anime-sama");
    expect(vfRes.servers?.[1]?.available).toBe(true);
    expect(vfRes.servers?.every((s) => s.available)).toBe(true);
  });

  it("hydrates TMDB IDs & extracts French VF movie streams via frembed.rest for IMDb-only movies", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("frembed.rest/api/films?id=tt1675434&idType=imdb")) {
        return new Response(
          JSON.stringify({
            tmdb: "77338",
            title_vf: "Intouchables",
            has_vf: true,
            link1: "/api/stream?hash=movie1",
            link1vostfr: "/api/stream?hash=movie1vost",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://frembed.rest/api/stream?hash=movie1") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://uqload.vc/embed-intouchables.html" },
        });
      }
      if (url === "https://frembed.rest/api/stream?hash=movie1vost") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://playmogo.com/e/intouchables-vost" },
        });
      }
      if (url === "https://uqload.vc/embed-intouchables.html") {
        return new Response(
          `<script>sources:["https://cdn.example.fr/intouchables-vf.mp4"]</script>`,
          { status: 200 },
        );
      }
      if (url === "https://cdn.example.fr/intouchables-vf.mp4") {
        return new Response(null, { status: 200, headers: { "content-type": "video/mp4" } });
      }
      if (url.includes("bingeapi.st") || url.includes("frembed.one")) {
        return new Response(
          `<html><body><iframe src="p"></iframe>${"x".repeat(160)}</body></html>`,
          {
            status: 200,
          },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const movieRes = await resolveMediaStream({
      mediaType: "movie",
      imdbId: "tt1675434",
      lang: "fr",
      season: 1,
      episode: 1,
    });

    expect(movieRes.ok).toBe(true);
    expect(movieRes.hasFrenchAudio).toBe(true);
    expect(movieRes.sources?.[0]?.lang).toBe("fr");
    expect(
      movieRes.embedFallbacks?.some((e) => e.url.includes("frembed.one/api/film.php?id=77338")),
    ).toBe(true);
    expect(
      movieRes.embedFallbacks?.some((e) => e.url.includes("uqload.vc/embed-intouchables.html")),
    ).toBe(true);
  });

  it("finds French movies via French titles using Wikidata French search in searchLiveMediaCatalog", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("wikidata.org/w/api.php?action=wbsearchentities")) {
        return new Response(
          JSON.stringify({
            search: [{ id: "Q120987654" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("wikidata.org/w/api.php?action=wbgetentities")) {
        return new Response(
          JSON.stringify({
            entities: {
              Q120987654: {
                labels: {
                  fr: { value: "Chasse gardée" },
                  en: { value: "Open Season" },
                },
                claims: {
                  P31: [{ mainsnak: { datavalue: { value: { id: "Q11424" } } } }],
                  P345: [{ mainsnak: { datavalue: { value: "tt9115752" } } }],
                  P4947: [{ mainsnak: { datavalue: { value: "1058694" } } }],
                  P577: [{ mainsnak: { datavalue: { value: { time: "+2023-12-20T00:00:00Z" } } } }],
                },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ metas: [], d: [] }), { status: 200 });
    });

    const results = await searchLiveMediaCatalog("Chasse gardée", "fr");
    expect(results).toHaveLength(1);
    expect(results[0]?.imdbId).toBe("tt9115752");
    expect(results[0]?.tmdbId).toBe("1058694");
    expect(results[0]?.title).toBe("Chasse gardée");
    expect(results[0]?.englishTitle).toBe("Open Season");
    expect(results[0]?.synonyms).toContain("Open Season");
  });

  it("demotes HTTP 429 rate-limited bingeapi.st below HTTP 200 players and never returns nontongo.win", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("bingeapi.st")) {
        return new Response("Rate limited", {
          status: 429,
          headers: { server: "cloudflare", "cf-ray": "999abc-CDG" },
        });
      }
      if (url.includes("primesrc.me") || url.includes("vidsrc.to") || url.includes("vidlink.pro")) {
        return new Response(
          `<html><body><iframe src="https://cdn.example.com/e"></iframe>${"a".repeat(200)}</body></html>`,
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const res = await resolveMediaStream({
      mediaType: "movie",
      imdbId: "tt15239678",
      tmdbId: "693134",
      lang: "en",
      season: 1,
      episode: 1,
    });

    expect(res.embedUrl).toBe("https://primesrc.me/embed/movie?tmdb=693134");
    expect(res.embedFallbacks?.[0]?.label).toBe("primesrc.me");
    expect(res.embedFallbacks?.[0]?.available).toBe(true);
    const bingeEntry = res.embedFallbacks?.find((e) => e.label === "bingeapi.st");
    expect(bingeEntry?.available).toBe(false);
    expect(res.embedFallbacks?.some((e) => e.url.includes("nontongo"))).toBe(false);
    expect(res.embedFallbacks?.some((e) => e.label === "vidsrc.to" && e.available)).toBe(true);
  });

  it("filters Big Buck Bunny decoy videos during embed extraction and fixes french-anime.com VF vs VOSTFR matching", async () => {
    const { extractDirectStreamsFromEmbeds, resolveFrenchAnimeSiteEmbeds } =
      await import("@/lib/stream/anime-fr");

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url === "https://loritrainingstate.com/e/dandadan-ep1") {
        return new Response(
          `<video src="https://test-videos.co.uk/vids/bigbuckbunny/mp4/av1/1080/Big_Buck_Bunny_1080_10s_5MB.mp4"></video>
           <script>sources:[{file:"https://cdn.example.fr/real-dandadan.m3u8"}]</script>`,
          { status: 200 },
        );
      }
      if (url === "https://cdn.example.fr/real-dandadan.m3u8") {
        return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1200000\nseg.m3u8\n", {
          status: 200,
        });
      }
      if (url === "https://french-anime.com/") {
        return new Response(
          `<a href="https://french-anime.com/animes-vostfr/501-solo-leveling.html">Solo Leveling VOSTFR</a>`,
          { status: 200 },
        );
      }
      if (url === "https://french-anime.com/animes-vostfr/501-solo-leveling.html") {
        return new Response(`<div class="eps">1!https://sibnet.ru/shell.php?videoid=987654</div>`, {
          status: 200,
        });
      }
      if (url.includes("sibnet.ru/shell.php")) {
        return new Response(`<html><body><video></video>${"s".repeat(160)}</body></html>`, {
          status: 200,
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const extracted = await extractDirectStreamsFromEmbeds(
      [{ label: "VOSTFR · Lecteur 1", url: "https://loritrainingstate.com/e/dandadan-ep1" }],
      { langLabel: "VOSTFR", streamLang: "ja", serverId: "anime-sama", provider: "Anime-Sama" },
    );
    expect(extracted).toHaveLength(1);
    const extractedTok =
      new URL(`https://local.test${extracted[0]?.url}`).searchParams.get("token") ?? "";
    const extractedUp =
      (
        JSON.parse(Buffer.from(extractedTok.split(".")[0] ?? "", "base64url").toString("utf8")) as {
          u?: string;
        }
      ).u ?? "";
    expect(extractedUp).toContain("real-dandadan");
    expect(extractedUp).not.toContain("Big_Buck_Bunny");

    const vfSearchOnVostfrOnly = await resolveFrenchAnimeSiteEmbeds({
      titles: ["Solo Leveling"],
      episode: 1,
      variant: "vf",
    });
    expect(vfSearchOnVostfrOnly).toEqual([]);

    const vostfrSearch = await resolveFrenchAnimeSiteEmbeds({
      titles: ["Solo Leveling"],
      episode: 1,
      variant: "vostfr",
    });
    expect(vostfrSearch).toHaveLength(1);
    expect(vostfrSearch[0]?.url).toContain("sibnet.ru");
  });

  it("propagates French subtitles onto Serveur 1 and skips un-subtitled Serveur 1 when genuine Anime-Sama VOSTFR exists", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("api.ani.zip/mappings")) {
        return new Response(
          JSON.stringify({ mappings: { imdb_id: "tt1234567", mal_id: 999123 } }),
          { status: 200 },
        );
      }
      if (url.includes("anilast.xyz/api/anime/stream/")) {
        return new Response(
          JSON.stringify({
            provider: "anikoto",
            type: "hls",
            url: "https://fetch.nexabloom.top/en-only/master.m3u8",
            subtitles: [
              { url: "https://subs.example.com/en-only.vtt", lang: "en", label: "English" },
            ],
          }),
          { status: 200 },
        );
      }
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
      if (url === "https://anime-sama.to/catalogue/frieren/saison1/vostfr/") {
        return new Response(
          `<script>var eps1 = ["https://video.sibnet.ru/shell.php?videoid=777111"];</script>`,
          { status: 200 },
        );
      }
      if (url.includes("video.sibnet.ru/shell.php?videoid=777111")) {
        return new Response(
          `<script>player.src([{src: "/v/real-frieren-vostfr.mp4", type: "video/mp4"}]);</script>${"x".repeat(160)}`,
          { status: 200 },
        );
      }
      if (url.includes("real-frieren-vostfr.mp4")) {
        return new Response(null, { status: 200, headers: { "content-type": "video/mp4" } });
      }
      if (url.includes("opensubtitles-v3.strem.io")) {
        return new Response(JSON.stringify({ subtitles: [] }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    });

    const noFrSubRes = await resolveAnimeStream({
      anilistId: "154587",
      malId: 999123,
      episode: 1,
      audio: "sub",
      lang: "fr",
      title: "Frieren",
    });

    expect(noFrSubRes.ok).toBe(true);
    const srv1NoSub = noFrSubRes.servers?.find((s) => s.id === "server-1");
    const samaSrv = noFrSubRes.servers?.find((s) => s.id === "anime-sama");
    expect(srv1NoSub?.available).toBe(false);
    expect(samaSrv?.available).toBe(true);
    const samaTok =
      new URL(`https://local.test${samaSrv?.streamUrl}`).searchParams.get("token") ?? "";
    const samaUp =
      (
        JSON.parse(Buffer.from(samaTok.split(".")[0] ?? "", "base64url").toString("utf8")) as {
          u?: string;
        }
      ).u ?? "";
    expect(samaUp).toContain("real-frieren-vostfr.mp4");
  });
});
