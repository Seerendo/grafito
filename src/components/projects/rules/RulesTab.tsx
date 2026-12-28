import { CircleAlert, Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { PLAIN, PRIMARY, showTime } from "@/app/projects/look";
import { forRules, RULE_STATE, RUN_STATE, saySaid, sayRule } from "@/app/projects/rules";
import { QUIET } from "@/app/projects/setup";
import { failed, useWorkNews } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Sure } from "@/components/chat/Sure";
import type { ReadProject } from "@/server/projects/projects";
import type { WorkOptions } from "@/server/projects/query";
import type { RuleListed, RunListed } from "@/server/projects/rules";
import { ruleRemove, ruleRuns, rulesList, ruleSwitch } from "@/server/rules.functions";
import { workOptions } from "@/server/work-views.functions";
import { RuleDialog } from "./RuleDialog";

type Found = Extract<Awaited<ReturnType<typeof rulesList>>, { ok: true }>;

/** What is done by itself in a project, and what each rule did. */
export function RulesTab({
  project,
  onOpen,
}: {
  project: ReadProject;
  onOpen: (ref: string) => void;
}) {
  const [found, setFound] = useState<Found | null>(null);
  const [options, setOptions] = useState<WorkOptions | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<RuleListed | "new" | null>(null);
  const [removing, setRemoving] = useState<RuleListed | null>(null);
  const [busy, setBusy] = useState("");
  const load = useCallback(async () => {
    const answer = await rulesList({ data: { projectId: project.id } }).catch(() => null);
    setError(answer?.ok ? "" : failed(answer).error);
    if (answer?.ok) setFound(answer);
  }, [project.id]);
  useEffect(() => {
    void load();
    void workOptions({ data: { projectId: project.id } })
      .then((answer) => {
        if (answer.ok) setOptions(forRules(answer));
        else setError(answer.error);
      })
      .catch(() => setError(failed(null).error));
  }, [load, project.id]);
  useWorkNews(
    (event) => event.projectId === project.id,
    () => void load(),
  );
  if (!found || !options)
    return (
      <p role={error ? "alert" : "status"} className="text-sm text-muted">
        {error ? t(error) : t("Cargando…")}
      </p>
    );
  const { rules, states, hooks } = found;
  const turn = async (rule: RuleListed) => {
    setBusy(rule.id);
    const answer = await ruleSwitch({ data: { id: rule.id, on: rule.state !== "on" } }).catch(
      () => null,
    );
    setBusy("");
    if (!answer?.ok) toast(t(failed(answer).error));
    void load();
  };
  return (
    <div data-ui="rules" className="grid grid-cols-1 gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="mr-auto text-base font-semibold">{t("Reglas")}</h2>
        {project.archived ? null : (
          <button
            type="button"
            onClick={() => setEditing("new")}
            className={rules.length ? PLAIN : PRIMARY}
          >
            <Plus className="size-4" />
            {t("Nueva regla")}
          </button>
        )}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {t(error)}
        </p>
      ) : null}
      {rules.length ? (
        <ul className="grid gap-3">
          {rules.map((rule) => (
            <Card
              key={`${rule.id} ${rule.done + rule.wrong}`}
              rule={rule}
              options={options}
              hooks={hooks}
              fixed={project.archived}
              busy={busy === rule.id}
              onTurn={() => void turn(rule)}
              onEdit={() => setEditing(rule)}
              onRemove={() => setRemoving(rule)}
              onOpen={onOpen}
            />
          ))}
        </ul>
      ) : (
        <p className="max-w-prose text-sm text-muted">
          {t(
            "Todavía no hay ninguna. Una regla hace algo por ti cuando pasa lo que le digas: avisar antes de una fecha, repartir lo que llega o poner una etiqueta.",
          )}
        </p>
      )}
      {editing ? (
        <RuleDialog
          projectId={project.id}
          rule={editing === "new" ? null : editing}
          options={options}
          states={states}
          hooks={hooks}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      ) : null}
      {removing ? (
        <Sure
          title={t("¿Eliminar la regla {0}?", { 0: removing.name })}
          text={t("Se elimina también la lista de lo que hizo. Los paquetes se quedan como están.")}
          action={t("Eliminar")}
          onClose={() => setRemoving(null)}
          onYes={async () => {
            const answer = await ruleRemove({ data: { id: removing.id } }).catch(() => null);
            if (!answer?.ok) toast(t(failed(answer).error));
            setRemoving(null);
            void load();
          }}
        />
      ) : null}
    </div>
  );
}

function Card({
  rule,
  options,
  hooks,
  fixed,
  busy,
  onTurn,
  onEdit,
  onRemove,
  onOpen,
}: {
  rule: RuleListed;
  options: WorkOptions;
  hooks: { id: string; name: string }[];
  fixed: boolean;
  busy: boolean;
  onTurn: () => void;
  onEdit: () => void;
  onRemove: () => void;
  onOpen: (ref: string) => void;
}) {
  const said = sayRule(rule.rule, options, hooks);
  return (
    <li
      data-rule={rule.name}
      className="grid gap-3 rounded-xl border border-line bg-surface p-4 text-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="mr-auto min-w-0 text-base font-semibold [overflow-wrap:anywhere]">
          {rule.name}
        </h3>
        <span
          className={`rounded-full px-3 py-1 text-xs ${
            rule.state === "paused" ? "border border-danger text-danger" : "bg-elevated"
          }`}
        >
          {t(RULE_STATE[rule.state])}
        </span>
      </div>
      {rule.state === "paused" ? (
        <p role="status" className="flex items-start gap-2 text-danger">
          <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          {t(rule.reason)}
        </p>
      ) : null}
      <dl className="grid gap-x-4 gap-y-1 [overflow-wrap:anywhere] @lg:grid-cols-[6rem_1fr]">
        <dt className="text-muted">{t("Cuándo")}</dt>
        <dd>{said.when}</dd>
        {said.where.length ? (
          <>
            <dt className="text-muted">{t("Solo si")}</dt>
            <dd>{said.where.join(" · ")}</dd>
          </>
        ) : null}
        <dt className="text-muted">{t("Entonces")}</dt>
        <dd>
          <ol className="grid gap-0.5">
            {said.then.map((one, index) => (
              <li key={index}>{one}</li>
            ))}
          </ol>
        </dd>
      </dl>
      <p className="text-xs text-muted">
        {t("Actúa con el acceso de {0}", { 0: rule.runsAs || "—" })} ·{" "}
        {t("En 7 días, hechas: {0}. Sin hacer: {1}", { 0: rule.done, 1: rule.wrong })}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {fixed ? null : (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={onTurn}
              className={rule.state === "on" ? PLAIN : PRIMARY}
            >
              {rule.state === "on" ? t("Apagar") : t("Encender")}
            </button>
            <button type="button" onClick={onEdit} className={PLAIN}>
              {t("Editar")}
            </button>
            <button type="button" onClick={onRemove} className={QUIET}>
              {t("Eliminar")}
            </button>
          </>
        )}
      </div>
      <Runs id={rule.id} onOpen={onOpen} />
    </li>
  );
}

/** The last things a rule did, asked for when they are opened. */
function Runs({ id, onOpen }: { id: string; onOpen: (ref: string) => void }) {
  const [runs, setRuns] = useState<RunListed[] | null>(null);
  const [error, setError] = useState("");
  const load = async () => {
    const answer = await ruleRuns({ data: { id } }).catch(() => null);
    setError(answer?.ok ? "" : failed(answer).error);
    if (answer?.ok) setRuns(answer.runs);
  };
  return (
    <details onToggle={(event) => event.currentTarget.open && void load()}>
      <summary className="min-h-11 cursor-pointer content-center text-muted hover:text-fg">
        {t("Lo último que hizo")}
      </summary>
      {error ? (
        <p role="alert" className="text-danger">
          {t(error)}
        </p>
      ) : !runs ? (
        <p role="status" className="text-muted">
          {t("Cargando…")}
        </p>
      ) : runs.length ? (
        <ul className="divide-y divide-line border-t border-line">
          {runs.map((run) => (
            <li key={run.id} className="grid gap-1 py-2 [overflow-wrap:anywhere]">
              <span className="flex flex-wrap items-center gap-x-2">
                <span className={run.state === "done" ? "" : "text-danger"}>
                  {t(RUN_STATE[run.state])}
                </span>
                {run.package ? (
                  <button
                    type="button"
                    onClick={() => onOpen(run.package!.ref)}
                    className="min-h-6 text-left hover:underline"
                  >
                    <span className="font-mono text-xs">{run.package.ref}</span> {run.package.title}
                  </button>
                ) : null}
                <span className="text-xs text-muted">{showTime(run.at)}</span>
              </span>
              <span className="text-muted">{run.detail.map(saySaid).join(" ")}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted">{t("Todavía nada.")}</p>
      )}
    </details>
  );
}
