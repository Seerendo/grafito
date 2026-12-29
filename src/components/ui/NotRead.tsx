import { t } from "@/app/i18n";

/** What should be here could not be read: said, with the way to ask for it again. */
export function NotRead({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" data-ui="not-read" className="grid justify-items-center gap-3 p-6 text-sm">
      <p className="text-center text-muted">
        {t("No se pudo leer. Comprueba la conexión y vuelve a intentarlo.")}
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="min-h-11 rounded-md border border-line px-4 text-fg hover:bg-elevated"
      >
        {t("Reintentar")}
      </button>
    </div>
  );
}
