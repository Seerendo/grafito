import { useCallback, useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { FIELD, PLAIN } from "@/app/projects/look";
import { SECTION, useSender } from "@/app/projects/setup";
import { failed } from "@/app/projects/work";
import { dayText, projectFacts } from "@/components/admin/federation/board";
import type { OutputOf } from "@/domain/federation/operations";
import {
  projectShow,
  projectShown,
  projectShownPreview,
  projectUnshow,
} from "@/server/shown.functions";
import { Labeled } from "../parts";
import { Alert, Check } from "./Bits";

type State = Extract<Awaited<ReturnType<typeof projectShown>>, { ok: true }>;
type Draft = { on: boolean; titles: boolean; program: string };

const draftOf = (state: State): Draft => ({
  on: !!state.shown,
  titles: state.shown?.titles ?? false,
  program: state.shown?.program ?? "",
});

/** Whether the Hub of this node may read the figures of the project. Only on a linked node. */
export function ShownToHub({ projectId, locked }: { projectId: string; locked: boolean }) {
  const [state, setState] = useState<State | null>(null);
  const [draft, setDraft] = useState<Draft>({ on: false, titles: false, program: "" });
  const [error, setError] = useState("");
  const [looking, setLooking] = useState(false);
  const load = useCallback(async () => {
    const answer = await projectShown({ data: { projectId } }).catch(() => null);
    if (answer?.ok) {
      setState(answer);
      setDraft(draftOf(answer));
    }
    setError(answer?.ok ? "" : failed(answer).error);
  }, [projectId]);
  useEffect(() => void load(), [load]);
  const { busy, send } = useSender(load);
  if (!state?.linked) return null;
  const saved = draftOf(state);
  const dirty = JSON.stringify(saved) !== JSON.stringify(draft);
  const save = () =>
    void send("shown", () =>
      draft.on
        ? projectShow({ data: { projectId, titles: draft.titles, program: draft.program } })
        : projectUnshow({ data: { projectId } }),
    );
  const may = state.may && !locked;
  return (
    <section data-ui="project-shown" className={SECTION}>
      <h2 className="text-base font-semibold">{t("Mostrar al Hub")}</h2>
      <p className="max-w-prose text-sm text-muted">
        {t(
          "El Hub de esta instancia lee, cuando pregunta, sus cifras y estados: avance, hitos, entregables, incidencias y riesgos abiertos, y fechas. Nunca los títulos de sus paquetes. Lo reservado y lo que su clasificación no deja salir no cuenta.",
        )}
      </p>
      {state.delegated ? null : (
        <p className="text-sm text-muted">
          {t(
            "Esta instancia no delega al Hub las cifras de los proyectos: hasta entonces no las ve.",
          )}
        </p>
      )}
      <Alert text={error} />
      {may ? (
        <>
          <Check
            label={t("Mostrar al Hub")}
            checked={draft.on}
            onChange={(on) => setDraft({ ...draft, on })}
          />
          {draft.on ? (
            <>
              <Check
                label={t("Con los títulos de los hitos")}
                hint={t("Sin esto, los hitos van solo con su fecha y su estado.")}
                checked={draft.titles}
                onChange={(titles) => setDraft({ ...draft, titles })}
              />
              <Labeled label={t("Programa, para que el Hub los agrupe")}>
                <input
                  value={draft.program}
                  maxLength={80}
                  onChange={(event) => setDraft({ ...draft, program: event.target.value })}
                  className={FIELD}
                />
              </Labeled>
            </>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={!!busy || !dirty} onClick={save} className={PLAIN}>
              {t("Guardar")}
            </button>
            {state.shown ? (
              <button
                type="button"
                aria-expanded={looking}
                onClick={() => setLooking(!looking)}
                className={PLAIN}
              >
                {t("Así lo ve el Hub")}
              </button>
            ) : null}
          </div>
        </>
      ) : (
        <p className="text-sm">
          {state.shown ? t("Se muestra al Hub.") : t("No se muestra al Hub.")}
        </p>
      )}
      {looking && state.shown ? <Preview projectId={projectId} at={state.shown.at} /> : null}
    </section>
  );
}

type Figures = OutputOf<"projects.figures">;

/** Exactly what the Hub would get now, worked out by the same function that answers it. */
function Preview({ projectId, at }: { projectId: string; at: number }) {
  const [shown, setShown] = useState<{ figures: Figures | null; said: string } | null>(null);
  useEffect(() => {
    let left = false;
    void projectShownPreview({ data: { projectId } })
      .catch(() => null)
      .then((answer) => {
        if (left) return;
        if (!answer?.ok) return setShown({ figures: null, said: failed(answer).error });
        setShown({ figures: answer.figures as Figures | null, said: answer.refused });
      });
    return () => {
      left = true;
    };
  }, [projectId, at]);
  if (!shown) return <p className="text-sm text-muted">{t("Cargando…")}</p>;
  if (!shown.figures) return <Alert text={shown.said || "No se pudo completar."} />;
  const { figures } = shown;
  return (
    <div data-ui="shown-preview" className="grid gap-2 rounded-md border border-line p-3 text-sm">
      <p>{[figures.code, figures.name, figures.program].filter(Boolean).join(" · ")}</p>
      <p className="text-xs text-muted">{projectFacts(figures).join(" · ")}</p>
      {figures.nearest.length ? (
        <ul className="grid gap-1 text-xs text-muted">
          {figures.nearest.map((milestone, index) => (
            <li key={index}>
              {[
                milestone.title || t("Hito"),
                dayText(milestone.due),
                milestone.late ? t("con retraso") : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
