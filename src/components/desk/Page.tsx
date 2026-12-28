import type { ReactNode } from "react";
import { t } from "@/app/i18n";
import { Mark } from "@/components/brand/Mark";

/** The page of somebody without an account: one column, and nothing of the rest of Grafito. */
export function Page({ name, children }: { name?: string | undefined; children: ReactNode }) {
  return (
    <div data-ui="desk" className="min-h-dvh bg-bg px-4 py-8 text-fg">
      <main className="mx-auto grid w-full max-w-xl gap-6">
        <div className="flex items-center gap-2">
          <Mark />
          <span className="min-w-0 truncate text-sm text-muted">{name || "Grafito"}</span>
        </div>
        {children}
      </main>
    </div>
  );
}

/** What could not be opened, or the wait for it. */
export function Waiting({ error }: { error: string | null }) {
  return (
    <Page>
      {error === null ? (
        <p role="status" className="text-muted">
          {t("Cargando…")}
        </p>
      ) : (
        <h1 className="font-serif text-2xl">{t(error)}</h1>
      )}
    </Page>
  );
}

export const FAILED = "No se pudo completar.";
