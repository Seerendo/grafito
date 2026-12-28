import { Gauge, Info, Lock, MoveRight, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { pointsText } from "@/app/projects/sprints";
import { DOT, FIELD, PLAIN, PRIMARY } from "@/app/projects/look";
import { useDetail } from "@/app/projects/detail";
import { patchOf } from "@/app/projects/package-form";
import {
  boardColumns,
  cellText,
  closedIn,
  isLate,
  mayDrop,
  nameOfField,
  ownOf,
  type BoardColumn,
  type View,
} from "@/app/projects/views";
import { failed, iconOf, localDay, stepName, useWorkNews } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { useContextMenu } from "@/components/ui/use-context-menu";
import type { Layout, Limit } from "@/domain/projects/query";
import type { Step } from "@/server/projects/packages";
import type { Column, FoundPackage, WorkOptions } from "@/server/projects/query";
import { workBoard, workDrop, workSteps } from "@/server/work-views.functions";
import { Labeled } from "../parts";
import { TakeStep } from "../work/StepDialog";

type Near = { after: string | null; before: string | null };
const NOWHERE: Near = { after: null, before: null };
type Taking = { item: FoundPackage; stepId: string; key: string; near: Near };
const FIRST = 50;
const MOST = 200;
/** How many of each column were asked for: coming back finds as many. */
const were = new Map<string, number>();

const stepsOf = async (id: string): Promise<Step[]> => {
  const answer = await workSteps({ data: { id } }).catch(() => null);
  if (answer?.ok) return answer.steps;
  toast(t(failed(answer).error), "danger");
  return [];
};

/**
 * The packages in columns. Taking one to another column makes its transition, or changes the field
 * the columns are of; with the keyboard or a finger, from the button of its card.
 */
export function WorkBoard({
  view,
  options,
  projectId,
  savedId,
  limits: mayLimit,
  nothing,
  onUnfilter,
  onLayout,
  onOpen,
}: {
  view: View;
  options: WorkOptions;
  projectId: string | null;
  /** The saved view it is, whose limits the server keeps. */
  savedId: string;
  limits: boolean;
  /** What to say when there is none. */
  nothing?: ReactNode;
  /** Takes away the filters of some fields; without them, all. */
  onUnfilter?: (of?: ReadonlySet<string>) => void;
  onLayout: (layout: Partial<Layout>) => void;
  onOpen: (ref: string) => void;
}) {
  const group = view.layout.group ?? "statusId";
  const [found, setFound] = useState<{
    columns: Column[];
    more: boolean;
    names: Record<string, string>;
  } | null>(null);
  const [error, setError] = useState("");
  const [each, setEach] = useState(() => were.get(JSON.stringify(view.query)) ?? FIRST);
  were.set(JSON.stringify(view.query), each);
  /** One that was moved, and that the filters leave out where it is now. */
  const [gone, setGone] = useState<{ ref: string; to: string } | null>(null);
  const [dragging, setDragging] = useState<FoundPackage | null>(null);
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [taking, setTaking] = useState<Taking | null>(null);
  const [limiting, setLimiting] = useState<BoardColumn | null>(null);
  const menu = useContextMenu();
  const detail = useDetail();
  const turn = useRef(0);
  const key = JSON.stringify([view.query, group, ownOf([...view.layout.columns, group]), each]);
  const latest = useRef({ view, group, each });
  latest.current = { view, group, each };
  const load = useCallback(async () => {
    const mine = (turn.current += 1);
    const { view, group, each } = latest.current;
    const answer = await workBoard({
      data: {
        query: view.query,
        today: localDay(),
        group,
        each,
        fields: ownOf([...view.layout.columns, group]),
      },
    }).catch(() => null);
    if (mine !== turn.current) return undefined;
    setFound(answer?.ok ? answer : null);
    setError(answer?.ok ? "" : failed(answer).error);
    return answer?.ok ? answer.columns : undefined;
  }, []);
  useEffect(() => void load(), [load, key]);
  useEffect(() => setGone(null), [key]);
  useWorkNews(
    (event) => projectId === null || event.projectId === projectId || view.query.inside,
    () => void load(),
  );
  if (error)
    return (
      <p role="alert" className="text-sm text-danger">
        {t(error)}
      </p>
    );
  if (!found) return <p className="text-sm text-muted">{t("Cargando…")}</p>;

  const columns = boardColumns(
    group,
    found.columns,
    options,
    found.names,
    projectId !== null,
    closedIn(view.query),
  );
  const drops = mayDrop(group);
  // By hand only when nothing else orders them, and in one project: a place is among its packages.
  const orders = projectId !== null && !view.query.sort.length;
  const { limits } = view.layout;
  /** After a move: if the filters no longer let it be seen, that is said instead of just losing it. */
  const settle = async (item: FoundPackage, to: string) => {
    const name = columns.find((column) => column.key === to)?.name ?? "";
    const now = await load();
    if (!now) return;
    const here = now.some(
      (column) =>
        column.packages.some((one) => one.id === item.id) ||
        (column.key === to && column.count > column.packages.length),
    );
    setGone(here ? null : { ref: item.ref, to: name });
  };
  const unfilter = () => {
    const own = new Set(group === "statusId" ? ["statusId", "category", "closed"] : [group]);
    onUnfilter?.(view.query.where.some((one) => own.has(one.field)) ? own : undefined);
  };

  const drop = async (item: FoundPackage, from: string, to: string, near: Near) => {
    const moves = from !== to;
    if (!moves && !near.after && !near.before) return;
    if (moves && group === "statusId") {
      const step = (await stepsOf(item.id)).find((one) => one.to.id === to);
      if (!step) return toast(t("Desde su estado no puedes llevarlo a ese."), "danger");
      return setTaking({ item, stepId: step.id, key: to, near });
    }
    const answer = await workDrop({
      data: {
        id: item.id,
        version: item.version,
        projectId: item.projectId,
        today: localDay(),
        ...(moves
          ? {
              key: to,
              ...(savedId ? { viewId: savedId } : {}),
              patch: group.startsWith("fields.")
                ? { fields: { [group.slice(7)]: to || null } }
                : patchOf(group, to),
            }
          : {}),
        ...near,
      },
    }).catch(() => null);
    if (!answer?.ok) {
      const { error, fields } = failed(answer);
      toast(t(fields[0]?.message ?? error, fields[0]?.vars), "danger");
    }
    if (answer?.ok && moves) void settle(item, to);
    else void load();
  };
  const pick = (item: FoundPackage) => {
    setDragging(item);
    setSteps(null);
    if (group === "statusId") void stepsOf(item.id).then(setSteps);
  };
  const end = () => {
    setDragging(null);
    setOver(null);
  };
  const allowed = (column: BoardColumn, from: string) =>
    column.key === from
      ? orders
      : drops && (group !== "statusId" || !steps || steps.some((one) => one.to.id === column.key));

  /** The same as dragging it, from a menu. */
  const openMenu = async (at: DOMRect, item: FoundPackage, column: BoardColumn, index: number) => {
    const goes =
      group === "statusId"
        ? (await stepsOf(item.id)).map((step) => ({
            label: t("{0} → {1}", { 0: stepName(step), 1: t(step.to.name) }),
            onClick: () => setTaking({ item, stepId: step.id, key: step.to.id, near: NOWHERE }),
          }))
        : drops
          ? columns
              .filter((one) => one.key !== column.key)
              .map((one) => ({
                label: t("Llevar a {0}", { 0: one.name }),
                onClick: () => void drop(item, column.key, one.key, NOWHERE),
              }))
          : [];
    const { packages } = column;
    const place = (after?: FoundPackage, before?: FoundPackage) => ({
      after: after?.id ?? null,
      before: before?.id ?? null,
    });
    const items = [
      ...goes,
      ...(orders && index > 0
        ? [
            {
              label: t("Subir en la columna"),
              onClick: () =>
                void drop(
                  item,
                  column.key,
                  column.key,
                  place(packages[index - 2], packages[index - 1]),
                ),
            },
          ]
        : []),
      ...(orders && index < packages.length - 1
        ? [
            {
              label: t("Bajar en la columna"),
              onClick: () =>
                void drop(
                  item,
                  column.key,
                  column.key,
                  place(packages[index + 1], packages[index + 2]),
                ),
            },
          ]
        : []),
    ];
    if (items.length) menu.openAt(at.left, at.bottom, items);
    else toast(t("No hay ningún paso que puedas dar desde aquí."));
  };
  const shown = view.layout.columns.filter(
    (name) => name !== "ref" && name !== "title" && name !== group,
  );

  return (
    <>
      {gone ? (
        <div
          role="status"
          data-ui="work-gone"
          // The card may have been far down: it is said where one is looking.
          className="sticky top-0 z-20 flex flex-wrap items-center gap-2 rounded-lg border border-accent/60 bg-surface py-1 pr-1 pl-4 text-sm shadow-lg"
        >
          <span className="min-w-0 flex-1 basis-60">
            {t("{0}: movida a {1}, fuera del filtro.", { 0: gone.ref, 1: gone.to })}
          </span>
          <button type="button" onClick={() => onOpen(gone.ref)} className={PLAIN}>
            {t("Ver tarea")}
          </button>
          {onUnfilter ? (
            <button type="button" onClick={unfilter} className={PLAIN}>
              {t("Quitar el filtro")}
            </button>
          ) : null}
          <button
            type="button"
            aria-label={t("Cerrar")}
            onClick={() => setGone(null)}
            className="grid size-11 shrink-0 place-items-center rounded-md text-muted hover:text-fg"
          >
            <X className="size-4" />
          </button>
        </div>
      ) : found.columns.every((column) => !column.count) ? (
        nothing
      ) : null}
      <div data-ui="work-board" className="relative flex min-w-0 snap-x gap-3 overflow-x-auto pb-3">
        {columns.map((column) => {
          const limit = limits[column.key];
          const full = limit !== undefined && column.count > limit.most;
          const from = dragging ? columnOf(columns, dragging) : "";
          const takes = dragging !== null && allowed(column, from);
          return (
            <section
              key={column.key}
              aria-label={column.name}
              data-column={column.key}
              onDragOver={(event) => {
                if (!takes) return;
                event.preventDefault();
                setOver(column.key);
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node)) setOver(null);
              }}
              onDrop={(event) => {
                if (!dragging || !takes) return;
                event.preventDefault();
                const near = orders
                  ? nearOf(event.currentTarget, event.clientY, dragging.id)
                  : NOWHERE;
                void drop(dragging, from, column.key, near);
                end();
              }}
              className={`flex w-72 shrink-0 snap-start flex-col rounded-xl border bg-inset ${
                over === column.key ? "border-accent" : "border-line"
              } ${dragging && !takes && column.key !== from ? "opacity-50" : ""}`}
            >
              <header className="flex min-h-12 items-center gap-2 px-3">
                {column.color ? (
                  <span
                    aria-hidden="true"
                    className={`size-2.5 shrink-0 rounded-full ${DOT[column.color] ?? DOT.slate}`}
                  />
                ) : null}
                <h3 className="min-w-0 truncate text-sm font-medium">{column.name}</h3>
                <span
                  className={`text-sm tabular-nums ${full ? "font-medium text-danger" : "text-muted"}`}
                >
                  {limit ? `${column.count}/${limit.most}` : column.count}
                  {full ? <span className="sr-only"> ({t("Por encima del límite")})</span> : null}
                </span>
                {mayLimit ? (
                  <button
                    type="button"
                    aria-label={t("Límite de {0}", { 0: column.name })}
                    title={t("Límite de la columna")}
                    onClick={() => setLimiting(column)}
                    className="-mr-2 ml-auto grid size-11 shrink-0 place-items-center rounded-md text-faint hover:text-fg"
                  >
                    <Gauge className="size-4" />
                  </button>
                ) : null}
              </header>
              {over === column.key && dragging && column.key !== from ? (
                <p role="status" data-ui="board-change" className="px-3 pb-2 text-xs text-accent">
                  {t("{0} pasará a «{1}»", {
                    0: nameOfField(group, options?.fields ?? []),
                    1: column.name,
                  })}
                </p>
              ) : null}
              <ul className="grid min-h-16 content-start gap-2 px-2 pb-2">
                {column.packages.map((item, index) => (
                  <li
                    key={item.id}
                    data-work={item.ref}
                    data-id={item.id}
                    draggable={item.works && (drops || orders)}
                    onDragStart={(event) => {
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData("text/plain", item.ref);
                      pick(item);
                    }}
                    onDragEnd={end}
                    className={`rounded-lg border border-line bg-surface p-3 text-sm ${
                      item.works && (drops || orders) ? "cursor-grab" : ""
                    } ${dragging?.id === item.id ? "opacity-50" : ""}`}
                  >
                    <Card
                      item={item}
                      shown={shown}
                      options={options}
                      names={found.names}
                      seen={detail.ref === item.ref}
                      onInfo={() => detail.show(detail.ref === item.ref ? null : item.ref)}
                      onOpen={() => onOpen(item.ref)}
                      onMove={
                        item.works && (drops || orders)
                          ? (at) => void openMenu(at, item, column, index)
                          : null
                      }
                    />
                  </li>
                ))}
              </ul>
              {column.count > column.packages.length ? (
                <button
                  type="button"
                  disabled={each >= MOST}
                  onClick={() => setEach(Math.min(MOST, each * 2))}
                  className="min-h-11 px-3 text-left text-sm text-muted hover:text-fg"
                >
                  {each >= MOST
                    ? t("Hay más: usa los filtros o la tabla para verlos.")
                    : t("Ver más")}
                </button>
              ) : null}
            </section>
          );
        })}
      </div>
      {found.more ? (
        <p className="text-sm text-muted">{t("Hay más columnas: usa los filtros para verlas.")}</p>
      ) : null}
      {menu.element}
      {taking ? (
        <TakeStep
          key={taking.item.id + taking.stepId}
          id={taking.item.id}
          stepId={taking.stepId}
          send={({ id, ...ask }) =>
            workDrop({
              data: {
                ...ask,
                id,
                projectId: taking.item.projectId,
                today: localDay(),
                key: taking.key,
                ...(savedId ? { viewId: savedId } : {}),
                ...taking.near,
              },
            })
          }
          onClose={() => setTaking(null)}
          onDone={(waiting) => {
            setTaking(null);
            if (waiting) {
              toast(t("Queda esperando a que lo aprueben"));
              void load();
            } else void settle(taking.item, taking.key);
          }}
        />
      ) : null}
      {limiting ? (
        <LimitDialog
          name={limiting.name}
          limit={limits[limiting.key]}
          onClose={() => setLimiting(null)}
          onDone={(limit) => {
            const { [limiting.key]: _, ...rest } = limits;
            onLayout({ limits: limit ? { ...rest, [limiting.key]: limit } : rest });
            setLimiting(null);
          }}
        />
      ) : null}
    </>
  );
}

const columnOf = (columns: BoardColumn[], item: FoundPackage) =>
  columns.find((column) => column.packages.some((one) => one.id === item.id))?.key ?? "";

/** Between which cards something is let go at this height. */
function nearOf(column: HTMLElement, y: number, own: string): Near {
  const cards = [...column.querySelectorAll<HTMLElement>("[data-id]")].filter(
    (card) => card.dataset.id !== own,
  );
  const at = cards.findIndex((card) => {
    const box = card.getBoundingClientRect();
    return y < box.top + box.height / 2;
  });
  const index = at < 0 ? cards.length : at;
  return {
    after: cards[index - 1]?.dataset.id ?? null,
    before: cards[index]?.dataset.id ?? null,
  };
}

function Card({
  item,
  shown,
  options,
  names,
  seen,
  onInfo,
  onOpen,
  onMove,
}: {
  item: FoundPackage;
  shown: string[];
  options: WorkOptions;
  names: Record<string, string>;
  /** Whether its detail is beside. */
  seen: boolean;
  onInfo: () => void;
  onOpen: () => void;
  onMove: ((at: DOMRect) => void) | null;
}) {
  const Icon = iconOf(item.type.icon);
  const late = isLate(item);
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center gap-2">
        <span role="img" aria-label={t(item.type.name)} title={t(item.type.name)}>
          <Icon aria-hidden="true" className="size-4 text-muted" />
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted">{item.ref}</span>
        <button
          type="button"
          aria-pressed={seen}
          aria-label={t("Detalle de {0}", { 0: item.ref })}
          title={t("Ver el detalle al lado")}
          onClick={onInfo}
          className={`-my-2 grid size-11 shrink-0 place-items-center rounded-md hover:text-fg ${onMove ? "-mr-3" : "-mr-2"} ${seen ? "text-accent" : "text-faint"}`}
        >
          <Info className="size-4" />
        </button>
        {onMove ? (
          <button
            type="button"
            aria-label={t("Mover {0}", { 0: item.ref })}
            title={t("Mover")}
            aria-haspopup="menu"
            onClick={(event) => onMove(event.currentTarget.getBoundingClientRect())}
            className="-my-2 -mr-2 grid size-11 shrink-0 place-items-center rounded-md text-faint hover:text-fg"
          >
            <MoveRight className="size-4" />
          </button>
        ) : null}
      </div>
      <button
        type="button"
        onClick={onOpen}
        className={`flex min-h-6 items-start gap-1.5 text-left [overflow-wrap:anywhere] hover:underline ${item.closed ? "text-muted" : "font-medium"}`}
      >
        {item.reserved ? (
          <span role="img" aria-label={t("Reservado")} title={t("Reservado")}>
            <Lock aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted" />
          </span>
        ) : null}
        <span className="min-w-0">{item.title}</span>
      </button>
      <dl className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted">
        {item.blocked ? (
          <div>
            <dt className="sr-only">{t("Bloqueado")}</dt>
            <dd className="text-danger">{t("Bloqueado")}</dd>
          </div>
        ) : null}
        {shown.map((name) => {
          const text = cellText(item, name, options.fields, names);
          if (!text) return null;
          const said = nameOfField(name, options.fields);
          return (
            <div key={name} title={said} className="min-w-0">
              <dt className="sr-only">{said}</dt>
              <dd
                className={`truncate ${late && (name === "due" || name === "deadline") ? "text-danger" : ""}`}
              >
                {name === "storyPoints" ? pointsText(Number(text)) : text}
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

/** How many should there be at most in a column, and what happens with one more. */
function LimitDialog({
  name,
  limit,
  onClose,
  onDone,
}: {
  name: string;
  limit?: Limit;
  onClose: () => void;
  onDone: (limit: Limit | null) => void;
}) {
  const [most, setMost] = useState(limit ? String(limit.most) : "");
  const [hard, setHard] = useState(limit?.hard ?? false);
  const save = (event: FormEvent) => {
    event.preventDefault();
    const number = Number(most);
    onDone(number >= 1 ? { most: Math.min(9999, Math.round(number)), hard } : null);
  };
  return (
    <Modal title={t("Límite de {0}", { 0: name })} onClose={onClose}>
      <form onSubmit={save} data-ui="work-limit" className="grid gap-4">
        <Labeled label={t("Paquetes como mucho (vacío: sin límite)")}>
          <input
            autoFocus
            type="number"
            min={1}
            max={9999}
            value={most}
            onChange={(event) => setMost(event.target.value)}
            className={FIELD}
          />
        </Labeled>
        <Labeled label={t("Si se pasa")}>
          <Select value={hard ? "hard" : "soft"} onChange={(value) => setHard(value === "hard")}>
            <option value="soft">{t("Avisar en la columna")}</option>
            <option value="hard">{t("No dejar soltar más en este tablero")}</option>
          </Select>
        </Labeled>
        <p className="text-sm text-muted">
          {t("Vale desde que guardas la vista. Desde el propio paquete se puede cambiar igual.")}
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={PLAIN}>
            {t("Cancelar")}
          </button>
          <button type="submit" className={PRIMARY}>
            {t("Aplicar")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
