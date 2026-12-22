import { Printer, X } from "lucide-react";
import { useEffect } from "react";
import { t } from "@/app/i18n";
import { usePrintNotice } from "@/app/print";

/** Prints the open document; it is there only while its viewer can. */
export function PrintButton({
  print,
  className = "size-10",
}: {
  print: (() => void) | null;
  className?: string;
}) {
  if (!print) return null;
  return (
    <button
      type="button"
      data-ui="print"
      aria-label={t("Imprimir")}
      title={t("Imprimir (Ctrl+P)")}
      onClick={print}
      className={`grid shrink-0 place-items-center rounded-md text-muted hover:text-fg ${className}`}
    >
      <Printer className="size-4" />
    </button>
  );
}

/** What printing is doing: a long PDF is drawn page by page, and may be given up. */
export function PrintNotice() {
  const { text, failed, stop } = usePrintNotice();
  useEffect(() => {
    if (!failed) return;
    const timer = window.setTimeout(
      () => usePrintNotice.setState({ text: "", failed: false }),
      4000,
    );
    return () => window.clearTimeout(timer);
  }, [failed, text]);
  if (!text) return null;
  return (
    <div
      role="status"
      data-ui="print-notice"
      className="fixed bottom-18 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-md border border-line bg-surface px-4 py-2 text-sm text-fg shadow-2xl"
    >
      <span className={failed ? "text-danger" : ""}>{text}</span>
      {stop ? (
        <button
          type="button"
          aria-label={t("Cancelar")}
          onClick={stop}
          className="grid size-7 place-items-center rounded text-muted hover:text-fg"
        >
          <X className="size-4" />
        </button>
      ) : null}
    </div>
  );
}
