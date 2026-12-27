import { ListTodo, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { t } from "@/app/i18n";
import { PRIMARY, showDay } from "@/app/projects/look";
import { iconOf, SHOWS, useWorkNews, type Show } from "@/app/projects/work";
import { SearchField } from "@/components/ui/SearchField";
import { Select } from "@/components/ui/Select";
import { treeOf } from "@/domain/projects/package";
import { packagesList } from "@/server/packages.functions";
import type { ListedPackage } from "@/server/projects/packages";
import type { ReadProject } from "@/server/projects/projects";
import { Dot } from "../parts";
import { NewPackage } from "./NewPackage";

/** The work of a project, as a tree: what is inside each one, under it. */
export function WorkList({
  project,
  onOpen,
}: {
  project: ReadProject;
  onOpen: (ref: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [asked, setAsked] = useState("");
  const [show, setShow] = useState<Show>("open");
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
      data: { projectId: project.id, show, query: asked },
    }).catch(() => null);
    if (answer?.ok) setFound(answer);
    setError(answer?.ok ? "" : (answer?.error ?? "No se pudo completar."));
  }, [project.id, show, asked]);
  useEffect(() => void load(), [load]);
  useWorkNews((event) => event.projectId === project.id, load);
  const rows = useMemo(() => treeOf(found?.packages ?? []), [found]);

  return (
    <div data-ui="work-list" className="mx-auto grid max-w-6xl gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder={t("Buscar por título o referencia")}
          className="h-11 min-w-48 flex-1"
        />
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
        {works && !project.archived ? (
          <button type="button" onClick={() => setMaking(true)} className={PRIMARY}>
            <Plus className="size-4" />
            {t("Nuevo paquete")}
          </button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {t(error)}
        </p>
      ) : !found ? (
        <p className="text-sm text-muted">{t("Cargando…")}</p>
      ) : rows.length ? (
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
          {rows.map(({ item, depth }) => (
            <Row key={item.id} item={item} depth={depth} onOpen={onOpen} />
          ))}
        </ul>
      ) : (
        <div className="grid justify-items-center gap-3 rounded-xl border border-dashed border-line p-10 text-center">
          <ListTodo aria-hidden="true" className="size-9 text-faint" />
          <p className="max-w-md text-sm text-muted">
            {asked
              ? t("No hay ninguno con ese título o referencia.")
              : show === "trash"
                ? t("La papelera está vacía.")
                : t("Todavía no hay trabajo en este proyecto.")}
          </p>
        </div>
      )}
      {found?.more ? (
        <p className="text-sm text-muted">{t("Hay más: escribe parte del título para verlos.")}</p>
      ) : null}
      {making ? (
        <NewPackage projectId={project.id} onClose={() => setMaking(false)} onMade={onOpen} />
      ) : null}
    </div>
  );
}

function Row({
  item,
  depth,
  onOpen,
}: {
  item: ListedPackage;
  depth: number;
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
          className={`min-w-40 flex-1 [overflow-wrap:anywhere] ${item.closed ? "text-muted" : "font-medium"}`}
        >
          {item.title}
        </span>
        {/* Narrow, what follows wraps under the title; wide, each in its column. */}
        <span className="flex min-w-0 shrink-0 @3xl:w-32">
          <Dot tag={item.status} />
        </span>
        <span className="flex min-w-0 shrink-0 @3xl:w-24">
          {item.priority ? <Dot tag={item.priority} /> : null}
        </span>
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
