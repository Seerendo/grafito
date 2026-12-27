import { Check as Tick, CircleHelp, TriangleAlert } from "lucide-react";
import { useState, type FormEvent } from "react";
import { intl, t } from "@/app/i18n";
import {
  type Check,
  compareVersions,
  type PlanState,
  versionSchema,
} from "@/domain/federation/updates";
import type { ShownPlan } from "@/server/federation/updates";
import {
  changePlan,
  commandNode,
  type hubState,
  saveReleases,
} from "@/server/federation.functions";
import {
  besideHub,
  DANGER,
  FIELD,
  localDay,
  localTime,
  PLAIN,
  PRIMARY,
  type Result,
  tomorrowNight,
  when,
} from "./board";
import { Card } from "./shared";

/**
 * Updates that the Hub asks for (domain/federation/updates.ts): what it asks and sees, and the
 * plan at the instance. Neither side starts anything: the steps are for a person at the server.
 */

type Run = (action: () => Promise<Result>) => Promise<unknown>;
const STEPS = "https://github.com/Seerendo/grafito#updating-and-migrating";
const release = (version: string) => `https://github.com/Seerendo/grafito/releases/tag/v${version}`;

export function WhenField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex max-w-64 flex-col gap-1 text-sm">
      {t("Día y hora de la actualización")}
      <input
        name="update-at"
        type="datetime-local"
        required
        min={localTime(Date.now())}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={FIELD}
      />
    </label>
  );
}

// At the instance -------------------------------------------------------------------------------

const CHECK_LABEL: Record<Check["id"], string> = {
  database: "Copia de la base de datos de las últimas 24 horas",
  files: "Copia de los archivos de las últimas 24 horas",
  restore: "La última comprobación de las copias salió bien",
  space: "Queda espacio para los archivos",
  calls: "No hay videollamadas ni grabaciones en curso",
};

function CheckLine({ check }: { check: Check }) {
  const [Icon, color, says] =
    check.ok === null
      ? ([CircleHelp, "text-muted", t("No se sabe: compruébalo tú")] as const)
      : check.ok
        ? ([Tick, "text-accent", t("Bien")] as const)
        : ([TriangleAlert, "text-danger", t("Falta")] as const);
  return (
    <li
      data-check={check.id}
      data-ok={String(check.ok)}
      className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2"
    >
      <Icon className={`size-4 shrink-0 ${color}`} aria-hidden="true" />
      <span className="min-w-48 flex-1">{t(CHECK_LABEL[check.id])}</span>
      <span className={`text-xs ${check.ok === false ? "text-danger" : "text-muted"}`}>
        {says}
        {check.at ? ` · ${when(check.at)}` : ""}
      </span>
    </li>
  );
}

const PLAN_TITLE: Record<PlanState, string> = {
  planned: "Grafito {0}, programada para el {1}",
  late: "Grafito {0}: era el {1} y sigue pendiente",
  done: "Grafito {0}: hecha",
  dropped: "Grafito {0}: se quitó del plan",
};

export function PlanCard({
  plan,
  checks,
  version,
  busy,
  run,
}: {
  plan: ShownPlan | null;
  checks: Check[];
  version: string;
  busy: boolean;
  run: Run;
}) {
  const [at, setAt] = useState<string | null>(null);
  if (!plan) return null;
  const pending = plan.state === "planned" || plan.state === "late";
  const move = (event: FormEvent) => {
    event.preventDefault();
    const chosen = at;
    if (!chosen) return;
    setAt(null);
    void run(() => changePlan({ data: { at: +new Date(chosen) } }));
  };
  return (
    <Card title={t("Actualización de esta instancia")}>
      <div data-ui="update-plan" data-state={plan.state} className="space-y-1 text-sm">
        <p className={plan.state === "late" ? "text-danger" : ""}>
          {t(PLAN_TITLE[plan.state], { 0: plan.version, 1: when(plan.at) })}
        </p>
        <p className="text-xs text-muted">
          {[
            t("Ahora: Grafito {0}", { 0: version }),
            t("La pidió {0} para antes del {1}", { 0: plan.askedBy, 1: when(plan.before) }),
            t("La aprobó {0}", { 0: plan.approvedBy }),
          ].join(" · ")}
        </p>
        {plan.urgent && pending ? (
          <p className="text-danger">{t("Corrige un problema de seguridad")}</p>
        ) : null}
      </div>
      {pending ? (
        <>
          <p className="text-sm text-muted">
            {t(
              "Grafito no se actualiza solo: hazlo en el servidor, con sus pasos. Desde el día anterior se avisa a todos de cuándo se detendrá.",
            )}
          </p>
          <div>
            <h3 className="text-sm font-medium">{t("Antes de empezar")}</h3>
            <ul data-ui="update-checks" className="divide-y divide-line text-sm">
              {checks.map((check) => (
                <CheckLine key={check.id} check={check} />
              ))}
            </ul>
          </div>
          <p className="flex flex-wrap gap-x-6 text-sm">
            <a
              href={STEPS}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-11 items-center underline"
            >
              {t("Pasos para actualizar")}
            </a>
            <a
              href={release(plan.version)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-11 items-center underline"
            >
              {t("Qué trae la versión {0}", { 0: plan.version })}
            </a>
          </p>
          {at === null ? (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setAt(plan.state === "late" ? tomorrowNight() : localTime(plan.at))}
                className={PLAIN}
              >
                {t("Cambiar el día")}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(() => changePlan({ data: { at: null } }))}
                className={DANGER}
              >
                {t("Quitar del plan")}
              </button>
            </div>
          ) : (
            <form onSubmit={move} className="flex flex-wrap items-end gap-3">
              <WhenField value={at} onChange={setAt} />
              <button type="submit" disabled={busy} className={PRIMARY}>
                {t("Guardar")}
              </button>
              <button type="button" onClick={() => setAt(null)} className={PLAIN}>
                {t("Cancelar")}
              </button>
            </form>
          )}
        </>
      ) : null}
    </Card>
  );
}

// On the Hub ------------------------------------------------------------------------------------

type State = Extract<Awaited<ReturnType<typeof hubState>>, { ok: true }>;
type Node = State["nodes"][number];

const TOLD: Record<PlanState, string> = {
  planned: "{0} programada para el {1}",
  late: "{0} pendiente: era el {1}",
  done: "{0} hecha",
  dropped: "{0} quitada del plan por la instancia",
};

/** What GitHub says is the newest one, and whether the Hub asks (server/federation/releases.ts). */
function Newest({ state, busy, run }: { state: State; busy: boolean; run: Run }) {
  const { releases, may } = state;
  if (!releases && !may.manage) return null;
  const newest = releases?.newest;
  const says = !releases
    ? null
    : releases.lookedAt === null
      ? t("Todavía no se ha mirado.")
      : releases.answered
        ? t("Mirado el {0}", { 0: when(releases.lookedAt) })
        : t("GitHub no contestó el {0}. Se volverá a mirar mañana.", {
            0: when(releases.lookedAt),
          });
  return (
    <div data-ui="newest" className="space-y-1 text-sm">
      {newest ? (
        <p className="flex flex-wrap items-center gap-x-4">
          <span>
            {t("Última versión publicada: {0}, del {1}", {
              0: newest.version,
              1: new Date(newest.at).toLocaleDateString(intl(), { dateStyle: "medium" }),
            })}
          </span>
          <a
            href={release(newest.version)}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-11 items-center underline"
          >
            {t("Qué trae la versión {0}", { 0: newest.version })}
          </a>
        </p>
      ) : null}
      {newest && compareVersions(state.version, newest.version) < 0 ? (
        <p>{t("Este Hub usa la {0}: actualízalo también.", { 0: state.version })}</p>
      ) : null}
      {may.manage ? (
        <label className="flex min-h-11 items-center gap-3">
          <input
            type="checkbox"
            name="look-releases"
            checked={releases !== null}
            disabled={busy}
            onChange={(event) => {
              const on = event.target.checked;
              void run(() => saveReleases({ data: { on } }));
            }}
            className="size-4 shrink-0"
          />
          {t("Mirar una vez al día en GitHub si hay una versión nueva")}
        </label>
      ) : null}
      <p className="text-xs text-muted">
        {says ??
          t("GitHub verá la dirección de internet de este Hub y nada más de la instalación.")}
      </p>
    </div>
  );
}

const OPEN = ["pending", "dispatched", "acknowledged", "awaiting_approval", "running"];

export function UpdatesCard({ state, busy, run }: { state: State; busy: boolean; run: Run }) {
  const active = state.nodes.filter((node) => node.trust === "active");
  const [typed, setVersion] = useState<string | null>(null);
  const [before, setBefore] = useState("");
  const [urgent, setUrgent] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  if (!active.length) return null;
  const newest = state.releases?.newest?.version;
  const behind = (node: Node) =>
    !!newest && !!node.software && compareVersions(node.software, newest) < 0;
  // The newest one is where the choice starts, while somebody lacks it.
  const version = typed ?? (newest && active.some(behind) ? newest : "");
  const valid = versionSchema.safeParse(version).success;
  const may = (node: Node) => node.askable.includes("federation.updates.request");
  /** Going back is never asked for. */
  const older = (node: Node) => !valid || compareVersions(node.software, version) < 0;
  const picked = active.filter((node) => chosen.includes(node.id) && may(node) && older(node));
  const waiting = (node: Node) =>
    state.operations.some(
      (item) =>
        item.nodeId === node.id &&
        item.operation === "updates.request" &&
        OPEN.includes(item.state),
    );
  const ask = async (event: FormEvent) => {
    event.preventDefault();
    // The whole of that day, here.
    const input = { version, before: +new Date(`${before}T23:59:59`), urgent };
    const sent = await run(async () => {
      for (const { id } of picked) {
        const one = await commandNode({
          data: { id, operation: "updates.request", input, subject: `Grafito ${version}` },
        });
        if (!one.ok) return one;
      }
      return { ok: true };
    });
    if (sent) setChosen([]);
  };
  const tomorrow = localDay(Date.now() + 86_400_000);
  return (
    <Card title={t("Actualizaciones")}>
      <Newest state={state} busy={busy} run={run} />
      <ul data-ui="updates" className="divide-y divide-line text-sm">
        {active.map((node) => {
          const beside = besideHub(node.data, state.data);
          return (
            <li
              key={node.id}
              data-update-node={node.name}
              data-plan={node.update?.state ?? ""}
              className="flex flex-wrap items-center gap-x-3"
            >
              <label className="flex min-h-11 min-w-48 flex-1 items-center gap-3 py-2">
                {active.some(may) ? (
                  <input
                    type="checkbox"
                    name={`update-${node.id}`}
                    checked={picked.includes(node)}
                    disabled={!may(node) || !older(node)}
                    onChange={(event) =>
                      setChosen(
                        event.target.checked
                          ? [...chosen, node.id]
                          : chosen.filter((id) => id !== node.id),
                      )
                    }
                    className="size-4 shrink-0"
                  />
                ) : null}
                <span className="min-w-0 break-words">
                  {node.name}
                  <span className="block text-xs text-muted">
                    Grafito {node.software || "—"}
                    {beside ? `, ${t(beside)}` : ""}
                    {behind(node) ? ` · ${t("Hay una más nueva")}` : ""}
                  </span>
                </span>
              </label>
              <span
                className={`text-xs ${node.update?.state === "late" ? "text-danger" : "text-muted"}`}
              >
                {[
                  node.update &&
                    t(TOLD[node.update.state], {
                      0: node.update.version,
                      1: when(node.update.at),
                    }),
                  waiting(node) && t("Pedida: espera respuesta"),
                  !node.delegation.some(
                    (item) => item.capability === "federation.updates.request",
                  ) && t("No delega que se le pidan"),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </li>
          );
        })}
      </ul>
      {active.some(may) ? (
        <form
          data-ui="ask-update"
          onSubmit={(event) => void ask(event)}
          className="space-y-4 border-t border-line pt-4"
        >
          <p className="text-sm text-muted">
            {t(
              "Elige arriba a cuáles. Su administrador lo aprueba, elige cuándo y lo hace en su servidor. Desde aquí no se instala nada.",
            )}
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex w-36 flex-col gap-1 text-sm">
              {t("Versión")}
              <input
                name="update-version"
                value={version}
                required
                inputMode="decimal"
                pattern="\d{1,4}\.\d{1,4}\.\d{1,4}"
                title={t("Tres números, como 0.2.0")}
                placeholder="0.2.0"
                autoComplete="off"
                onChange={(event) => setVersion(event.target.value.trim())}
                className={FIELD}
              />
            </label>
            <label className="flex w-48 flex-col gap-1 text-sm">
              {t("Como tarde el")}
              <input
                name="update-before"
                type="date"
                value={before}
                min={tomorrow}
                max={localDay(Date.now() + 365 * 86_400_000)}
                required
                onChange={(event) => setBefore(event.target.value)}
                className={FIELD}
              />
            </label>
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input
                type="checkbox"
                name="update-urgent"
                checked={urgent}
                onChange={(event) => setUrgent(event.target.checked)}
                className="size-4"
              />
              {t("Corrige un problema de seguridad")}
            </label>
            <button type="submit" disabled={busy || !picked.length} className={PRIMARY}>
              {t("Pedir la actualización")}
            </button>
          </div>
        </form>
      ) : null}
    </Card>
  );
}
