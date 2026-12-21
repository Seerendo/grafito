import { ChevronLeft, ChevronRight } from "lucide-react";
import { t } from "@/app/i18n";

/** Previous and next page of a list; nothing when it fits in one. */
export function Pager({
  page,
  more,
  onPage,
}: {
  page: number;
  more: boolean;
  onPage: (page: number) => void;
}) {
  if (page === 0 && !more) return null;
  const button =
    "inline-flex h-9 items-center gap-1 rounded-md px-3 text-sm text-muted hover:text-fg disabled:opacity-40 disabled:hover:text-muted";
  return (
    <nav
      data-ui="pager"
      aria-label={t("Páginas")}
      className="flex items-center justify-end gap-2 text-xs text-faint tabular-nums"
    >
      <button
        type="button"
        disabled={page === 0}
        onClick={() => onPage(page - 1)}
        className={button}
      >
        <ChevronLeft className="size-4" />
        {t("Anterior")}
      </button>
      <span>{t("Página {n}", { n: page + 1 })}</span>
      <button type="button" disabled={!more} onClick={() => onPage(page + 1)} className={button}>
        {t("Siguiente")}
        <ChevronRight className="size-4" />
      </button>
    </nav>
  );
}
