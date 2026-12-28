import { useCallback, useEffect, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { FIELD, METHOD_NAME, PLAIN, PRIMARY, showTime } from "@/app/projects/look";
import { failed, useWorkNews } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { projectProgress, projectProgressSet } from "@/server/progress.functions";
import type { ProjectProgress as Read } from "@/server/projects/progress";
import { Labeled } from "./parts";

const plural = (count: number, one: string, many: string) =>
  t(count === 1 ? one : many, { 0: count });

/** What the figure counted and what it leaves out. */
function countedOf(read: Read): string {
  if (read.method === "manual")
    return read.at === null
      ? t("nadie lo ha escrito todavía")
      : t("lo escribió {0} el {1}", { 0: read.by || t("Alguien"), 1: showTime(read.at) });
  if (read.method === "effort")
    return t("{0} de {1} paquetes tienen estimación", {
      0: read.counted,
      1: read.counted + read.missing,
    });
  if (read.method === "deliverables")
    return t("{0} de {1} entregables aprobados", { 0: read.finished, 1: read.counted });
  if (read.method === "weighted")
    return plural(read.counted, "{0} paquete con peso", "{0} paquetes con peso");
  return t("{0} de {1} tareas sin subtareas, terminadas", { 0: read.finished, 1: read.counted });
}

/** How far the project is: the figure always with its method and what it counted. */
export function ProjectProgress({ projectId }: { projectId: string }) {
  const [read, setRead] = useState<Read | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const answer = await projectProgress({ data: { id: projectId } }).catch(() => null);
    setError(answer?.ok ? "" : failed(answer).error);
    if (answer?.ok) setRead(answer.progress);
  }, [projectId]);
  useEffect(() => void load(), [load]);
  useWorkNews((event) => event.projectId === projectId, load);

  if (!read)
    return (
      <p role={error ? "alert" : "status"} className="text-sm text-muted">
        {error ? t(error) : t("Cargando…")}
      </p>
    );
  const figure = read.percent === null ? t("No disponible") : `${read.percent} %`;
  const said = `${figure} · ${t(METHOD_NAME[read.method])} · ${countedOf(read)}`;
  return (
    <section
      data-ui="project-progress"
      className="grid gap-2 rounded-xl border border-line bg-surface p-4"
    >
      <h2 className="text-base font-semibold">{t("Avance")}</h2>
      {read.percent === null ? null : (
        <div
          role="meter"
          aria-label={t("Avance")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={read.percent}
          aria-valuetext={said}
          className="h-2 overflow-hidden rounded-full bg-line"
        >
          <div className="h-full rounded-full bg-accent" style={{ width: `${read.percent}%` }} />
        </div>
      )}
      <p className="text-sm [overflow-wrap:anywhere]">
        <span className="font-semibold">{figure}</span>
        <span className="text-muted">
          {" · "}
          {t(METHOD_NAME[read.method])}
          {" · "}
          {countedOf(read)}
        </span>
      </p>
      {read.method !== "manual" && read.open > read.counted - read.finished ? (
        <p className="text-sm text-muted">
          {t(
            "El avance mira las tareas que no tienen otras dentro, sin hitos ni cancelados. Cerrar un paquete es aparte: quedan {0} abiertos, también los que agrupan a otros.",
            { 0: read.open },
          )}
        </p>
      ) : null}
      {read.hidden ? (
        <p className="text-sm text-muted">
          {t("Falta algo: hay trabajo dentro que no puedes ver, y aquí no cuenta.")}
        </p>
      ) : null}
      {read.method === "manual" && read.may ? (
        <Manual projectId={projectId} percent={read.percent} onSaved={load} />
      ) : null}
    </section>
  );
}

function Manual({
  projectId,
  percent,
  onSaved,
}: {
  projectId: string;
  percent: number | null;
  onSaved: () => Promise<void>;
}) {
  const [value, setValue] = useState(percent === null ? "" : String(percent));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setValue(percent === null ? "" : String(percent)), [percent]);
  const number = value.trim() === "" ? null : Number(value);
  const wrong = number !== null && (!Number.isInteger(number) || number < 0 || number > 100);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || wrong || number === percent) return;
    setBusy(true);
    const answer = await projectProgressSet({ data: { id: projectId, percent: number } }).catch(
      () => null,
    );
    setBusy(false);
    setError(answer?.ok ? "" : failed(answer).error);
    if (!answer?.ok) return;
    toast(t("Cambios guardados"));
    await onSaved();
  };
  return (
    <form onSubmit={(event) => void save(event)} className="flex flex-wrap items-end gap-2">
      <Labeled label={t("Avance (%), vacío si no se sabe")}>
        <input
          type="number"
          inputMode="numeric"
          min={0}
          max={100}
          step={1}
          value={value}
          aria-invalid={wrong || undefined}
          onChange={(event) => setValue(event.target.value)}
          className={`${FIELD} w-32`}
        />
      </Labeled>
      <button
        type="submit"
        disabled={busy || wrong || number === percent}
        className={percent === null ? PRIMARY : PLAIN}
      >
        {t("Guardar")}
      </button>
      {wrong ? (
        <p role="alert" className="w-full text-sm text-danger">
          {t("El avance va de 0 a 100.")}
        </p>
      ) : error ? (
        <p role="alert" className="w-full text-sm text-danger">
          {t(error)}
        </p>
      ) : null}
    </form>
  );
}
