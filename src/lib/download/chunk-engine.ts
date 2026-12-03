import { convertSubtitleToVtt, isThumbnailSubtitleTrack, parseVtt } from "@/lib/player/subtitles";
import type { ResolvedStream } from "@/lib/stream/resolver";
import {
  isMasterPlaylist,
  parseAudioTracks,
  parseMasterPlaylist,
  parseMediaPlaylist,
  parseSubtitleTracks,
  pickAudioRendition,
  pickSubtitleRendition,
  pickVariant,
  type MediaPlaylist,
} from "./hls";
import { embedSubtitlesInMp4, transmuxTsToMp4 } from "./mp4-subs";
import { chunkStorage, hasIndexedDb } from "./offline-db";
import { muxMpegTsVideoAndAudio } from "./ts-mux";

const CHUNK_FLUSH_BYTES = 512 * 1024;
export const MAX_DOWNLOAD_RETRIES = 2;
export const ACTIVE_PLAYBACK_SEGMENT_DELAY_MS = 250;

function isHlsStreamUrl(url: string): boolean {
  return (
    /\.m3u8(\?|#|$)/i.test(url) ||
    /\/api\/(?:media|anilast)\/hls(?:\?|#|$)/i.test(url) ||
    /master\.txt(\?|#|$)/i.test(url)
  );
}

function isSameOriginProxyOrRelative(url: string): boolean {
  if (!/^https?:\/\//i.test(url)) return true;
  if (typeof window !== "undefined" && window.location?.origin) {
    try {
      return new URL(url).origin === window.location.origin;
    } catch {
      return false;
    }
  }
  return false;
}

export class PermanentDownloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentDownloadError";
  }
}

export function resolveDownloadUrl(
  rawUrl: string,
  headers?: Record<string, string>,
  filename?: string,
): string {
  if (!/^https?:\/\//i.test(rawUrl)) return rawUrl;
  const params = new URLSearchParams({ url: rawUrl });
  const ref = headers?.["Referer"] ?? headers?.["referer"];
  const origin = headers?.["Origin"] ?? headers?.["origin"];
  if (ref) params.set("ref", ref);
  if (origin) params.set("origin", origin);
  if (filename?.trim()) params.set("filename", filename.trim());
  if (headers) {
    const extra: Record<string, string> = {};
    for (const [k, v] of Object.entries(headers)) {
      const lower = k.toLowerCase();
      if (lower !== "referer" && lower !== "origin" && v) {
        extra[k] = v;
      }
    }
    if (Object.keys(extra).length > 0) {
      params.set("headers", JSON.stringify(extra));
    }
  }
  return `/api/proxy-download?${params.toString()}`;
}

export function resolveChunkTargetUrl(
  rawUrl: string,
  headers?: Record<string, string>,
  filename?: string,
  browserDirect?: boolean,
): string {
  if (browserDirect) return rawUrl;
  return resolveDownloadUrl(rawUrl, headers, filename);
}

interface CapacitorFilesystemPlugin {
  downloadFile?: (options: {
    url: string;
    path: string;
    directory?: string;
    headers?: Record<string, string>;
  }) => Promise<{ path?: string }>;
}

function getCapacitorState(): {
  isNative: boolean;
  filesystem: CapacitorFilesystemPlugin | null;
} {
  const cap = (
    globalThis as {
      Capacitor?: {
        isNativePlatform?: () => boolean;
        Plugins?: { Filesystem?: CapacitorFilesystemPlugin };
      };
    }
  ).Capacitor;
  const isNative = Boolean(cap?.isNativePlatform?.());
  return {
    isNative,
    filesystem: cap?.Plugins?.Filesystem ?? null,
  };
}

async function resolveCapacitorFilesystem(): Promise<CapacitorFilesystemPlugin | null> {
  const { isNative, filesystem } = getCapacitorState();
  if (!isNative) return null;
  if (filesystem?.downloadFile) return filesystem;
  try {
    const pkg = ["@capacitor", "filesystem"].join("/");
    const mod = (await import(/* @vite-ignore */ pkg)) as {
      Filesystem?: CapacitorFilesystemPlugin;
    };
    return mod?.Filesystem?.downloadFile ? mod.Filesystem : null;
  } catch {
    return null;
  }
}

async function classifyFailedResponse(res: Response): Promise<Error> {
  const body = (await res
    .clone()
    .json()
    .catch(() => null)) as { upstreamStatus?: number; error?: string } | null;
  const upstreamStatus = body?.upstreamStatus;
  if (
    res.status === 401 ||
    res.status === 403 ||
    res.status === 404 ||
    res.status === 410 ||
    upstreamStatus === 401 ||
    upstreamStatus === 403 ||
    upstreamStatus === 404 ||
    upstreamStatus === 410
  ) {
    const code = upstreamStatus ?? res.status;
    return new PermanentDownloadError(body?.error || `Download rejected by source (HTTP ${code})`);
  }
  if (res.status < 500 && res.status !== 429) {
    return new PermanentDownloadError(body?.error || `Request failed (${res.status})`);
  }
  return new Error(body?.error || `Request failed (${res.status})`);
}

function inspectChunkPrefix(bytes: Uint8Array): "hls" | "html" | "json-error" | null {
  if (!bytes.byteLength) return null;
  const sample = new TextDecoder().decode(bytes.subarray(0, 192)).trimStart();
  if (sample.startsWith("#EXTM3U")) return "hls";
  if (/^(<!doctype|<html\b)/i.test(sample)) return "html";
  if (sample.startsWith("{") && /"ok"\s*:\s*false\b/i.test(sample)) return "json-error";
  return null;
}

export interface ChunkEngineOptions {
  jobId?: string | undefined;
  filename: string;
  includeSubtitles?: boolean | undefined;
  audio?: "sub" | "dub" | undefined;
  lang?: "en" | "fr" | undefined;
  signal?: AbortSignal | undefined;
  waitIfThrottled?: ((signal?: AbortSignal) => Promise<void>) | undefined;
  isActivelyPlaying?: (() => boolean) | undefined;
  onProgress?: ((fraction: number) => void) | undefined;
  onRetry?: ((attempt: number, error: Error) => void) | undefined;
}

export interface ChunkEngineResult {
  blob: Blob;
  ext: string;
  mimeType: string;
  subtitleVtt: string | null;
  nativeUri?: string | undefined;
}

interface RateCooldown {
  until: number;
}

function parseRetryAfterMs(headerVal: string | null): number {
  if (!headerVal) return 5500;
  const secs = Number(headerVal);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(20_000, Math.max(1500, Math.round(secs * 1000) + 450));
  }
  const dateMs = Date.parse(headerVal);
  if (Number.isFinite(dateMs)) {
    return Math.min(20_000, Math.max(1500, dateMs - Date.now() + 450));
  }
  return 5500;
}

export async function waitAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function waitUntilOnline(signal?: AbortSignal, maxWaitMs = 15_000): Promise<void> {
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  if (typeof navigator === "undefined" || navigator.onLine !== false) return;
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
    await waitAbortable(Math.min(2000, maxWaitMs), signal);
    return;
  }
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      window.removeEventListener("online", onOnline);
      signal?.removeEventListener("abort", onAbort);
      clearTimeout(timer);
    };
    const onOnline = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    }, maxWaitMs);
    window.addEventListener("online", onOnline, { once: true });
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function readBlobBytes(blob: Blob): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof blob.arrayBuffer === "function") {
    return new Uint8Array(await blob.arrayBuffer());
  }
  const buf = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read Blob"));
    reader.readAsArrayBuffer(blob);
  });
  return new Uint8Array(buf);
}

async function fetchWithRetry(
  url: string,
  signal?: AbortSignal,
  attempts = 1 + MAX_DOWNLOAD_RETRIES,
  cooldown?: RateCooldown,
  onRetry?: (attempt: number, error: Error) => void,
  waitIfThrottled?: (signal?: AbortSignal) => Promise<void>,
): Promise<Response> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    await waitUntilOnline(signal);
    if (waitIfThrottled) await waitIfThrottled(signal);
    if (cooldown && cooldown.until > Date.now()) {
      await waitAbortable(cooldown.until - Date.now(), signal);
    }
    try {
      let res: Response;
      try {
        res = await fetch(url, signal ? { signal } : {});
      } catch (fetchErr) {
        if (signal?.aborted) throw fetchErr;
        if (fetchErr instanceof TypeError) {
          const offline = typeof navigator !== "undefined" && navigator.onLine === false;
          if (!offline && !isSameOriginProxyOrRelative(url)) {
            throw new PermanentDownloadError("Download blocked by CORS or network restriction.");
          }
          // Same-origin / background tab suspension / offline TypeError is recoverable.
          throw new Error(fetchErr.message || "Network connection interrupted");
        }
        throw fetchErr;
      }
      if (res.ok) return res;
      if (res.status === 429) {
        const waitMs = parseRetryAfterMs(res.headers.get("retry-after"));
        if (cooldown) cooldown.until = Math.max(cooldown.until, Date.now() + waitMs);
        lastError = new Error(`Request rate-limited (${res.status})`);
        if (i + 1 < attempts) {
          onRetry?.(i + 1, lastError as Error);
          await waitAbortable(waitMs, signal);
          continue;
        }
        throw lastError;
      }
      const classified = await classifyFailedResponse(res);
      if (classified instanceof PermanentDownloadError) {
        throw classified;
      }
      lastError = classified;
    } catch (err) {
      if (signal?.aborted || err instanceof PermanentDownloadError) throw err;
      lastError = err;
    }
    if (i + 1 < attempts) {
      const errObj = lastError instanceof Error ? lastError : new Error("Download retry");
      onRetry?.(i + 1, errObj);
      const backoffMs = Math.min(8000, 500 * 2 ** i);
      await waitAbortable(backoffMs, signal);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Download failed");
}

async function fetchText(
  url: string,
  signal?: AbortSignal,
  onRetry?: (attempt: number, error: Error) => void,
) {
  const res = await fetchWithRetry(url, signal, 1 + MAX_DOWNLOAD_RETRIES, undefined, onRetry);
  const text = await res.text();
  if (/^\s*(<!doctype|<html\b)/i.test(text)) {
    throw new PermanentDownloadError("Source returned an HTML page instead of a playable stream.");
  }
  if (/^\s*\{/.test(text) && /"ok"\s*:\s*false\b/i.test(text)) {
    throw new PermanentDownloadError("Source returned an error response instead of a stream.");
  }
  return text;
}

function buildIv(sequenceNumber: number, hexIv?: string): Uint8Array<ArrayBuffer> {
  const iv = new Uint8Array(new ArrayBuffer(16));
  if (hexIv) {
    const padded = hexIv.padStart(32, "0").slice(-32);
    for (let i = 0; i < 16; i++) {
      iv[i] = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16);
    }
    return iv;
  }
  const view = new DataView(iv.buffer);
  view.setUint32(12, sequenceNumber >>> 0, false);
  return iv;
}

function concatBytes(
  parts: readonly (BlobPart | ArrayBuffer | ArrayBufferView)[],
): Uint8Array<ArrayBuffer> {
  const views = parts.map((p) => {
    if (p instanceof Uint8Array) return p;
    if (ArrayBuffer.isView(p)) return new Uint8Array(p.buffer, p.byteOffset, p.byteLength);
    if (p instanceof ArrayBuffer) return new Uint8Array(p);
    return new TextEncoder().encode(String(p));
  });
  let total = 0;
  for (const v of views) total += v.byteLength;
  const merged = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const v of views) {
    merged.set(v, offset);
    offset += v.byteLength;
  }
  return merged;
}

async function fetchMediaSegmentsSequential(
  playlist: MediaPlaylist,
  opts: {
    jobId?: string | undefined;
    trackKind: "v" | "a";
    useCheckpoint: boolean;
    signal?: AbortSignal | undefined;
    cooldown: RateCooldown;
    streamHeaders?: Record<string, string> | undefined;
    browserDirect?: boolean | undefined;
    onSegmentDone: () => void;
    onRetry?: ((attempt: number, error: Error) => void) | undefined;
    waitIfThrottled?: ((signal?: AbortSignal) => Promise<void>) | undefined;
    isActivelyPlaying?: (() => boolean) | undefined;
  },
): Promise<ArrayBuffer[]> {
  let cryptoKey: CryptoKey | null = null;
  if (playlist.key?.method === "AES-128") {
    const keyRes = await fetchWithRetry(
      resolveChunkTargetUrl(playlist.key.uri, opts.streamHeaders, undefined, opts.browserDirect),
      opts.signal,
      1 + MAX_DOWNLOAD_RETRIES,
      opts.cooldown,
      opts.onRetry,
      opts.waitIfThrottled,
    );
    const keyBytes = await keyRes.arrayBuffer();
    cryptoKey = await globalThis.crypto.subtle.importKey(
      "raw",
      keyBytes,
      { name: "AES-CBC" },
      false,
      ["decrypt"],
    );
  }

  const hasInit = Boolean(playlist.initSegment);
  const urls = [...(playlist.initSegment ? [playlist.initSegment] : []), ...playlist.segments];
  const parts: ArrayBuffer[] = new Array(urls.length);
  const seqBase = playlist.mediaSequence ?? 0;

  const savedSegments =
    opts.useCheckpoint && opts.jobId
      ? await chunkStorage.getHlsSegments(opts.jobId, opts.trackKind)
      : new Map<number, Blob>();

  // Restore previously checkpointed segments immediately so progress resumes seamlessly
  for (let index = 0; index < urls.length; index++) {
    const saved = savedSegments.get(index);
    if (saved && saved.size > 0) {
      const u8 = await readBlobBytes(saved);
      parts[index] = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
      opts.onSegmentDone();
    }
  }

  // Fetch missing HLS segments one at a time (concurrency = 1) and persist each segment to IndexedDB
  let fetchedAny = false;
  for (let index = 0; index < urls.length; index++) {
    if (parts[index]) continue;
    if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (fetchedAny && opts.isActivelyPlaying?.()) {
      await waitAbortable(ACTIVE_PLAYBACK_SEGMENT_DELAY_MS, opts.signal);
    }
    if (opts.waitIfThrottled) await opts.waitIfThrottled(opts.signal);

    const res = await fetchWithRetry(
      resolveChunkTargetUrl(urls[index]!, opts.streamHeaders, undefined, opts.browserDirect),
      opts.signal,
      1 + MAX_DOWNLOAD_RETRIES,
      opts.cooldown,
      opts.onRetry,
      opts.waitIfThrottled,
    );
    fetchedAny = true;
    let buf = await res.arrayBuffer();
    if (cryptoKey && (!hasInit || index > 0)) {
      const segSeq = seqBase + (hasInit ? index - 1 : index);
      const iv = buildIv(segSeq, playlist.key?.iv);
      buf = await globalThis.crypto.subtle.decrypt({ name: "AES-CBC", iv }, cryptoKey, buf);
    }
    parts[index] = buf;
    if (opts.useCheckpoint && opts.jobId && buf.byteLength > 0) {
      await chunkStorage.putHlsSegment(
        opts.jobId,
        opts.trackKind,
        index,
        new Blob([buf], { type: "application/octet-stream" }),
      );
    }
    opts.onSegmentDone();
  }

  return parts;
}

function extractUpstreamBaseUrl(maybeProxiedUrl: string): string {
  if (
    maybeProxiedUrl.startsWith("/api/proxy-download") ||
    maybeProxiedUrl.startsWith("/api/anilast/hls") ||
    maybeProxiedUrl.startsWith("/api/anilast/stream")
  ) {
    try {
      const target = new URL(maybeProxiedUrl, "http://localhost").searchParams.get("url");
      if (target) return target;
    } catch {
      /* ignore invalid proxy query */
    }
  }
  if (maybeProxiedUrl.startsWith("/api/media/")) {
    try {
      const token = new URL(maybeProxiedUrl, "http://localhost").searchParams.get("token");
      const body = token?.split(".")[0];
      if (body && typeof atob === "function") {
        const base64 = body.replace(/-/g, "+").replace(/_/g, "/");
        const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
        const parsed = JSON.parse(atob(padded)) as { u?: string };
        if (parsed.u) return parsed.u;
      }
    } catch {
      /* ignore malformed signed token */
    }
  }
  return maybeProxiedUrl;
}

async function fetchHlsSubtitleFallbackVtt(
  masterText: string,
  masterBaseUrl: string,
  opts: ChunkEngineOptions,
  streamHeaders?: Record<string, string>,
  browserDirect?: boolean,
): Promise<string | null> {
  if (!opts.includeSubtitles) return null;
  const subTracks = parseSubtitleTracks(masterText, masterBaseUrl);
  const picked = pickSubtitleRendition(subTracks, opts.lang);
  if (!picked) return null;

  try {
    const subPlaylistUrl = resolveChunkTargetUrl(
      picked.uri,
      streamHeaders,
      undefined,
      browserDirect,
    );
    const subBaseUrl = extractUpstreamBaseUrl(subPlaylistUrl);
    const body = await fetchText(subPlaylistUrl, opts.signal);
    if (!body.includes("#EXTM3U")) {
      const vtt = convertSubtitleToVtt(body);
      return parseVtt(vtt).length > 0 ? vtt : null;
    }
    const parsedSub = parseMediaPlaylist(body, subBaseUrl);
    if (!parsedSub.segments.length) return null;
    const cueChunks: string[] = [];
    for (const segUri of parsedSub.segments) {
      if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const segRes = await fetchWithRetry(
        resolveChunkTargetUrl(segUri, streamHeaders, undefined, browserDirect),
        opts.signal,
        2,
      );
      const segText = await segRes.text();
      if (segText.trim()) cueChunks.push(segText);
    }
    if (!cueChunks.length) return null;
    const mergedCues = parseVtt(convertSubtitleToVtt(cueChunks.join("\n\n")));
    if (!mergedCues.length) return null;
    const formatTs = (sec: number) => {
      const totalMs = Math.max(0, Math.round(sec * 1000));
      const h = String(Math.floor(totalMs / 3_600_000)).padStart(2, "0");
      const m = String(Math.floor((totalMs % 3_600_000) / 60_000)).padStart(2, "0");
      const s = String(Math.floor((totalMs % 60_000) / 1000)).padStart(2, "0");
      const ms = String(totalMs % 1000).padStart(3, "0");
      return `${h}:${m}:${s}.${ms}`;
    };
    return `WEBVTT\n\n${mergedCues
      .map((c) => `${formatTs(c.start)} --> ${formatTs(c.end)}\n${c.text}`)
      .join("\n\n")}\n`;
  } catch {
    return null;
  }
}

async function fetchHlsChunked(
  stream: ResolvedStream,
  opts: ChunkEngineOptions,
  initialSubtitleVtt: string | null,
): Promise<{ blob: Blob; ext: string; mimeType: string; subtitleVtt: string | null }> {
  let subtitleVtt = initialSubtitleVtt;
  const playlistUrl = resolveChunkTargetUrl(
    stream.url,
    stream.headers,
    undefined,
    stream.browserDirect,
  );
  const baseUrl = extractUpstreamBaseUrl(playlistUrl);
  const text = await fetchText(playlistUrl, opts.signal, opts.onRetry);
  let playlist: MediaPlaylist | null = null;
  let audioPlaylist: MediaPlaylist | null = null;
  let chosenVariantUri = baseUrl;

  if (isMasterPlaylist(text)) {
    const masterText = text;
    const masterBaseUrl = baseUrl;
    const allVariants = parseMasterPlaylist(masterText, masterBaseUrl);
    const preferredVariant = pickVariant(allVariants);
    if (!preferredVariant) throw new Error("No downloadable video rendition was found.");

    const orderedVariants = [
      preferredVariant,
      ...[...allVariants].reverse().filter((v) => v.uri !== preferredVariant.uri),
    ];

    const audioTracks = parseAudioTracks(masterText, masterBaseUrl);
    let lastVariantErr: unknown = null;

    for (const variant of orderedVariants) {
      try {
        const variantUrl = resolveChunkTargetUrl(
          variant.uri,
          stream.headers,
          undefined,
          stream.browserDirect,
        );
        const variantBaseUrl = extractUpstreamBaseUrl(variantUrl);
        const variantText = await fetchText(variantUrl, opts.signal, opts.onRetry);
        const parsed = parseMediaPlaylist(variantText, variantBaseUrl);
        if (parsed.encrypted) {
          lastVariantErr = new PermanentDownloadError(
            "This stream uses DRM protection and can't be saved offline.",
          );
          continue;
        }
        if (!parsed.segments.length) {
          lastVariantErr = new Error("This stream variant has no segments to download.");
          continue;
        }
        playlist = parsed;
        chosenVariantUri = variant.uri;

        const chosenAudio = pickAudioRendition(audioTracks, {
          groupId: variant.audioGroup,
          audio: opts.audio,
          lang: opts.lang,
        });
        if (chosenAudio) {
          try {
            const audioUrl = resolveChunkTargetUrl(
              chosenAudio.uri,
              stream.headers,
              undefined,
              stream.browserDirect,
            );
            const audioBaseUrl = extractUpstreamBaseUrl(audioUrl);
            const audioText = await fetchText(audioUrl, opts.signal, opts.onRetry);
            const parsedAudio = parseMediaPlaylist(audioText, audioBaseUrl);
            if (
              !parsedAudio.encrypted &&
              parsedAudio.segments.length > 0 &&
              !parsedAudio.initSegment
            ) {
              audioPlaylist = parsedAudio;
            }
          } catch {
            /* fallback cleanly if separate audio playlist is unavailable */
          }
        }
        break;
      } catch (err) {
        if (opts.signal?.aborted) throw err;
        lastVariantErr = err;
      }
    }

    if (!playlist) {
      throw lastVariantErr instanceof Error
        ? lastVariantErr
        : new Error("No downloadable video rendition was found.");
    }

    if (opts.includeSubtitles && !subtitleVtt) {
      subtitleVtt = await fetchHlsSubtitleFallbackVtt(
        masterText,
        masterBaseUrl,
        opts,
        stream.headers,
        stream.browserDirect,
      );
    }
  } else {
    playlist = parseMediaPlaylist(text, baseUrl);
    if (playlist.encrypted) {
      throw new Error("This stream uses DRM protection and can't be saved offline.");
    }
    if (!playlist.segments.length) {
      throw new Error("This stream has no segments to download.");
    }
  }

  const isFmp4 =
    Boolean(playlist.initSegment) || /\.(m4s|mp4)(\?|$)/i.test(playlist.segments[0] ?? "");
  const effectiveAudioPlaylist = !isFmp4 ? audioPlaylist : null;

  const videoCount = (playlist.initSegment ? 1 : 0) + playlist.segments.length;
  const audioCount = effectiveAudioPlaylist ? effectiveAudioPlaylist.segments.length : 0;
  const totalUnits = videoCount + audioCount;

  const useCheckpoint = Boolean(opts.jobId && hasIndexedDb());
  if (useCheckpoint && opts.jobId) {
    const existingMeta = await chunkStorage.getJobMeta(opts.jobId);
    if (
      existingMeta &&
      (existingMeta.kind !== "hls" ||
        existingMeta.videoCount !== videoCount ||
        existingMeta.isFmp4 !== isFmp4)
    ) {
      await chunkStorage.clearJobChunks(opts.jobId);
    }
    if (!subtitleVtt && existingMeta?.subtitleVtt && opts.includeSubtitles) {
      subtitleVtt = existingMeta.subtitleVtt;
    }
    await chunkStorage.putJobMeta(opts.jobId, {
      kind: "hls",
      videoCount,
      audioCount,
      isFmp4,
      variantUri: chosenVariantUri,
      ...(subtitleVtt ? { subtitleVtt } : {}),
      updatedAt: Date.now(),
    });
  }

  const cooldown: RateCooldown = { until: 0 };
  let done = 0;
  const onSegmentDone = () => {
    done++;
    opts.onProgress?.(Math.min(1, done / Math.max(1, totalUnits)));
  };

  try {
    // Strict concurrency = 1: finish video segments sequentially, then optional audio segments sequentially.
    const videoParts = await fetchMediaSegmentsSequential(playlist, {
      jobId: opts.jobId,
      trackKind: "v",
      useCheckpoint,
      signal: opts.signal,
      cooldown,
      streamHeaders: stream.headers,
      browserDirect: stream.browserDirect,
      onSegmentDone,
      onRetry: opts.onRetry,
      waitIfThrottled: opts.waitIfThrottled,
      isActivelyPlaying: opts.isActivelyPlaying,
    });
    const audioParts = effectiveAudioPlaylist
      ? await fetchMediaSegmentsSequential(effectiveAudioPlaylist, {
          jobId: opts.jobId,
          trackKind: "a",
          useCheckpoint,
          signal: opts.signal,
          cooldown,
          streamHeaders: stream.headers,
          browserDirect: stream.browserDirect,
          onSegmentDone,
          onRetry: opts.onRetry,
          waitIfThrottled: opts.waitIfThrottled,
          isActivelyPlaying: opts.isActivelyPlaying,
        })
      : [];

    let rawParts: BlobPart[] = videoParts;
    if (audioParts.length > 0) {
      try {
        rawParts = muxMpegTsVideoAndAudio(videoParts, audioParts);
      } catch {
        rawParts = videoParts;
      }
    }

    const safeEmbedSubs = (mp4Bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => {
      if (!opts.includeSubtitles || !subtitleVtt) return mp4Bytes;
      try {
        return embedSubtitlesInMp4(
          mp4Bytes,
          subtitleVtt,
          opts.lang ?? "en",
        ) as Uint8Array<ArrayBuffer>;
      } catch {
        return mp4Bytes;
      }
    };

    if (isFmp4 && !(opts.includeSubtitles && subtitleVtt)) {
      const outBlob = new Blob(rawParts, { type: "video/mp4" });
      if (outBlob.size === 0) {
        throw new PermanentDownloadError("Downloaded stream returned empty data.");
      }
      if (useCheckpoint && opts.jobId) {
        await chunkStorage.clearJobChunks(opts.jobId);
      }
      return {
        blob: outBlob,
        ext: "mp4",
        mimeType: "video/mp4",
        subtitleVtt,
      };
    }

    const bytes = concatBytes(rawParts);
    if (bytes.byteLength === 0) {
      throw new PermanentDownloadError("Downloaded stream returned empty data.");
    }
    if (!isFmp4) {
      const remuxed = transmuxTsToMp4(bytes);
      if (remuxed) {
        const finalBytes = safeEmbedSubs(remuxed as Uint8Array<ArrayBuffer>);
        if (useCheckpoint && opts.jobId) {
          await chunkStorage.clearJobChunks(opts.jobId);
        }
        return {
          blob: new Blob([finalBytes as BlobPart], { type: "video/mp4" }),
          ext: "mp4",
          mimeType: "video/mp4",
          subtitleVtt,
        };
      }
      if (useCheckpoint && opts.jobId) {
        await chunkStorage.clearJobChunks(opts.jobId);
      }
      return {
        blob: new Blob([bytes as BlobPart], { type: "video/mp2t" }),
        ext: "ts",
        mimeType: "video/mp2t",
        subtitleVtt,
      };
    }

    const finalBytes = safeEmbedSubs(bytes);
    if (useCheckpoint && opts.jobId) {
      await chunkStorage.clearJobChunks(opts.jobId);
    }
    return {
      blob: new Blob([finalBytes as BlobPart], { type: "video/mp4" }),
      ext: "mp4",
      mimeType: "video/mp4",
      subtitleVtt,
    };
  } catch (err) {
    // Only discard partial downloaded segments if the user explicitly cancelled!
    if (opts.signal?.aborted && useCheckpoint && opts.jobId) {
      await chunkStorage.clearJobChunks(opts.jobId);
    }
    throw err;
  }
}

async function fetchFileChunked(
  stream: ResolvedStream,
  opts: ChunkEngineOptions,
  subtitleVtt: string | null,
): Promise<{ blob: Blob; ext: string; mimeType: string; subtitleVtt: string | null }> {
  const mimeType = "video/mp4";
  const jobId =
    opts.jobId ?? `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const useIdb = hasIndexedDb();
  const persistAcrossReloads = Boolean(useIdb && opts.jobId);
  const needsSubtitleEmbed = Boolean(opts.includeSubtitles && subtitleVtt);

  let received = 0;
  let totalExpected = 0;
  let supportsRanges = false;
  let chunkIndex = 0;
  let storedInIdbCount = 0;
  const memBlobs: Blob[] = [];
  let pendingParts: Uint8Array[] = [];
  let pendingBytes = 0;

  if (persistAcrossReloads) {
    const [savedInfo, savedMeta] = await Promise.all([
      chunkStorage.inspectJobChunks(jobId),
      chunkStorage.getJobMeta(jobId),
    ]);
    if (savedMeta?.kind === "hls") {
      await chunkStorage.clearJobChunks(jobId);
    } else if (savedInfo.totalBytes > 0) {
      received = savedInfo.totalBytes;
      chunkIndex = savedInfo.count;
      storedInIdbCount = savedInfo.count;
      supportsRanges = true;
      if (savedMeta?.totalExpected && savedMeta.totalExpected > 0) {
        totalExpected = savedMeta.totalExpected;
        opts.onProgress?.(Math.min(0.99, received / totalExpected));
      }
    }
  }

  const flushPending = async () => {
    if (!pendingBytes) return;
    const partBlob = new Blob(pendingParts as BlobPart[], { type: mimeType });
    pendingParts = [];
    pendingBytes = 0;
    const idx = chunkIndex++;
    if (useIdb) {
      const saved = await chunkStorage.putChunk(jobId, idx, partBlob);
      if (saved) {
        storedInIdbCount++;
        return;
      }
    }
    memBlobs.push(partBlob);
  };

  const targetUrl = resolveChunkTargetUrl(
    stream.url,
    stream.headers,
    `${opts.filename}.mp4`,
    stream.browserDirect,
  );
  let hlsRedirectStream: ResolvedStream | null = null;

  try {
    for (let attempt = 0; attempt < 1 + MAX_DOWNLOAD_RETRIES; attempt++) {
      if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      await waitUntilOnline(opts.signal);
      if (opts.waitIfThrottled) await opts.waitIfThrottled(opts.signal);

      const useRangeResume = received > 0 && supportsRanges;
      const init: RequestInit = {};
      if (opts.signal) init.signal = opts.signal;
      if (useRangeResume) {
        init.headers = { Range: `bytes=${received}-` };
      } else if (attempt > 0 && received > 0 && !supportsRanges) {
        // Server didn't support Range resume: reset clean state before retrying from byte 0.
        received = 0;
        chunkIndex = 0;
        storedInIdbCount = 0;
        memBlobs.length = 0;
        pendingParts = [];
        pendingBytes = 0;
        if (useIdb) await chunkStorage.clearJobChunks(jobId);
      }

      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      try {
        let res: Response;
        try {
          res = await fetch(targetUrl, init);
        } catch (fetchErr) {
          if (opts.signal?.aborted) throw fetchErr;
          if (fetchErr instanceof TypeError) {
            const offline = typeof navigator !== "undefined" && navigator.onLine === false;
            if (!offline && !isSameOriginProxyOrRelative(targetUrl)) {
              throw new PermanentDownloadError("Download blocked by CORS or network restriction.");
            }
            throw new Error(fetchErr.message || "Network connection interrupted");
          }
          throw fetchErr;
        }
        if (!res.ok) {
          if (
            res.status === 416 &&
            useRangeResume &&
            totalExpected > 0 &&
            received >= totalExpected
          ) {
            break;
          }
          throw await classifyFailedResponse(res);
        }

        const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
        if (/mpegurl|m3u8/i.test(contentType)) {
          await res.body?.cancel().catch(() => {});
          if (useIdb) await chunkStorage.clearJobChunks(jobId);
          hlsRedirectStream = { ...stream, type: "hls", url: targetUrl };
          break;
        }

        // If we asked for a Range resume and the upstream returned 200 (full file from byte 0),
        // reset stored chunks so we don't duplicate bytes.
        if (useRangeResume && res.status !== 206) {
          received = 0;
          chunkIndex = 0;
          storedInIdbCount = 0;
          memBlobs.length = 0;
          pendingParts = [];
          pendingBytes = 0;
          if (useIdb) await chunkStorage.clearJobChunks(jobId);
        }

        const acceptRanges = (res.headers.get("accept-ranges") ?? "").toLowerCase();
        if (res.status === 206 || acceptRanges.includes("bytes")) {
          supportsRanges = true;
        }
        const contentRange = res.headers.get("content-range");
        if (contentRange) {
          const totalMatch = contentRange.match(/\/(\d+)$/);
          if (totalMatch?.[1]) totalExpected = Number(totalMatch[1]);
        } else if (!useRangeResume || res.status !== 206) {
          const len = Number(res.headers.get("content-length") ?? 0);
          if (len > 0) totalExpected = len;
        }

        if (persistAcrossReloads && totalExpected > 0) {
          await chunkStorage.putJobMeta(jobId, {
            kind: "file",
            totalExpected,
            ...(subtitleVtt ? { subtitleVtt } : {}),
            updatedAt: Date.now(),
          });
        }

        if (!res.body) {
          const buf = await res.arrayBuffer();
          const slice = new Uint8Array(buf);
          if (received === 0) {
            const prefix = inspectChunkPrefix(slice);
            if (prefix === "hls") {
              if (useIdb) await chunkStorage.clearJobChunks(jobId);
              hlsRedirectStream = { ...stream, type: "hls", url: targetUrl };
              break;
            }
            if (prefix === "html") {
              throw new PermanentDownloadError(
                "Source returned an HTML page instead of video data.",
              );
            }
            if (prefix === "json-error" || contentType.includes("application/json")) {
              throw new PermanentDownloadError(
                "Source returned an error response instead of video data.",
              );
            }
          }
          received += slice.byteLength;
          pendingParts.push(slice);
          pendingBytes += slice.byteLength;
          await flushPending();
          opts.onProgress?.(1);
          break;
        }

        reader = res.body.getReader();
        for (;;) {
          if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
          if (opts.waitIfThrottled) await opts.waitIfThrottled(opts.signal);

          const { done, value } = await reader.read();
          if (done) break;
          if (!value?.byteLength) continue;

          if (received === 0) {
            const prefix = inspectChunkPrefix(value);
            if (prefix === "hls") {
              await reader.cancel().catch(() => {});
              if (useIdb) await chunkStorage.clearJobChunks(jobId);
              hlsRedirectStream = { ...stream, type: "hls", url: targetUrl };
              break;
            }
            if (prefix === "html") {
              await reader.cancel().catch(() => {});
              throw new PermanentDownloadError(
                "Source returned an HTML page instead of video data.",
              );
            }
            if (prefix === "json-error" || contentType.includes("application/json")) {
              await reader.cancel().catch(() => {});
              throw new PermanentDownloadError(
                "Source returned an error response instead of video data.",
              );
            }
          }

          pendingParts.push(value);
          pendingBytes += value.byteLength;
          received += value.byteLength;

          if (pendingBytes >= CHUNK_FLUSH_BYTES) {
            await flushPending();
            if (opts.isActivelyPlaying?.()) {
              await waitAbortable(ACTIVE_PLAYBACK_SEGMENT_DELAY_MS, opts.signal);
            }
          }
          if (totalExpected > 0) {
            opts.onProgress?.(Math.min(1, received / totalExpected));
          }
        }
        if (hlsRedirectStream) break;

        await flushPending();
        opts.onProgress?.(1);
        break;
      } catch (err) {
        // Flush any buffered bytes before retrying so Range resume never loses partial progress!
        await flushPending().catch(() => {});
        if (reader) {
          try {
            await reader.cancel();
          } catch {
            /* ignore */
          }
        }
        if (opts.signal?.aborted || err instanceof PermanentDownloadError) throw err;
        if (attempt >= MAX_DOWNLOAD_RETRIES) {
          throw err instanceof Error ? err : new Error("Download failed");
        }
        const errObj = err instanceof Error ? err : new Error("Network connection lost");
        opts.onRetry?.(attempt + 1, errObj);
        const backoffMs = Math.min(8000, 500 * 2 ** attempt);
        await waitAbortable(backoffMs, opts.signal);
      }
    }

    if (hlsRedirectStream) {
      return await fetchHlsChunked(hlsRedirectStream, opts, subtitleVtt);
    }

    let finalBlob: Blob | null = null;
    if (storedInIdbCount > 0) {
      const assembled = await chunkStorage.assembleJobBlob(jobId, mimeType);
      if (assembled) {
        finalBlob =
          memBlobs.length > 0 ? new Blob([assembled, ...memBlobs], { type: mimeType }) : assembled;
      }
    }
    if (!finalBlob) {
      finalBlob = new Blob(memBlobs, { type: mimeType });
    }
    if (finalBlob.size === 0) {
      throw new PermanentDownloadError("Downloaded video file was empty.");
    }

    if (needsSubtitleEmbed && subtitleVtt) {
      try {
        const rawBytes = await readBlobBytes(finalBlob);
        const embedded = embedSubtitlesInMp4(rawBytes, subtitleVtt, opts.lang ?? "en");
        finalBlob = new Blob([embedded as BlobPart], { type: mimeType });
      } catch {
        /* keep valid raw MP4 if subtitle box embedding fails on edge container */
      }
    }

    if (useIdb) {
      await chunkStorage.clearJobChunks(jobId);
    }

    return { blob: finalBlob, ext: "mp4", mimeType, subtitleVtt };
  } catch (err) {
    // Preserve downloaded bytes in IndexedDB across crashes/reloads/network interruptions;
    // ONLY clear saved chunks if explicitly aborted by user cancellation!
    if (opts.signal?.aborted && useIdb) {
      await chunkStorage.clearJobChunks(jobId);
    }
    throw err;
  }
}

async function fetchBestSubtitleVtt(
  stream: ResolvedStream,
  opts: ChunkEngineOptions,
): Promise<string | null> {
  if (!opts.includeSubtitles || !stream.subtitles?.length) return null;
  const usable = stream.subtitles.filter((s) => Boolean(s.url) && !isThumbnailSubtitleTrack(s));
  if (!usable.length) return null;

  const targetLang = opts.lang ?? "en";
  const matchesTarget = (s: { lang: string; label: string }) =>
    targetLang === "fr"
      ? s.lang.toLowerCase().startsWith("fr") || /french|fran[cç]ais/i.test(s.label)
      : s.lang.toLowerCase().startsWith("en") || /english/i.test(s.label);
  const isFullDialogue = (s: { label: string }) => !/sign|song/i.test(s.label);

  const ordered = [
    ...usable.filter((s) => matchesTarget(s) && isFullDialogue(s)),
    ...usable.filter((s) => matchesTarget(s) && !isFullDialogue(s)),
    ...usable.filter((s) => !matchesTarget(s) && isFullDialogue(s)),
    ...usable.filter((s) => !matchesTarget(s) && !isFullDialogue(s)),
  ];

  for (const candidate of ordered) {
    try {
      const subUrl = resolveChunkTargetUrl(
        candidate.url,
        stream.headers,
        undefined,
        stream.browserDirect,
      );
      const res = await fetchWithRetry(subUrl, opts.signal, 2);
      const rawText = await res.text();
      if (
        !rawText.trim() ||
        /^\s*(<!doctype|<html\b|\{)/i.test(rawText) ||
        /#xywh=\d+,\d+,\d+,\d+/i.test(rawText)
      ) {
        continue;
      }
      const vtt = convertSubtitleToVtt(rawText);
      if (parseVtt(vtt).length === 0) continue;
      return vtt;
    } catch {
      /* try next subtitle candidate */
    }
  }
  return null;
}

export async function runChunkedDownload(
  stream: ResolvedStream,
  opts: ChunkEngineOptions,
): Promise<ChunkEngineResult> {
  const subtitleVtt = opts.includeSubtitles ? await fetchBestSubtitleVtt(stream, opts) : null;
  const resolvedType = stream.type === "hls" || isHlsStreamUrl(stream.url) ? "hls" : "mp4";

  if (resolvedType === "mp4" && /^https?:\/\//i.test(stream.url)) {
    const fsPlugin = await resolveCapacitorFilesystem();
    if (fsPlugin?.downloadFile) {
      try {
        opts.onProgress?.(0.15);
        const downloaded = await fsPlugin.downloadFile({
          url: stream.url,
          path: `${opts.filename}.mp4`,
          directory: "DOCUMENTS",
          ...(stream.headers ? { headers: stream.headers } : {}),
        });
        opts.onProgress?.(1);
        return {
          blob: new Blob([], { type: "video/mp4" }),
          ext: "mp4",
          mimeType: "video/mp4",
          subtitleVtt,
          ...(downloaded?.path ? { nativeUri: downloaded.path } : {}),
        };
      } catch {
        /* fall back cleanly to proxied chunked download if native downloadFile fails */
      }
    }
  }

  const video =
    resolvedType === "hls"
      ? await fetchHlsChunked(stream, opts, subtitleVtt)
      : await fetchFileChunked(stream, opts, subtitleVtt);

  return {
    blob: video.blob,
    ext: video.ext,
    mimeType: video.mimeType,
    subtitleVtt: opts.includeSubtitles ? (video.subtitleVtt ?? subtitleVtt) : null,
  };
}
