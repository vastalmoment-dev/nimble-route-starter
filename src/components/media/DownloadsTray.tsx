import { Link } from "@tanstack/react-router";
import {
  CheckCircle2,
  ChevronUp,
  Clock,
  Download,
  ExternalLink,
  HardDrive,
  Loader2,
  Minus,
  RefreshCw,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Progress } from "@/components/ui/progress";
import { downloads, useDownloads } from "@/lib/download/store";
import { useT } from "@/lib/i18n";

const MINIMIZE_STORAGE_KEY = "shadow:downloads-minimized";

function readMinimizedPref(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(MINIMIZE_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function DownloadsTray() {
  const { t } = useT();
  const jobs = useDownloads();
  const [minimized, setMinimized] = useState<boolean>(false);

  useEffect(() => {
    setMinimized(readMinimizedPref());
  }, []);

  const updateMinimized = (next: boolean) => {
    setMinimized(next);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(MINIMIZE_STORAGE_KEY, String(next));
      } catch {
        /* ignore */
      }
    }
  };

  if (!jobs.length) return null;

  const activeJobs = jobs.filter(
    (j) => j.status === "queued" || j.status === "resolving" || j.status === "downloading",
  );
  const finishedCount = jobs.length - activeJobs.length;
  const avgPct =
    activeJobs.length > 0
      ? Math.round((activeJobs.reduce((sum, j) => sum + j.progress, 0) / activeJobs.length) * 100)
      : 100;

  if (minimized) {
    return (
      <div
        data-testid="downloads-minimized-tab"
        className="fixed bottom-3 right-3 z-[60] flex items-center gap-1.5 rounded-full border border-foreground/15 bg-popover/95 p-1 pl-3 shadow-card backdrop-blur-xl"
      >
        <button
          type="button"
          onClick={() => updateMinimized(false)}
          aria-label={t("downloads.expandAria")}
          className="inline-flex min-h-[34px] items-center gap-2 pr-1 text-xs font-semibold text-foreground transition hover:text-cerulean"
        >
          {activeJobs.length > 0 ? (
            <Loader2 className="size-3.5 animate-spin text-cerulean" />
          ) : (
            <CheckCircle2 className="size-3.5 text-emerald-400" />
          )}
          <span className="tabular-nums">
            {activeJobs.length > 0
              ? `${activeJobs.length} · ${avgPct}%`
              : `${jobs.length} ${t("downloads.title")}`}
          </span>
          <ChevronUp className="size-3.5 text-muted-foreground" />
        </button>
        <Link
          to="/watchlist"
          search={{ tab: "downloads" }}
          aria-label={t("downloads.openTab")}
          title={t("downloads.openTab")}
          className="inline-flex size-8 items-center justify-center rounded-full border border-foreground/10 bg-surface/80 text-cerulean transition hover:border-cerulean/50"
        >
          <ExternalLink className="size-3.5" />
        </Link>
      </div>
    );
  }

  return (
    <div
      data-testid="downloads-tray-expanded"
      className="fixed bottom-4 right-4 z-[60] w-80 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border bg-popover/95 shadow-card backdrop-blur-xl"
    >
      <div className="flex items-center justify-between gap-2 border-b px-3.5 py-2.5 text-xs font-semibold uppercase tracking-widest text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <Download className="size-3.5 text-cerulean" /> {t("downloads.title")}
        </span>
        <div className="flex items-center gap-1.5 normal-case tracking-normal">
          <Link
            to="/watchlist"
            search={{ tab: "downloads" }}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-semibold text-cerulean hover:bg-accent hover:underline"
          >
            <HardDrive className="size-3" />
            <span>{t("downloads.openTab")}</span>
          </Link>
          {finishedCount > 0 && (
            <button
              type="button"
              onClick={() => downloads.clearFinished()}
              className="rounded-md px-1.5 py-1 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              {t("downloads.clearDone")}
            </button>
          )}
          <button
            type="button"
            aria-label={t("downloads.minimizeAria")}
            title={t("downloads.minimizeAria")}
            onClick={() => updateMinimized(true)}
            className="inline-flex size-7 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Minus className="size-3.5" />
          </button>
        </div>
      </div>
      <ul className="max-h-72 divide-y overflow-y-auto">
        {jobs.map((job) => {
          const active =
            job.status === "queued" || job.status === "resolving" || job.status === "downloading";
          return (
            <li key={job.id} className="space-y-2 px-4 py-3">
              <div className="flex items-start gap-2">
                {job.status === "queued" && (
                  <Clock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                )}
                {(job.status === "resolving" || job.status === "downloading") && (
                  <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-cerulean" />
                )}
                {job.status === "done" && (
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-genre-cartoons" />
                )}
                {(job.status === "error" || job.status === "cancelled") && (
                  <XCircle className="mt-0.5 size-4 shrink-0 text-destructive" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{job.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {job.status === "queued" && t("downloads.queued")}
                    {job.status === "resolving" && t("downloads.resolving")}
                    {job.status === "downloading" &&
                      (job.throttled
                        ? `${t("downloads.throttled")} · ${Math.round(job.progress * 100)}%`
                        : job.retrying
                          ? `${t("downloads.retrying")} · ${Math.round(job.progress * 100)}%`
                          : `${t("downloads.saving")} · ${Math.round(job.progress * 100)}%`)}
                    {job.status === "done" && (
                      <Link
                        to="/watchlist"
                        search={{ tab: "offline" }}
                        className="font-medium text-cerulean hover:underline"
                      >
                        {t("downloads.done")} · {t("downloads.openOffline")} →
                      </Link>
                    )}
                    {job.status === "cancelled" && t("downloads.cancelled")}
                    {job.status === "error" && job.error}
                  </p>
                  {job.status === "error" && job.fallbackAvailable && (
                    <button
                      type="button"
                      data-testid="downloads-fallback-standard"
                      onClick={() => downloads.fallbackToStandard(job.id)}
                      className="mt-1.5 inline-flex items-center gap-1 rounded-full border border-cerulean/40 bg-cerulean/10 px-2.5 py-0.5 text-[11px] font-semibold text-cerulean transition hover:bg-cerulean/20"
                    >
                      <Download className="size-3" />
                      <span>{t("downloads.fallbackStandard")}</span>
                    </button>
                  )}
                </div>
                {(job.status === "error" || job.status === "cancelled") && (
                  <button
                    type="button"
                    aria-label={t("watchlist.downloadsRetry")}
                    title={t("watchlist.downloadsRetry")}
                    className="rounded-full p-1 text-cerulean hover:bg-accent"
                    onClick={() => downloads.retry(job.id)}
                  >
                    <RefreshCw className="size-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  aria-label={active ? t("downloads.cancelAria") : t("downloads.dismissAria")}
                  className="rounded-full p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                  onClick={() => (active ? downloads.cancel(job.id) : downloads.dismiss(job.id))}
                >
                  <X className="size-3.5" />
                </button>
              </div>
              {active && <Progress value={job.progress * 100} className="h-1" />}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
