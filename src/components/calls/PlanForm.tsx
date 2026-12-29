import { UserPlus, X } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { at, clock, dateKey } from "@/app/calendar/dates";
import { ALERTS, alertWords } from "@/app/calendar/words";
import { plansChanged } from "@/app/calls/plans";
import { t } from "@/app/i18n";
import { useChosen, type Person } from "@/app/people";
import { useProjectsAvailable } from "@/app/projects/available";
import { toast } from "@/app/toast";
import { FindPackage } from "@/components/projects/work/PackageParts";
import { Modal } from "@/components/ui/Modal";
import { Chosen, PeopleList } from "@/components/ui/PeopleList";
import { Select } from "@/components/ui/Select";
import {
  DEFAULT_ALERT,
  MAX_PLAN_PACKAGES,
  MAX_PLAN_TEXT,
  type PlannedCall,
} from "@/domain/call-plans";
import { MAX_CALL_NAME } from "@/domain/calls";
import { callPeople, planSave } from "@/server/calls.functions";
import { projectPeople, projectsList } from "@/server/projects.functions";
import { PLAIN, PRIMARY } from "./look";

/** What a new one begins with, where it is planned from. */
export type PlanSeed = {
  name?: string;
  start?: number;
  project?: { id: string; name: string } | null;
  people?: { id: string; name: string }[];
  packages?: { id: string; ref: string; title: string }[];
};

const FIELD = "h-11 w-full min-w-0 rounded-md border border-line bg-inset px-3 text-sm text-fg";
const LABEL = "grid min-w-0 content-start gap-1.5 text-sm";
const LENGTHS = [15, 30, 45, 60, 90, 120, 180, 240];
const HALF = 30 * 60_000;

const lengthWords = (minutes: number) => {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return t("{0} minutos", { 0: minutes });
  if (rest) return t("{0} h {1} min", { 0: hours, 1: rest });
  return hours === 1 ? t("1 hora") : t("{0} horas", { 0: hours });
};

async function loadPeople(query: string): Promise<Person[]> {
  const answer = await callPeople({ data: { query } });
  if (!answer.ok) throw new Error(answer.error);
  return answer.people;
}

/** Plan a video call, or change one. */
export function PlanForm({
  plan,
  seed = {},
  onClose,
  onSaved,
}: {
  plan?: PlannedCall;
  seed?: PlanSeed;
  onClose: () => void;
  onSaved?: (id: string) => void;
}) {
  // The next half hour.
  const [first] = useState(() => plan?.start ?? seed.start ?? Math.ceil(Date.now() / HALF) * HALF);
  const [name, setName] = useState(plan?.name ?? seed.name ?? "");
  const [day, setDay] = useState(dateKey(new Date(first)));
  const [hour, setHour] = useState(clock(first));
  const [length, setLength] = useState(plan ? Math.round((plan.end - plan.start) / 60_000) : 30);
  const [alert, setAlert] = useState(
    plan ? (plan.alert === null ? "" : String(plan.alert)) : String(DEFAULT_ALERT),
  );
  const [text, setText] = useState(plan?.description ?? "");
  const [project, setProject] = useState(plan ? plan.project : (seed.project ?? null));
  const [packages, setPackages] = useState(plan?.packages ?? seed.packages ?? []);
  const chosen = useChosen((plan?.people ?? seed.people ?? []).map(asPerson));
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const withProjects = useProjectsAvailable();
  useEffect(() => {
    if (!withProjects) return;
    let live = true;
    void projectsList({ data: {} })
      .catch(() => null)
      .then((answer) => live && answer?.ok && setProjects(answer.projects));
    return () => {
      live = false;
    };
  }, [withProjects]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const start = at(day, hour);
    if (!name.trim() || !Number.isFinite(start)) return;
    setBusy(true);
    const answer = await planSave({
      data: {
        was: plan ? { id: plan.id, version: plan.version } : null,
        plan: {
          name,
          description: text,
          start,
          end: start + length * 60_000,
          alert: alert === "" ? null : Number(alert),
          projectId: project?.id ?? null,
          people: chosen.people.map((one) => one.id),
          packages: packages.map((one) => one.id),
        },
      },
    }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) return setError(answer?.error ?? "No se pudo completar.");
    toast(plan ? t("Videollamada cambiada") : t("Videollamada agendada"));
    if (answer.left.length)
      toast(
        t("No pueden usar las videollamadas y no están convocadas: {0}", {
          0: answer.left.join(", "),
        }),
        "danger",
      );
    plansChanged();
    onClose();
    onSaved?.(answer.id);
  };
  const addAll = async () => {
    if (!project) return;
    const answer = await projectPeople({ data: { id: project.id } }).catch(() => null);
    if (!answer?.ok) return toast(t(answer?.error ?? "No se pudo completar."), "danger");
    for (const one of answer.people) chosen.add(asPerson(one));
  };
  const listed =
    project && !projects.some((one) => one.id === project.id) ? [project, ...projects] : projects;
  return (
    <Modal
      title={plan ? t("Cambiar la videollamada") : t("Agendar una videollamada")}
      onClose={onClose}
      wide
      keepOpen
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          {error ? (
            <p role="alert" className="mr-auto min-w-48 flex-1 text-sm text-danger">
              {t(error)}
            </p>
          ) : null}
          <button type="button" onClick={onClose} className={PLAIN}>
            {t("Cancelar")}
          </button>
          <button
            type="submit"
            form="plan-form"
            disabled={busy || !name.trim()}
            className={PRIMARY}
          >
            {busy ? t("Guardando…") : plan ? t("Guardar") : t("Agendar")}
          </button>
        </div>
      }
    >
      <form
        id="plan-form"
        data-ui="plan-form"
        onSubmit={(event) => void save(event)}
        className="grid gap-5 sm:grid-cols-2"
      >
        <div className="grid content-start gap-4">
          <label className={LABEL}>
            <span className="text-muted">{t("Nombre")}</span>
            <input
              value={name}
              required
              autoFocus
              maxLength={MAX_CALL_NAME}
              onChange={(event) => setName(event.target.value)}
              className={FIELD}
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className={LABEL}>
              <span className="text-muted">{t("Fecha")}</span>
              <input
                type="date"
                required
                value={day}
                onChange={(event) => setDay(event.target.value)}
                className={FIELD}
              />
            </label>
            <label className={LABEL}>
              <span className="text-muted">{t("Hora")}</span>
              <input
                type="time"
                required
                value={hour}
                onChange={(event) => setHour(event.target.value)}
                className={FIELD}
              />
            </label>
            <label className={LABEL}>
              <span className="text-muted">{t("Duración")}</span>
              <Select value={String(length)} onChange={(next) => setLength(Number(next))}>
                {[...new Set([...LENGTHS, length])]
                  .sort((a, b) => a - b)
                  .map((one) => (
                    <option key={one} value={one}>
                      {lengthWords(one)}
                    </option>
                  ))}
              </Select>
            </label>
            <label className={LABEL}>
              <span className="text-muted">{t("Aviso")}</span>
              <Select value={alert} onChange={setAlert}>
                {ALERTS.map((one) => (
                  <option key={one.value} value={one.value}>
                    {t(one.label)}
                  </option>
                ))}
                {ALERTS.some((one) => one.value === alert) ? null : (
                  <option value={alert}>{alertWords(Number(alert), false)}</option>
                )}
              </Select>
            </label>
          </div>
          <label className={LABEL}>
            <span className="text-muted">{t("Descripción")}</span>
            <textarea
              value={text}
              maxLength={MAX_PLAN_TEXT}
              onChange={(event) => setText(event.target.value)}
              placeholder={t("De qué se va a hablar, enlaces, lo que hay que llevar…")}
              className="min-h-32 w-full rounded-md border border-line bg-inset p-3 text-sm"
            />
          </label>
        </div>
        <div className="grid content-start gap-4">
          <section className="grid content-start gap-1.5 text-sm">
            <h3 className="text-muted">
              {t("Participantes")}
              {chosen.people.length ? ` (${chosen.people.length})` : ""}
            </h3>
            <Chosen people={chosen.people} onDrop={chosen.drop} />
            <PeopleList
              load={loadPeople}
              nobody={t("Nadie con ese nombre puede usar las videollamadas.")}
              without={chosen.ids}
              onPick={chosen.add}
              height="max-h-44"
            />
          </section>
          {withProjects ? (
            <>
              <label className={LABEL}>
                <span className="text-muted">{t("Proyecto")}</span>
                <Select
                  value={project?.id ?? ""}
                  onChange={(next) => setProject(listed.find((one) => one.id === next) ?? null)}
                >
                  <option value="">{t("Ninguno")}</option>
                  {listed.map((one) => (
                    <option key={one.id} value={one.id}>
                      {one.name}
                    </option>
                  ))}
                </Select>
                {project ? (
                  <span className="text-xs text-muted">
                    {t(
                      "Quien esté en el proyecto la verá en él. Solo entran las personas convocadas.",
                    )}
                  </span>
                ) : null}
              </label>
              {project ? (
                <button type="button" onClick={() => void addAll()} className={PLAIN}>
                  <UserPlus className="size-4" />
                  {t("Convocar a todo el proyecto")}
                </button>
              ) : null}
              <section data-ui="plan-packages" className="grid content-start gap-1.5 text-sm">
                <h3 className="text-muted">{t("Paquetes de trabajo")}</h3>
                {packages.length ? (
                  <ul className="grid gap-1">
                    {packages.map((one) => (
                      <li
                        key={one.id}
                        className="flex items-center gap-2 rounded-md border border-line pl-3"
                      >
                        <span className="font-mono text-xs text-muted">{one.ref}</span>
                        <span className="min-w-0 flex-1 truncate">{one.title}</span>
                        <button
                          type="button"
                          aria-label={t("Quitar {0}", { 0: one.ref })}
                          onClick={() =>
                            setPackages((all) => all.filter((other) => other.id !== one.id))
                          }
                          className="grid size-10 shrink-0 place-items-center text-muted hover:text-fg"
                        >
                          <X className="size-4" />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {packages.length < MAX_PLAN_PACKAGES ? (
                  <FindPackage
                    label={t("Buscar un paquete")}
                    projectId={project?.id}
                    onPick={({ id, ref, title }) =>
                      setPackages((all) =>
                        all.some((one) => one.id === id) ? all : [...all, { id, ref, title }],
                      )
                    }
                  />
                ) : null}
              </section>
            </>
          ) : null}
        </div>
      </form>
    </Modal>
  );
}

const asPerson = ({ id, name }: { id: string; name: string }): Person => ({
  id,
  name,
  loginName: "",
});
