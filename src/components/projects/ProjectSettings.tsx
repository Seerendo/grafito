import { useEffect, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { usePluginEnabled } from "@/app/plugins";
import { AREA, FIELD, KINDS, METHOD_HINT, PLAIN, PRIMARY } from "@/app/projects/look";
import { SECTION } from "@/app/projects/setup";
import { toast } from "@/app/toast";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { LEVEL_LABEL, LEVELS, type Level } from "@/domain/classification";
import { withPaths } from "@/domain/orgs";
import { cleanCode } from "@/domain/projects/refs";
import {
  projectArchive,
  projectChoices,
  projectDelete,
  projectPeople,
  projectsList,
  projectUpdate,
} from "@/server/projects.functions";
import type { CatalogChoice } from "@/server/projects/catalog";
import type { ProjectKind, ReadProject } from "@/server/projects/projects";
import { Labeled } from "./parts";
import { WorkCalendarEditor } from "./setup/Calendar";
import { FlowMoves } from "./setup/FlowMoves";
import { Part, SettingsIndex } from "./setup/SettingsIndex";
import { ProjectTypes } from "./setup/ProjectTypes";
import { ProjectChat } from "./setup/ProjectChat";
import { Repos } from "./setup/Repos";
import { ShownToHub } from "./setup/ShownToHub";
import { Versions } from "./setup/Versions";

type Draft = {
  name: string;
  code: string;
  kind: ProjectKind;
  orgId: string;
  parentId: string;
  description: string;
  goals: string;
  scope: string;
  stateId: string;
  priorityId: string;
  leadId: string;
  visibility: "members" | "org";
  classification: Level;
  startDate: string;
  endDate: string;
  labels: string;
  progressMethod: ReadProject["progressMethod"];
  approvesTime: boolean;
};

const draftOf = (project: ReadProject): Draft => ({
  name: project.name,
  code: project.code,
  kind: project.kind,
  orgId: project.orgId,
  parentId: project.parentId ?? "",
  description: project.description,
  goals: project.goals,
  scope: project.scope,
  stateId: project.state.id,
  priorityId: project.priority?.id ?? "",
  leadId: project.leadId ?? "",
  visibility: project.visibility,
  classification: project.classification,
  startDate: project.startDate ?? "",
  endDate: project.endDate ?? "",
  labels: project.labels.join(", "),
  progressMethod: project.progressMethod,
  approvesTime: project.approvesTime,
});

/** Only what was changed goes: two people on different things do not write over each other. */
function patchOf(before: Draft, now: Draft) {
  const orNull = (value: string) => value || null;
  const whole = {
    ...now,
    parentId: orNull(now.parentId),
    priorityId: orNull(now.priorityId),
    leadId: orNull(now.leadId),
    startDate: orNull(now.startDate),
    endDate: orNull(now.endDate),
    labels: now.labels.split(",").filter((label) => label.trim()),
  };
  const changed = (Object.keys(now) as (keyof Draft)[]).filter((key) => now[key] !== before[key]);
  return Object.fromEntries(changed.map((key) => [key, whole[key]])) as Partial<typeof whole>;
}

type Option = { id: string; name: string };

const METHODS = ["packages", "weighted", "effort", "deliverables", "manual"] as const;
const METHOD_LABEL: Record<Draft["progressMethod"], string> = {
  packages: "Por paquetes",
  weighted: "Ponderado",
  effort: "Por esfuerzo",
  deliverables: "Por entregables",
  manual: "Manual",
};

export function ProjectSettings({
  project,
  part,
  onChange,
  onGone,
}: {
  project: ReadProject;
  /** The section to start at. */
  part?: string;
  onChange: () => Promise<void>;
  onGone: () => void;
}) {
  const talks = usePluginEnabled("chat");
  // What the form was filled from: a save says on which version it was made.
  const [base, setBase] = useState(project);
  const [draft, setDraft] = useState(() => draftOf(project));
  const [choices, setChoices] = useState<CatalogChoice[]>([]);
  const [orgs, setOrgs] = useState<Option[]>([]);
  const [people, setPeople] = useState<Option[]>([]);
  const [parents, setParents] = useState<Option[]>([]);
  const [error, setError] = useState("");
  const [late, setLate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const patch = patchOf(draftOf(base), draft);
  const dirty = Object.keys(patch).length > 0;
  useEffect(() => {
    if (dirty || project.version === base.version) return;
    setBase(project);
    setDraft(draftOf(project));
  }, [project, base, dirty]);
  useEffect(() => {
    void projectChoices({ data: {} })
      .catch(() => null)
      .then((answer) => {
        if (!answer?.ok) return;
        setChoices(answer.choices);
        setOrgs(withPaths(answer.orgs).map((org) => ({ id: org.id, name: org.path })));
      });
    void projectPeople({ data: { id: project.id } })
      .catch(() => null)
      .then((answer) => answer?.ok && setPeople(answer.people));
    void projectsList({ data: {} })
      .catch(() => null)
      .then(
        (answer) =>
          answer?.ok &&
          setParents(answer.projects.filter((one) => one.level === 3 && one.id !== project.id)),
      );
  }, [project.id]);

  const set =
    <K extends keyof Draft>(key: K) =>
    (value: Draft[K]) =>
      setDraft((before) => ({ ...before, [key]: value }));
  const text = (key: "name" | "labels" | "startDate" | "endDate") => ({
    value: draft[key],
    onChange: (event: { target: { value: string } }) => set(key)(event.target.value),
    className: FIELD,
  });
  const area = (key: "description" | "goals" | "scope") => ({
    value: draft[key],
    maxLength: 50_000,
    onChange: (event: { target: { value: string } }) => set(key)(event.target.value),
    className: AREA,
  });
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !dirty) return;
    setBusy(true);
    const answer = await projectUpdate({
      data: { id: project.id, version: base.version, patch },
    }).catch(() => null);
    setBusy(false);
    setLate(answer?.ok === false && answer.code === "conflict" && !patch.code);
    setError(answer?.ok ? "" : (answer?.error ?? "No se pudo completar."));
    if (!answer?.ok) return;
    toast(t("Cambios guardados"));
    // The page brings what was saved, and with nothing pending the form takes it.
    setBase({ ...project, version: base.version });
    setDraft(draftOf(project));
    await onChange();
  };
  const archive = async () => {
    setBusy(true);
    const answer = await projectArchive({
      data: { id: project.id, archived: !project.archived },
    }).catch(() => null);
    setBusy(false);
    if (answer?.ok) await onChange();
    else toast(t(answer?.error ?? "No se pudo completar."), "danger");
  };
  const options = (list: Option[], own: Option | null) =>
    [...(own && !list.some((one) => one.id === own.id) ? [own] : []), ...list].map((one) => (
      <option key={one.id} value={one.id}>
        {one.name}
      </option>
    ));
  const choicesOf = (kind: CatalogChoice["kind"], own: Option | null) =>
    options(
      choices
        .filter((one) => one.kind === kind && !one.archived)
        .map((one) => ({ id: one.id, name: t(one.name) })),
      own && { id: own.id, name: t(own.name) },
    );
  return (
    <SettingsIndex start={part}>
      <Part id="datos" label={t("Datos del proyecto")}>
        <form onSubmit={(event) => void save(event)} data-ui="project-settings">
          <fieldset disabled={project.archived} className={`${SECTION} gap-4 disabled:opacity-60`}>
            <legend className="sr-only">{t("Ajustes")}</legend>
            <Labeled label={t("Nombre")}>
              <input required maxLength={160} {...text("name")} />
            </Labeled>
            <div className="grid gap-4 @5xl:grid-cols-3">
              <Labeled label={t("Descripción")}>
                <textarea {...area("description")} />
              </Labeled>
              <Labeled label={t("Objetivos")}>
                <textarea {...area("goals")} />
              </Labeled>
              <Labeled label={t("Alcance")}>
                <textarea {...area("scope")} />
              </Labeled>
            </div>
            <div className="grid gap-4 @2xl:grid-cols-2 @6xl:grid-cols-3">
              <Labeled label={t("Estado")}>
                <Select value={draft.stateId} onChange={set("stateId")}>
                  {choicesOf("project_state", project.state)}
                </Select>
              </Labeled>
              <Labeled label={t("Prioridad")}>
                <Select value={draft.priorityId} onChange={set("priorityId")}>
                  <option value="">{t("Sin prioridad")}</option>
                  {choicesOf("priority", project.priority)}
                </Select>
              </Labeled>
              <Labeled label={t("Lo dirige")}>
                <Select value={draft.leadId} onChange={set("leadId")}>
                  <option value="">{t("Nadie en concreto")}</option>
                  {options(
                    people,
                    project.leadId ? { id: project.leadId, name: project.leadName } : null,
                  )}
                </Select>
              </Labeled>
              <Labeled label={t("Qué es")}>
                <Select value={draft.kind} onChange={(kind) => set("kind")(kind as ProjectKind)}>
                  {Object.entries(KINDS).map(([id, label]) => (
                    <option key={id} value={id}>
                      {t(label)}
                    </option>
                  ))}
                </Select>
              </Labeled>
              <Labeled label={t("Empieza")}>
                <input type="date" max={draft.endDate || undefined} {...text("startDate")} />
              </Labeled>
              <Labeled label={t("Termina")}>
                <input type="date" min={draft.startDate || undefined} {...text("endDate")} />
              </Labeled>
              <Labeled label={t("Organización")}>
                <Select value={draft.orgId} onChange={set("orgId")}>
                  {options(orgs, { id: project.orgId, name: project.orgName })}
                </Select>
              </Labeled>
              {project.template ? null : (
                <Labeled label={t("Dentro de")}>
                  <Select value={draft.parentId} onChange={set("parentId")}>
                    <option value="">{t("Ninguno")}</option>
                    {options(parents, project.parent)}
                  </Select>
                </Labeled>
              )}
              <Labeled label={t("Quién lo ve")}>
                <Select
                  value={draft.visibility}
                  onChange={(value) => set("visibility")(value as Draft["visibility"])}
                >
                  <option value="members">{t("Solo quien participa")}</option>
                  <option value="org">{t("Toda la organización")}</option>
                </Select>
              </Labeled>
              <Labeled label={t("Clasificación")}>
                <Select
                  value={draft.classification}
                  onChange={(value) => set("classification")(value as Level)}
                >
                  {LEVELS.map((level) => (
                    <option key={level} value={level}>
                      {t(LEVEL_LABEL[level])}
                    </option>
                  ))}
                </Select>
              </Labeled>
              <Labeled label={t("Código")}>
                <input
                  required
                  maxLength={10}
                  value={draft.code}
                  onChange={(event) => set("code")(cleanCode(event.target.value))}
                  className={`${FIELD} font-mono`}
                />
                <span className="text-xs text-muted">
                  {t("Los enlaces con el código anterior siguen llevando aquí.")}
                </span>
              </Labeled>
              <Labeled label={t("Etiquetas, separadas por comas")}>
                <input maxLength={900} {...text("labels")} />
              </Labeled>
            </div>
            <fieldset className="grid gap-2">
              <legend className="mb-1 text-sm text-muted">{t("Cómo se mide el avance")}</legend>
              {METHODS.map((method) => (
                <label
                  key={method}
                  className="flex min-h-11 items-start gap-3 rounded-md px-1 py-1.5 text-sm"
                >
                  <input
                    type="radio"
                    name="progress-method"
                    value={method}
                    checked={draft.progressMethod === method}
                    onChange={() => set("progressMethod")(method)}
                    className="mt-0.5 size-4 shrink-0"
                  />
                  <span className="grid gap-0.5">
                    <span>{t(METHOD_LABEL[method])}</span>
                    <span className="text-xs text-muted">{t(METHOD_HINT[method])}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            <label className="flex min-h-11 items-start gap-3 px-1 py-1.5 text-sm">
              <input
                type="checkbox"
                checked={draft.approvesTime}
                onChange={(event) => set("approvesTime")(event.target.checked)}
                className="mt-0.5 size-4 shrink-0"
              />
              <span className="grid gap-0.5">
                <span>{t("Aprobar las horas apuntadas")}</span>
                <span className="text-xs text-muted">
                  {t("Quien dirige el proyecto aprueba o rechaza las horas de cada persona.")}
                </span>
              </span>
            </label>
            {error ? (
              <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-danger">
                <span className="min-w-48 flex-1">{t(error)}</span>
                {late ? (
                  <button
                    type="button"
                    onClick={() => {
                      setBase(project);
                      setDraft(draftOf(project));
                      setError("");
                      setLate(false);
                      void onChange();
                    }}
                    className={PLAIN}
                  >
                    {t("Ver cómo está ahora")}
                  </button>
                ) : null}
              </div>
            ) : null}
            <button
              type="submit"
              disabled={busy || !dirty}
              className={`${PRIMARY} justify-self-start`}
            >
              {t("Guardar cambios")}
            </button>
          </fieldset>
        </form>
      </Part>
      <Part id="tipos" label={t("Tipos y campos")}>
        <ProjectTypes projectId={project.id} locked={project.archived} />
      </Part>
      <Part id="versiones" label={t("Versiones")}>
        <Versions projectId={project.id} locked={project.archived} />
      </Part>
      <Part id="calendario" label={t("Calendario laboral")}>
        <section data-ui="project-calendar" className={SECTION}>
          <h2 className="text-base font-semibold">{t("Calendario laboral")}</h2>
          <p className="text-sm text-muted">
            {t(
              "Lo que el proyecto no dice lo toma de su organización y de la instalación. Los festivos de arriba cuentan aunque tenga semana propia.",
            )}
          </p>
          <WorkCalendarEditor
            key={project.id}
            scope="project"
            ownerId={project.id}
            readOnly={project.archived || project.level < 3}
          />
        </section>
      </Part>
      <Part id="flujos" label={t("Flujos")}>
        <FlowMoves
          projectId={project.id}
          locked={project.archived}
          statusName={(id) => t(choices.find((one) => one.id === id)?.name ?? id)}
        />
      </Part>
      {talks ? (
        <Part id="chat" label={t("Chat")}>
          <ProjectChat
            projectId={project.id}
            locked={project.archived}
            onChange={() => void onChange()}
          />
        </Part>
      ) : null}
      <Part id="repositorios" label={t("Repositorios")}>
        <Repos projectId={project.id} locked={project.archived} />
      </Part>
      <Part id="hub" label={t("Federación")}>
        <ShownToHub projectId={project.id} locked={project.archived} />
      </Part>
      <Part
        id="archivar"
        label={project.archived ? t("Recuperar o eliminar") : t("Archivar el proyecto")}
      >
        <section className={SECTION}>
          <h2 className="text-base font-semibold">
            {project.archived ? t("Está archivado") : t("Archivar")}
          </h2>
          <p className="text-sm text-muted">
            {project.archived
              ? t("Recupéralo para seguir con él, o elimínalo para siempre.")
              : t("Sale de las listas y queda solo para leer. Se puede recuperar cuando quieras.")}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || dirty}
              onClick={() => void archive()}
              className={PLAIN}
            >
              {project.archived ? t("Recuperar") : t("Archivar")}
            </button>
            {project.archived ? (
              <button
                type="button"
                onClick={() => setDeleting(true)}
                className="h-11 rounded-md border border-danger/50 px-4 text-sm text-danger"
              >
                {t("Eliminar para siempre")}
              </button>
            ) : null}
          </div>
        </section>
      </Part>
      {deleting ? (
        <Delete project={project} onClose={() => setDeleting(false)} onGone={onGone} />
      ) : null}
    </SettingsIndex>
  );
}

/** For good: whoever does it writes the code, so that it is not another by mistake. */
function Delete({
  project,
  onClose,
  onGone,
}: {
  project: ReadProject;
  onClose: () => void;
  onGone: () => void;
}) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const remove = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    const answer = await projectDelete({ data: { id: project.id, code } }).catch(() => null);
    setBusy(false);
    if (answer?.ok) onGone();
    else setError(answer?.error ?? "No se pudo completar.");
  };
  return (
    <Modal title={t("Eliminar «{0}»", { 0: project.name })} onClose={onClose}>
      <form onSubmit={(event) => void remove(event)} className="grid gap-4">
        <p className="text-sm text-muted">
          {t("Se pierden sus textos y su historial, y su código no se vuelve a usar.")}
        </p>
        <Labeled label={t("Escribe {0} para confirmarlo", { 0: project.code })}>
          <input
            autoFocus
            value={code}
            onChange={(event) => setCode(cleanCode(event.target.value))}
            className={`${FIELD} font-mono`}
          />
        </Labeled>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {t(error)}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={PLAIN}>
            {t("Cancelar")}
          </button>
          <button
            type="submit"
            disabled={busy || code !== project.code}
            className="h-11 rounded-md border border-danger/50 px-4 text-sm text-danger disabled:opacity-50"
          >
            {t("Eliminar para siempre")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
