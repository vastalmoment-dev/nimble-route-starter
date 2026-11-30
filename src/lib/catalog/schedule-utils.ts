import type { SiteLanguage } from "@/lib/i18n/language";

export interface ScheduleDayTab {
  key: string;
  label: string;
  shortDate: string;
  isToday: boolean;
  isTomorrow: boolean;
}

export function getUserTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && typeof tz === "string") return tz;
  } catch {
    /* ignore */
  }
  return "UTC";
}

export function getLocalDateKey(epochMs: number, timeZone?: string): string {
  const date = new Date(epochMs);
  try {
    const formatted = new Intl.DateTimeFormat("en-CA", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      ...(timeZone ? { timeZone } : {}),
    }).format(date);
    if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) {
      return formatted;
    }
  } catch {
    /* fallback to Date local getters */
  }
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function formatTimeZoneSummary(timeZone: string, nowMs: number, lang: SiteLanguage): string {
  const locale = lang === "fr" ? "fr-FR" : "en-US";
  try {
    const parts = new Intl.DateTimeFormat(locale, {
      timeZone,
      timeZoneName: "short",
    }).formatToParts(new Date(nowMs));
    const abbr = parts.find((p) => p.type === "timeZoneName")?.value;
    const cleanCity = timeZone.replace(/_/g, " ");
    return abbr && abbr !== timeZone ? `${cleanCity} (${abbr})` : cleanCity;
  } catch {
    return timeZone;
  }
}

export function buildLocalScheduleDays(
  nowMs: number,
  count: number,
  lang: SiteLanguage,
  timeZone?: string,
): ScheduleDayTab[] {
  const todayKey = getLocalDateKey(nowMs, timeZone);
  const [yStr, mStr, dStr] = todayKey.split("-");
  const baseY = Number(yStr);
  const baseM = Number(mStr);
  const baseD = Number(dStr);
  const locale = lang === "fr" ? "fr-FR" : "en-US";

  const days: ScheduleDayTab[] = [];
  for (let i = 0; i < count; i++) {
    const anchor = new Date(Date.UTC(baseY, baseM - 1, baseD + i, 12, 0, 0));
    const key = anchor.toISOString().slice(0, 10);
    const weekday = new Intl.DateTimeFormat(locale, {
      weekday: "short",
      timeZone: "UTC",
    }).format(anchor);
    const shortDate = new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    }).format(anchor);

    const isToday = i === 0;
    const isTomorrow = i === 1;
    const label = isToday
      ? lang === "fr"
        ? "Aujourd'hui"
        : "Today"
      : isTomorrow
        ? lang === "fr"
          ? "Demain"
          : "Tomorrow"
        : weekday.replace(/\.$/, "");

    days.push({
      key,
      label,
      shortDate,
      isToday,
      isTomorrow,
    });
  }
  return days;
}

export function formatScheduleDateTime(
  airingAtSec: number,
  lang: SiteLanguage,
  nowMs: number,
  timeZone?: string,
): {
  dateKey: string;
  dateLabel: string;
  timeLabel: string;
  dayRelativeLabel: string | null;
} {
  const epochMs = airingAtSec * 1000;
  const locale = lang === "fr" ? "fr-FR" : "en-US";
  const dateObj = new Date(epochMs);
  const dateKey = getLocalDateKey(epochMs, timeZone);
  const todayKey = getLocalDateKey(nowMs, timeZone);

  const [yStr, mStr, dStr] = todayKey.split("-");
  const tomorrowKey = new Date(Date.UTC(Number(yStr), Number(mStr) - 1, Number(dStr) + 1, 12, 0, 0))
    .toISOString()
    .slice(0, 10);

  const dayRelativeLabel =
    dateKey === todayKey
      ? lang === "fr"
        ? "Aujourd'hui"
        : "Today"
      : dateKey === tomorrowKey
        ? lang === "fr"
          ? "Demain"
          : "Tomorrow"
        : null;

  let dateLabel: string;
  let timeLabel: string;
  try {
    dateLabel = new Intl.DateTimeFormat(locale, {
      weekday: "short",
      month: "short",
      day: "numeric",
      ...(timeZone ? { timeZone } : {}),
    }).format(dateObj);
    timeLabel = new Intl.DateTimeFormat(locale, {
      hour: "numeric",
      minute: "2-digit",
      ...(timeZone ? { timeZone } : {}),
    }).format(dateObj);
  } catch {
    dateLabel = dateObj.toDateString();
    timeLabel = dateObj.toTimeString().slice(0, 5);
  }

  return {
    dateKey,
    dateLabel,
    timeLabel,
    dayRelativeLabel,
  };
}

export function formatCountdown(
  airingAtSec: number,
  nowMs: number,
  lang: SiteLanguage,
): { expired: boolean; text: string } {
  const diffMs = airingAtSec * 1000 - nowMs;
  if (diffMs <= 0) {
    return {
      expired: true,
      text: lang === "fr" ? "Disponible / En cours" : "Airing now",
    };
  }
  const totalSec = Math.floor(diffMs / 1000);
  const days = Math.floor(totalSec / 86_400);
  const hours = Math.floor((totalSec % 86_400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  const dayUnit = lang === "fr" ? "j" : "d";

  if (days > 0) {
    return {
      expired: false,
      text: `${days}${dayUnit} ${pad(hours)}h ${pad(minutes)}m ${pad(seconds)}s`,
    };
  }
  if (hours > 0) {
    return {
      expired: false,
      text: `${pad(hours)}h ${pad(minutes)}m ${pad(seconds)}s`,
    };
  }
  return {
    expired: false,
    text: `${pad(minutes)}m ${pad(seconds)}s`,
  };
}
