import { ArrowRight } from "lucide-react";
import { t } from "@/app/i18n";
import { PLAIN, PRIMARY, showDay } from "@/app/projects/look";
import { WARNING_LABEL } from "@/app/projects/plan";
import { Modal } from "@/components/ui/Modal";
import type { PlanPreview } from "@/server/projects/planning";

const dates = ({ start, finish }: { start: string | null; finish: string | null }) =>
  !start && !finish
    ? t("sin fechas")
    : start === finish || !start
      ? showDay(finish)
      : `${showDay(start)} – ${showDay(finish) || "—"}`;

const named = (list: readonly { ref: string }[]) => list.map((one) => one.ref).join(", ");

/** What would move, before anything is written. */
export function Preview({
  preview,
  busy,
  error,
  onAccept,
  onClose,
}: {
  preview: PlanPreview;
  busy: boolean;
  error: string;
  onAccept: () => void;
  onClose: () => void;
}) {
  const { total, may } = preview;
  const nothing = !total && !preview.hidden;
  return (
    <Modal title={nothing ? t("No se mueve nada") : t("Esto mueve fechas")} onClose={onClose} wide>
      <div data-ui="plan-preview" className="grid gap-4 text-sm">
        {preview.stale ? (
          <p role="alert" className="text-danger">
            {t("Algo cambió mientras lo mirabas: así queda ahora.")}
          </p>
        ) : null}
        <p className="text-muted">
          {nothing
            ? t("Todas las fechas están donde las deja el plan.")
            : t("Todavía no se ha cambiado nada.")}
        </p>
        <Moves preview={preview} />
        {error ? (
          <p role="alert" className="text-danger">
            {t(error)}
          </p>
        ) : null}
        {may ? null : (
          <p role="status">
            {t("Mueve paquetes que no has tocado: solo puede aceptarlo quien dirige el proyecto.")}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={PLAIN}>
            {may ? t("Cancelar") : t("Cerrar")}
          </button>
          {may ? (
            <button type="button" disabled={busy} onClick={onAccept} className={PRIMARY}>
              {nothing ? t("Darlo por revisado") : t("Mover las fechas")}
            </button>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}

/** What moves, when it ends then and what to look out for. */
export function Moves({ preview }: { preview: PlanPreview }) {
  const { changes, total, finish, warnings } = preview;
  return (
    <>
      {finish.before !== finish.after ? (
        <p className="flex flex-wrap items-center gap-2">
          <span className="text-muted">{t("El proyecto termina")}</span>
          <span>{showDay(finish.before) || t("sin fechas")}</span>
          <ArrowRight aria-label={t("pasa a")} className="size-4 text-muted" />
          <strong className="font-semibold">{showDay(finish.after) || t("sin fechas")}</strong>
        </p>
      ) : null}
      {total ? (
        <ul className="max-h-80 divide-y divide-line overflow-y-auto rounded-xl border border-line">
          {changes.map((one) => (
            <li
              key={one.id}
              data-moves={one.ref}
              className="grid gap-x-4 gap-y-0.5 px-3 py-2 sm:grid-cols-[1fr_auto] sm:items-center"
            >
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="mr-2 font-mono text-xs text-muted">{one.ref}</span>
                {one.title}
              </span>
              <span className="flex flex-wrap items-center gap-x-2 text-muted">
                {dates(one.before)}
                <ArrowRight aria-label={t("pasa a")} className="size-3.5" />
                <span className="text-fg">{dates(one.after)}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {total > changes.length ? (
        <p className="text-muted">{t("Y {0} más.", { 0: total - changes.length })}</p>
      ) : null}
      {preview.hidden ? (
        <p className="text-muted">{t("También mueve algo que no puedes ver.")}</p>
      ) : null}
      {preview.becomeCritical.length ? (
        <p>{t("Pasan a ser críticos: {0}", { 0: named(preview.becomeCritical) })}</p>
      ) : null}
      {preview.noLongerCritical.length ? (
        <p className="text-muted">
          {t("Dejan de ser críticos: {0}", { 0: named(preview.noLongerCritical) })}
        </p>
      ) : null}
      <Warnings warnings={warnings} />
    </>
  );
}

/** What the plan warns of, said once with the packages it happens to. */
export function Warnings({
  warnings,
  onOpen,
}: {
  warnings: PlanPreview["warnings"];
  onOpen?: (ref: string) => void;
}) {
  const groups = new Map<string, PlanPreview["warnings"]>();
  for (const one of warnings) groups.set(one.code, [...(groups.get(one.code) ?? []), one]);
  if (!groups.size) return null;
  return (
    <ul data-ui="plan-warnings" className="grid gap-2 rounded-xl border border-line p-3 text-sm">
      {[...groups].map(([code, list]) => (
        <li key={code} className="grid gap-1">
          <span>{t(WARNING_LABEL[code] ?? code)}</span>
          <span className="flex flex-wrap gap-x-3 gap-y-1 text-muted">
            {list.slice(0, 20).map((one, at) =>
              onOpen && one.ref ? (
                <button
                  key={`${one.ref} ${at}`}
                  type="button"
                  title={one.title}
                  onClick={() => onOpen(one.ref!)}
                  className="flex min-h-11 items-center font-mono text-xs underline underline-offset-4 hover:text-fg"
                >
                  {one.ref}
                </button>
              ) : (
                <span key={`${one.ref} ${at}`} title={one.title} className="font-mono text-xs">
                  {one.ref}
                </span>
              ),
            )}
            {list.length > 20 ? <span>{t("Y {0} más.", { 0: list.length - 20 })}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}
