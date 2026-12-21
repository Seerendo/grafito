import { ChevronRight } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { usePaged, type PageAsk } from "@/app/paged";
import { Pager } from "@/components/ui/Pager";
import { SearchField } from "@/components/ui/SearchField";
import { UsageMeter } from "@/components/ui/UsageMeter";
import { treeRows } from "@/domain/orgs";
import { formatBytes } from "@/domain/space";
import {
  assignedPeople,
  assignedSpaceReport,
  assignedWorkspaces,
} from "@/server/space-report.functions";
import { t } from "@/app/i18n";

type Report = Extract<Awaited<ReturnType<typeof assignedSpaceReport>>, { ok: true }>;

const loadWorkspaces = (ask: PageAsk) => assignedWorkspaces({ data: ask });
const loadPeople = (ask: PageAsk) => assignedPeople({ data: ask });

const percent = (part: number, whole: number | null | undefined) =>
  whole ? Math.round((part / whole) * 100) : 0;

/**
 * Allocated-space monitor: environment disk, allocations and usage, with workspace and
 * quota-limited user details; see server/space-report.functions.ts.
 */
export function AssignedSpaceBoard() {
  const [report, setReport] = useState<Report | null>(null);
  const [failed, setFailed] = useState(false);
  const workspaces = usePaged(loadWorkspaces);
  const people = usePaged(loadPeople);

  useEffect(() => {
    void assignedSpaceReport()
      .then((result) => (result.ok ? setReport(result) : setFailed(true)))
      .catch(() => setFailed(true));
  }, []);

  if (failed)
    return <p className="text-sm text-danger">{t("No se pudo leer el espacio asignado.")}</p>;
  if (!report) return <p className="text-sm text-faint">{t("Cargando…")}</p>;

  const total = report.disk?.total ?? null;
  return (
    <div data-ui="assigned-space" className="space-y-5">
      <div className="grid gap-3 @2xl:grid-cols-3">
        <Stat
          label={t("Espacio total del entorno")}
          value={total === null ? t("Desconocido") : formatBytes(total)}
        >
          {report.disk ? (
            <p className="mt-1 text-xs text-faint">
              {t("{0} libres · {1}", {
                0: formatBytes(report.disk.available),
                1: t(report.disk.source),
              })}
            </p>
          ) : null}
        </Stat>
        <Stat label={t("Asignado")} value={formatBytes(report.assigned)}>
          {total ? (
            <UsageMeter percent={percent(report.assigned, total)} label={t("Asignado del total")} />
          ) : null}
        </Stat>
        <Stat label={t("Usado de lo asignado")} value={formatBytes(report.usedOfAssigned)}>
          {report.assigned ? (
            <UsageMeter
              percent={percent(report.usedOfAssigned, report.assigned)}
              label={t("Usado de lo asignado")}
            />
          ) : null}
        </Stat>
      </div>
      {total && report.assigned > total ? (
        <p className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
          {t("Lo asignado pasa del espacio total del entorno.")}
        </p>
      ) : null}

      <Fold
        title={t("Espacios de trabajo")}
        summary={`${formatBytes(report.workspaces.used)} / ${formatBytes(report.workspaces.assigned)}`}
        empty={
          workspaces.data?.workspaces.length === 0 && !workspaces.long
            ? t("Todavía no hay espacios de trabajo.")
            : null
        }
      >
        <Paged list={workspaces} placeholder={t("Buscar organización")}>
          {treeRows(workspaces.data?.workspaces ?? []).map(({ row, depth, label }) => (
            <Row
              key={row.id}
              name={label}
              detail={
                row.given ? t("{0} a sus organizaciones", { 0: formatBytes(row.given) }) : null
              }
              used={row.used}
              limit={row.bytes === null ? null : row.bytes - row.given}
              depth={depth}
            />
          ))}
        </Paged>
      </Fold>

      <Fold
        title={t("Espacio personal")}
        summary={`${formatBytes(report.users.used)} / ${formatBytes(report.users.assigned)}`}
        empty={
          people.data?.people.length === 0 && !people.long ? t("Todavía no hay usuarios.") : null
        }
      >
        <Paged list={people} placeholder={t("Buscar usuario")}>
          {people.data?.people.map((person) => (
            <Row
              key={person.id}
              name={person.name || person.loginName}
              detail={
                person.limit === null ? t("Sin tope") : person.byDefault ? t("Por defecto") : null
              }
              used={person.used}
              limit={person.limit}
            />
          ))}
        </Paged>
      </Fold>
    </div>
  );
}

/** The rows of a list, with its search and its pages when it does not fit in one. */
function Paged({
  list,
  placeholder,
  children,
}: {
  list: Pick<
    ReturnType<typeof usePaged>,
    "data" | "failed" | "query" | "setQuery" | "page" | "setPage" | "long"
  >;
  placeholder: string;
  children: ReactNode;
}) {
  if (list.failed)
    return (
      <p className="px-4 py-3 text-sm text-danger">{t("No se pudo leer el espacio asignado.")}</p>
    );
  if (!list.data) return <p className="px-4 py-3 text-sm text-faint">{t("Cargando…")}</p>;
  return (
    <>
      {list.long ? (
        <div className="flex p-3">
          <SearchField value={list.query} onChange={list.setQuery} placeholder={placeholder} />
        </div>
      ) : null}
      <Rows>{children}</Rows>
      <Pager page={list.page} more={list.data.more} onPage={list.setPage} />
    </>
  );
}

function Stat({ label, value, children }: { label: string; value: string; children?: ReactNode }) {
  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      <p className="text-xs text-faint">{label}</p>
      <p className="mt-1 font-serif text-2xl text-fg tabular-nums">{value}</p>
      {children}
    </div>
  );
}

function Fold({
  title,
  summary,
  empty,
  children,
}: {
  title: string;
  summary: string;
  empty: string | null;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section className="rounded-lg border border-line bg-surface">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 px-4 py-3 text-left"
      >
        <ChevronRight
          className={`size-4 shrink-0 text-faint transition-transform ${open ? "rotate-90" : ""}`}
        />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-fg">{title}</span>
        <span className="shrink-0 text-xs text-muted tabular-nums">{summary}</span>
      </button>
      {open ? (
        empty ? (
          <p className="border-t border-line px-4 py-3 text-sm text-faint">{empty}</p>
        ) : (
          <div className="border-t border-line">{children}</div>
        )
      ) : null}
    </section>
  );
}

function Rows({ children }: { children: ReactNode }) {
  return (
    <table className="w-full table-fixed text-sm">
      <colgroup>
        <col />
        <col className="w-28" />
        <col className="w-28" />
        <col className="w-40" />
      </colgroup>
      <thead className="text-left text-xs text-faint">
        <tr>
          <th className="px-4 py-2 font-medium">{t("Nombre")}</th>
          <th className="px-3 py-2 text-right font-medium">{t("Usado")}</th>
          <th className="px-3 py-2 text-right font-medium">{t("Asignado")}</th>
          <th className="px-4 py-2 font-medium" />
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}

function Row({
  name,
  detail,
  used,
  limit,
  depth = 0,
}: {
  name: string;
  detail: string | null;
  used: number;
  limit: number | null;
  depth?: number;
}) {
  const value = percent(used, limit);
  return (
    <tr className="border-t border-line align-middle">
      <td className="min-w-0 px-4 py-2">
        <span className="block truncate text-fg" style={{ paddingLeft: `${depth * 1.25}rem` }}>
          {name}
        </span>
        {detail ? (
          <span
            className="block truncate text-xs text-faint"
            style={{ paddingLeft: `${depth * 1.25}rem` }}
          >
            {detail}
          </span>
        ) : null}
      </td>
      <td className="px-3 py-2 text-right text-muted tabular-nums">{formatBytes(used)}</td>
      <td className="px-3 py-2 text-right text-muted tabular-nums">
        {limit === null ? t("Sin tope") : formatBytes(limit)}
      </td>
      <td className="px-4 py-2">
        {limit ? (
          <div className="flex items-center gap-2">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-line">
              <div
                className={`h-full rounded-full ${value >= 90 ? "bg-danger" : "bg-accent"}`}
                style={{ width: `${Math.min(100, value)}%` }}
              />
            </div>
            <span className="w-9 text-right text-xs text-muted tabular-nums">{value} %</span>
          </div>
        ) : null}
      </td>
    </tr>
  );
}
