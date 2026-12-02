import { Transmuxer } from "mux.js/lib/mp4/transmuxer";
import { convertSubtitleToVtt, parseVtt } from "@/lib/player/subtitles";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("ascii");

interface BoxHeader {
  type: string;
  offset: number;
  size: number;
  headerSize: number;
}

function readUint32(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset]! << 24) |
      (buf[offset + 1]! << 16) |
      (buf[offset + 2]! << 8) |
      buf[offset + 3]!) >>>
    0
  );
}

function writeUint32(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

function writeUint16(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >>> 8) & 0xff;
  buf[offset + 1] = value & 0xff;
}

function readBoxHeader(buf: Uint8Array, offset: number, end: number): BoxHeader | null {
  if (offset + 8 > end) return null;
  let size = readUint32(buf, offset);
  const type = textDecoder.decode(buf.subarray(offset + 4, offset + 8));
  let headerSize = 8;
  if (size === 1) {
    if (offset + 16 > end) return null;
    const hi = readUint32(buf, offset + 8);
    const lo = readUint32(buf, offset + 12);
    size = hi * 4294967296 + lo;
    headerSize = 16;
  } else if (size === 0) {
    size = end - offset;
  }
  if (size < headerSize || offset + size > end) return null;
  return { type, offset, size, headerSize };
}

function listTopBoxes(buf: Uint8Array): BoxHeader[] {
  const boxes: BoxHeader[] = [];
  let cursor = 0;
  while (cursor < buf.byteLength) {
    const h = readBoxHeader(buf, cursor, buf.byteLength);
    if (!h) break;
    boxes.push(h);
    cursor += h.size;
  }
  return boxes;
}

function makeBox(type: string, ...parts: Uint8Array[]): Uint8Array {
  let payloadLen = 0;
  for (const p of parts) payloadLen += p.byteLength;
  const total = 8 + payloadLen;
  const out = new Uint8Array(total);
  writeUint32(out, 0, total);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  let cursor = 8;
  for (const p of parts) {
    out.set(p, cursor);
    cursor += p.byteLength;
  }
  return out;
}

function makeFullBox(
  type: string,
  version: number,
  flags: number,
  ...parts: Uint8Array[]
): Uint8Array {
  const vf = new Uint8Array(4);
  vf[0] = version & 0xff;
  vf[1] = (flags >>> 16) & 0xff;
  vf[2] = (flags >>> 8) & 0xff;
  vf[3] = flags & 0xff;
  return makeBox(type, vf, ...parts);
}

function encodeIso639Lang(lang: "en" | "fr"): number {
  const code = lang === "fr" ? "fre" : "eng";
  return (
    (((code.charCodeAt(0) - 0x60) & 0x1f) << 10) |
    (((code.charCodeAt(1) - 0x60) & 0x1f) << 5) |
    ((code.charCodeAt(2) - 0x60) & 0x1f)
  );
}

function findChildBox(
  buf: Uint8Array,
  parentStart: number,
  parentEnd: number,
  targetType: string,
): BoxHeader | null {
  let cursor = parentStart;
  while (cursor < parentEnd) {
    const h = readBoxHeader(buf, cursor, parentEnd);
    if (!h) break;
    if (h.type === targetType) return h;
    cursor += h.size;
  }
  return null;
}

function readMvhdInfo(moov: Uint8Array): {
  version: number;
  timescale: number;
  duration: number;
  nextTrackId: number;
  nextTrackIdOffsetInMoov: number;
} | null {
  const mvhd = findChildBox(moov, 8, moov.byteLength, "mvhd");
  if (!mvhd) return null;
  const body = mvhd.offset + mvhd.headerSize;
  const version = moov[body] ?? 0;
  if (version === 1) {
    if (mvhd.size < 120) return null;
    const timescale = readUint32(moov, body + 20) || 1000;
    const durHi = readUint32(moov, body + 24);
    const durLo = readUint32(moov, body + 28);
    const nextTrackIdOffsetInMoov = body + 108;
    const nextTrackId = readUint32(moov, nextTrackIdOffsetInMoov) || 1;
    return {
      version,
      timescale,
      duration: durHi * 4294967296 + durLo,
      nextTrackId,
      nextTrackIdOffsetInMoov,
    };
  }
  if (mvhd.size < 108) return null;
  const timescale = readUint32(moov, body + 12) || 1000;
  const duration = readUint32(moov, body + 16);
  const nextTrackIdOffsetInMoov = body + 96;
  const nextTrackId = readUint32(moov, nextTrackIdOffsetInMoov) || 1;
  return { version, timescale, duration, nextTrackId, nextTrackIdOffsetInMoov };
}

function readFirstVideoDimensions(moov: Uint8Array): { width: number; height: number } {
  let cursor = 8;
  while (cursor < moov.byteLength) {
    const box = readBoxHeader(moov, cursor, moov.byteLength);
    if (!box) break;
    if (box.type === "trak") {
      const tkhd = findChildBox(moov, box.offset + box.headerSize, box.offset + box.size, "tkhd");
      if (tkhd) {
        const b = tkhd.offset + tkhd.headerSize;
        const ver = moov[b] ?? 0;
        const dimOffset = ver === 1 ? b + 88 : b + 76;
        if (dimOffset + 8 <= tkhd.offset + tkhd.size) {
          const w = readUint32(moov, dimOffset) >>> 16;
          const h = readUint32(moov, dimOffset + 4) >>> 16;
          if (w > 0 && h > 0) return { width: w, height: h };
        }
      }
    }
    cursor += box.size;
  }
  return { width: 1280, height: 720 };
}

function shiftBoxOffsetsInPlace(
  buf: Uint8Array,
  start: number,
  end: number,
  delta: number,
  onlyAtOrAfterOffset: number,
): void {
  if (delta === 0) return;
  const containers = new Set(["moov", "trak", "mdia", "minf", "stbl", "moof", "traf"]);
  let cursor = start;
  while (cursor < end) {
    const box = readBoxHeader(buf, cursor, end);
    if (!box) break;
    const contentStart = box.offset + box.headerSize;
    const boxEnd = box.offset + box.size;
    if (containers.has(box.type)) {
      shiftBoxOffsetsInPlace(buf, contentStart, boxEnd, delta, onlyAtOrAfterOffset);
    } else if (box.type === "stco" && box.size >= 16) {
      const count = readUint32(buf, contentStart + 4);
      for (let i = 0; i < count; i++) {
        const pos = contentStart + 8 + i * 4;
        if (pos + 4 > boxEnd) break;
        const oldVal = readUint32(buf, pos);
        if (oldVal >= onlyAtOrAfterOffset) {
          writeUint32(buf, pos, oldVal + delta);
        }
      }
    } else if (box.type === "co64" && box.size >= 16) {
      const count = readUint32(buf, contentStart + 4);
      for (let i = 0; i < count; i++) {
        const pos = contentStart + 8 + i * 8;
        if (pos + 8 > boxEnd) break;
        const hi = readUint32(buf, pos);
        const lo = readUint32(buf, pos + 4);
        const oldVal = hi * 4294967296 + lo;
        if (oldVal >= onlyAtOrAfterOffset) {
          const nextVal = oldVal + delta;
          writeUint32(buf, pos, Math.floor(nextVal / 4294967296));
          writeUint32(buf, pos + 4, nextVal >>> 0);
        }
      }
    } else if (box.type === "tfhd" && box.size >= 16) {
      const flags =
        ((buf[contentStart + 1]! << 16) |
          (buf[contentStart + 2]! << 8) |
          buf[contentStart + 3]!) >>>
        0;
      if ((flags & 0x01) !== 0 && contentStart + 16 <= boxEnd) {
        const pos = contentStart + 8;
        const hi = readUint32(buf, pos);
        const lo = readUint32(buf, pos + 4);
        const oldVal = hi * 4294967296 + lo;
        if (oldVal >= onlyAtOrAfterOffset) {
          const nextVal = oldVal + delta;
          writeUint32(buf, pos, Math.floor(nextVal / 4294967296));
          writeUint32(buf, pos + 4, nextVal >>> 0);
        }
      }
    }
    cursor = boxEnd;
  }
}

interface TimelineSample {
  durationMs: number;
  data: Uint8Array;
}

function buildTx3gSamples(vttText: string): { samples: TimelineSample[]; totalMs: number } {
  const normalized = convertSubtitleToVtt(vttText);
  const rawCues = parseVtt(normalized);
  if (rawCues.length === 0) return { samples: [], totalMs: 0 };

  // Merge simultaneous or near-simultaneous cues so tx3g sequential samples never drop a speaker line.
  const mergedCues: { startMs: number; endMs: number; text: string }[] = [];
  for (const cue of rawCues) {
    const startMs = Math.max(0, Math.round(cue.start * 1000));
    const endMs = Math.max(startMs + 50, Math.round(cue.end * 1000));
    const prev = mergedCues[mergedCues.length - 1];
    if (prev && startMs <= prev.startMs + 80) {
      if (!prev.text.split("\n").includes(cue.text)) {
        prev.text = `${prev.text}\n${cue.text}`;
      }
      prev.endMs = Math.max(prev.endMs, endMs);
    } else {
      mergedCues.push({ startMs, endMs, text: cue.text });
    }
  }

  const samples: TimelineSample[] = [];
  let cursorMs = 0;

  for (let i = 0; i < mergedCues.length; i++) {
    const cue = mergedCues[i]!;
    const startMs = Math.max(cursorMs, cue.startMs);
    const nextCueStartMs =
      i + 1 < mergedCues.length ? mergedCues[i + 1]!.startMs : Number.POSITIVE_INFINITY;
    const endMs = Math.min(Math.max(startMs + 50, cue.endMs), nextCueStartMs);
    if (endMs <= startMs) continue;

    if (startMs > cursorMs) {
      samples.push({
        durationMs: startMs - cursorMs,
        data: new Uint8Array([0, 0]),
      });
    }

    let utf8 = textEncoder.encode(cue.text);
    if (utf8.byteLength > 65535) {
      utf8 = utf8.subarray(0, 65535);
    }
    const sampleData = new Uint8Array(2 + utf8.byteLength);
    writeUint16(sampleData, 0, utf8.byteLength);
    sampleData.set(utf8, 2);

    samples.push({
      durationMs: endMs - startMs,
      data: sampleData,
    });
    cursorMs = endMs;
  }

  return { samples, totalMs: cursorMs };
}

function buildSubtitleTrakBox(params: {
  trackId: number;
  movieTimescale: number;
  totalDurationMs: number;
  lang: "en" | "fr";
  videoWidth: number;
  videoHeight: number;
  samples: TimelineSample[];
  chunkOffsetPlaceholder: number;
}): { trakBox: Uint8Array; stcoOffsetFromTrakStart: number } {
  const boxHeight = Math.max(60, Math.round(params.videoHeight * 0.16));
  const boxY = Math.max(0, params.videoHeight - boxHeight - 24);
  const movieDurInMovieTimescale = Math.max(
    1,
    Math.round((params.totalDurationMs / 1000) * params.movieTimescale),
  );

  // tkhd (version 0, 84 bytes payload)
  const tkhdPayload = new Uint8Array(80);
  writeUint32(tkhdPayload, 8, params.trackId);
  writeUint32(tkhdPayload, 16, movieDurInMovieTimescale);
  // Unity matrix at offset 36..71
  writeUint32(tkhdPayload, 36, 0x00010000);
  writeUint32(tkhdPayload, 52, 0x00010000);
  writeUint32(tkhdPayload, 68, 0x40000000);
  writeUint32(tkhdPayload, 72, (params.videoWidth & 0xffff) << 16);
  writeUint32(tkhdPayload, 76, (boxHeight & 0xffff) << 16);
  const tkhd = makeFullBox("tkhd", 0, 0x000003, tkhdPayload);

  // mdhd (timescale = 1000 ms)
  const mdhdPayload = new Uint8Array(20);
  writeUint32(mdhdPayload, 8, 1000);
  writeUint32(mdhdPayload, 12, params.totalDurationMs);
  writeUint16(mdhdPayload, 16, encodeIso639Lang(params.lang));
  const mdhd = makeFullBox("mdhd", 0, 0, mdhdPayload);

  // hdlr ("sbtl" subtitle handler)
  const handlerName = textEncoder.encode("SHADOW Subtitles\0");
  const hdlrPayload = new Uint8Array(20 + handlerName.byteLength);
  hdlrPayload.set(textEncoder.encode("sbtl"), 4);
  hdlrPayload.set(handlerName, 20);
  const hdlr = makeFullBox("hdlr", 0, 0, hdlrPayload);

  // nmhd + dinf/dref/url
  const nmhd = makeFullBox("nmhd", 0, 1);
  const urlBox = makeFullBox("url ", 0, 1);
  const drefBody = new Uint8Array(4);
  writeUint32(drefBody, 0, 1);
  const dref = makeFullBox("dref", 0, 0, drefBody, urlBox);
  const dinf = makeBox("dinf", dref);

  // stsd with tx3g timed text sample entry
  const ftabPayload = new Uint8Array(2 + 2 + 1 + 10);
  writeUint16(ftabPayload, 0, 1); // entry_count = 1
  writeUint16(ftabPayload, 2, 1); // font_ID = 1
  ftabPayload[4] = 10; // name len
  ftabPayload.set(textEncoder.encode("Sans-Serif"), 5);
  const ftab = makeBox("ftab", ftabPayload);

  const tx3gBody = new Uint8Array(30);
  writeUint32(tx3gBody, 0, 0x20000000); // displayFlags: proportional + continuous karaoke / clean overlay
  tx3gBody[4] = 1; // horizontal justification: center
  tx3gBody[5] = 255; // vertical justification: bottom
  tx3gBody[6] = 0; // bg r
  tx3gBody[7] = 0; // bg g
  tx3gBody[8] = 0; // bg b
  tx3gBody[9] = 140; // bg alpha
  writeUint16(tx3gBody, 10, boxY); // defaultTextBox top
  writeUint16(tx3gBody, 12, 0); // left
  writeUint16(tx3gBody, 14, boxY + boxHeight); // bottom
  writeUint16(tx3gBody, 16, params.videoWidth); // right
  writeUint16(tx3gBody, 22, 1); // fontID = 1
  tx3gBody[24] = 0; // faceFlags
  tx3gBody[25] = Math.max(18, Math.round(params.videoHeight * 0.045)); // fontSize
  tx3gBody[26] = 255; // text color R
  tx3gBody[27] = 255; // G
  tx3gBody[28] = 255; // B
  tx3gBody[29] = 255; // A

  const tx3gEntryHeader = new Uint8Array(8);
  writeUint16(tx3gEntryHeader, 6, 1); // data_reference_index = 1
  const tx3gBox = makeBox("tx3g", tx3gEntryHeader, tx3gBody, ftab);
  const stsdCount = new Uint8Array(4);
  writeUint32(stsdCount, 0, 1);
  const stsd = makeFullBox("stsd", 0, 0, stsdCount, tx3gBox);

  // stts (RLE by duration)
  const sttsEntries: { count: number; delta: number }[] = [];
  for (const s of params.samples) {
    const last = sttsEntries[sttsEntries.length - 1];
    if (last && last.delta === s.durationMs) {
      last.count++;
    } else {
      sttsEntries.push({ count: 1, delta: s.durationMs });
    }
  }
  const sttsBody = new Uint8Array(4 + sttsEntries.length * 8);
  writeUint32(sttsBody, 0, sttsEntries.length);
  sttsEntries.forEach((e, idx) => {
    writeUint32(sttsBody, 4 + idx * 8, e.count);
    writeUint32(sttsBody, 8 + idx * 8, e.delta);
  });
  const stts = makeFullBox("stts", 0, 0, sttsBody);

  // stsc (all subtitle samples stored in 1 contiguous chunk)
  const stscBody = new Uint8Array(4 + 12);
  writeUint32(stscBody, 0, 1);
  writeUint32(stscBody, 4, 1); // first_chunk
  writeUint32(stscBody, 8, params.samples.length); // samples_per_chunk
  writeUint32(stscBody, 12, 1); // sample_description_index
  const stsc = makeFullBox("stsc", 0, 0, stscBody);

  // stsz (variable sample sizes)
  const stszBody = new Uint8Array(8 + params.samples.length * 4);
  writeUint32(stszBody, 0, 0);
  writeUint32(stszBody, 4, params.samples.length);
  params.samples.forEach((s, idx) => {
    writeUint32(stszBody, 8 + idx * 4, s.data.byteLength);
  });
  const stsz = makeFullBox("stsz", 0, 0, stszBody);

  // stco (1 chunk offset pointing to our appended mdat)
  const stcoBody = new Uint8Array(8);
  writeUint32(stcoBody, 0, 1);
  writeUint32(stcoBody, 4, params.chunkOffsetPlaceholder);
  const stco = makeFullBox("stco", 0, 0, stcoBody);

  const stbl = makeBox("stbl", stsd, stts, stsc, stsz, stco);
  const minf = makeBox("minf", nmhd, dinf, stbl);
  const mdia = makeBox("mdia", mdhd, hdlr, minf);
  const trakBox = makeBox("trak", tkhd, mdia);

  // Locate exact byte offset of the stco chunk_offset uint32 inside trakBox
  const stcoOffsetFromTrakStart = trakBox.byteLength - 4;
  return { trakBox, stcoOffsetFromTrakStart };
}

/**
 * Remuxes MPEG-TS segments into a standard fragmented MP4 container cleanly in memory.
 * Returns null if the input bytes aren't a valid MPEG-TS stream (e.g. tiny mock buffers).
 */
export function transmuxTsToMp4(tsBytes: Uint8Array): Uint8Array | null {
  if (tsBytes.byteLength < 188 || tsBytes[0] !== 0x47) {
    return null;
  }
  try {
    const initSegments: Uint8Array[] = [];
    const dataChunks: Uint8Array[] = [];
    let sawInit = false;

    const transmuxer = new Transmuxer({ keepOriginalTimestamps: false });
    transmuxer.on("data", (segment) => {
      if (!sawInit && segment.initSegment && segment.initSegment.byteLength > 0) {
        initSegments.push(segment.initSegment);
        sawInit = true;
      }
      if (segment.data && segment.data.byteLength > 0) {
        dataChunks.push(segment.data);
      }
    });
    transmuxer.push(tsBytes);
    transmuxer.flush();

    if (initSegments.length === 0 || dataChunks.length === 0) return null;

    let total = 0;
    for (const c of initSegments) total += c.byteLength;
    for (const c of dataChunks) total += c.byteLength;
    if (total < 64) return null;

    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of initSegments) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    for (const c of dataChunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    const top = listTopBoxes(merged);
    if (!top.some((b) => b.type === "moov")) return null;
    return merged;
  } catch {
    return null;
  }
}

/**
 * Embeds WebVTT subtitles directly into an MP4 container as an ISO-BMFF `tx3g` timed-text track.
 * Safe no-op (returns input bytes unchanged) if the input isn't a valid MP4 with a `moov` box or has no cues.
 */
export function embedSubtitlesInMp4(
  mp4Bytes: Uint8Array,
  vttText: string,
  lang: "en" | "fr" = "en",
): Uint8Array {
  if (mp4Bytes.byteLength < 32 || !vttText.trim()) return mp4Bytes;

  const topBoxes = listTopBoxes(mp4Bytes);
  const moovBox = topBoxes.find((b) => b.type === "moov");
  const ftypBox = topBoxes.find((b) => b.type === "ftyp");
  if (!moovBox || !ftypBox) return mp4Bytes;

  const { samples, totalMs } = buildTx3gSamples(vttText);
  if (samples.length === 0 || totalMs <= 0) return mp4Bytes;

  const oldMoov = mp4Bytes.subarray(moovBox.offset, moovBox.offset + moovBox.size);
  const mvhd = readMvhdInfo(oldMoov);
  if (!mvhd) return mp4Bytes;

  const newTrackId = mvhd.nextTrackId;
  const dims = readFirstVideoDimensions(oldMoov);

  let mdatPayloadLen = 0;
  for (const s of samples) mdatPayloadLen += s.data.byteLength;
  const subMdat = new Uint8Array(8 + mdatPayloadLen);
  writeUint32(subMdat, 0, subMdat.byteLength);
  subMdat.set(textEncoder.encode("mdat"), 4);
  let mdatCursor = 8;
  for (const s of samples) {
    subMdat.set(s.data, mdatCursor);
    mdatCursor += s.data.byteLength;
  }

  const { trakBox, stcoOffsetFromTrakStart } = buildSubtitleTrakBox({
    trackId: newTrackId,
    movieTimescale: mvhd.timescale,
    totalDurationMs: totalMs,
    lang,
    videoWidth: dims.width,
    videoHeight: dims.height,
    samples,
    chunkOffsetPlaceholder: 0,
  });

  // Update moov: increment mvhd.next_track_id and append our tx3g trak
  const newMoovLen = oldMoov.byteLength + trakBox.byteLength;
  const delta = trakBox.byteLength;
  const moovEnd = moovBox.offset + moovBox.size;

  const out = new Uint8Array(mp4Bytes.byteLength + delta + subMdat.byteLength);
  // Copy prefix up to moov end
  out.set(mp4Bytes.subarray(0, moovEnd), 0);
  // Write updated moov size & next_track_id
  writeUint32(out, moovBox.offset, newMoovLen);
  writeUint32(out, moovBox.offset + mvhd.nextTrackIdOffsetInMoov, newTrackId + 1);
  // Append new subtitle trak inside moov
  const trakStartInOut = moovEnd;
  out.set(trakBox, trakStartInOut);
  // Copy remainder of original MP4 after moov
  const afterMoovSrc = mp4Bytes.subarray(moovEnd);
  out.set(afterMoovSrc, moovEnd + delta);
  // Append subtitle mdat at end of file
  const subMdatStart = mp4Bytes.byteLength + delta;
  out.set(subMdat, subMdatStart);

  // Patch stco / co64 / explicit tfhd base_data_offset values that point to data after old moov
  const originalMoovEnd = moovEnd;
  shiftBoxOffsetsInPlace(out, moovBox.offset + 8, moovEnd, delta, originalMoovEnd);
  // Also shift any remaining top-level moof boxes if fragmented
  let tailCursor = moovEnd + delta;
  while (tailCursor < subMdatStart) {
    const h = readBoxHeader(out, tailCursor, subMdatStart);
    if (!h) break;
    if (h.type === "moof") {
      shiftBoxOffsetsInPlace(
        out,
        h.offset + h.headerSize,
        h.offset + h.size,
        delta,
        originalMoovEnd,
      );
    }
    tailCursor += h.size;
  }

  // Point our subtitle track stco directly to the appended mdat payload
  writeUint32(out, trakStartInOut + stcoOffsetFromTrakStart, subMdatStart + 8);
  return out;
}
