import { ChevronDown, Lock, Plus, UserCheck, X } from "lucide-react";
import { useState } from "react";
import { t } from "@/app/i18n";
import { FIELD, PLAIN, PRIMARY } from "@/app/projects/look";
import {
  emptyFlow,
  ICON_BUTTON,
  nameables,
  newTransitionId,
  QUIET,
  type Setup,
  type SetupFlow,
} from "@/app/projects/setup";
import { failed, type Failure } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Sure } from "@/components/chat/Sure";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import type { Field, Problem } from "@/domain/projects/fields";
import { isClosed, type Category, type Flow, type Transition } from "@/domain/projects/flow";
import { flowDrop, flowPublish, flowReview, flowSave } from "@/server/work-setup.functions";
import { Dot } from "../parts";
import { Actions, Alert } from "./Bits";
import { FlowDrawing } from "./FlowDrawing";
import { StatusPanel, TransitionPanel } from "./FlowPanel";

type Status = {
  id: string;
  name: string;
  color: string;
  category: string | null;
  archived: boolean;
};
type Role = { id: string; name: string; archived: boolean };
type Panel =
  | { kind: "transition"; transition: Transition; fresh: boolean }
  | { kind: "status"; status: string };
type Review = { stops: Problem[]; warns: Problem[] };

const baseOf = (flow: SetupFlow) => ({
  number: flow.number,
  name: flow.name,
  flow: flow.draft ?? flow.published ?? emptyFlow(),
  stamp: flow.stamp,
});

const blank = (from: string, to: string): Transition => ({
  id: newTransitionId(),
  name: "",
  from: [from],
  to,
  roles: [],
  people: [],
  notBy: [],
  require: { fields: [], comment: false, evidence: 0, childrenClosed: false },
  approval: null,
});

/** The draft of a flow: its states, the matrix of its transitions, and publishing it. */
export function FlowEditor({
  start,
  statuses,
  roles,
  fields,
  reload,
  onClose,
}: {
  start: SetupFlow;
  statuses: Status[];
  roles: Role[];
  fields: Field[];
  reload: () => Promise<Setup | null>;
  onClose: () => void;
}) {
  const id = start.id;
  const [saved, setSaved] = useState(() => baseOf(start));
  const [name, setName] = useState(saved.name);
  const [flow, setFlow] = useState<Flow>(saved.flow);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState<"publish" | "drop" | "leave" | null>(null);
  const [drawing, setDrawing] = useState(false);
  /** Its name and its states, over the drawing: folded, they leave it the room. */
  const [details, setDetails] = useState(false);
  const [adding, setAdding] = useState("");
  const dirty = name !== saved.name || JSON.stringify(flow) !== JSON.stringify(saved.flow);
  const late = failure?.code === "conflict";

  const byId = new Map(statuses.map((status) => [status.id, status]));
  const statusName = (status: string) => t(byId.get(status)?.name ?? status);
  const closed = (status: string) => isClosed((byId.get(status)?.category ?? "open") as Category);
  const roleName = (role: string) => roles.find((one) => one.id === role)?.name ?? role;
  const labels = new Map(nameables(fields).map((one) => [one.name, one.label]));
  const inFlow = flow.statuses.map((status) => ({ id: status, name: statusName(status) }));
  const named = new Set(
    flow.transitions.flatMap((item) => [
      ...item.roles,
      ...item.notBy,
      ...(item.approval?.roles ?? []),
    ]),
  );
  const offered = roles.filter((role) => !role.archived || named.has(role.id));
  const free = statuses.filter((status) => !status.archived && !flow.statuses.includes(status.id));

  const reset = (from: SetupFlow) => {
    const base = baseOf(from);
    setSaved(base);
    setName(base.name);
    setFlow(base.flow);
    setFailure(null);
    setReview(null);
    setPanel(null);
  };
  const again = async () => {
    const fresh = (await reload())?.flows.find((one) => one.id === id);
    if (fresh) reset(fresh);
    else onClose();
  };

  // ── What the server says ──
  const problemText = (problem: Problem) => {
    const vars = { ...problem.vars };
    if (typeof vars.role === "string") vars.role = roleName(vars.role);
    if (typeof vars.field === "string") vars.field = labels.get(vars.field) ?? vars.field;
    return t(problem.message, vars);
  };
  const problems = [...(review?.stops ?? []), ...(review?.warns ?? []), ...(failure?.fields ?? [])];
  const faultsAt = (field: string) =>
    problems.filter((one) => one.field === field).map(problemText);
  const go = (field: string) => {
    if (field.startsWith("transition:")) {
      const item = flow.transitions.find((one) => one.id === field.slice(11));
      if (item) setPanel({ kind: "transition", transition: item, fresh: false });
      return;
    }
    const status = field.slice(7);
    // The matrix or the list, whichever is on the screen.
    const target = [...document.querySelectorAll<HTMLElement>("[data-status]")].find(
      (node) => node.dataset.status === status && node.offsetParent !== null,
    );
    target?.scrollIntoView({ block: "center" });
    target?.focus();
  };

  // ── Changing the draft ──
  const addStatus = () => {
    if (!adding) return;
    setFlow((before) => ({
      ...before,
      statuses: [...before.statuses, adding],
      start: before.start || adding,
    }));
    setAdding("");
  };
  const dropStatus = (status: string) =>
    setFlow((before) => {
      const statusesLeft = before.statuses.filter((one) => one !== status);
      const readOnly = { ...before.readOnly };
      delete readOnly[status];
      return {
        ...before,
        statuses: statusesLeft,
        start: before.start === status ? (statusesLeft[0] ?? "") : before.start,
        transitions: before.transitions
          .map((item) => ({ ...item, from: item.from.filter((one) => one !== status) }))
          .filter((item) => item.from.length && item.to !== status),
        readOnly,
      };
    });
  const putTransition = (next: Transition) =>
    setFlow((before) => {
      const known = before.transitions.some((item) => item.id === next.id);
      return {
        ...before,
        transitions: known
          ? before.transitions.map((item) => (item.id === next.id ? next : item))
          : [...before.transitions, next],
      };
    });
  const dropTransition = (gone: string) =>
    setFlow((before) => ({
      ...before,
      transitions: before.transitions.filter((item) => item.id !== gone),
    }));
  const open = (transition: Transition) =>
    setPanel({ kind: "transition", transition, fresh: false });
  const make = (from: string, to?: string) =>
    setPanel({
      kind: "transition",
      transition: blank(from, to ?? flow.statuses.find((one) => one !== from) ?? from),
      fresh: true,
    });

  // ── Server ──
  const run = async <T extends { ok: boolean }>(what: string, call: () => Promise<T>) => {
    setBusy(what);
    const answer = await call().catch(() => null);
    setBusy(null);
    setFailure(answer?.ok ? null : failed(answer));
    return answer?.ok ? (answer as T & { ok: true }) : null;
  };
  const save = async () => {
    const answer = await run("save", () =>
      flowSave({ data: { id, name, definition: flow, stamp: saved.stamp } }),
    );
    if (!answer) return;
    setSaved({ ...saved, name, flow, stamp: answer.stamp });
    toast(t("Borrador guardado."));
    void reload();
  };
  const check = async () => {
    const answer = await run("check", () => flowReview({ data: { id, definition: flow } }));
    if (answer) setReview({ stops: answer.stops, warns: answer.warns });
  };
  const publish = async () => {
    const stamp = saved.stamp;
    if (stamp === null) return;
    const answer = await run("publish", () => flowPublish({ data: { id, stamp } }));
    setAsking(null);
    if (!answer) return;
    toast(t("Publicada la versión {0}.", { 0: answer.number }));
    await again();
  };
  const drop = async () => {
    const answer = await run("drop", () => flowDrop({ data: { id } }));
    setAsking(null);
    if (answer) await again();
  };
  const leave = () => (dirty ? setAsking("leave") : onClose());

  const cell = (from: string, to: string) => {
    const here = flow.transitions.filter((item) => item.from.includes(from) && item.to === to);
    return (
      <div
        role="group"
        aria-label={t("De {0} a {1}", { 0: statusName(from), 1: statusName(to) })}
        className="flex flex-wrap items-center gap-1"
      >
        {here.map((item) => (
          <TransitionButton
            key={item.id}
            item={item}
            faulty={faultsAt(`transition:${item.id}`).length > 0}
            onOpen={() => open(item)}
          />
        ))}
        <button
          type="button"
          onClick={() => make(from, to)}
          aria-label={t("Añadir transición de {0} a {1}", {
            0: statusName(from),
            1: statusName(to),
          })}
          title={t("Añadir transición de {0} a {1}", { 0: statusName(from), 1: statusName(to) })}
          className={`${ICON_BUTTON} ${here.length ? "" : "opacity-40 hover:opacity-100 focus:opacity-100"}`}
        >
          <Plus className="size-4" />
        </button>
      </div>
    );
  };
  const lockButton = (status: string) => (
    <button
      type="button"
      data-status={status}
      onClick={() => setPanel({ kind: "status", status })}
      aria-label={t("Campos que no se editan en {0}", { 0: statusName(status) })}
      title={t("Campos que no se editan en {0}", { 0: statusName(status) })}
      className={`${ICON_BUTTON} ${flow.readOnly[status]?.length ? "text-fg" : ""} ${
        faultsAt(`status:${status}`).length ? "ring-2 ring-danger" : ""
      }`}
    >
      <Lock className="size-4" />
    </button>
  );

  const views = (
    <div role="group" aria-label={t("Cómo ver las transiciones")} className="flex gap-1">
      {[false, true].map((one) => (
        <button
          key={String(one)}
          type="button"
          aria-pressed={drawing === one}
          onClick={() => setDrawing(one)}
          className={`h-11 rounded-md border px-4 text-sm ${
            drawing === one
              ? "border-accent font-medium text-fg"
              : "border-line text-muted hover:text-fg"
          }`}
        >
          {one ? t("Diagrama") : t("Matriz")}
        </button>
      ))}
    </div>
  );

  return (
    <>
      <Modal
        title={t("Flujo «{0}»", { 0: saved.name })}
        onClose={leave}
        wide="full"
        keepOpen
        dirty={false}
        tall={drawing}
        footer={
          <div className="grid gap-3">
            <div className="grid max-h-[30vh] gap-3 overflow-y-auto empty:hidden">
              {review ? (
                <section
                  aria-live="polite"
                  className="grid gap-2 rounded-md border border-line p-3"
                >
                  {review.stops.length + review.warns.length === 0 ? (
                    <p className="text-sm">
                      {dirty
                        ? t("Flujo válido. Guarda el borrador para poder publicarlo.")
                        : saved.stamp === null
                          ? t("Flujo válido. Sin cambios para publicar.")
                          : t("Todo en orden: se puede publicar.")}
                    </p>
                  ) : null}
                  <ProblemList
                    title={t("Hay que corregir")}
                    list={review.stops}
                    text={problemText}
                    go={go}
                    danger
                  />
                  <ProblemList
                    title={t("Conviene mirar")}
                    list={review.warns}
                    text={problemText}
                    go={go}
                  />
                </section>
              ) : null}

              <div role={failure ? "alert" : undefined} className="grid gap-2">
                <Alert text={failure?.error ?? ""} />
                {failure && !late && failure.fields.length ? (
                  <ProblemList title="" list={failure.fields} text={problemText} go={go} danger />
                ) : null}
                {late ? (
                  <button
                    type="button"
                    onClick={() => void again()}
                    className={`${PLAIN} justify-self-start`}
                  >
                    {t("Ver cómo está ahora")}
                  </button>
                ) : null}
              </div>
            </div>
            <Actions>
              {saved.stamp !== null ? (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => setAsking("drop")}
                  className="mr-auto min-h-11 rounded-md px-3 text-sm text-danger hover:bg-elevated disabled:opacity-50"
                >
                  {t("Descartar borrador")}
                </button>
              ) : null}
              <button type="button" onClick={leave} className={QUIET}>
                {t("Cerrar")}
              </button>
              <button
                type="button"
                disabled={busy !== null || !flow.statuses.length}
                onClick={() => void check()}
                className={PLAIN}
              >
                {busy === "check" ? t("Comprobando…") : t("Comprobar")}
              </button>
              <button
                type="button"
                disabled={busy !== null || !dirty || !name.trim()}
                onClick={() => void save()}
                className={PLAIN}
              >
                {busy === "save" ? t("Guardando…") : t("Guardar borrador")}
              </button>
              <button
                type="button"
                disabled={busy !== null || dirty || saved.stamp === null}
                title={dirty ? t("Guarda el borrador antes de publicarlo.") : undefined}
                onClick={() => setAsking("publish")}
                className={PRIMARY}
              >
                {t("Publicar")}
              </button>
            </Actions>
          </div>
        }
      >
        <div data-ui="flow-editor" className="grid gap-4 @container short:gap-2">
          {drawing ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-expanded={details}
                onClick={() => setDetails(!details)}
                className="flex min-h-11 min-w-0 flex-1 basis-60 items-center gap-2 rounded-md border border-line px-3 text-left text-sm hover:bg-elevated"
              >
                <span className="min-w-0 flex-1">
                  {t("Nombre, inicio y estados")}
                  <span className="text-muted">
                    {" · "}
                    {flow.statuses.length === 1
                      ? t("1 estado")
                      : t("{0} estados", { 0: flow.statuses.length })}
                    {flow.start ? ` · ${t("empieza en {0}", { 0: statusName(flow.start) })}` : null}
                  </span>
                </span>
                <ChevronDown
                  aria-hidden="true"
                  className={`size-4 shrink-0 text-muted ${details ? "rotate-180" : ""}`}
                />
              </button>
              {flow.statuses.length ? views : null}
            </div>
          ) : null}
          {drawing && !details ? null : (
            <>
              <p className="text-xs text-muted">
                {saved.number === null
                  ? t("Todavía no está publicado.")
                  : saved.stamp === null
                    ? t("Sin borrador: partes de la versión {0}.", { 0: saved.number })
                    : t("Editas el borrador; la versión publicada es la {0}.", { 0: saved.number })}
              </p>
              <div className="grid gap-3 @2xl:grid-cols-2">
                <label className="grid gap-1.5 text-sm">
                  <span className="text-muted">{t("Nombre")}</span>
                  <input
                    value={name}
                    maxLength={60}
                    onChange={(event) => setName(event.target.value)}
                    className={FIELD}
                  />
                </label>
                <label className="grid gap-1.5 text-sm">
                  <span className="text-muted">{t("Estado inicial")}</span>
                  <Select
                    value={flow.start}
                    onChange={(value) => setFlow({ ...flow, start: value })}
                  >
                    {flow.start ? null : <option value="">{t("Elige uno")}</option>}
                    {inFlow.map((status) => (
                      <option key={status.id} value={status.id}>
                        {status.name}
                      </option>
                    ))}
                  </Select>
                </label>
              </div>

              <section className="grid gap-2">
                <h3 className="text-sm font-semibold">{t("Estados del flujo")}</h3>
                <ul className="flex flex-wrap gap-2">
                  {flow.statuses.map((status) => (
                    <li
                      key={status}
                      className="flex items-center gap-1 rounded-full border border-line py-0 pr-0 pl-3 text-sm"
                    >
                      <Dot
                        tag={{
                          name: byId.get(status)?.name ?? status,
                          color: byId.get(status)?.color ?? "slate",
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => dropStatus(status)}
                        aria-label={t("Quitar {0} del flujo", { 0: statusName(status) })}
                        className={ICON_BUTTON}
                      >
                        <X className="size-4" />
                      </button>
                    </li>
                  ))}
                </ul>
                {free.length ? (
                  <div className="flex flex-wrap gap-2">
                    <Select
                      value={adding}
                      onChange={setAdding}
                      label={t("Estado que añadir")}
                      className="min-w-0 flex-1 basis-48"
                    >
                      <option value="">{t("Elige un estado")}</option>
                      {free.map((status) => (
                        <option key={status.id} value={status.id}>
                          {t(status.name)}
                        </option>
                      ))}
                    </Select>
                    <button type="button" disabled={!adding} onClick={addStatus} className={PLAIN}>
                      <Plus className="size-4" />
                      {t("Añadir estado")}
                    </button>
                  </div>
                ) : null}
              </section>
            </>
          )}

          {flow.statuses.length ? (
            <section aria-label={t("Transiciones")} className="grid gap-2">
              {drawing ? null : (
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="mr-auto text-sm font-semibold">{t("Transiciones")}</h3>
                  {views}
                </div>
              )}
              {drawing ? (
                <div data-ui="flow-drawing" className="min-w-0">
                  <FlowDrawing
                    flow={flow}
                    nameOf={statusName}
                    colorOf={(status) => byId.get(status)?.color ?? "slate"}
                    closed={closed}
                    faulty={(item) => faultsAt(`transition:${item}`).length > 0}
                    onOpen={open}
                    onMake={(from) => make(from)}
                  />
                </div>
              ) : (
                <>
                  <div className="relative hidden overflow-x-auto rounded-md border border-line @3xl:block">
                    <table className="w-full text-sm">
                      <thead>
                        <tr>
                          <th
                            scope="col"
                            className="sticky top-0 left-0 z-20 bg-surface p-2 text-left text-xs font-normal text-muted"
                          >
                            {t("Desde ↓ · hacia →")}
                          </th>
                          {flow.statuses.map((to) => (
                            <th
                              key={to}
                              scope="col"
                              className="sticky top-0 z-10 min-w-32 bg-surface p-2 text-left font-medium"
                            >
                              {statusName(to)}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {flow.statuses.map((from) => (
                          <tr key={from} className="border-t border-line">
                            <th
                              scope="row"
                              className="sticky left-0 z-10 bg-surface p-2 text-left font-medium"
                            >
                              <span className="flex items-center gap-1">
                                <span className="min-w-0 flex-1">{statusName(from)}</span>
                                {lockButton(from)}
                              </span>
                            </th>
                            {flow.statuses.map((to) => (
                              <td key={to} className="border-l border-line p-1 align-top">
                                {from === to ? (
                                  <span aria-hidden="true" className="px-2 text-faint">
                                    —
                                  </span>
                                ) : (
                                  cell(from, to)
                                )}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <ul className="grid gap-3 @3xl:hidden">
                    {flow.statuses.map((from) => {
                      const leaving = flow.transitions.filter((item) => item.from.includes(from));
                      return (
                        <li key={from} className="grid gap-1 rounded-md border border-line p-2">
                          <h4 className="flex items-center gap-1 text-sm font-medium">
                            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                              {statusName(from)}
                            </span>
                            {lockButton(from)}
                          </h4>
                          <ul className="grid gap-1">
                            {leaving.map((item) => (
                              <li key={item.id}>
                                <button
                                  type="button"
                                  onClick={() => open(item)}
                                  aria-label={t("{0}, hacia {1}", {
                                    0: item.name,
                                    1: statusName(item.to),
                                  })}
                                  className={`flex min-h-11 w-full flex-wrap items-center gap-x-2 rounded-md px-2 text-left text-sm hover:bg-elevated ${
                                    faultsAt(`transition:${item.id}`).length ? "text-danger" : ""
                                  }`}
                                >
                                  <span className="[overflow-wrap:anywhere]">{item.name}</span>
                                  <span aria-hidden="true" className="text-faint">
                                    → {statusName(item.to)}
                                  </span>
                                </button>
                              </li>
                            ))}
                          </ul>
                          <button
                            type="button"
                            onClick={() => make(from)}
                            className={`${QUIET} justify-self-start`}
                          >
                            <Plus className="size-4" />
                            {t("Nueva transición desde {0}", { 0: statusName(from) })}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </section>
          ) : (
            <p className="text-sm text-muted">{t("Añade los estados del flujo para empezar.")}</p>
          )}
        </div>
      </Modal>

      {panel?.kind === "transition" ? (
        <TransitionPanel
          transition={panel.transition}
          statuses={inFlow}
          roles={offered}
          fields={fields}
          faults={faultsAt(`transition:${panel.transition.id}`)}
          onApply={(next) => {
            putTransition(next);
            setPanel(null);
          }}
          onRemove={() => {
            if (!panel.fresh) dropTransition(panel.transition.id);
            setPanel(null);
          }}
          onClose={() => setPanel(null)}
        />
      ) : panel?.kind === "status" ? (
        <StatusPanel
          name={statusName(panel.status)}
          value={flow.readOnly[panel.status] ?? []}
          fields={fields}
          faults={faultsAt(`status:${panel.status}`)}
          onApply={(chosen) => {
            const readOnly = { ...flow.readOnly, [panel.status]: chosen };
            if (!chosen.length) delete readOnly[panel.status];
            setFlow({ ...flow, readOnly });
            setPanel(null);
          }}
          onClose={() => setPanel(null)}
        />
      ) : null}

      {asking === "publish" ? (
        <Sure
          title={t("¿Publicar el borrador?")}
          text={t(
            "Será una versión nueva. Los proyectos siguen en la suya hasta que se les pase a esta.",
          )}
          action={t("Publicar")}
          onClose={() => setAsking(null)}
          onYes={publish}
        />
      ) : asking === "drop" ? (
        <Sure
          title={t("¿Descartar el borrador?")}
          text={t("Se pierden los cambios del borrador. Lo publicado sigue igual.")}
          action={t("Descartar borrador")}
          onClose={() => setAsking(null)}
          onYes={drop}
        />
      ) : asking === "leave" ? (
        <Sure
          title={t("¿Salir sin guardar?")}
          text={t("Se pierden los cambios que no has guardado.")}
          action={t("Salir sin guardar")}
          onClose={() => setAsking(null)}
          onYes={async () => onClose()}
        />
      ) : null}
    </>
  );
}

function TransitionButton({
  item,
  faulty,
  onOpen,
}: {
  item: Transition;
  faulty: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={`min-h-11 rounded-md border px-2 text-left text-sm hover:bg-elevated ${
        faulty ? "border-danger text-danger" : "border-line"
      }`}
    >
      {item.name}
      {item.approval ? (
        <span title={t("Pide aprobación")}>
          <UserCheck aria-hidden="true" className="ml-1 inline size-3.5 text-accent" />
          <span className="sr-only">{t("Pide aprobación")}</span>
        </span>
      ) : null}
    </button>
  );
}

function ProblemList({
  title,
  list,
  text,
  go,
  danger = false,
}: {
  title: string;
  list: Problem[];
  text: (problem: Problem) => string;
  go: (field: string) => void;
  danger?: boolean;
}) {
  if (!list.length) return null;
  return (
    <div className="grid gap-1">
      {title ? <h4 className="text-sm font-semibold">{title}</h4> : null}
      <ul className={`grid gap-1 text-sm ${danger ? "text-danger" : "text-muted"}`}>
        {list.map((problem, index) => (
          <li key={`${problem.field}${index}`}>
            {problem.field ? (
              <button
                type="button"
                onClick={() => go(problem.field)}
                className="min-h-11 text-left underline-offset-4 hover:underline"
              >
                {text(problem)}
              </button>
            ) : (
              <span>{text(problem)}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
