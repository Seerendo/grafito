import { ListTodo, Lock, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { t } from "@/app/i18n";
import { PLAIN, PRIMARY, showDay } from "@/app/projects/look";
import { iconOf, ONLY, SHOWS, useWorkNews, type Only, type Show } from "@/app/projects/work";
import { SearchField } from "@/components/ui/SearchField";
import { Select } from "@/components/ui/Select";
import { treeOf } from "@/domain/projects/package";
import { packageForm, packagesList } from "@/server/packages.functions";
import type { ListedPackage } from "@/server/projects/packages";
import type { ReadProject } from "@/server/projects/projects";
import { Dot } from "../parts";
import { NewPackage } from "./NewPackage";

/**
 * The work of a project, as a tree: what is inside each one, under it. As the tracker, only the
 * issues, flat, with their severity; or those still to sort out, the oldest first.
 */
export function WorkList({
  project,
  me,
  tracker = false,
  trash = false,
  onBack,
  onAll,
  onOpen,
}: {
  project: ReadProject;
  me: string;
  tracker?: boolean;
  /** Only what was thrown away. */
  trash?: boolean;
  onBack?: () => void;
  /** All the work, not only that of the tracker. */
  onAll?: () => void;
  onOpen: (ref: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [asked, setAsked] = useState("");
  const [show, setShow] = useState<Show>(trash ? "trash" : "open");
  const [only, setOnly] = useState<Only>("issues");
  const [found, setFound] = useState<{ packages: ListedPackage[]; more: boolean } | null>(null);
  const [error, setError] = useState("");
  const [making, setMaking] = useState(false);
  const works = project.level >= 2;
  useEffect(() => {
    const timer = setTimeout(() => setAsked(query), query ? 250 : 0);
    return () => clearTimeout(timer);
  }, [query]);
  const load = useCallback(async () => {
    const answer = await packagesList({
      data: { projectId: project.id, show, query: asked, only: tracker ? only : "all" },
    }).catch(() => null);
    if (answer?.ok) setFound(answer);
    setError(answer?.ok ? "" : (answer?.error ?? "No se pudo completar."));
  }, [project.id, show, asked, tracker, only]);
  useEffect(() => void load(), [load]);
  useWorkNews((event) => event.projectId === project.id, load);
  const [issueTypes, setIssueTypes] = useState<{ name: string }[] | null>(null);
  useEffect(() => {
    if (!tracker) return;
    let live = true;
    void packageForm({ data: { projectId: project.id } })
      .catch(() => null)
      .then(
        (answer) => live && answer?.ok && setIssueTypes(answer.types.filter((one) => one.issue)),
      );
    return () => {
      live = false;
    };
  }, [tracker, project.id]);
  // With one type it is called by its name; with several, by what they have in common.
  const makes = !tracker
    ? t("Nuevo paquete")
    : issueTypes?.length === 1
      ? t("Crear {0}", { 0: t(issueTypes[0]!.name).toLowerCase() })
      : t("Crear incidencia");
  const rows = useMemo(
    () =>
      tracker
        ? (found?.packages ?? []).map((item) => ({ item, depth: 0 }))
        : treeOf(found?.packages ?? []),
    [found, tracker],
  );
  const empty = asked
    ? t("No hay ninguno con ese título o referencia.")
    : show === "trash"
      ? t("La papelera está vacía.")
      : !tracker
        ? t("Todavía no hay trabajo en este proyecto.")
        : only === "triage"
          ? t("No hay nada por clasificar.")
          : t("No hay nada en el tracker.");

  return (
    <div data-ui={tracker ? "work-tracker" : "work-list"} className="grid grid-cols-1 gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder={t("Buscar por título o referencia")}
          className="h-11 min-w-48 flex-1"
        />
        {tracker ? (
          <Select
            label={t("Qué ver del tracker")}
            value={only}
            onChange={(value) => setOnly(value as Only)}
            className="w-full text-sm @lg:w-52"
          >
            {(Object.keys(ONLY) as Only[]).map((one) => (
              <option key={one} value={one}>
                {t(ONLY[one])}
              </option>
            ))}
          </Select>
        ) : null}
        {onBack ? (
          <button type="button" onClick={onBack} className={PLAIN}>
            {t("Volver al trabajo")}
          </button>
        ) : null}
        {trash ? null : (
          <Select
            label={t("Qué paquetes ver")}
            value={show}
            onChange={(value) => setShow(value as Show)}
            className="w-full text-sm @lg:w-44"
          >
            {(Object.keys(SHOWS) as Show[])
              .filter((one) => one !== "trash" || works)
              .map((one) => (
                <option key={one} value={one}>
                  {t(SHOWS[one])}
                </option>
              ))}
          </Select>
        )}
        {works && !project.archived && !trash && !(tracker && issueTypes?.length === 0) ? (
          <button type="button" onClick={() => setMaking(true)} className={PRIMARY}>
            <Plus className="size-4" />
            {makes}
          </button>
        ) : null}
      </div>
      {tracker && only === "triage" ? (
        <p className="text-sm text-muted">
          {t("Los que no tienen a nadie asignado o no tienen prioridad, los más antiguos primero.")}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {t(error)}
        </p>
      ) : !found ? (
        <p className="text-sm text-muted">{t("Cargando…")}</p>
      ) : rows.length ? (
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
          {rows.map(({ item, depth }) => (
            <Row key={item.id} item={item} depth={depth} severity={tracker} onOpen={onOpen} />
          ))}
        </ul>
      ) : (
        <div className="grid justify-items-center gap-3 rounded-xl border border-dashed border-line p-10 text-center">
          <ListTodo aria-hidden="true" className="size-9 text-faint" />
          <p className="max-w-md text-sm text-muted">{empty}</p>
          {tracker && issueTypes ? (
            <p className="max-w-md text-sm text-muted">
              {issueTypes.length
                ? t("Aquí salen solo estos tipos: {0}. Lo demás está en Trabajo.", {
                    0: issueTypes.map((one) => t(one.name)).join(", "),
                  })
                : t(
                    "Este proyecto no usa ningún tipo que salga en el tracker. Se eligen en Ajustes.",
                  )}
            </p>
          ) : null}
          {tracker && onAll ? (
            <button type="button" onClick={onAll} className={PLAIN}>
              {t("Ver todo el trabajo")}
            </button>
          ) : null}
        </div>
      )}
      {found?.more ? (
        <p className="text-sm text-muted">{t("Hay más: escribe parte del título para verlos.")}</p>
      ) : null}
      {making ? (
        <NewPackage
          projectId={project.id}
          me={me}
          issues={tracker}
          onClose={() => setMaking(false)}
          onMade={onOpen}
        />
      ) : null}
    </div>
  );
}

function Row({
  item,
  depth,
  severity,
  onOpen,
}: {
  item: ListedPackage;
  depth: number;
  /** Shown beside the priority. */
  severity: boolean;
  onOpen: (ref: string) => void;
}) {
  const Icon = iconOf(item.type.icon);
  const day = item.deadline ?? item.endDate;
  return (
    // Off screen a row is not drawn: a thousand of them still scroll smoothly.
    <li className="[contain-intrinsic-size:auto_3.25rem] [content-visibility:auto]">
      <button
        type="button"
        data-work={item.ref}
        onClick={() => onOpen(item.ref)}
        style={{ paddingLeft: `${1 + Math.min(depth, 6) * 1.25}rem` }}
        className="flex min-h-12 w-full flex-wrap items-center gap-x-3 gap-y-1 py-2 pr-4 text-left text-sm hover:bg-elevated"
      >
        <span role="img" aria-label={t(item.type.name)} title={t(item.type.name)}>
          <Icon aria-hidden="true" className="size-4 shrink-0 text-muted" />
        </span>
        <span className="w-24 shrink-0 font-mono text-xs text-muted">{item.ref}</span>
        <span
          className={`flex min-w-40 flex-1 items-center gap-1.5 [overflow-wrap:anywhere] ${item.closed ? "text-muted" : "font-medium"}`}
        >
          {item.reserved ? (
            <span role="img" aria-label={t("Reservado")} title={t("Reservado")}>
              <Lock aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
            </span>
          ) : null}
          <span className="min-w-0">{item.title}</span>
        </span>
        {/* Narrow, what follows wraps under the title; wide, each in its column. */}
        <span className="flex min-w-0 shrink-0 @3xl:w-32">
          <Dot tag={item.status} />
        </span>
        <span title={t("Prioridad")} className="flex min-w-0 shrink-0 @3xl:w-24">
          {item.priority ? (
            <>
              <span className="sr-only">{t("Prioridad")}: </span>
              <Dot tag={item.priority} />
            </>
          ) : null}
        </span>
        {severity ? (
          <span title={t("Gravedad")} className="flex min-w-0 shrink-0 @3xl:w-24">
            {item.severity ? (
              <>
                <span className="sr-only">{t("Gravedad")}: </span>
                <Dot tag={item.severity} />
              </>
            ) : null}
          </span>
        ) : null}
        <span className="min-w-0 shrink-0 truncate text-muted @3xl:w-32">{item.assigneeName}</span>
        <span className="shrink-0 text-muted tabular-nums @3xl:w-28 @3xl:text-right">
          {day ? (
            <time dateTime={day} title={item.deadline ? t("Fecha límite") : t("Termina")}>
              {showDay(day)}
            </time>
          ) : null}
        </span>
      </button>
    </li>
  );
}
