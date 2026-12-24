import { TriangleAlert } from "lucide-react";
import { t } from "@/app/i18n";
import type { AlertKind } from "@/domain/federation/alerts";
import { formatBytes } from "@/domain/space";
import type { hubState } from "@/server/federation.functions";
import { SERVICE_LABEL, when } from "./board";
import { Card } from "./shared";

type State = Extract<Awaited<ReturnType<typeof hubState>>, { ok: true }>;
type Alert = State["alerts"][number];

const SAYS: Record<AlertKind, string> = {
  duplicate: "Dos copias de la misma instancia",
  approve: "Espera tu aprobación",
  offline: "Sin conexión",
  key: "Falta la clave de sus archivos cifrados",
  disk: "Queda poco espacio para los archivos",
  backup: "Copias de seguridad",
  service: "No responde",
};
const PART: Record<string, string> = {
  database: "Base de datos",
  files: "Archivos",
  check: "Comprobación",
};

const detail = (alert: Alert) =>
  alert.detail
    .split(",")
    .filter(Boolean)
    .map((item) => t((alert.kind === "service" ? SERVICE_LABEL : PART)[item] ?? item))
    .join(", ");

function AlertLine({ alert }: { alert: Alert }) {
  const more = detail(alert);
  return (
    <li data-alert={alert.kind} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
      {alert.closedAt ? null : (
        <TriangleAlert className="size-4 shrink-0 text-danger" aria-hidden="true" />
      )}
      <span className="min-w-0 flex-1">
        {alert.node}: {t(SAYS[alert.kind])}
        {more ? ` (${more})` : ""}
      </span>
      <time className="text-xs text-faint">
        {alert.closedAt
          ? `${when(alert.openedAt)} – ${when(alert.closedAt)}`
          : t("Empezó el {0}", { 0: when(alert.openedAt) })}
      </time>
    </li>
  );
}

/** How the nodes are, from what the Hub already has: opening it asks no node anything. */
export function Summary({ state }: { state: State }) {
  const linked = state.nodes.filter((node) => ["active", "suspended"].includes(node.trust));
  const active = linked.filter((node) => node.trust === "active");
  const reached = active.filter((node) => ["online", "degraded"].includes(node.connectivity));
  const counted = active.flatMap((node) => node.report?.security?.people ?? []);
  const open = state.alerts.filter((alert) => !alert.closedAt);
  const ended = state.alerts.filter((alert) => alert.closedAt);
  const figures: [string, string, string, string][] = [
    [
      "connected",
      t("Conectadas"),
      `${reached.length} / ${active.length}`,
      linked.length > active.length
        ? t("{0} suspendidas", { 0: linked.length - active.length })
        : "",
    ],
    [
      "people",
      t("Personas"),
      counted.length ? String(counted.reduce((sum, value) => sum + value, 0)) : "—",
      t("Según {0} de {1} instancias", { 0: counted.length, 1: active.length }),
    ],
    [
      "size",
      t("La federación ocupa"),
      formatBytes(state.bytes),
      t("En la base de datos de este Hub"),
    ],
  ];
  return (
    <Card title={t("Resumen")}>
      <dl data-ui="federation-summary" className="grid gap-4 @2xl:grid-cols-3">
        {figures.map(([id, label, value, note]) => (
          <div key={id} data-figure={id}>
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="mt-1 font-serif text-2xl tabular-nums">{value}</dd>
            <dd className="text-xs text-faint">{note}</dd>
          </div>
        ))}
      </dl>
      {open.length ? (
        <ul data-ui="federation-alerts" className="divide-y divide-line text-sm">
          {open.map((alert) => (
            <AlertLine key={alert.id} alert={alert} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">{t("Nada requiere tu atención.")}</p>
      )}
      {ended.length ? (
        <details className="text-sm text-muted">
          <summary className="cursor-pointer">{t("Alertas anteriores")}</summary>
          <ul className="mt-1 divide-y divide-line">
            {ended.map((alert) => (
              <AlertLine key={alert.id} alert={alert} />
            ))}
          </ul>
        </details>
      ) : null}
    </Card>
  );
}
