import { useCallback, useEffect, useMemo, useState } from "react";
import { t } from "@/app/i18n";
import { PLAIN } from "@/app/projects/look";
import { usePanel } from "@/app/projects/panel";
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
import { PanelGroup, PanelRow, SidePanel } from "./SidePanel";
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
/** With room, all of them in a panel at the left; narrow, each group is a choice of a list. */
const PICK = "w-full min-w-0 text-sm @lg:w-auto @lg:flex-1 @3xl:hidden";
const PANEL_KEY = "grafito.projects.mine.panel";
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
  const [panel, turn] = usePanel(PANEL_KEY);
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
  const word = (one: MyList) => t((who ? THEIRS : LISTS)[one] ?? LISTS[one]);
  const whose =
    others.length || options?.teams.length ? (
      <Select
        label={t("De quién")}
        value={who}
        onChange={(next) => put({ who: next, list: "assigned", moment: "" })}
        className="w-full text-sm"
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
    ) : null;
  return (
    <div
      data-ui="my-work"
      className={`grid min-w-0 grid-cols-1 items-start gap-4 @3xl:gap-6 ${
        nothing
          ? ""
          : panel
            ? "@3xl:grid-cols-[14rem_minmax(0,1fr)]"
            : "@3xl:grid-cols-[auto_minmax(0,1fr)]"
      }`}
    >
      {nothing ? (
        <div className="@lg:w-56">{whose}</div>
      ) : (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-2 @3xl:hidden">
            {whose}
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
            {moments ? (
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
            ) : null}
          </div>
          <SidePanel
            ui="my-work-panel"
            label={t("Qué lista")}
            head={whose ?? <span className="text-sm font-semibold">{t("Mis tareas")}</span>}
            open={panel}
            onTurn={turn}
            className="hidden @3xl:grid"
          >
            <PanelGroup name={t("Listas")}>
              {lists.map((one) => (
                <PanelRow
                  key={one}
                  data={{ "data-list": one }}
                  on={list === one}
                  label={word(one)}
                  count={count(one)}
                  onClick={() => put({ list: one, moment: "" })}
                />
              ))}
            </PanelGroup>
            {moments ? (
              <PanelGroup name={t("Plazo")}>
                <PanelRow
                  data={{ "data-moment": "" }}
                  on={moment === ""}
                  label={t("Cualquier plazo")}
                  count={count(list)}
                  onClick={() => put({ moment: "" })}
                />
                {(Object.keys(MOMENTS) as Moment[]).map((one) => (
                  <PanelRow
                    key={one}
                    data={{ "data-moment": one }}
                    on={moment === one}
                    label={t(MOMENT[one])}
                    count={count(`${list}/${one}`)}
                    onClick={() => put({ moment: one })}
                  />
                ))}
              </PanelGroup>
            ) : null}
          </SidePanel>
        </>
      )}
      <div className="@container grid min-w-0 grid-cols-1 gap-4">
        {nothing ? null : (
          <h2 className="hidden text-lg font-semibold @2xl:block">
            {word(list)}
            {moment ? <span className="text-muted"> · {t(MOMENT[moment])}</span> : null}
          </h2>
        )}
        {who ? (
          <p className="text-sm text-muted">
            {t("Solo lo de los proyectos en los que tú también participas.")}
          </p>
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
    </div>
  );
}
