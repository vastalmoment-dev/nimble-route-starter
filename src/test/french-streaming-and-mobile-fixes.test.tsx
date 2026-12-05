import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DownloadButton } from "@/components/media/DownloadButton";
import { PlayerControls } from "@/components/player/PlayerControls";
import VideoPlayer from "@/components/player/VideoPlayer";
import { AnimeControlBar, MediaControlBar } from "@/components/watch/ServerSelector";
import { siteLanguage } from "@/lib/i18n/language";
import {
  convertSubtitleToVtt,
  decodeSubtitleBytes,
  isValidSubtitlePayload,
  repairUtf8Mojibake,
} from "@/lib/player/subtitles";
import { handleAniLastProxyRequest } from "@/lib/stream/anilast-proxy";
import { resolveAnimeStream } from "@/lib/stream/anilast.server";
import { extractDirectStreamsAndSubsFromEmbeds } from "@/lib/stream/anime-fr";
import { filterAvailableEmbeds } from "@/lib/stream/embed-probe";
import { handleMediaProxyRequest, signSubtitleProxyUrl } from "@/lib/stream/media-proxy";
import { resolveMediaStream } from "@/lib/stream/media.functions";

function extractProxyUrl(raw: string): string {
  try {
    const tok = new URL(raw, "http://localhost").searchParams.get("token");
    if (tok) {
      const payload = JSON.parse(Buffer.from(tok.split(".")[0]!, "base64url").toString("utf8")) as {
        u?: string;
      };
      if (payload.u) return payload.u;
    }
  } catch {
    /* ignore */
  }
  return decodeURIComponent(raw);
}

describe("French VF embeds, domain-restriction prevention, and cross-section FR resolution", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    siteLanguage.set("en");
  });

  it("drops domain-restricted, uqload Referer probes, and frembed migration stubs", async () => {
    const seenHeaders: Array<{ url: string; referer: string | null }> = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      seenHeaders.push({ url, referer: headers.get("referer") });

      if (url.includes("frembed.one")) {
        return new Response(
          `<html><body>Notre site a changé d'adresse vers frembed.rest bientôt ! ${"x".repeat(160)}</body></html>`,
          { status: 200 },
        );
      }
      if (url.includes("restricted.example")) {
        return new Response(
          `<html><body>Video embed restricted for this domain. ${"x".repeat(160)}</body></html>`,
          { status: 200 },
        );
      }
      if (url.includes("uqload.vc")) {
        if (headers.get("referer")) {
          return new Response(
            `<html><body>Video embed restricted for this domain ${"x".repeat(160)}</body></html>`,
            { status: 200 },
          );
        }
        return new Response(
          `<html><title>Uqload VF</title><body><video src="https://cdn.example/vf.mp4"></video>${"x".repeat(160)}</body></html>`,
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    try {
      const results = await filterAvailableEmbeds([
        { label: "VF · Frembed One", url: "https://frembed.one/api/film.php?id=123" },
        { label: "VF · Restricted", url: "https://restricted.example/e/abc" },
        { label: "VF · Uqload", url: "https://uqload.vc/embed-xyz.html" },
      ]);

      expect(results).toHaveLength(1);
      expect(results[0]?.url).toBe("https://uqload.vc/embed-xyz.html");
      expect(results[0]?.available).toBe(true);
      const uqloadCall = seenHeaders.find((c) => c.url.includes("uqload.vc"));
      expect(uqloadCall?.referer).toBeNull();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("rejects <35s promo HLS playlists and strips Referer on uqload extraction", async () => {
    const refererLog: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      if (url.includes("uqload.vc")) {
        refererLog.push(headers.get("referer") ?? "");
        return new Response(
          `<script>var cl = { sources: ["https://cdn.example.net/promo.m3u8", "https://cdn.example.net/full-ep.m3u8"] };</script>`,
          { status: 200 },
        );
      }
      if (url === "https://cdn.example.net/promo.m3u8") {
        return new Response(
          "#EXTM3U\n#EXTINF:6.0,\nseg1.ts\n#EXTINF:6.0,\nseg2.ts\n#EXT-X-ENDLIST\n",
          { status: 200, headers: { "content-type": "application/vnd.apple.mpegurl" } },
        );
      }
      if (url === "https://cdn.example.net/full-ep.m3u8") {
        return new Response(
          [
            "#EXTM3U",
            "#EXTINF:30.0,",
            "seg1.ts",
            "#EXTINF:30.0,",
            "seg2.ts",
            "#EXT-X-ENDLIST",
          ].join("\n"),
          { status: 200, headers: { "content-type": "application/vnd.apple.mpegurl" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    try {
      const extracted = await extractDirectStreamsAndSubsFromEmbeds(
        [{ label: "VF · Uqload", url: "https://uqload.vc/embed-test123.html" }],
        { langLabel: "VF", requestedAudio: "dub" },
      );
      expect(refererLog[0]).toBe("");
      expect(extracted.sources).toHaveLength(1);
      expect(extractProxyUrl(extracted.sources[0]?.url ?? "")).toContain("full-ep.m3u8");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("extracts frembed.rest link / link_vostfr keys, rewrites tmdb=tt..., and drops frvod stubs", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("frembed.rest/api/films?id=550")) {
        return new Response(
          JSON.stringify({
            tmdb: "550",
            link: "https://uqload.vc/embed-vfmain.html",
            link2: "/api/stream?id=stub1",
            link3: "/api/stream?id=good1&tmdb=tt0137523",
            link_vostfr: "https://voe.sx/e/vostfr01",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("frembed.rest/api/stream?id=stub1")) {
        return new Response(null, {
          status: 302,
          headers: { location: "/player/frvod.php" },
        });
      }
      if (url.includes("frembed.rest/api/stream?id=good1&tmdb=550")) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://uqload.vc/embed-rewritten550.html" },
        });
      }
      if (url.includes("uqload.vc/embed-vfmain.html") || url.includes("embed-rewritten550.html")) {
        return new Response(
          `<html><title>VF</title><body><video src="https://cdn.example.net/movie-vf.mp4"></video>${"x".repeat(160)}</body></html>`,
          { status: 200 },
        );
      }
      if (url.includes("voe.sx/e/vostfr01")) {
        return new Response(
          `<html><title>VOSTFR</title><body><video src="https://cdn.example.net/movie-vostfr.mp4"></video>${"x".repeat(160)}</body></html>`,
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    try {
      const res = await resolveMediaStream({
        mediaType: "movie",
        tmdbId: "550",
        imdbId: "tt0137523",
        title: "Fight Club",
        lang: "fr",
        section: "hollywood",
        season: 1,
        episode: 1,
      });

      const urls = (res.embedFallbacks ?? []).map((e) => e.url);
      expect(urls.some((u) => u.includes("uqload.vc/embed-vfmain.html"))).toBe(true);
      expect(urls.some((u) => u.includes("voe.sx/e/vostfr01"))).toBe(true);
      expect(urls.some((u) => u.includes("uqload.vc/embed-rewritten550.html"))).toBe(true);
      expect(urls.some((u) => u.includes("frvod.php"))).toBe(false);
      expect(urls.some((u) => u.includes("tmdb=tt0137523"))).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("French anime subtitles: multi-track dedup, encoding repair, JSON rejection, & VideoPlayer selection", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    siteLanguage.set("en");
  });

  it("repairs UTF-8 mojibake & Windows-1252, rejects JSON error payloads with 502, and keeps distinct subtitle tracks", async () => {
    const win1252Bytes = new Uint8Array([
      0x31, 0x0a, 0x30, 0x30, 0x3a, 0x30, 0x30, 0x3a, 0x30, 0x31, 0x2c, 0x30, 0x30, 0x30, 0x20,
      0x2d, 0x2d, 0x3e, 0x20, 0x30, 0x30, 0x3a, 0x30, 0x30, 0x3a, 0x30, 0x34, 0x2c, 0x30, 0x30,
      0x30, 0x0a, 0x56, 0x6f, 0x69, 0x6c, 0xe0, 0x20, 0x6c, 0x27, 0xe9, 0x70, 0xe9, 0x65, 0x20,
      0x21,
    ]);
    expect(decodeSubtitleBytes(win1252Bytes)).toContain("Voilà l'épée !");
    expect(repairUtf8Mojibake("TanjirÃ´ ! Câ€™est prÃªt !")).toBe("Tanjirô ! C’est prêt !");
    expect(convertSubtitleToVtt("1\n00:00:01,000 --> 00:00:03,000\nTanjirÃ´ !")).toContain(
      "Tanjirô !",
    );

    expect(isValidSubtitlePayload('{"error":"media-not-found"}')).toBe(false);
    expect(isValidSubtitlePayload('[{"error":"bad"}]')).toBe(false);
    expect(isValidSubtitlePayload("")).toBe(false);
    expect(
      isValidSubtitlePayload(
        "[Script Info]\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Salut",
      ),
    ).toBe(true);
    expect(isValidSubtitlePayload("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nSalut")).toBe(true);

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response('{"error":"media-not-found"}', {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response('{"error":"media-not-found"}', {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
      );

    const anilastRes = await handleAniLastProxyRequest(
      new Request(
        "http://localhost:3000/api/anilast/subtitle?url=https%3A%2F%2Fsubs.example.net%2Ffre-7.vtt",
      ),
    );
    expect(anilastRes?.status).toBe(502);

    const signedSub = signSubtitleProxyUrl(
      "https://subs.example.net/fre-7.vtt",
      "https://ref.test/",
    );
    const mediaRes = await handleMediaProxyRequest(
      new Request(`http://localhost:3000${signedSub}`),
    );
    expect(mediaRes?.status).toBe(502);
  });

  it("retains fre-7.vtt alongside eng-2.vtt under identical 32hex paths in resolveAnimeStream (fr)", async () => {
    const hashPath =
      "https://cdn.example.net/0123456789abcdef0123456789abcdef/fedcba9876543210fedcba9876543210";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("anilast.xyz/api/anime/stream/101922/1")) {
        return new Response(
          JSON.stringify({
            provider: "MegaPlay",
            type: "hls",
            url: `${hashPath}/master.m3u8`,
            subtitles: [
              { url: `${hashPath}/subtitles/eng-2.vtt`, lang: "en", label: "English" },
              { url: `${hashPath}/subtitles/fre-7.vtt`, lang: "fr", label: "French" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    try {
      const res = await resolveAnimeStream({
        anilistId: "101922",
        episode: 1,
        audio: "sub",
        lang: "fr",
        title: "Demon Slayer",
      });

      const frTrack = res.subtitles.find((s) => /fre-7\.vtt/i.test(extractProxyUrl(s.url)));
      expect(frTrack).toBeDefined();
      expect(res.subtitles[0]?.lang).toBe("fr");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("never falls back to English subtitles in VideoPlayer fr mode and auto-skips broken French tracks", async () => {
    siteLanguage.set("fr");
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("eng-only.vtt")) {
        return new Response("WEBVTT\n\n00:00:00.000 --> 00:00:10.000\nEnglish line\n", {
          status: 200,
        });
      }
      if (url.includes("fr-broken.vtt")) {
        return new Response('{"error":"media-not-found"}', { status: 502 });
      }
      if (url.includes("fr-good.vtt")) {
        return new Response("WEBVTT\n\n00:00:00.000 --> 00:00:10.000\nLigne française\n", {
          status: 200,
        });
      }
      return new Response("", { status: 404 });
    });

    const { rerender, container } = render(
      <VideoPlayer
        stream={{
          url: "https://cdn.example.net/ep1.mp4",
          type: "mp4",
          provider: "SHADOW",
          isDemo: false,
          subtitles: [
            { url: "https://subs.example.net/eng-only.vtt", lang: "en", label: "English" },
          ],
        }}
        title="Naruto"
        onBack={() => {}}
      />,
    );

    const video = container.querySelector("video") as HTMLVideoElement;
    video.currentTime = 2;
    fireEvent(video, new Event("timeupdate"));
    await new Promise((r) => setTimeout(r, 40));
    expect(screen.queryByTestId("video-subtitles")).toBeNull();

    rerender(
      <VideoPlayer
        stream={{
          url: "https://cdn.example.net/ep2.mp4",
          type: "mp4",
          provider: "SHADOW",
          isDemo: false,
          subtitles: [
            { url: "https://subs.example.net/eng-only.vtt", lang: "en", label: "English" },
            { url: "https://subs.example.net/fr-broken.vtt", lang: "fr", label: "Français 1" },
            { url: "https://subs.example.net/fr-good.vtt", lang: "fr", label: "Français 2" },
          ],
        }}
        title="Naruto"
        subtitle="Episode 2"
        onBack={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("video-subtitles").textContent).toContain("Ligne française");
    });
    expect(fetchSpy.mock.calls.some((c) => String(c[0]).includes("fr-good.vtt"))).toBe(true);
  });
});

describe("DownloadButton portal menu & non-overlapping mobile player UI", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    siteLanguage.set("en");
  });

  it("renders DownloadButton sub/no-sub menu via portal into document.body with fixed positioning and stops parent click bubbling", () => {
    const parentClick = vi.fn();
    render(
      <div onClick={parentClick} className="relative overflow-hidden" data-testid="overflow-parent">
        <DownloadButton
          item={{
            source: "anilist",
            id: "171018",
            title: "Dandadan",
            malId: 57334,
            imdbId: null,
            tmdbId: null,
            mediaType: "tv",
            englishTitle: "Dandadan",
            romajiTitle: "Dandadan",
            section: "anime",
          }}
          episode={1}
          audio="sub"
          streamAvailable
        />
      </div>,
    );

    const overflowParent = screen.getByTestId("overflow-parent");
    fireEvent.click(screen.getByTestId("watch-download-button"));

    const menu = screen.getByTestId("download-options-menu");
    expect(menu).toBeInTheDocument();
    expect(menu.className).toContain("fixed");
    expect(overflowParent.contains(menu)).toBe(false);
    expect(document.body.contains(menu)).toBe(true);

    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId("download-options-menu")).toBeNull();
    expect(parentClick).not.toHaveBeenCalled();
  });

  it("hides landscape pill text below sm on mobile player controls and allows ServerSelector controls to wrap cleanly", () => {
    const { container } = render(
      <div>
        <PlayerControls
          bottomControlsRef={{ current: null }}
          cssLandscapeForced={false}
          showUi
          revealGuard={false}
          duration={1400}
          current={12}
          pct={1}
          bufPct={10}
          playing={false}
          muted={false}
          volume={1}
          pipActive={false}
          fullscreen={false}
          isLandscape={false}
          autoNext
          showSkipIntro={false}
          showSkipOutro={false}
          menu={null}
          setMenu={() => {}}
          hasServerMenu={false}
          activeSources={[{ url: "https://cdn.example.net/ep1.mp4", type: "mp4", label: "S1" }]}
          sourceIndex={0}
          currentSourceLabel="S1"
          onSelectSource={() => {}}
          audioTracks={[]}
          audioTrackIndex={-1}
          onChooseAudioTrack={() => {}}
          levels={[]}
          level={-1}
          currentQuality="Auto"
          levelLabel={() => "Auto"}
          onChooseLevel={() => {}}
          subtitles={[]}
          subTrack={-1}
          onSelectSubTrack={() => {}}
          subOffset={0}
          onChangeSubOffset={() => {}}
          rate={1}
          onChooseRate={() => {}}
          shortcutsOpen={false}
          onToggleShortcuts={() => {}}
          onOpenShortcuts={() => {}}
          onSeek={() => {}}
          onTogglePlay={() => {}}
          onSeekBy={() => {}}
          onSkipIntro={() => {}}
          onSkipOutro={() => {}}
          onToggleMute={() => {}}
          onVolumeChange={() => {}}
          onToggleAutoNext={() => {}}
          onTogglePip={() => {}}
          onToggleOrientation={() => {}}
          onToggleFullscreen={() => {}}
        />
        <AnimeControlBar
          languageTabs={[{ id: "fr-sub", lang: "fr", audio: "sub", label: "VOSTFR" }]}
          lang="fr"
          audio="sub"
          onSelectLanguageTrack={() => {}}
          effectiveAutoServer
          activeServer={null}
          serverList={[]}
          onSelectServer={() => {}}
          includeSubtitles={false}
          onToggleIncludeSubtitles={() => {}}
          downloadItem={{ source: "anilist", id: "171018", section: "anime", title: "Dandadan" }}
          source="anilist"
          season={1}
          ep={1}
          canonicalAnilistId="171018"
          activePreferredStream={null}
          animeDownloadAvailable
        />
        <MediaControlBar
          languageTabs={[{ id: "fr", label: "Français" }]}
          selectedLangGroup="fr"
          onSelectLangGroup={() => {}}
          effectiveAutoServer
          activeServer={null}
          filteredServers={[]}
          onSelectAuto={() => {}}
          onSelectServer={() => {}}
          includeSubtitles={false}
          onToggleIncludeSubtitles={() => {}}
          downloadItem={{ source: "tmdb", id: "550", title: "Fight Club", mediaType: "movie" }}
          season={1}
          ep={1}
          activePreferredStream={null}
          mediaDownloadAvailable
        />
      </div>,
    );

    const rotateBtn = screen.getByTestId("player-rotate-toggle");
    const rotateLabelSpan = rotateBtn.querySelector("span");
    expect(rotateLabelSpan?.className).toContain("hidden");
    expect(rotateLabelSpan?.className).toContain("sm:inline");

    const animeSelect = screen.getByTestId("server-select");
    expect(animeSelect.className).toContain("min-w-0");
    expect(animeSelect.className).toContain("max-w-full");
    expect(container.querySelectorAll('[data-testid="player-control-bar"]')).toHaveLength(2);
  });
});
