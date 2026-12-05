export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

function parseTimestamp(raw: string): number | null {
  const clean = raw.trim().replace(",", ".");
  const parts = clean.split(":");
  if (parts.length < 2 || parts.length > 3) return null;
  const secPart = parts[parts.length - 1]!;
  const minPart = parts[parts.length - 2]!;
  const hrPart = parts.length === 3 ? parts[0]! : "0";
  const hr = Number(hrPart);
  const min = Number(minPart);
  const sec = Number(secPart);
  if (!Number.isFinite(hr) || !Number.isFinite(min) || !Number.isFinite(sec)) return null;
  return hr * 3600 + min * 60 + sec;
}

function cleanCueText(raw: string): string {
  return raw
    .replace(/\\N/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\\h/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/\{\\[^}]+\}/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
}

function extractTimestampMapOffset(normalized: string): number {
  const m = /^X-TIMESTAMP-MAP=([^\n]+)/im.exec(normalized);
  if (!m?.[1]) return 0;
  const directive = m[1];
  const mpegMatch = /MPEGTS:(\d+)/i.exec(directive);
  const localMatch = /LOCAL:(\d{1,2}:\d{2}:\d{2}(?:[.,]\d{1,3})?)/i.exec(directive);
  if (!mpegMatch && !localMatch) return 0;
  const mpegSec = mpegMatch ? Number(mpegMatch[1]) / 90_000 : 0;
  const localSec = localMatch?.[1] ? (parseTimestamp(localMatch[1]) ?? 0) : 0;
  if (!Number.isFinite(mpegSec) || !Number.isFinite(localSec)) return 0;
  return mpegSec > 0 ? mpegSec - localSec : localSec;
}

export function parseVtt(raw: string): SubtitleCue[] {
  const normalized = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const timestampOffset = extractTimestampMapOffset(normalized);
  const blocks = normalized.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((l) => l.trimEnd())
      .filter((l) => l.length > 0 && !/^X-TIMESTAMP-MAP=/i.test(l));
    if (!lines.length) continue;

    const first = lines[0]!;
    if (first.startsWith("NOTE") || first.startsWith("STYLE") || first.startsWith("REGION")) {
      continue;
    }
    if (first.startsWith("WEBVTT") && !lines.some((l) => l.includes("-->"))) {
      continue;
    }

    const timingIdx = lines.findIndex((l) => l.includes("-->"));
    if (timingIdx < 0) continue;

    const timingLine = lines[timingIdx]!;
    const [left, rightWithSettings] = timingLine.split("-->");
    if (!left || !rightWithSettings) continue;
    const right = rightWithSettings.trim().split(/\s+/)[0] ?? "";

    const rawStart = parseTimestamp(left);
    const rawEnd = parseTimestamp(right);
    if (rawStart === null || rawEnd === null || rawEnd <= rawStart) continue;

    const start = Math.max(0, rawStart + timestampOffset);
    const end = Math.max(start + 0.01, rawEnd + timestampOffset);

    const text = cleanCueText(lines.slice(timingIdx + 1).join("\n"));
    if (!text) continue;
    cues.push({ start, end, text });
  }

  return cues.sort((a, b) => a.start - b.start);
}

export function isThumbnailSubtitleTrack(track: {
  url?: string | null | undefined;
  label?: string | null | undefined;
  kind?: string | null | undefined;
}): boolean {
  const kind = (track.kind ?? "").toLowerCase();
  const label = (track.label ?? "").toLowerCase();
  const url = (track.url ?? "").toLowerCase();
  return (
    kind === "thumbnails" ||
    /thumbnail|sprite|storyboard|\bthumb\b/i.test(label) ||
    /(?:sprite|thumbnails?|storyboard)\.(?:vtt|srt)/i.test(url)
  );
}

function formatAssTimestamp(raw: string): string | null {
  const m = /^\s*(\d+):(\d{2}):(\d{2})[.,](\d{1,3})\s*$/.exec(raw);
  if (!m) return null;
  const h = m[1]!.padStart(2, "0");
  const min = m[2]!;
  const sec = m[3]!;
  const ms = m[4]!.padEnd(3, "0").slice(0, 3);
  return `${h}:${min}:${sec}.${ms}`;
}

function assTimestampSeconds(formatted: string): number {
  const [h = "0", m = "0", s = "0"] = formatted.split(":");
  return Number(h) * 3600 + Number(m) * 60 + Number(s);
}

export function decodeSubtitleBytes(bytes: Uint8Array): string {
  const utf8 = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  if (utf8.includes("\uFFFD")) {
    try {
      return new TextDecoder("windows-1252").decode(bytes);
    } catch {
      return utf8;
    }
  }
  return utf8;
}

const WIN1252_REVERSE_MAP: Record<number, number> = {
  0x20ac: 0x80,
  0x201a: 0x82,
  0x0192: 0x83,
  0x201e: 0x84,
  0x2026: 0x85,
  0x2020: 0x86,
  0x2021: 0x87,
  0x02c6: 0x88,
  0x2030: 0x89,
  0x0160: 0x8a,
  0x2039: 0x8b,
  0x0152: 0x8c,
  0x017d: 0x8e,
  0x2018: 0x91,
  0x2019: 0x92,
  0x201c: 0x93,
  0x201d: 0x94,
  0x2022: 0x95,
  0x2013: 0x96,
  0x2014: 0x97,
  0x02dc: 0x98,
  0x2122: 0x99,
  0x0161: 0x9a,
  0x203a: 0x9b,
  0x0153: 0x9c,
  0x017e: 0x9e,
  0x0178: 0x9f,
};

export function repairUtf8Mojibake(text: string): string {
  if (!/(?:Ã[\x80-\xBF]|â[€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]|Å[“œ¡š])/i.test(text)) {
    return text;
  }
  try {
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      const mapped = code <= 255 ? code : WIN1252_REVERSE_MAP[code];
      if (mapped === undefined) return text;
      bytes[i] = mapped;
    }
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return decoded;
  } catch {
    return text;
  }
}

export function isValidSubtitlePayload(rawText: string): boolean {
  const trimmed = rawText.replace(/^\uFEFF/, "").trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("{")) return false;
  if (trimmed.startsWith("[")) {
    try {
      JSON.parse(trimmed);
      return false;
    } catch {
      /* Not JSON (e.g. ASS "[Script Info]" header) */
    }
  }
  return (
    trimmed.includes("-->") || /^Dialogue:\s*/im.test(trimmed) || /<p\b[^>]*begin=/i.test(trimmed)
  );
}

export function convertSubtitleToVtt(rawText: string): string {
  const normalized = repairUtf8Mojibake(rawText.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n"));
  if (normalized.trimStart().startsWith("WEBVTT")) {
    return normalized;
  }

  // Convert ASS / SSA dialogue lines to WEBVTT cues
  if (/\[Script Info\]/i.test(normalized) || /^Dialogue:/im.test(normalized)) {
    const lines = normalized.split("\n");
    let startIdx = 1;
    let endIdx = 2;
    let textIdx = 9;
    let fieldCount = 10;
    const cues: { startSec: number; endSec: number; start: string; end: string; text: string }[] =
      [];
    const seenCues = new Set<string>();

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (/^Format:\s*/i.test(line)) {
        const cols = line
          .replace(/^Format:\s*/i, "")
          .split(",")
          .map((c) => c.trim().toLowerCase());
        const s = cols.indexOf("start");
        const e = cols.indexOf("end");
        const t = cols.indexOf("text");
        if (s >= 0 && e >= 0 && t >= 0) {
          startIdx = s;
          endIdx = e;
          textIdx = t;
          fieldCount = cols.length;
        }
        continue;
      }
      if (!/^Dialogue:\s*/i.test(line)) continue;
      const body = line
        .replace(/^Dialogue:\s*/i, "")
        .replace(/(\d+:\d{2}:\d{2}),(\d{1,3})(?=,|$)/g, "$1.$2");
      const parts: string[] = [];
      let cursor = 0;
      for (let i = 0; i < fieldCount - 1; i++) {
        const comma = body.indexOf(",", cursor);
        if (comma === -1) break;
        parts.push(body.slice(cursor, comma));
        cursor = comma + 1;
      }
      parts.push(body.slice(cursor));

      const start = formatAssTimestamp(parts[startIdx] ?? "");
      const end = formatAssTimestamp(parts[endIdx] ?? "");
      if (!start || !end) continue;
      const startSec = assTimestampSeconds(start);
      const endSec = assTimestampSeconds(end);
      if (endSec <= startSec) continue;

      const rawCue = parts[textIdx] ?? "";
      // Skip vector drawing commands {\p1}...
      if (/\{\\p[1-9][^}]*\}/.test(rawCue)) continue;
      const cleaned = rawCue
        .replace(/\{[^}]*\}/g, "")
        .replace(/\\N/g, "\n")
        .replace(/\\n/g, "\n")
        .replace(/\\h/g, " ")
        .trim();
      if (!cleaned) continue;
      const key = `${start}|${end}|${cleaned}`;
      if (seenCues.has(key)) continue;
      seenCues.add(key);
      cues.push({ startSec, endSec, start, end, text: cleaned });
    }

    if (cues.length > 0) {
      cues.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
      return `WEBVTT\n\n${cues.map((c) => `${c.start} --> ${c.end}\n${c.text}`).join("\n\n")}\n`;
    }
  }

  const vttTimestamps = normalized.replace(
    /(^|[^\d])(\d{1,2}):(\d{2}):(\d{2}),(\d{3})/g,
    (_m, prefix: string, h: string, m: string, s: string, ms: string) =>
      `${prefix}${h.padStart(2, "0")}:${m}:${s}.${ms}`,
  );
  return `WEBVTT\n\n${vttTimestamps}`;
}

export function activeCueText(cues: SubtitleCue[], currentTime: number): string {
  if (!cues.length) return "";
  const active: string[] = [];
  for (const cue of cues) {
    if (cue.start > currentTime) break;
    if (currentTime >= cue.start && currentTime < cue.end) {
      if (!active.includes(cue.text)) {
        active.push(cue.text);
      }
    }
  }
  return active.join("\n");
}
