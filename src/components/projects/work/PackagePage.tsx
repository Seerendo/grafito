import {
  Archive,
  ArrowLeft,
  Bell,
  BellOff,
  ChevronRight,
  Link2,
  Lock,
  Maximize2,
  MoreHorizontal,
  Plus,
  Waypoints,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useCallsAvailable } from "@/app/calls/available";
import { t } from "@/app/i18n";
import { AREA, FIELD, PLAIN, PRIMARY, showDay } from "@/app/projects/look";
import {
  failed,
  FIELD_LABEL,
  iconOf,
  isLocked,
  tried,
  useSecretCheck,
  useWorkNews,
  type Failure,
  stepName,
} from "@/app/projects/work";
import {
  asks,
  DAYS,
  optionsOf,
  patchOf,
  valueOf,
  type Form,
  type Lists,
  type Option,
} from "@/app/projects/package-form";
import { toast } from "@/app/toast";
import { useCan } from "@/app/permissions";
import { ToChat } from "@/components/chat/ToChat";
import { Sure } from "@/components/chat/Sure";
import { Modal } from "@/components/ui/Modal";
import { PlanForm } from "@/components/calls/PlanForm";
import { PackagePlans } from "@/components/calls/Plans";
import { useContextMenu } from "@/components/ui/use-context-menu";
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
import type { ReadPackage } from "@/server/projects/package-parts";
import type { PackagePatch, Step } from "@/server/projects/packages";
import { MAX_CALL_NAME } from "@/domain/calls";
import { projectPeople } from "@/server/projects.functions";
import { Dot, Labeled } from "../parts";
import { Tabs } from "../ProjectsScreen";
import { PackagePlan } from "../plan/PackagePlan";
import { usePlanChange } from "../plan/use-plan-change";
import { Activity } from "./Activity";
import { Approval } from "./Approval";
import { Requester } from "../desk/Requester";
import { useTicket } from "../desk/use-ticket";
import { Citations } from "./Citations";
import { Locked, PackageFields } from "./CustomFields";
import { Duplicate } from "./Duplicate";
import { MovePackage } from "./MovePackage";
import { NewPackage } from "./NewPackage";
import { PackageCode } from "./PackageCode";
import { PackageFindings } from "./PackageFindings";
import { PackageFiles } from "./PackageFiles";
import { OwnProgress } from "./PackageProgress";
import { PackageTime } from "./PackageTime";
import { Control, StepDialog, Trouble } from "./StepDialog";
import { Documents, FindPackage, People, Prose, Relations, Section } from "./PackageParts";

/** The parts of a package, one at a time. In a page with room the plan is with the rest of it. */
const PARTS = {
  detail: "Resumen",
  plan: "Plan y avance",
  talk: "Actividad",
  files: "Archivos",
  links: "Relaciones",
  calls: "Videollamadas",
};
export type Part = keyof typeof PARTS;
/** From here its data goes beside its texts (@4xl), in px. */
const WIDE = 896;

/** One work package: what it is, how it goes, who is in it and what was said. */
export function PackagePage({
  workRef,
  refreshed,
  onOpen,
  onProject,
  onAround,
  onBack,
  backTo,
  panel,
  first,
}: {
  workRef: string;
  refreshed: number;
  onOpen: (ref: string) => void;
  onProject: (projectId: string, tab?: string) => void;
  onAround: (center: string) => void;
  /** Where it was opened from, as it was left; without it, its project. */
  onBack?: () => void;
  backTo?: string;
  /** Beside a list: narrower, in parts, with its way out and to its whole page. */
  panel?: { onClose: () => void; onWhole: () => void };
  /** The part it opens in. */
  first?: Part;
}) {
  const [picked, setPart] = useState(first);
  const calls = useCallsAvailable();
  const talks = useCan("chat.use");
  const [telling, setTelling] = useState(false);
  const [calling, setCalling] = useState(false);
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
  const [narrow, setNarrow] = useState(false);
  const watchWidth = useCallback((body: HTMLDivElement | null) => {
    if (!body) return;
    const measure = () => setNarrow(body.clientWidth < WIDE);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, []);
  const plan = usePlanChange(() => void load());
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
  const ticket = useTicket(found?.pkg.id, stamp);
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
        {panel ? (
          error ? (
            <button type="button" onClick={panel.onClose} className={PLAIN}>
              {t("Cerrar")}
            </button>
          ) : null
        ) : error && /^[A-Z0-9]+-\d+$/.test(workRef) ? (
          <button
            type="button"
            onClick={onBack ?? (() => onProject(workRef.replace(/-\d+$/, ""), "trabajo"))}
            className={PLAIN}
          >
            <ArrowLeft className="size-4" />
            {backTo ?? t("Volver al proyecto")}
          </button>
        ) : null}
      </div>
    );
  const { pkg, me, pass } = found;
  const lists = { form, people };
  const fieldLists = { people, teams: form?.teams ?? [], me };
  const back = onBack ?? (() => onProject(pkg.projectId, "trabajo"));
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
    // Others may have to move with it: that is asked first.
    if (pkg.dependencies.length && ("startDate" in patch || "endDate" in patch)) {
      const items = [{ id: pkg.id, version: pkg.version, patch }];
      return setTrouble(await plan.change({ projectId: pkg.projectId, items }));
    }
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
  /** In a narrow page these are in the menu, and leave the title its room. */
  const folded = panel ? "" : "@max-lg:hidden";
  const foldedActions = [
    { label: pkg.watching ? t("Dejar de seguir") : t("Seguir"), onClick: () => void watch() },
    { label: t("Ver sus relaciones"), onClick: () => onAround(`package:${pkg.id}`) },
    { label: t("Copiar enlace"), onClick: share },
    { label: t("Abrir el proyecto"), onClick: () => onProject(pkg.projectId) },
  ];
  const actions = [
    ...(talks && !pkg.deleted
      ? [{ label: t("Llevar a un chat"), onClick: () => setTelling(true) }]
      : []),
    ...(calls && pkg.may.comment && !pkg.deleted && !pkg.archived
      ? [{ label: t("Agendar una videollamada"), onClick: () => setCalling(true) }]
      : []),
    ...(pkg.issue && pkg.steps.some((one) => one.closes)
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
  // In a ticket what matters is what is said with whoever asked.
  const asked = picked ?? (ticket && !panel ? "talk" : "detail");
  /** Its data and its plan do not fit side by side: each one is a part. */
  const apart = panel !== undefined || narrow;
  const part = asked === "plan" && !apart ? "detail" : asked;
  const inPart = (one: Part) => part === one || (!apart && one === "plan" && part === "detail");
  const parts = (Object.keys(PARTS) as Part[]).filter(
    (one) => (one !== "plan" || apart) && (one !== "calls" || calls),
  );
  const counts: Partial<Record<Part, number>> = {
    talk: pkg.comments.filter((one) => !one.deleted).length,
    files: pkg.files.length + pkg.documents.length,
    links: pkg.relations.length,
  };
  const round =
    "grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg";

  return (
    <>
      <header className="flex shrink-0 flex-wrap items-start gap-x-2 bg-surface px-3 pt-3">
        {panel ? null : (
          <button
            type="button"
            onClick={back}
            aria-label={backTo ?? t("Volver al proyecto")}
            title={backTo ?? t("Volver al proyecto")}
            className={round}
          >
            <ArrowLeft className="size-4" />
          </button>
        )}
        <div
          className={`min-w-0 flex-1 ${panel ? "order-last basis-full px-1 pt-1" : "basis-0 @lg:basis-60"}`}
        >
          {pkg.ancestors.length ? (
            <nav aria-label={t("Dentro de")} data-ui="work-path" className="text-sm text-muted">
              <ol className="flex flex-wrap items-center gap-x-1">
                {pkg.ancestors.map((one) => (
                  <li
                    key={one.id}
                    className={`flex max-w-full min-w-0 items-center gap-1 ${panel ? "" : "@max-lg:not-last:hidden"}`}
                  >
                    <button
                      type="button"
                      onClick={() => onOpen(one.ref)}
                      title={`${one.ref} ${one.title}`}
                      className="min-h-8 max-w-64 min-w-0 truncate underline-offset-4 hover:text-fg hover:underline"
                    >
                      {one.title}
                    </button>
                    <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-faint" />
                  </li>
                ))}
              </ol>
            </nav>
          ) : null}
          <h1
            data-ui="work-title"
            className="text-lg font-semibold [overflow-wrap:anywhere] @max-lg:text-base"
          >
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
              onClick={() => onProject(pkg.projectId)}
              className={`min-h-6 text-left underline-offset-4 hover:text-fg hover:underline ${folded}`}
            >
              {t("Del proyecto {0}", { 0: pkg.projectName })}
            </button>
          </p>
        </div>
        <div className="ml-auto flex gap-2">
          <button
            type="button"
            onClick={() => void watch()}
            aria-pressed={pkg.watching}
            aria-label={pkg.watching ? t("Dejar de seguir") : t("Seguir")}
            title={pkg.watching ? t("Dejar de seguir") : t("Seguir")}
            className={`${round} ${folded}`}
          >
            {pkg.watching ? <BellOff className="size-4" /> : <Bell className="size-4" />}
          </button>
          <button
            type="button"
            onClick={() => onAround(`package:${pkg.id}`)}
            aria-label={t("Ver sus relaciones")}
            title={t("Ver sus relaciones")}
            className={`${round} ${folded}`}
          >
            <Waypoints className="size-4" />
          </button>
          <button
            type="button"
            onClick={share}
            aria-label={t("Copiar enlace")}
            title={t("Copiar enlace")}
            className={`${round} ${folded}`}
          >
            <Link2 className="size-4" />
          </button>
          {actions.length || !panel ? (
            <button
              type="button"
              aria-haspopup="menu"
              aria-label={t("Más acciones")}
              title={t("Más acciones")}
              onClick={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                const apart = event.currentTarget.parentElement?.firstElementChild;
                const hides = apart instanceof HTMLElement && apart.offsetParent === null;
                menu.openAt(box.right, box.bottom, [...(hides ? foldedActions : []), ...actions]);
                requestAnimationFrame(() =>
                  document
                    .querySelector<HTMLElement>('[data-ui="popover"] [role="menuitem"]')
                    ?.focus(),
                );
              }}
              className={`${round} ${actions.length ? "" : "@lg:hidden"}`}
            >
              <MoreHorizontal className="size-4" />
            </button>
          ) : null}
          {panel ? (
            <>
              <button
                type="button"
                onClick={panel.onWhole}
                aria-label={t("Abrir en su página")}
                title={t("Abrir en su página")}
                className={round}
              >
                <Maximize2 className="size-4" />
              </button>
              <button
                type="button"
                onClick={panel.onClose}
                aria-label={t("Cerrar el detalle")}
                title={t("Cerrar el detalle")}
                className={round}
              >
                <X className="size-4" />
              </button>
            </>
          ) : null}
        </div>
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
      <Tabs
        ui="work-parts"
        label={t("Partes del detalle")}
        tabs={parts.map((one) => ({ id: one, label: t(PARTS[one]), count: counts[one] }))}
        chosen={part}
        onChoose={(one) => setPart(one as Part)}
      />
      <div
        ref={watchWidth}
        data-ui="work-body"
        className="relative min-h-0 flex-1 overflow-y-auto bg-surface px-4 pt-3 pb-4 @3xl:px-6"
      >
        <div>
          <Approval pkg={pkg} onChange={() => void load()} />
          {pkg.steps.length && inPart("detail") ? (
            <div data-ui="work-steps" className="mb-4 flex flex-wrap gap-2">
              {pkg.steps.map((one) => (
                <button
                  key={one.id}
                  type="button"
                  onClick={() => void step(one)}
                  title={t("Pasa a {0}", { 0: t(one.to.name) })}
                  className={PLAIN}
                >
                  {stepName(one)}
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
        <div
          className={`grid items-start gap-6 ${part === "detail" ? "@4xl:grid-cols-[minmax(0,1fr)_20rem] @7xl:grid-cols-[minmax(0,1fr)_26rem]" : ""}`}
        >
          <div className="grid min-w-0 gap-6">
            {inPart("detail") ? (
              <>
                <Texts pkg={pkg} onReload={load} />
                <PackageFields
                  pkg={pkg}
                  part="long"
                  lists={fieldLists}
                  onSave={(fields) => change({ fields })}
                  onTrouble={setTrouble}
                />
              </>
            ) : null}
            {inPart("plan") ? (
              <>
                {pkg.children.length || pkg.may.change ? (
                  <Section
                    title={t("Subtareas")}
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
                <PackagePlan
                  pkg={pkg}
                  onOpen={onOpen}
                  onChange={() => void load()}
                  onTrouble={setTrouble}
                />
                <OwnProgress packageId={pkg.id} stamp={pkg.version} onSave={save} />
                <PackageTime
                  packageId={pkg.id}
                  projectId={pkg.projectId}
                  may={{ work: pkg.may.change, manage: pkg.may.manage }}
                  remaining={pkg.remainingMinutes}
                  onRemaining={(remainingMinutes) => void save({ remainingMinutes })}
                />
              </>
            ) : null}
            {inPart("links") ? (
              <>
                <PackageFindings packageId={pkg.id} stamp={stamp} />
                <PackageCode packageId={pkg.id} stamp={stamp} />
                <Relations pkg={pkg} onOpen={onOpen} onChange={() => void load()} />
                <Citations packageId={pkg.id} stamp={stamp} />
              </>
            ) : null}
            {inPart("calls") ? (
              <>
                {pkg.may.comment && !pkg.deleted && !pkg.archived ? (
                  <button
                    type="button"
                    onClick={() => setCalling(true)}
                    className={`${PLAIN} justify-self-start`}
                  >
                    <Plus className="size-4" />
                    {t("Agendar videollamada")}
                  </button>
                ) : null}
                <PackagePlans key={String(calling)} packageId={pkg.id} />
              </>
            ) : null}
            {inPart("files") ? (
              <>
                <Documents pkg={pkg} onChange={() => void load()} />
                <PackageFiles pkg={pkg} me={me} pass={pass} onChange={() => void load()} />
              </>
            ) : null}
            {inPart("talk") ? (
              <>
                {ticket ? (
                  <Requester
                    ticket={ticket}
                    projectId={pkg.projectId}
                    manages={pkg.may.manage}
                    onChange={() => void load()}
                  />
                ) : null}
                <Activity
                  pkg={pkg}
                  me={me}
                  people={people}
                  ticket={ticket}
                  pass={pass}
                  stamp={stamp}
                  onChange={() => void load()}
                />
              </>
            ) : null}
          </div>
          {part === "detail" ? (
            <Facts
              first={apart}
              pkg={pkg}
              lists={lists}
              onSave={save}
              onOpen={onOpen}
              onChange={load}
            >
              <PackageFields
                pkg={pkg}
                part="short"
                lists={fieldLists}
                onSave={(fields) => change({ fields })}
                onTrouble={setTrouble}
              />
            </Facts>
          ) : null}
        </div>
      </div>
      {menu.element}
      {plan.element}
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
      {telling ? <ToChat text={pkg.ref} onClose={() => setTelling(false)} /> : null}
      {calling ? (
        <PlanForm
          seed={{
            name: `${pkg.ref} ${pkg.title}`.slice(0, MAX_CALL_NAME),
            project: { id: pkg.projectId, name: pkg.projectName },
            people: [
              ...new Map([
                [pkg.assigneeId, pkg.assigneeName],
                [pkg.responsibleId, pkg.responsibleName],
                ...pkg.people
                  .filter((one) => one.role !== "watcher")
                  .map((one) => [one.userId, one.name] as const),
              ]),
            ].flatMap(([id, name]) => (id && id !== me ? [{ id, name }] : [])),
            packages: [{ id: pkg.id, ref: pkg.ref, title: pkg.title }],
          }}
          onClose={() => setCalling(false)}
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

/** The data of the package: each one is saved by itself, on the version that is seen. */
function Facts({
  first,
  pkg,
  lists,
  onSave,
  onOpen,
  onChange,
  children,
}: {
  /** Before the texts: beside a list, it is what is looked for. */
  first: boolean;
  pkg: ReadPackage;
  lists: Lists;
  onSave: (patch: PackagePatch) => Promise<void>;
  onOpen: (ref: string) => void;
  onChange: () => Promise<unknown>;
  /** The custom fields, after the rest of its data. */
  children: ReactNode;
}) {
  const [moving, setMoving] = useState(false);
  const person = (id: string | null, name: string): Option | undefined =>
    id
      ? { id, name: pkg.gone.includes(id) ? t("{0} · sin acceso", { 0: name }) : name }
      : undefined;
  const tag = (one: Option | null): Option | undefined =>
    one ? { id: one.id, name: t(one.name) } : undefined;
  const facts: { field: string; label: string; own?: Option }[] = [
    { field: "typeId", label: "Tipo", own: { id: pkg.typeId, name: t(pkg.typeName) } },
    { field: "priorityId", label: "Prioridad", own: tag(pkg.priority) },
    ...(pkg.issue || pkg.severityId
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
    ...(pkg.issue || pkg.foundVersion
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
    ...(lists.form?.sprints.length || pkg.sprint
      ? [{ field: "sprintId", label: "Sprint", own: pkg.sprint ?? undefined }]
      : []),
    ...(lists.form?.sprints.length || pkg.storyPoints !== null
      ? [{ field: "storyPoints", label: "Puntos de historia" }]
      : []),
  ];
  // Beside a list or in a narrow page, who has it is what is looked for.
  const inOrder = first
    ? [...facts].sort((a, b) => Number(b.field === "assigneeId") - Number(a.field === "assigneeId"))
    : facts;
  const named = (field: string, own?: Option) => {
    const value = valueOf(pkg, field);
    if (!value) return field === "classification" ? t("La del proyecto") : "—";
    if (DAYS.has(field)) return showDay(value);
    return (
      optionsOf(field, lists)?.find((one) => one.id === value)?.name ??
      (own?.id === value ? own.name : "—")
    );
  };
  const planned = (field: string) =>
    pkg.datesFrom !== null && (field === "startDate" || field === "endDate");
  const edits = (field: string) => pkg.may.change && !isLocked(pkg, field) && !planned(field);
  return (
    <aside
      aria-label={t("Datos")}
      className={`grid gap-4 ${first ? "order-first border-b border-line pb-5" : "rounded-xl border border-line bg-surface p-4"}`}
    >
      <div className="grid gap-3 text-sm">
        {inOrder.map(({ field, label, own }) =>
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
              {planned(field) ? (
                <span className="text-xs text-muted">
                  {pkg.datesFrom === "plan"
                    ? t("La calcula el plan.")
                    : t("Es la de lo que tiene dentro.")}
                </span>
              ) : pkg.may.change ? (
                <Locked />
              ) : null}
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
      <p className="text-xs text-muted">
        {t("Lo creó {0}", { 0: pkg.authorName || t("Alguien") })}
        {pkg.cameFrom ? (
          <span data-ui="came-from" className="block">
            {t("Vino de «{0}», donde era {1}", {
              0: pkg.cameFrom.label,
              1: pkg.cameFrom.external,
            })}
          </span>
        ) : null}
      </p>
    </aside>
  );
}
