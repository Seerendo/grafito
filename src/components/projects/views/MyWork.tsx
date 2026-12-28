import { useCallback, useEffect, useMemo, useState } from "react";
import { t } from "@/app/i18n";
import { PLAIN } from "@/app/projects/look";
import { viewOf } from "@/app/projects/views";
import { localDay, useWorkNews } from "@/app/projects/work";
import { Select } from "@/components/ui/Select";
import {
  MOMENTS,
  MY_LISTS,
  querySchema,
  type Condition,
  type Moment,
  type MyList,
} from "@/domain/projects/query";
import type { WorkOptions } from "@/server/projects/query";
import { workCounts, workOptions } from "@/server/work-views.functions";
import { Nothing } from "./Nothing";
import { WorkViews } from "./WorkViews";

const LISTS: Record<MyList, string> = {
  assigned: "Asignadas",
  responsible: "Soy responsable",
  created: "Creadas por mí",
  review: "Para revisar",
  approve: "Para aprobar",
  collaborating: "Colaboro",
  watching: "Sigo",
  done: "Cerradas",
};
/** Of another person or a team there is only what they do, not what they follow or approve. */
const THEIRS: Partial<Record<MyList, string>> = {
  assigned: "Asignadas",
  responsible: "Es responsable",
  done: "Cerradas",
};
const MOMENT: Record<Moment, string> = {
  today: "Hasta hoy",
  week: "Hasta el domingo",
  next: "Próximas dos semanas",
  late: "Atrasadas",
  blocked: "Bloqueadas",
};
/** With room, all of them at sight; narrow, each group is a choice of a list. */
const ROW = "hidden min-w-0 flex-wrap gap-2 @3xl:flex";
const PICK = "w-full min-w-0 text-sm @lg:w-auto @lg:flex-1 @3xl:hidden";
let kept: { who: string; list: MyList; moment: Moment | "" } = {
  who: "",
  list: "assigned",
  moment: "",
};

/** The same question about somebody else: only of the projects both reach. */
function about(who: string, list: MyList): Condition[] {
  if (!who) return MY_LISTS[list];
  const [kind, id = ""] = who.split(":");
  return MY_LISTS[list].map((one) =>
    one.value !== "me"
      ? one
      : kind === "team"
        ? { field: "ofTeam", op: "is", value: id }
        : { ...one, value: id },
  );
}

/** What one has to do, over all their projects; or what another person or a team has. */
export function MyWork({
  onOpen,
  onProjects,
}: {
  onOpen: (ref: string) => void;
  onProjects: () => void;
}) {
  const [{ who, list, moment }, setState] = useState(kept);
  const [options, setOptions] = useState<WorkOptions | null>(null);
  const [failedCounts, setFailedCounts] = useState(false);
  const [counts, setCounts] = useState<Partial<Record<string, number>>>({});
  const put = (next: Partial<typeof kept>) => {
    kept = { ...kept, ...next };
    setState(kept);
  };
  const team = who.startsWith("team:");
  const lists = (who ? Object.keys(THEIRS) : Object.keys(LISTS)).filter(
    (one) => !(team && one === "responsible"),
  ) as MyList[];
  useEffect(() => {
    let live = true;
    void workOptions({ data: { projectId: null } })
      .catch(() => null)
      .then((answer) => live && answer?.ok && setOptions(answer));
    return () => {
      live = false;
    };
  }, []);
  const load = useCallback(async () => {
    const moments = Object.keys(MOMENTS) as Moment[];
    const asked: [string, Condition[]][] = [
      ...lists.map((one): [string, Condition[]] => [one, about(who, one)]),
      ...(list === "done"
        ? []
        : moments.map((one): [string, Condition[]] => [
            `${list}/${one}`,
            [...about(who, list), ...MOMENTS[one]],
          ])),
    ];
    const answer = await workCounts({
      data: {
        queries: asked.map(([, where]) => querySchema.parse({ where })),
        today: localDay(),
      },
    }).catch(() => null);
    setFailedCounts(!answer?.ok);
    if (answer?.ok)
      setCounts(Object.fromEntries(asked.map(([key], index) => [key, answer.counts[index]])));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the lists follow from who it is
  }, [who, list]);
  useEffect(() => void load(), [load]);
  useWorkNews(
    () => true,
    () => void load(),
  );
  const base = useMemo(
    () => [...about(who, list), ...(moment ? MOMENTS[moment] : [])],
    [who, list, moment],
  );
  const first = useMemo(
    () =>
      viewOf(
        "table",
        { sort: [{ field: list === "done" ? "closedAt" : "due", down: list === "done" }] },
        {
          columns: ["title", "projectId", "statusId", "priorityId", "due"],
        },
      ),
    [list],
  );
  const known = lists.every((one) => counts[one] !== undefined);
  // Until it is known whether there is anything, nothing is drawn that may have to go away.
  if (!known && !failedCounts) return <p className="text-sm text-muted">{t("Cargando…")}</p>;
  const count = (key: string) => counts[key] || "";
  const projects = (
    <button type="button" onClick={onProjects} className={PLAIN}>
      {t("Ver los proyectos")}
    </button>
  );
  /** Nobody has given them anything: a row of zeros would say it worse. */
  const nothing = known && lists.every((one) => !counts[one]);
  const moments = list !== "done" && !(known && !counts[list]);
  const named = (label: string, key: string) =>
    counts[key] ? `${t(label)} (${counts[key]})` : t(label);
  const others = options?.people.filter((one) => one.id !== options.me) ?? [];
  const chip = (on: boolean) =>
    `flex min-h-11 shrink-0 items-center gap-2 rounded-full border px-4 text-sm ${
      on ? "border-accent font-medium text-fg" : "border-line text-muted hover:text-fg"
    }`;
  return (
    <div data-ui="my-work" className="grid min-w-0 grid-cols-1 gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {others.length || options?.teams.length ? (
          <Select
            label={t("De quién")}
            value={who}
            onChange={(next) => put({ who: next, list: "assigned", moment: "" })}
            className="w-full text-sm @lg:w-56"
          >
            <option value="">{t("Mis tareas")}</option>
            {others.length ? (
              <optgroup label={t("Personas")}>
                {others.map((one) => (
                  <option key={one.id} value={`user:${one.id}`}>
                    {one.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {options?.teams.length ? (
              <optgroup label={t("Equipos")}>
                {options.teams.map((one) => (
                  <option key={one.id} value={`team:${one.id}`}>
                    {one.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </Select>
        ) : null}
        {nothing ? null : (
          <Select
            label={t("Lista")}
            value={list}
            onChange={(next) => put({ list: next as MyList, moment: "" })}
            className={PICK}
          >
            {lists.map((one) => (
              <option key={one} value={one}>
                {named((who ? THEIRS : LISTS)[one] ?? LISTS[one], one)}
              </option>
            ))}
          </Select>
        )}
        {nothing || !moments ? null : (
          <Select
            label={t("Plazo")}
            value={moment}
            onChange={(next) => put({ moment: next as Moment | "" })}
            className={PICK}
          >
            <option value="">{t("Cualquier plazo")}</option>
            {(Object.keys(MOMENTS) as Moment[]).map((one) => (
              <option key={one} value={one}>
                {named(MOMENT[one], `${list}/${one}`)}
              </option>
            ))}
          </Select>
        )}
        {nothing ? null : (
          <div role="group" aria-label={t("Qué lista")} className={ROW}>
            {lists.map((one) => (
              <button
                key={one}
                type="button"
                data-list={one}
                aria-pressed={list === one}
                onClick={() => put({ list: one, moment: "" })}
                className={chip(list === one)}
              >
                {t((who ? THEIRS : LISTS)[one] ?? LISTS[one])}
                <span className="tabular-nums">{count(one)}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {who ? (
        <p className="text-sm text-muted">
          {t("Solo lo de los proyectos en los que tú también participas.")}
        </p>
      ) : null}
      {moments ? (
        <div role="group" aria-label={t("Para cuándo")} className={ROW}>
          {(Object.keys(MOMENTS) as Moment[]).map((one) => (
            <button
              key={one}
              type="button"
              data-moment={one}
              aria-pressed={moment === one}
              onClick={() => put({ moment: moment === one ? "" : one })}
              className={chip(moment === one)}
            >
              {t(MOMENT[one])}
              <span className="tabular-nums">{count(`${list}/${one}`)}</span>
            </button>
          ))}
        </div>
      ) : null}
      {nothing ? (
        <Nothing
          onClear={null}
          blank={{
            text: who
              ? t("No tiene nada en los proyectos en los que tú también participas.")
              : t("No tienes nada asignado, ni sigues ni has creado ningún paquete todavía."),
            action: projects,
          }}
        />
      ) : (
        <WorkViews
          key={`${who} ${list} ${moment}`}
          place={`mine ${who} ${list} ${moment}`}
          projectId={null}
          title={t("Mis tareas")}
          base={base}
          first={first}
          keeps={false}
          blank={{ text: t("No hay nada en esta lista."), action: projects }}
          onUnask={moment ? () => put({ moment: "" }) : undefined}
          onOpen={onOpen}
        />
      )}
    </div>
  );
}
