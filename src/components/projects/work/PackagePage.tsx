import { Archive, ArrowLeft, Bell, BellOff, Link2, Lock, MoreHorizontal, Plus } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { AREA, FIELD, PLAIN, PRIMARY, showDay } from "@/app/projects/look";
import {
  failed,
  fieldName,
  fieldOf,
  FIELD_LABEL,
  iconOf,
  isLocked,
  labelOf,
  labelsOf,
  tried,
  useSecretCheck,
  useWorkNews,
  type Failure,
} from "@/app/projects/work";
import { isEmpty, nameOf, type FieldValue } from "@/domain/projects/fields";
import { toast } from "@/app/toast";
import { Sure } from "@/components/chat/Sure";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { useContextMenu } from "@/components/ui/use-context-menu";
import { LEVEL_LABEL, LEVELS } from "@/domain/classification";
import { copyText } from "@/lib/clipboard";
import {
  packageForm,
  packagePerson,
  packagePurge,
  packageRestore,
  packageState,
  packageStep,
  packageTrash,
  packageUpdate,
} from "@/server/packages.functions";
import type { packageChoices, ReadPackage } from "@/server/projects/package-parts";
import type { PackagePatch, Step } from "@/server/projects/packages";
import { projectPeople } from "@/server/projects.functions";
import { Dot, Labeled } from "../parts";
import { Approval } from "./Approval";
import { Comments } from "./Comments";
import { FieldInput, Locked, PackageFields, type FieldLists } from "./CustomFields";
import { Duplicate } from "./Duplicate";
import { MovePackage } from "./MovePackage";
import { NewPackage } from "./NewPackage";
import { PackageFiles } from "./PackageFiles";
import { PackageHistory } from "./PackageHistory";
import { Documents, FindPackage, People, Prose, Relations, Section } from "./PackageParts";

type Form = Awaited<ReturnType<typeof packageChoices>>;
type Option = { id: string; name: string };
type Lists = { form: Form | null; people: Option[] };

const DAYS = new Set(["startDate", "endDate", "deadline"]);
const LONG = new Set(["description", "acceptance"]);
const KIND_OF: Record<string, string> = {
  priorityId: "priority",
  severityId: "severity",
  resolutionId: "resolution",
};
const NONE: Record<string, string> = {
  priorityId: "Sin prioridad",
  severityId: "Sin gravedad",
  resolutionId: "Sin resolución",
  assigneeId: "Nadie",
  responsibleId: "Nadie",
  teamId: "Ningún equipo",
  classification: "La del proyecto",
  foundVersionId: "Ninguna",
  targetVersionId: "Ninguna",
};

/** What a field can be chosen from; null, when it is written. A closed version is not offered. */
function optionsOf(field: string, { form, people }: Lists): Option[] | null {
  const named = (list: Option[]) => list.map((one) => ({ id: one.id, name: t(one.name) }));
  if (field === "typeId") return named(form?.types ?? []);
  if (KIND_OF[field])
    return named(form?.choices.filter((one) => one.kind === KIND_OF[field]) ?? []);
  if (field === "assigneeId" || field === "responsibleId") return people;
  if (field === "teamId") return form?.teams ?? [];
  if (field === "classification")
    return LEVELS.map((level) => ({ id: level, name: t(LEVEL_LABEL[level]) }));
  if (field === "foundVersionId" || field === "targetVersionId")
    return form?.versions.filter((one) => one.state !== "closed") ?? [];
  return null;
}

/** A field of the package as the form holds it: text. */
function valueOf(pkg: ReadPackage, field: string): string {
  if (field === "foundVersionId") return pkg.foundVersion?.id ?? "";
  if (field === "targetVersionId") return pkg.targetVersion?.id ?? "";
  const value = (pkg as unknown as Record<string, unknown>)[field];
  return Array.isArray(value) ? value.join(", ") : typeof value === "string" ? value : "";
}

/** The evidences a package has, files and documents. */
const evidenceIn = (pkg: ReadPackage) =>
  pkg.files.filter((file) => file.evidence).length +
  pkg.documents.filter((document) => document.purpose === "evidence").length;

/** What a step asks that is not there yet: columns, and custom fields of the form. */
function lacking(pkg: ReadPackage, step: Step) {
  const columns = [...new Set(step.fields.map(fieldOf))].filter(
    (field) => field in FIELD_LABEL && field !== "resolutionId" && !valueOf(pkg, field),
  );
  const custom = pkg.form.filter(
    (item) =>
      step.fields.includes(nameOf(item.field.id)) &&
      isEmpty(Object.hasOwn(pkg.fields, item.field.id) ? pkg.fields[item.field.id] : null),
  );
  return { columns, custom };
}

/** Whether a step needs its dialog, to ask or to warn of something, before it is taken. */
function asks(pkg: ReadPackage, step: Step): boolean {
  const { columns, custom } = lacking(pkg, step);
  return (
    step.comment ||
    step.closes ||
    step.approval ||
    columns.length > 0 ||
    custom.length > 0 ||
    step.evidence > evidenceIn(pkg) ||
    (step.childrenClosed && pkg.children.some((child) => !child.closed))
  );
}

/** And back, as the server takes it. */
function patchOf(field: string, value: string): PackagePatch {
  if (field === "labels") return { labels: labelsOf(value) };
  const written = field === "title" || LONG.has(field) || field === "typeId";
  return { [field]: written ? value : value || null };
}

/** One work package: what it is, how it goes, who is in it and what was said. */
export function PackagePage({
  workRef,
  refreshed,
  onOpen,
  onProject,
}: {
  workRef: string;
  refreshed: number;
  onOpen: (ref: string) => void;
  onProject: (projectId: string, tab?: string) => void;
}) {
  const [found, setFound] = useState<{ pkg: ReadPackage; me: string; pass: string } | null>(null);
  const [error, setError] = useState("");
  /** Goes up each time it is read, for what hangs from it. */
  const [stamp, setStamp] = useState(0);
  const [form, setForm] = useState<Form | null>(null);
  const [people, setPeople] = useState<Option[]>([]);
  const [trouble, setTrouble] = useState<Failure | null>(null);
  const [stepping, setStepping] = useState<Step | null>(null);
  const [moving, setMoving] = useState(false);
  const [trashing, setTrashing] = useState(false);
  const [purging, setPurging] = useState(false);
  const [adding, setAdding] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const menu = useContextMenu();
  const load = useCallback(async () => {
    const answer = await packageState({ data: { ref: workRef } }).catch(() => null);
    if (answer?.ok) {
      setFound({ pkg: answer.package, me: answer.me, pass: answer.pass });
      setStamp((count) => count + 1);
    }
    // What is no longer theirs is not left on the screen.
    else if (answer?.code === "missing" || answer?.code === "forbidden") setFound(null);
    setError(answer?.ok ? "" : (answer?.error ?? "No se pudo completar."));
    return answer?.ok ? answer.package : null;
  }, [workRef]);
  useEffect(() => void load(), [load, refreshed]);
  const projectId = found?.pkg.projectId;
  useEffect(() => {
    if (!projectId) return;
    void packageForm({ data: { projectId } })
      .catch(() => null)
      .then((answer) => answer?.ok && setForm(answer));
    void projectPeople({ data: { id: projectId } })
      .catch(() => null)
      .then((answer) => answer?.ok && setPeople(answer.people));
  }, [projectId]);
  // Only what is newer than what is seen; what is being written stays in its own state.
  useWorkNews(
    ({ projectId: place, packageId: id, version }) => {
      if (!found) return false;
      const { pkg } = found;
      if (id === null) return place === pkg.projectId;
      if (id === pkg.id) return version === null || version > pkg.version;
      return (
        id === pkg.parent?.id ||
        pkg.children.some((child) => child.id === id) ||
        pkg.relations.some(({ other }) => other.id === id)
      );
    },
    () => void load(),
  );

  if (!found)
    return (
      <div className="grid flex-1 place-content-center justify-items-center gap-4 p-6 text-center">
        <p role={error ? "alert" : "status"} className="text-sm text-muted">
          {error ? t(error) : t("Cargando…")}
        </p>
        {error && /^[A-Z0-9]+-\d+$/.test(workRef) ? (
          <button
            type="button"
            onClick={() => onProject(workRef.replace(/-\d+$/, ""), "trabajo")}
            className={PLAIN}
          >
            <ArrowLeft className="size-4" />
            {t("Volver al proyecto")}
          </button>
        ) : null}
      </div>
    );
  const { pkg, me, pass } = found;
  const lists = { form, people };
  const fieldLists = { people, teams: form?.teams ?? [], me };
  const type = form?.types.find((one) => one.id === pkg.typeId);
  const back = () => onProject(pkg.projectId, "trabajo");
  /** Saves on the version that is seen; null when it went well. */
  const change = async (patch: PackagePatch): Promise<Failure | null> => {
    setTrouble(null);
    const answer = await packageUpdate({
      data: { id: pkg.id, version: pkg.version, patch },
    }).catch(() => null);
    if (!answer?.ok) return failed(answer);
    await load();
    return null;
  };
  const save = async (patch: PackagePatch) => {
    const failure = await change(patch);
    if (failure) setTrouble(failure);
  };
  const stepped = (waiting: boolean) => {
    if (waiting) toast(t("Queda esperando a que lo aprueben."));
    void load();
  };
  const step = async (one: Step) => {
    if (asks(pkg, one)) return setStepping(one);
    setTrouble(null);
    const answer = await packageStep({
      data: { id: pkg.id, version: pkg.version, transition: one.id },
    }).catch(() => null);
    if (!answer?.ok) return setTrouble(failed(answer));
    stepped(answer.waiting);
  };
  const share = () => {
    const link = `${window.location.origin}/projects?work=${pkg.ref}`;
    void copyText(link).then((done) => toast(done ? t("Enlace copiado") : link));
  };
  const watch = async () => {
    const data = { id: pkg.id, userId: me, role: "watcher", on: !pkg.watching };
    if (await tried(packagePerson({ data }))) await load();
  };
  const trash = async (inside: "with" | "up") => {
    setTrashing(false);
    if (await tried(packageTrash({ data: { id: pkg.id, inside } }))) await load();
  };
  const actions = [
    ...(type?.issue && pkg.steps.some((one) => one.closes)
      ? [{ label: t("Es un duplicado de…"), onClick: () => setDuplicating(true) }]
      : []),
    ...(pkg.may.change
      ? [{ label: t("Mover a otro proyecto"), onClick: () => setMoving(true) }]
      : []),
    ...(pkg.may.remove && !pkg.deleted
      ? [
          {
            label: t("Llevar a la papelera"),
            danger: true,
            onClick: () => (pkg.children.length ? setTrashing(true) : void trash("with")),
          },
        ]
      : []),
  ];
  const round =
    "grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg";

  return (
    <>
      <header className="flex shrink-0 items-start gap-2 bg-surface px-3 pt-3">
        <button
          type="button"
          onClick={back}
          aria-label={t("Volver al proyecto")}
          title={t("Volver al proyecto")}
          className={round}
        >
          <ArrowLeft className="size-4" />
        </button>
        <div className="min-w-0 flex-1">
          <h1 data-ui="work-title" className="text-lg font-semibold [overflow-wrap:anywhere]">
            {pkg.title}
          </h1>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
            <span className="font-mono text-xs">{pkg.ref}</span>
            {pkg.status ? <Dot tag={pkg.status} /> : null}
            {pkg.reserved ? (
              <span
                title={t("Solo lo ven sus personas y quien dirige el proyecto.")}
                className="flex items-center gap-1 rounded-full bg-elevated px-2 py-0.5 text-xs"
              >
                <Lock aria-hidden="true" className="size-3" />
                {t("Reservado")}
              </span>
            ) : null}
            <button
              type="button"
              onClick={back}
              className="text-left underline-offset-4 hover:text-fg hover:underline"
            >
              {t("Del proyecto {0}", { 0: pkg.projectName })}
            </button>
          </p>
        </div>
        <button
          type="button"
          onClick={() => void watch()}
          aria-pressed={pkg.watching}
          aria-label={pkg.watching ? t("Dejar de seguir") : t("Seguir")}
          title={pkg.watching ? t("Dejar de seguir") : t("Seguir")}
          className={round}
        >
          {pkg.watching ? <BellOff className="size-4" /> : <Bell className="size-4" />}
        </button>
        <button
          type="button"
          onClick={share}
          aria-label={t("Copiar enlace")}
          title={t("Copiar enlace")}
          className={round}
        >
          <Link2 className="size-4" />
        </button>
        {actions.length ? (
          <button
            type="button"
            aria-haspopup="menu"
            aria-label={t("Más acciones")}
            title={t("Más acciones")}
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              menu.openAt(box.right, box.bottom, actions);
              requestAnimationFrame(() =>
                document
                  .querySelector<HTMLElement>('[data-ui="popover"] [role="menuitem"]')
                  ?.focus(),
              );
            }}
            className={round}
          >
            <MoreHorizontal className="size-4" />
          </button>
        ) : null}
      </header>
      {pkg.archived ? (
        <p
          role="status"
          className="flex shrink-0 items-center gap-2 bg-surface px-4 pt-2 text-sm text-muted"
        >
          <Archive aria-hidden="true" className="size-4 shrink-0" />
          {t("Está archivado: se puede ver, pero no cambiar.")}
        </p>
      ) : null}
      {pkg.deleted ? (
        <div
          role="status"
          className="flex shrink-0 flex-wrap items-center gap-3 bg-surface px-4 pt-2 text-sm"
        >
          <span className="min-w-48 flex-1 text-muted">
            {t("Está en la papelera: se elimina solo a los 30 días.")}
          </span>
          {pkg.may.remove ? (
            <button
              type="button"
              onClick={() => void tried(packageRestore({ data: { id: pkg.id } })).then(load)}
              className={PLAIN}
            >
              {t("Recuperar")}
            </button>
          ) : null}
          {pkg.may.manage ? (
            <button
              type="button"
              onClick={() => setPurging(true)}
              className="h-11 rounded-md border border-danger/50 px-4 text-sm text-danger"
            >
              {t("Eliminar para siempre")}
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto bg-surface px-4 pt-3 pb-4 @3xl:px-6">
        <div className="mx-auto max-w-6xl">
          <Approval pkg={pkg} onChange={() => void load()} />
          {pkg.steps.length ? (
            <div data-ui="work-steps" className="mb-4 flex flex-wrap gap-2">
              {pkg.steps.map((one) => (
                <button
                  key={one.id}
                  type="button"
                  onClick={() => void step(one)}
                  title={t("Pasa a {0}", { 0: t(one.to.name) })}
                  className={PLAIN}
                >
                  {t(one.name)}
                </button>
              ))}
            </div>
          ) : null}
          {trouble ? (
            <Trouble
              failure={trouble}
              pkg={pkg}
              onSee={() => {
                setTrouble(null);
                void load();
              }}
            />
          ) : null}
          {error ? (
            <p role="alert" className="mb-4 text-sm text-danger">
              {t(error)}
            </p>
          ) : null}
        </div>
        <div className="mx-auto grid max-w-6xl items-start gap-6 @4xl:grid-cols-[1fr_20rem]">
          <div className="grid min-w-0 gap-6">
            <Texts pkg={pkg} onReload={load} />
            <PackageFields
              pkg={pkg}
              part="long"
              lists={fieldLists}
              onSave={(fields) => change({ fields })}
              onTrouble={setTrouble}
            />
            {pkg.children.length || pkg.may.change ? (
              <Section
                title={t("Lo de dentro")}
                action={
                  pkg.may.change ? (
                    <button type="button" onClick={() => setAdding(true)} className={PLAIN}>
                      <Plus className="size-4" />
                      {t("Añadir")}
                    </button>
                  ) : null
                }
              >
                {pkg.children.length ? (
                  <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
                    {pkg.children.map((child) => {
                      const Icon = iconOf(child.type.icon);
                      return (
                        <li key={child.id}>
                          <button
                            type="button"
                            data-work={child.ref}
                            onClick={() => onOpen(child.ref)}
                            className="flex min-h-12 w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-left text-sm hover:bg-elevated"
                          >
                            <span role="img" aria-label={t(child.type.name)}>
                              <Icon aria-hidden="true" className="size-4 text-muted" />
                            </span>
                            <span className="font-mono text-xs text-muted">{child.ref}</span>
                            <span
                              className={`min-w-32 flex-1 [overflow-wrap:anywhere] ${child.closed ? "text-muted" : ""}`}
                            >
                              {child.title}
                            </span>
                            <Dot tag={child.status} />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="text-sm text-muted">{t("Ninguno.")}</p>
                )}
              </Section>
            ) : null}
            <Relations pkg={pkg} onOpen={onOpen} onChange={() => void load()} />
            <Documents pkg={pkg} onChange={() => void load()} />
            <PackageFiles pkg={pkg} me={me} pass={pass} onChange={() => void load()} />
            <Comments pkg={pkg} me={me} people={people} onChange={() => void load()} />
            <PackageHistory id={pkg.id} manages={pkg.may.manage} stamp={stamp} />
          </div>
          <Facts pkg={pkg} lists={lists} onSave={save} onOpen={onOpen} onChange={load}>
            <PackageFields
              pkg={pkg}
              part="short"
              lists={fieldLists}
              onSave={(fields) => change({ fields })}
              onTrouble={setTrouble}
            />
          </Facts>
        </div>
      </div>
      {menu.element}
      {stepping ? (
        <StepDialog
          pkg={pkg}
          step={stepping}
          lists={lists}
          fieldLists={fieldLists}
          onReload={load}
          onClose={() => setStepping(null)}
          onDone={(waiting) => {
            setStepping(null);
            stepped(waiting);
          }}
        />
      ) : null}
      {duplicating ? (
        <Duplicate
          pkg={pkg}
          onClose={() => setDuplicating(false)}
          onDone={(waiting) => {
            setDuplicating(false);
            stepped(waiting);
          }}
        />
      ) : null}
      {adding ? (
        <NewPackage
          projectId={pkg.projectId}
          me={me}
          parent={pkg}
          onClose={() => setAdding(false)}
          onMade={onOpen}
        />
      ) : null}
      {moving ? (
        <MovePackage
          pkg={pkg}
          onClose={() => setMoving(false)}
          onMoved={({ ref, lost }) => {
            setMoving(false);
            toast(t("Ahora es {0}", { 0: ref }));
            if (lost.length)
              toast(
                t("Salen de él porque no participan en ese proyecto: {0}", {
                  0: lost.join(", "),
                }),
              );
            onOpen(ref);
          }}
        />
      ) : null}
      {trashing ? (
        <Modal title={t("Llevar a la papelera")} onClose={() => setTrashing(false)}>
          <p className="text-sm text-muted">
            {t("Tiene paquetes dentro. ¿Van con él a la papelera, o suben un nivel?")}
          </p>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button type="button" onClick={() => setTrashing(false)} className={PLAIN}>
              {t("Cancelar")}
            </button>
            <button type="button" onClick={() => void trash("up")} className={PLAIN}>
              {t("Subir lo de dentro un nivel")}
            </button>
            <button
              type="button"
              onClick={() => void trash("with")}
              className="h-11 rounded-md border border-danger/50 px-4 text-sm text-danger"
            >
              {t("Con lo de dentro")}
            </button>
          </div>
        </Modal>
      ) : null}
      {purging ? (
        <Sure
          title={t("Eliminar {0} para siempre", { 0: pkg.ref })}
          text={t(
            "Se pierden sus textos, sus comentarios y su historial, con lo que tenga dentro.",
          )}
          action={t("Eliminar para siempre")}
          onClose={() => setPurging(false)}
          onYes={async () => {
            if (await tried(packagePurge({ data: { id: pkg.id } }))) back();
            setPurging(false);
          }}
        />
      ) : null}
    </>
  );
}

/** Why something was refused, field by field; when somebody else was faster, a way to see it. */
function Trouble({
  failure,
  pkg,
  beside = [],
  onSee,
}: {
  failure: Failure;
  pkg: ReadPackage;
  /** Fields whose faults are already shown beside them. */
  beside?: readonly string[];
  onSee: () => void;
}) {
  const fields = failure.fields.filter(
    (one) => !beside.includes(one.field) && !beside.includes(fieldOf(one.field)),
  );
  return (
    <div role="alert" className="mb-4 grid gap-2 rounded-xl border border-danger/40 p-3 text-sm">
      <p className="text-danger">{t(failure.error)}</p>
      {fields.length ? (
        <ul className="grid gap-0.5 text-muted">
          {fields.map((one) => (
            <li key={one.field + one.message}>
              {labelOf(one.field, pkg.form)}: {t(one.message, one.vars)}
            </li>
          ))}
        </ul>
      ) : null}
      {failure.code === "conflict" ? (
        <button type="button" onClick={onSee} className={`${PLAIN} justify-self-start`}>
          {t("Ver cómo está ahora")}
        </button>
      ) : null}
    </div>
  );
}

type Draft = { title: string; description: string; acceptance: string };
const draftOf = (pkg: ReadPackage): Draft => ({
  title: pkg.title,
  description: pkg.description,
  acceptance: pkg.acceptance,
});

/** The title, the description and what makes it done; edited together, saved only what changed. */
function Texts({
  pkg,
  onReload,
}: {
  pkg: ReadPackage;
  onReload: () => Promise<ReadPackage | null>;
}) {
  /** What is written, and what it was on the version it was written on. */
  const [editing, setEditing] = useState<{
    draft: Draft;
    from: Draft;
    version: number;
    /** Somebody else changed it, and the person asked to see how. */
    seen: boolean;
  } | null>(null);
  const [trouble, setTrouble] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);
  const secret = useSecretCheck();
  const locked = (key: keyof Draft) => isLocked(pkg, key);
  const editable =
    pkg.may.change && !(["title", "description", "acceptance"] as const).every(locked);
  if (!editing) {
    const texts = [
      { title: t("Descripción"), text: pkg.description },
      { title: t("Criterios de aceptación"), text: pkg.acceptance },
    ];
    return (
      <div className="grid gap-6">
        {texts.map((part) => (
          <Section
            key={part.title}
            title={part.title}
            action={
              editable && part === texts[0] ? (
                <button
                  type="button"
                  onClick={() =>
                    setEditing({
                      draft: draftOf(pkg),
                      from: draftOf(pkg),
                      version: pkg.version,
                      seen: false,
                    })
                  }
                  className={PLAIN}
                >
                  {t("Editar")}
                </button>
              ) : null
            }
          >
            {part.text ? (
              <Prose source={part.text} title={part.title} />
            ) : (
              <p className="text-sm text-muted">{t("Nada todavía.")}</p>
            )}
          </Section>
        ))}
      </div>
    );
  }
  const { draft, from } = editing;
  const changed = (Object.keys(draft) as (keyof Draft)[]).filter((key) => draft[key] !== from[key]);
  const set = (key: keyof Draft) => (event: { target: { value: string } }) =>
    setEditing({ ...editing, draft: { ...draft, [key]: event.target.value } });
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!changed.length) return setEditing(null);
    if (
      !(await secret.check(
        changed.map((key) => draft[key]),
        "save",
      ))
    )
      return;
    setBusy(true);
    const patch = Object.fromEntries(changed.map((key) => [key, draft[key]]));
    const answer = await packageUpdate({
      data: { id: pkg.id, version: editing.version, patch },
    }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) return setTrouble(failed(answer));
    setTrouble(null);
    setEditing(null);
    await onReload();
  };
  // What is being written stays; it is now written on the version just seen.
  const see = async () => {
    const fresh = await onReload();
    setTrouble(null);
    if (fresh)
      setEditing(
        (now) => now && { ...now, from: draftOf(fresh), version: fresh.version, seen: true },
      );
  };
  return (
    <form onSubmit={(event) => void save(event)} className="grid gap-4">
      <Labeled label={t("Título")}>
        <input
          required
          readOnly={locked("title")}
          maxLength={300}
          value={draft.title}
          onChange={set("title")}
          className={FIELD}
        />
        {locked("title") ? <Locked /> : null}
      </Labeled>
      {(["description", "acceptance"] as const).map((key) => (
        <Labeled key={key} label={t(FIELD_LABEL[key])}>
          <textarea
            readOnly={locked(key)}
            value={draft[key]}
            maxLength={50_000}
            onChange={set(key)}
            className={AREA}
          />
          {locked(key) ? <Locked /> : null}
          {editing.seen && draft[key] !== pkg[key] ? (
            <details className="text-sm">
              <summary className="flex h-11 cursor-pointer items-center text-muted">
                {t("Lo que dice ahora")}
              </summary>
              <p className="rounded-md bg-inset p-3 whitespace-pre-wrap">{pkg[key] || "—"}</p>
            </details>
          ) : null}
        </Labeled>
      ))}
      {trouble ? <Trouble failure={trouble} pkg={pkg} onSee={() => void see()} /> : null}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={busy || !draft.title.trim()} className={PRIMARY}>
          {t("Guardar cambios")}
        </button>
        <button type="button" onClick={() => setEditing(null)} className={PLAIN}>
          {t("Cancelar")}
        </button>
      </div>
      {secret.element}
    </form>
  );
}

/**
 * One field: a list to choose from, or something to write. Written (`lazy`), it is sent when it is
 * left; until then a new reading does not touch it.
 */
function Control({
  field,
  label,
  value,
  own,
  lists,
  lazy = false,
  onChange,
}: {
  field: string;
  label: string;
  value: string;
  /** The one it has, when it is not among those to choose. */
  own?: Option;
  lists: Lists;
  lazy?: boolean;
  onChange: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const list = optionsOf(field, lists);
  if (list) {
    const all = own && value && !list.some((one) => one.id === value) ? [own, ...list] : list;
    return (
      <Labeled label={label}>
        <Select value={value} onChange={onChange}>
          {NONE[field] || !value ? <option value="">{t(NONE[field] ?? "—")}</option> : null}
          {all.map((one) => (
            <option key={one.id} value={one.id}>
              {one.name}
            </option>
          ))}
        </Select>
      </Labeled>
    );
  }
  const shown = lazy ? (draft ?? value) : value;
  const write = (next: string) => (lazy ? setDraft(next) : onChange(next));
  const leave = () => {
    if (draft !== null && draft !== value) onChange(draft);
    setDraft(null);
  };
  return (
    <Labeled label={label}>
      {LONG.has(field) ? (
        <textarea
          value={shown}
          maxLength={50_000}
          onChange={(event) => write(event.target.value)}
          onBlur={leave}
          className={AREA}
        />
      ) : (
        <input
          type={DAYS.has(field) ? "date" : "text"}
          value={shown}
          maxLength={900}
          onChange={(event) => write(event.target.value)}
          onBlur={leave}
          onKeyDown={(event) => {
            if (event.key === "Enter" && lazy) event.currentTarget.blur();
          }}
          className={FIELD}
        />
      )}
    </Labeled>
  );
}

/** The data of the package: each one is saved by itself, on the version that is seen. */
function Facts({
  pkg,
  lists,
  onSave,
  onOpen,
  onChange,
  children,
}: {
  pkg: ReadPackage;
  lists: Lists;
  onSave: (patch: PackagePatch) => Promise<void>;
  onOpen: (ref: string) => void;
  onChange: () => Promise<unknown>;
  /** The custom fields, after the rest of its data. */
  children: ReactNode;
}) {
  const [moving, setMoving] = useState(false);
  const type = lists.form?.types.find((one) => one.id === pkg.typeId);
  const person = (id: string | null, name: string): Option | undefined =>
    id
      ? { id, name: pkg.gone.includes(id) ? t("{0} · sin acceso", { 0: name }) : name }
      : undefined;
  const tag = (one: Option | null): Option | undefined =>
    one ? { id: one.id, name: t(one.name) } : undefined;
  const facts: { field: string; label: string; own?: Option }[] = [
    { field: "typeId", label: "Tipo" },
    { field: "priorityId", label: "Prioridad", own: tag(pkg.priority) },
    ...(type?.issue || pkg.severityId
      ? [{ field: "severityId", label: "Gravedad", own: tag(pkg.severity) }]
      : []),
    { field: "assigneeId", label: "Asignado", own: person(pkg.assigneeId, pkg.assigneeName) },
    {
      field: "responsibleId",
      label: "Responsable",
      own: person(pkg.responsibleId, pkg.responsibleName),
    },
    {
      field: "teamId",
      label: "Equipo",
      own: pkg.teamId ? { id: pkg.teamId, name: pkg.teamName } : undefined,
    },
    ...(pkg.planning === "milestone"
      ? [{ field: "endDate", label: "Fecha" }]
      : [
          { field: "startDate", label: "Empieza" },
          { field: "endDate", label: "Termina" },
        ]),
    { field: "deadline", label: "Fecha límite" },
    { field: "classification", label: "Clasificación" },
    ...(pkg.resolutionId
      ? [{ field: "resolutionId", label: "Resolución", own: tag(pkg.resolution) }]
      : []),
    ...(type?.issue || pkg.foundVersion
      ? [
          {
            field: "foundVersionId",
            label: "Encontrado en",
            own: pkg.foundVersion ?? undefined,
          },
        ]
      : []),
    ...(lists.form?.versions.length || pkg.targetVersion
      ? [
          {
            field: "targetVersionId",
            label: "Previsto para",
            own: pkg.targetVersion ?? undefined,
          },
        ]
      : []),
  ];
  const named = (field: string, own?: Option) => {
    const value = valueOf(pkg, field);
    if (!value) return field === "classification" ? t("La del proyecto") : "—";
    if (DAYS.has(field)) return showDay(value);
    return (
      optionsOf(field, lists)?.find((one) => one.id === value)?.name ??
      (own?.id === value ? own.name : "—")
    );
  };
  const edits = (field: string) => pkg.may.change && !isLocked(pkg, field);
  return (
    <aside className="grid gap-4 rounded-xl border border-line bg-surface p-4">
      <div className="grid gap-3 text-sm">
        {facts.map(({ field, label, own }) =>
          edits(field) ? (
            <Control
              key={field}
              field={field}
              label={t(label)}
              value={valueOf(pkg, field)}
              own={own}
              lists={lists}
              lazy
              onChange={(value) => void onSave(patchOf(field, value))}
            />
          ) : (
            <div key={field} className="grid gap-1">
              <dl className="flex items-baseline justify-between gap-4">
                <dt className="shrink-0 text-muted">{t(label)}</dt>
                <dd className="min-w-0 text-right [overflow-wrap:anywhere]">{named(field, own)}</dd>
              </dl>
              {pkg.may.change ? <Locked /> : null}
            </div>
          ),
        )}
      </div>
      {edits("labels") ? (
        <Control
          field="labels"
          label={t("Etiquetas, separadas por comas")}
          value={valueOf(pkg, "labels")}
          lists={lists}
          lazy
          onChange={(value) => void onSave(patchOf("labels", value))}
        />
      ) : pkg.may.change ? (
        <div className="grid gap-1 text-sm">
          <span className="text-muted">{t("Etiquetas")}</span>
          <span>{pkg.labels.join(", ") || "—"}</span>
          <Locked />
        </div>
      ) : null}
      {pkg.may.reserve ? (
        <label className="flex min-h-11 items-start gap-3 text-sm">
          <input
            type="checkbox"
            role="switch"
            checked={pkg.reserved}
            onChange={(event) => void onSave({ reserved: event.target.checked })}
            className="mt-0.5 size-5 shrink-0 accent-[var(--color-accent)]"
          />
          <span className="grid gap-0.5">
            <span className="flex items-center gap-1.5">
              <Lock aria-hidden="true" className="size-3.5" />
              {t("Reservado")}
            </span>
            <span className="text-xs text-muted">
              {t("Solo lo ven sus personas y quien dirige el proyecto.")}
            </span>
          </span>
        </label>
      ) : null}
      {children}
      {!pkg.may.change && pkg.labels.length ? (
        <ul aria-label={t("Etiquetas")} className="flex flex-wrap gap-1.5">
          {pkg.labels.map((label) => (
            <li key={label} className="rounded-full bg-elevated px-3 py-1 text-xs">
              {label}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="grid gap-1.5 text-sm">
        <span className="text-muted">{t("Dentro de")}</span>
        <div className="flex flex-wrap items-center gap-2">
          {pkg.parent ? (
            <button
              type="button"
              onClick={() => onOpen(pkg.parent!.ref)}
              className="flex min-h-11 w-full flex-wrap items-center gap-x-2 text-left hover:underline"
            >
              <span className="font-mono text-xs text-muted">{pkg.parent.ref}</span>
              <span className="min-w-0 [overflow-wrap:anywhere]">{pkg.parent.title}</span>
            </button>
          ) : (
            <span className="min-w-0 flex-1">{t("Ninguno")}</span>
          )}
          {pkg.may.change ? (
            <>
              <button type="button" onClick={() => setMoving(!moving)} className={PLAIN}>
                {moving ? t("Cancelar") : t("Cambiar")}
              </button>
              {pkg.parent && !moving ? (
                <button
                  type="button"
                  onClick={() => void onSave({ parentId: null })}
                  className={PLAIN}
                >
                  {t("Sacar")}
                </button>
              ) : null}
            </>
          ) : null}
        </div>
        {moving ? (
          <FindPackage
            label={t("Buscar el paquete por título o referencia")}
            projectId={pkg.projectId}
            not={pkg.id}
            onPick={(parent) => {
              setMoving(false);
              void onSave({ parentId: parent.id });
            }}
          />
        ) : null}
      </div>
      <People pkg={pkg} people={lists.people} onChange={() => void onChange()} />
      <p className="text-xs text-faint">
        {t("Lo creó {0}", { 0: pkg.authorName || t("Alguien") })}
      </p>
    </aside>
  );
}

/** A step that asks for something before it is taken: a comment, how it ended, what is missing. */
function StepDialog({
  pkg,
  step,
  lists,
  fieldLists,
  onClose,
  onDone,
  onReload,
}: {
  pkg: ReadPackage;
  step: Step;
  lists: Lists;
  fieldLists: FieldLists;
  onClose: () => void;
  /** `waiting`: it was asked, and others have to approve it. */
  onDone: (waiting: boolean) => void;
  /** Reads the package again; what is written here stays. */
  onReload: () => Promise<unknown>;
}) {
  const [{ columns: missing, custom }] = useState(() => lacking(pkg, step));
  const [comment, setComment] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [own, setOwn] = useState<Record<string, FieldValue | null>>({});
  const [trouble, setTrouble] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);
  const secret = useSecretCheck();
  const evidence = evidenceIn(pkg);
  const open = step.childrenClosed && pkg.children.some((child) => !child.closed);
  const go = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!(await secret.check([comment], "send"))) return;
    setBusy(true);
    const patch = Object.assign(
      {},
      ...Object.entries(values)
        .filter(([, value]) => value)
        .map(([field, value]) => patchOf(field, value)),
    ) as PackagePatch;
    const fields = Object.fromEntries(Object.entries(own).filter(([, value]) => !isEmpty(value)));
    if (Object.keys(fields).length) patch.fields = fields;
    const answer = await packageStep({
      data: { id: pkg.id, version: pkg.version, transition: step.id, comment, patch },
    }).catch(() => null);
    setBusy(false);
    if (answer?.ok) onDone(answer.waiting);
    else setTrouble(failed(answer));
  };
  const put = (field: string) => (value: string) =>
    setValues((before) => ({ ...before, [field]: value }));
  /** What the server said of one field, beside it. */
  const faultOf = (name: string) =>
    trouble?.fields
      .filter((one) => one.field === name || fieldOf(one.field) === name)
      .map((one) => t(one.message, one.vars))
      .join(" ") ?? "";
  const beside = [...missing, ...custom.map((item) => nameOf(item.field.id))];
  return (
    <Modal title={t(step.name)} onClose={onClose} keepOpen>
      <form onSubmit={(event) => void go(event)} data-ui="work-step" className="grid gap-4">
        {step.approval ? (
          <p className="text-sm text-muted">{t("Otras personas tienen que aprobarlo.")}</p>
        ) : null}
        {step.evidence > evidence ? (
          <p className="text-sm text-danger">
            {t("Faltan evidencias: {have} de {need}.", { have: evidence, need: step.evidence })}
          </p>
        ) : null}
        {open ? (
          <p className="text-sm text-danger">
            {t("Tiene paquetes dentro sin cerrar: hay que cerrarlos antes.")}
          </p>
        ) : null}
        <Labeled label={step.comment ? t("Comentario") : t("Comentario (opcional)")}>
          <textarea
            autoFocus
            required={step.comment}
            value={comment}
            maxLength={50_000}
            onChange={(event) => setComment(event.target.value)}
            className={AREA}
          />
        </Labeled>
        {step.closes ? (
          <Control
            field="resolutionId"
            label={
              step.fields.map(fieldOf).includes("resolutionId")
                ? t("Resolución")
                : t("Resolución (opcional)")
            }
            value={values.resolutionId ?? pkg.resolutionId ?? ""}
            lists={lists}
            onChange={put("resolutionId")}
          />
        ) : null}
        {missing.map((field) => (
          <div key={field} className="grid gap-1">
            <Control
              field={field}
              label={labelOf(field)}
              value={values[field] ?? ""}
              lists={lists}
              onChange={put(field)}
            />
            {faultOf(field) ? (
              <span role="alert" className="text-xs text-danger">
                {faultOf(field)}
              </span>
            ) : null}
          </div>
        ))}
        {custom.map((item) => (
          <FieldInput
            key={item.field.id}
            field={item.field}
            label={fieldName(item)}
            value={own[item.field.id] ?? null}
            lists={fieldLists}
            names={pkg.links}
            error={faultOf(nameOf(item.field.id))}
            onChange={(value) => setOwn((before) => ({ ...before, [item.field.id]: value }))}
          />
        ))}
        {trouble ? (
          <Trouble
            failure={trouble}
            pkg={pkg}
            beside={beside}
            onSee={() => {
              setTrouble(null);
              void onReload();
            }}
          />
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={PLAIN}>
            {t("Cancelar")}
          </button>
          <button
            type="submit"
            disabled={busy || (step.comment && !comment.trim())}
            className={PRIMARY}
          >
            {t(step.name)}
          </button>
        </div>
      </form>
      {secret.element}
    </Modal>
  );
}
