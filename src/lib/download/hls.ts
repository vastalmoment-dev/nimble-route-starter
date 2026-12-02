/** Minimal HLS playlist parsing used by the offline downloader. */

export interface Variant {
  uri: string;
  bandwidth: number;
  resolution?: string;
  audioGroup?: string;
}

export interface AudioRendition {
  groupId: string;
  language?: string;
  name?: string;
  uri: string;
  isDefault: boolean;
}

export interface HlsKeyInfo {
  method: "AES-128";
  uri: string;
  iv?: string;
}

export interface MediaPlaylist {
  initSegment: string | null;
  segments: string[];
  encrypted: boolean;
  key?: HlsKeyInfo | null;
  mediaSequence?: number;
}

function getRuntimeOrigin(): string {
  const loc =
    typeof globalThis !== "undefined"
      ? (globalThis as { location?: { origin?: string } }).location
      : undefined;
  if (loc?.origin && /^https?:\/\//i.test(loc.origin)) {
    return loc.origin;
  }
  if (typeof window !== "undefined" && window.location?.origin) {
    return window.location.origin;
  }
  return "http://127.0.0.1:3000";
}

function isLocalProxyPath(uri: string): boolean {
  return /^\/api\/(?:media|anilast|proxy-download)(?:\/|\?|$)/i.test(uri);
}

const resolve = (uri: string, base: string) => {
  const runtimeOrigin = getRuntimeOrigin();
  if (isLocalProxyPath(uri)) {
    return `${runtimeOrigin}${uri}`;
  }
  if (uri.startsWith("/")) {
    const baseIsLocalProxy = isLocalProxyPath(base);
    const origin =
      !baseIsLocalProxy && /^https?:\/\//i.test(base) ? new URL(base).origin : runtimeOrigin;
    return `${origin}${uri}`;
  }
  const absBase = /^https?:\/\//i.test(base)
    ? base
    : `${runtimeOrigin}${base.startsWith("/") ? "" : "/"}${base}`;
  return new URL(uri, absBase).toString();
};

export function isMasterPlaylist(text: string): boolean {
  return text.includes("#EXT-X-STREAM-INF");
}

export function parseAudioTracks(text: string, baseUrl: string): AudioRendition[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const tracks: AudioRendition[] = [];
  for (const line of lines) {
    if (!line.startsWith("#EXT-X-MEDIA:")) continue;
    const type = /TYPE=([A-Z0-9_-]+)/i.exec(line)?.[1]?.toUpperCase();
    if (type !== "AUDIO") continue;
    const uri = /URI="([^"]+)"/.exec(line)?.[1];
    if (!uri) continue;
    const groupId = /GROUP-ID="([^"]+)"/.exec(line)?.[1] ?? "default";
    const language = /LANGUAGE="([^"]+)"/.exec(line)?.[1];
    const name = /NAME="([^"]+)"/.exec(line)?.[1];
    const isDefault = /DEFAULT=YES/i.test(line);
    tracks.push({
      groupId,
      uri: resolve(uri, baseUrl),
      isDefault,
      ...(language ? { language } : {}),
      ...(name ? { name } : {}),
    });
  }
  return tracks;
}

export function pickAudioRendition(
  tracks: AudioRendition[],
  opts: {
    groupId?: string | undefined;
    audio?: "sub" | "dub" | undefined;
    lang?: "en" | "fr" | undefined;
  },
): AudioRendition | null {
  if (!tracks.length) return null;
  const scoped = opts.groupId ? tracks.filter((t) => t.groupId === opts.groupId) : tracks;
  const pool = scoped.length ? scoped : tracks;

  const matches = (t: AudioRendition, codes: string[]) => {
    const l = (t.language ?? "").trim().toLowerCase();
    const n = (t.name ?? "").trim().toLowerCase();
    return codes.some((c) => l === c || l.startsWith(`${c}-`) || n.includes(c));
  };

  if (opts.audio === "dub") {
    if (opts.lang === "fr") {
      const fr = pool.find((t) => matches(t, ["fr", "fre", "fra", "french", "français"]));
      if (fr) return fr;
    }
    const en = pool.find((t) => matches(t, ["en", "eng", "english"]));
    if (en) return en;
  } else if (opts.audio === "sub") {
    const jp = pool.find((t) => matches(t, ["ja", "jp", "jpn", "japanese", "japonais"]));
    if (jp) return jp;
  } else if (opts.lang === "fr") {
    const fr = pool.find((t) => matches(t, ["fr", "fre", "fra", "french", "français"]));
    if (fr) return fr;
  }

  return pool.find((t) => t.isDefault) ?? pool[0]!;
}

export interface SubtitleRendition {
  groupId: string;
  language?: string;
  name?: string;
  uri: string;
  isDefault: boolean;
}

export function parseSubtitleTracks(text: string, baseUrl: string): SubtitleRendition[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const tracks: SubtitleRendition[] = [];
  for (const line of lines) {
    if (!line.startsWith("#EXT-X-MEDIA:")) continue;
    const type = /TYPE=([A-Z0-9_-]+)/i.exec(line)?.[1]?.toUpperCase();
    if (type !== "SUBTITLES") continue;
    const uri = /URI="([^"]+)"/.exec(line)?.[1];
    if (!uri) continue;
    const groupId = /GROUP-ID="([^"]+)"/.exec(line)?.[1] ?? "default";
    const language = /LANGUAGE="([^"]+)"/.exec(line)?.[1];
    const name = /NAME="([^"]+)"/.exec(line)?.[1];
    const isDefault = /DEFAULT=YES/i.test(line);
    tracks.push({
      groupId,
      uri: resolve(uri, baseUrl),
      isDefault,
      ...(language ? { language } : {}),
      ...(name ? { name } : {}),
    });
  }
  return tracks;
}

export function pickSubtitleRendition(
  tracks: SubtitleRendition[],
  lang?: "en" | "fr" | undefined,
): SubtitleRendition | null {
  if (!tracks.length) return null;
  const matches = (t: SubtitleRendition, codes: string[]) => {
    const l = (t.language ?? "").trim().toLowerCase();
    const n = (t.name ?? "").trim().toLowerCase();
    return codes.some((c) => l === c || l.startsWith(`${c}-`) || n.includes(c));
  };
  if (lang === "fr") {
    const fr = tracks.find((t) => matches(t, ["fr", "fre", "fra", "french", "français"]));
    if (fr) return fr;
  }
  const en = tracks.find((t) => matches(t, ["en", "eng", "english"]));
  if (en) return en;
  return tracks.find((t) => t.isDefault) ?? tracks[0]!;
}

export function parseMasterPlaylist(text: string, baseUrl: string): Variant[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const variants: Variant[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
    const bw = /BANDWIDTH=(\d+)/.exec(line)?.[1];
    const res = /RESOLUTION=(\d+x\d+)/.exec(line)?.[1];
    const codecs = /CODECS="([^"]+)"/.exec(line)?.[1] ?? "";
    const audioGroup = /AUDIO="([^"]+)"/.exec(line)?.[1];
    let j = i + 1;
    while (j < lines.length && (lines[j] === "" || lines[j]!.startsWith("#"))) j++;
    const uri = lines[j];
    // Skip pure audio-only streams that explicitly list only mp4a/ac-3/ec-3/opus with no video codec.
    const isAudioOnly =
      codecs &&
      !/avc1|hvc1|hev1|av01|vp09|vp9|mp4v/i.test(codecs) &&
      /mp4a|ac-3|ec-3|opus/i.test(codecs);
    if (!uri || isAudioOnly) continue;
    variants.push({
      uri: resolve(uri, baseUrl),
      bandwidth: Number(bw ?? 0),
      ...(res ? { resolution: res } : {}),
      ...(audioGroup ? { audioGroup } : {}),
    });
  }
  return variants.sort((a, b) => a.bandwidth - b.bandwidth);
}

/** Highest-quality variant at or under the cap; lowest if none fit. */
export function pickVariant(variants: Variant[], maxBandwidth = 3_500_000): Variant | null {
  if (!variants.length) return null;
  const fit = variants.filter((v) => v.bandwidth <= maxBandwidth);
  return fit.length ? fit[fit.length - 1]! : variants[0]!;
}

export function parseMediaPlaylist(text: string, baseUrl: string): MediaPlaylist {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  let initSegment: string | null = null;
  let encrypted = false;
  let key: HlsKeyInfo | null = null;
  let mediaSequence = 0;
  const segments: string[] = [];

  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
      const seq = Number(line.slice("#EXT-X-MEDIA-SEQUENCE:".length).trim());
      if (Number.isFinite(seq)) mediaSequence = seq;
    } else if (line.startsWith("#EXT-X-MAP:")) {
      const uri = /URI="([^"]+)"/.exec(line)?.[1];
      if (uri) initSegment = resolve(uri, baseUrl);
    } else if (line.startsWith("#EXT-X-KEY:")) {
      const method = /METHOD=([^,\s]+)/.exec(line)?.[1]?.toUpperCase();
      if (!method || method === "NONE") continue;
      if (method === "AES-128") {
        const uri = /URI="([^"]+)"/.exec(line)?.[1];
        const iv = /IV=0x([0-9a-fA-F]+)/i.exec(line)?.[1];
        if (uri) {
          key = { method: "AES-128", uri: resolve(uri, baseUrl), ...(iv ? { iv } : {}) };
        } else {
          encrypted = true;
        }
      } else {
        encrypted = true;
      }
    } else if (!line.startsWith("#")) {
      segments.push(resolve(line, baseUrl));
    }
  }
  return { initSegment, segments, encrypted, key, mediaSequence };
}
