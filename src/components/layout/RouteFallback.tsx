import { Loader2 } from "lucide-react";
import { useT } from "@/lib/i18n";

export function RouteFallback({ label }: { label?: string }) {
  const { t } = useT();
  return (
    <div
      role="status"
      aria-label={label ?? t("common.loading")}
      className="flex min-h-[60vh] items-center justify-center px-4 pt-24 text-center"
    >
      <Loader2 className="size-8 animate-spin text-cerulean" />
    </div>
  );
}
