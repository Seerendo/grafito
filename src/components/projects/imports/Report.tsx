import { useCallback, useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { PLAIN, PRIMARY, showDay } from "@/app/projects/look";
import { QUIET } from "@/app/projects/setup";
import { failed, fieldLabel, showMinutes } from "@/app/projects/work";
import { Modal } from "@/components/ui/Modal";
import type { Difference } from "@/server/imports/reconcile";
import type { ListedImport, ReportRow } from "@/server/imports/store";
import { importDifference, importReport, importTake } from "@/server/imports.functions";
import { Actions, Alert, Check } from "../setup/Bits";

const VIEWS = [
  ["differs", "Con cambios allí"],
  ["failed", "No entraron"],
  ["noted", "Con avisos"],
  ["kept", "Se quedaron"],
] as const;
type View = (typeof VIEWS)[number][0];
const KIND: Record<ReportRow["kind"], string> = {
  package: "",
  link: "Relación",
  time: "Horas",
  detail: "Comentarios y archivos",
};

/** What became of each thing of an import, and what has changed there since the last time. */
export function Report({
  one,
  onOpen,
  onClose,
}: {
  one: ListedImport;
  onOpen: (ref: string) => void;
  onClose: () => void;
}) {
  const [view, setView] = useState<View>(one.counts.differs ? "differs" : "failed");
  const [rows, setRows] = useState<ReportRow[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [gone, setGone] = useState(0);
  const [error, setError] = useState("");
  const [looking, setLooking] = useState<number | null>(null);
  const load = useCallback(
    async (after: number) => {
      const answer = await importReport({ data: { id: one.id, state: view, after } }).catch(
        () => null,
      );
      if (!answer?.ok) return setError(failed(answer).error);
      setRows((old) => (after < 0 || !old ? answer.rows : [...old, ...answer.rows]));
      setNext(answer.next);
      setGone(answer.gone);
    },
    [one.id, view],
  );
  useEffect(() => {
    setRows(null);
    void load(-1);
  }, [load]);
  if (looking !== null)
    return (
      <Look
        id={one.id}
        n={looking}
        onClose={() => setLooking(null)}
        onDone={() => {
          setLooking(null);
          void load(-1);
        }}
      />
    );
  return (
    <Modal title={one.label} onClose={onClose}>
      <div data-ui="import-report" className="grid gap-3">
        <div className="flex flex-wrap gap-1">
          {VIEWS.map(([key, name]) => (
            <button
              key={key}
              type="button"
              aria-pressed={view === key}
              onClick={() => setView(key)}
              className={`h-11 rounded-md px-3 text-sm ${view === key ? "bg-elevated text-fg" : "text-muted hover:text-fg"}`}
            >
              {t(name)}
            </button>
          ))}
        </div>
        {gone ? (
          <p role="status" className="text-sm text-muted">
            {t("Se trajeron otro día y ya no están allí: {0}. Aquí siguen.", { 0: gone })}
          </p>
        ) : null}
        <Alert text={error} />
        {rows?.length ? (
          <ul className="divide-y divide-line text-sm">
            {rows.map((row) => (
              <li key={row.n} className="grid gap-1 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 basis-40 [overflow-wrap:anywhere]">
                    {KIND[row.kind] ? `${t(KIND[row.kind])}: ` : ""}
                    {row.title}
                  </span>
                  {row.state === "differs" ? (
                    <button type="button" onClick={() => setLooking(row.n)} className={QUIET}>
                      {t("Comparar")}
                    </button>
                  ) : null}
                  {row.ref ? (
                    <button type="button" onClick={() => onOpen(row.ref!)} className={QUIET}>
                      {row.ref}
                    </button>
                  ) : null}
                </div>
                {row.notes.map((note, index) => (
                  <p key={index} className="text-xs text-muted">
                    {t(note.message, note.vars)}
                  </p>
                ))}
              </li>
            ))}
          </ul>
        ) : (
          <p role="status" className="text-sm text-muted">
            {rows ? t("Ninguno.") : t("Cargando…")}
          </p>
        )}
        {next !== null ? (
          <button type="button" onClick={() => void load(next)} className={PLAIN}>
            {t("Ver más")}
          </button>
        ) : null}
      </div>
    </Modal>
  );
}

const CHOICE = new Set([
  "priorityId",
  "severityId",
  "assigneeId",
  "responsibleId",
  "targetVersionId",
]);

function shown(field: string, value: Difference["fields"][number]["here"]): string {
  if (value === null || value === undefined || value === "") return "—";
  if (Array.isArray(value)) return value.join(", ") || "—";
  if (typeof value === "boolean") return value ? t("Sí") : t("No");
  if (/Date$|^deadline$/.test(field)) return showDay(String(value));
  if (field.endsWith("Minutes")) return showMinutes(Number(value));
  return CHOICE.has(field) ? t(String(value)) : String(value);
}

/** One that has changed there: what it says here and there, to take what is wanted. */
function Look({
  id,
  n,
  onClose,
  onDone,
}: {
  id: string;
  n: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const [found, setFound] = useState<Difference | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void importDifference({ data: { id, n } })
      .catch(() => null)
      .then((answer) => {
        if (!answer?.ok) return setError(failed(answer).error);
        setFound(answer);
        // Whatever somebody changed here is not chosen for them.
        setChosen(answer.touched ? [] : answer.fields.map((one) => one.field));
      });
  }, [id, n]);
  const take = async () => {
    if (!found) return;
    setBusy(true);
    const answer = await importTake({
      data: { id, n, version: found.version, fields: chosen },
    }).catch(() => null);
    setBusy(false);
    if (answer?.ok) onDone();
    else setError(failed(answer).error);
  };
  return (
    <Modal title={found?.title ?? t("Comparar")} onClose={onClose}>
      <div data-ui="import-look" className="grid gap-3">
        {found?.touched ? (
          <p role="status" className="text-sm text-muted">
            {t("Alguien lo ha cambiado aquí desde que se trajo: mira bien qué tomas.")}
          </p>
        ) : null}
        {found && !found.fields.length ? (
          <p className="text-sm text-muted">{t("Lo que cambió allí no cambia nada aquí.")}</p>
        ) : null}
        <ul className="divide-y divide-line">
          {found?.fields.map((one) => (
            <li key={one.field} className="py-1">
              <Check
                label={t(one.label ?? fieldLabel(one.field))}
                checked={chosen.includes(one.field)}
                onChange={(on) =>
                  setChosen((old) =>
                    on ? [...old, one.field] : old.filter((field) => field !== one.field),
                  )
                }
              />
              <dl className="grid gap-x-4 gap-y-1 pl-7 text-sm [overflow-wrap:anywhere] @md:grid-cols-2">
                <div>
                  <dt className="text-xs text-muted">{t("Aquí")}</dt>
                  <dd className="line-clamp-6 whitespace-pre-wrap">{shown(one.field, one.here)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted">{t("Allí")}</dt>
                  <dd className="line-clamp-6 whitespace-pre-wrap">
                    {shown(one.field, one.there)}
                  </dd>
                </div>
              </dl>
            </li>
          ))}
        </ul>
        {found?.notes.map((note, index) => (
          <p key={index} className="text-xs text-muted">
            {t(note.message, note.vars)}
          </p>
        ))}
        <Alert text={error} />
        <Actions>
          <button type="button" onClick={onClose} className={QUIET}>
            {t("Cancelar")}
          </button>
          <button
            type="button"
            disabled={busy || !found}
            onClick={() => void take()}
            className={PRIMARY}
          >
            {chosen.length ? t("Tomar lo elegido") : t("Dejarlo como está")}
          </button>
        </Actions>
      </div>
    </Modal>
  );
}
