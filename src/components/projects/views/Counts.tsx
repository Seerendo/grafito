import { useCallback, useEffect, useState, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { leaveView, viewOf } from "@/app/projects/views";
import { localDay, useWorkNews } from "@/app/projects/work";
import { MOMENTS, querySchema, type Condition } from "@/domain/projects/query";
import { workCounts } from "@/server/work-views.functions";

const open: Condition = { field: "closed", op: "is", value: false };
const COUNTS: { id: string; label: string; where: Condition[] }[] = [
  { id: "open", label: "Abiertos", where: [open] },
  { id: "late", label: "Atrasados", where: [open, ...MOMENTS.late] },
  { id: "week", label: "Hasta el domingo", where: MOMENTS.week },
  { id: "blocked", label: "Bloqueados", where: [open, ...MOMENTS.blocked] },
  {
    id: "nobody",
    label: "Sin asignar",
    where: [open, { field: "assigneeId", op: "empty", value: "" }],
  },
  {
    id: "closed",
    label: "Cerrados en 30 días",
    where: [
      { field: "closed", op: "is", value: true },
      { field: "closedAt", op: "from", value: "today-30" },
    ],
  },
];

/** How a project goes, in numbers; each one opens the packages it counts. */
export function Counts({
  projectId,
  onOpen,
  create = null,
  empty,
}: {
  projectId: string;
  onOpen: () => void;
  /** To start, from here. */
  create?: ReactNode;
  /** Instead of the figures, in a project where there has been nothing. */
  empty: ReactNode;
}) {
  const [counts, setCounts] = useState<number[] | null>(null);
  const load = useCallback(async () => {
    // The last one is all there is, open or closed.
    const queries = [...COUNTS.map(({ where }) => where), []].map((where) =>
      querySchema.parse({ projects: [projectId], where }),
    );
    const answer = await workCounts({ data: { queries, today: localDay() } }).catch(() => null);
    if (answer?.ok) setCounts(answer.counts);
  }, [projectId]);
  useEffect(() => void load(), [load]);
  useWorkNews(
    (event) => event.projectId === projectId,
    () => void load(),
  );
  if (counts?.at(-1) === 0) return empty;
  return (
    <section aria-label={t("Cómo va el trabajo")} data-ui="work-counts">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold">{t("Cómo va el trabajo")}</h2>
        {create}
      </div>
      {counts?.slice(0, -1).every((count) => !count) ? (
        <p className="mb-2 text-sm text-muted">
          {t("Todavía no hay trabajo abierto en este proyecto.")}
        </p>
      ) : null}
      <ul className="grid grid-cols-2 gap-2 @lg:grid-cols-3">
        {COUNTS.map(({ id, label, where }, index) => (
          <li key={id}>
            <button
              type="button"
              data-count={id}
              onClick={() => {
                leaveView(`project ${projectId}`, viewOf("table", { where }));
                onOpen();
              }}
              className="grid w-full gap-1 rounded-xl border border-line bg-surface p-4 text-left hover:bg-elevated"
            >
              <span className="text-2xl font-semibold tabular-nums">{counts?.[index] ?? "—"}</span>
              <span className="text-sm text-muted">{t(label)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
