import { useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import type { Connectivity } from "@/domain/federation/trust";
import { copyText } from "@/lib/clipboard";
import {
  cancelInvite,
  decideNode,
  hubState,
  inviteNode,
  rotateKey,
} from "@/server/federation.functions";
import { canAsk } from "./asking";
import {
  besideHub,
  CAPABILITY_LABEL,
  DANGER,
  FIELD,
  PLAIN,
  PRIMARY,
  useBoard,
  when,
} from "./board";
import { History } from "./History";
import { Operations, Operators } from "./Operations";
import { Introductions, PeopleCard } from "./People";
import { Policies } from "./Policies";
import { FederatedProjects } from "./Projects";
import { Recovery, Restored } from "./Recovery";
import { Remote } from "./Remote";
import { ReportView } from "./Report";
import { Card, Confirm, Events, Failure, Fingerprint, SelfCard } from "./shared";
import { Summary } from "./Summary";
import { UpdatesCard } from "./Updates";

type State = Extract<Awaited<ReturnType<typeof hubState>>, { ok: true }>;
type Node = State["nodes"][number];

const read = () => hubState();

const CONNECTIVITY: Record<Connectivity, string> = {
  unknown: "Sin contacto todavía",
  online: "En línea",
  degraded: "Con retraso",
  offline: "Sin conexión",
};

function status(node: Node, alerted: boolean): { text: string; bad?: boolean } {
  if (node.reason === "duplicate")
    return { text: "Posible copia: revócala y vincúlala otra vez", bad: true };
  if (node.trust === "enrolling") return { text: "Por aprobar" };
  if (node.trust === "suspended")
    return {
      text: node.suspendedBy === "node" ? "Suspendida por la instancia" : "Suspendida",
      bad: true,
    };
  if (node.trust === "revoked") return { text: "Revocada" };
  if (node.trust === "disconnected") return { text: "Se desvinculó" };
  if (node.connectivity === "degraded" && alerted) return { text: "Con alertas", bad: true };
  return { text: CONNECTIVITY[node.connectivity], bad: node.connectivity === "offline" };
}

/** The nodes of this Hub and the invitations for others. */
export function HubBoard() {
  const { data, error, busy, run } = useBoard<State>(read);
  const [shown, setShown] = useState("");
  const [managed, setManaged] = useState("");
  const [revoking, setRevoking] = useState<Node | null>(null);
  if (!data)
    return error ? (
      <Failure text={error} />
    ) : (
      <p className="text-sm text-muted">{t("Cargando…")}</p>
    );

  const { may } = data;
  const active = data.nodes.filter((node) => node.trust === "active");
  const decide = (id: string, to: "active" | "suspended" | "revoked") =>
    void run(() => decideNode({ data: { id, to } }));

  const own = may.manage ? (
    <>
      <SelfCard
        self={data.self}
        busy={busy}
        run={run}
        onRotate={() => void run(() => rotateKey())}
        missing={
          data.recovery?.code
            ? "La clave del Hub no está en este servidor: las instancias no lo reconocen. Escribe el código de recuperación para darle otra."
            : "La clave del Hub no está en este servidor y no había código de recuperación. Crea uno, dale con él otra clave al Hub y vincula otra vez las instancias."
        }
      />
      {data.recovery ? <Recovery exists={data.recovery.code} busy={busy} run={run} /> : null}
    </>
  ) : null;

  return (
    <div data-ui="federation-hub" className="space-y-4">
      <Failure text={error} />
      {/* Without its key nothing else works: that comes first. */}
      {data.self.keyId ? null : own}
      {data.recovery?.restored ? (
        <Restored state={data.recovery.restored} busy={busy} run={run} />
      ) : null}
      {may.view ? <Summary state={data} /> : null}
      <Card title={t("Instancias")}>
        {data.nodes.length === 0 ? (
          <p className="text-sm text-muted">{t("Todavía no hay instancias vinculadas.")}</p>
        ) : (
          <ul className="divide-y divide-line">
            {data.nodes.map((node) => {
              const { text, bad } = status(
                node,
                data.alerts.some((alert) => alert.nodeId === node.id && !alert.closedAt),
              );
              const ended = node.trust === "revoked" || node.trust === "disconnected";
              return (
                <li
                  key={node.id}
                  data-node={node.name}
                  data-trust={node.trust}
                  className="flex flex-wrap items-center gap-3 py-3"
                >
                  <div className="min-w-56 flex-1 space-y-1">
                    <p className="text-sm">
                      {node.name}
                      <span className={`ml-2 text-xs ${bad ? "text-danger" : "text-muted"}`}>
                        {t(text)}
                      </span>
                    </p>
                    {ended ? null : (
                      <p className="text-xs text-muted">
                        {t("Huella")}: <Fingerprint keyId={node.keyId} />
                      </p>
                    )}
                    <p className="text-xs text-faint">
                      {[
                        node.software &&
                          [`Grafito ${node.software}`, t(besideHub(node.data, data.data) ?? "")]
                            .filter(Boolean)
                            .join(", "),
                        node.seenAt && t("Último contacto: {0}", { 0: when(node.seenAt) }),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    {ended || node.delegation.length === 0 ? null : (
                      <details className="text-xs text-muted">
                        <summary className="cursor-pointer">
                          {t("Delega {0} permisos", { 0: node.delegation.length })}
                        </summary>
                        <ul className="mt-1 list-disc pl-5">
                          {node.delegation.map((item) => (
                            <li key={item.capability}>
                              {t(CAPABILITY_LABEL[item.capability])}
                              {item.approval ? ` · ${t("con aprobación")}` : ""}
                              {item.limited ? ` · ${t("en algunas organizaciones")}` : ""}
                              {item.until ? ` · ${t("hasta {0}", { 0: when(item.until) })}` : ""}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </div>
                  {may.manage && node.trust === "enrolling" ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => decide(node.id, "active")}
                      className={PRIMARY}
                    >
                      {t("Aprobar")}
                    </button>
                  ) : null}
                  {node.trust === "active" && canAsk(node.askable) ? (
                    <button
                      type="button"
                      aria-expanded={managed === node.id}
                      onClick={() => setManaged(managed === node.id ? "" : node.id)}
                      className={PLAIN}
                    >
                      {t("Administrar")}
                    </button>
                  ) : null}
                  {may.manage && node.trust === "active" ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => decide(node.id, "suspended")}
                      className={PLAIN}
                    >
                      {t("Suspender")}
                    </button>
                  ) : null}
                  {may.manage &&
                  node.trust === "suspended" &&
                  node.suspendedBy === "hub" &&
                  node.reason !== "duplicate" ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => decide(node.id, "active")}
                      className={PLAIN}
                    >
                      {t("Reanudar")}
                    </button>
                  ) : null}
                  {ended || !may.manage ? null : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setRevoking(node)}
                      className={DANGER}
                    >
                      {node.trust === "enrolling" ? t("Rechazar") : t("Revocar")}
                    </button>
                  )}
                  {ended || !node.approvedBy || !may.view ? null : (
                    <button
                      type="button"
                      aria-expanded={shown === node.id}
                      onClick={() => setShown(shown === node.id ? "" : node.id)}
                      className={PLAIN}
                    >
                      {t("Detalles")}
                    </button>
                  )}
                  {managed === node.id && node.trust === "active" && canAsk(node.askable) ? (
                    <Remote node={node} permissions={data.permissions} run={run} />
                  ) : null}
                  {shown === node.id && !ended ? (
                    <div className="w-full space-y-4 rounded-md border border-line p-4">
                      <p className="text-xs text-faint">
                        {node.reportedAt
                          ? t("Según informó la instancia el {0}", { 0: when(node.reportedAt) })
                          : t("Todavía no hay informes.")}
                      </p>
                      {node.report ? (
                        <>
                          <ReportView report={node.report} delegated={node.delegation} />
                          <History id={node.id} />
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        {data.nodes.some((node) => node.trust === "enrolling") ? (
          <p className="text-sm text-muted">
            {t("Antes de aprobar, comprueba con el otro administrador que la huella es la misma.")}
          </p>
        ) : null}
      </Card>
      <FederatedProjects nodes={active} />
      {may.view ? (
        <Policies
          policies={data.policies}
          nodes={data.nodes}
          may={may.policies}
          busy={busy}
          run={run}
        />
      ) : null}
      {may.view ||
      data.nodes.some((node) => node.askable.includes("federation.updates.request")) ? (
        <UpdatesCard state={data} busy={busy} run={run} />
      ) : null}
      <Operations operations={data.operations} nodes={data.nodes} busy={busy} run={run} />
      {may.manage ? (
        <>
          <Operators operators={data.operators} nodes={active} busy={busy} run={run} />
          <Invitations state={data} busy={busy} run={run} />
          {data.introduced ? <Introductions state={data.introduced} busy={busy} run={run} /> : null}
          {data.people && data.self.keyId ? (
            <PeopleCard people={data.people} busy={busy} run={run} />
          ) : null}
          {data.self.keyId ? own : null}
        </>
      ) : null}
      {may.view ? (
        <Events
          events={data.events}
          days={data.days}
          busy={busy}
          run={may.manage ? run : undefined}
        />
      ) : null}
      {revoking ? (
        <Confirm
          title={t("Revocar «{0}»", { 0: revoking.name })}
          text={t("No podrá volver sin una invitación nueva. Sus datos no se tocan.")}
          action={t("Revocar")}
          onClose={() => setRevoking(null)}
          onConfirm={() => {
            decide(revoking.id, "revoked");
            setRevoking(null);
          }}
        />
      ) : null}
    </div>
  );
}

function Invitations({
  state,
  busy,
  run,
}: {
  state: State;
  busy: boolean;
  run: ReturnType<typeof useBoard<State>>["run"];
}) {
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState(state.address);
  const [hours, setHours] = useState(24);
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const invite = async (event: FormEvent) => {
    event.preventDefault();
    const made = await run(() => inviteNode({ data: { label, url, hours } }));
    if (!made || !("code" in made)) return;
    setCode(made.code);
    setCopied(false);
    setLabel("");
  };
  return (
    <Card title={t("Invitar una instancia")}>
      <form onSubmit={(event) => void invite(event)} className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm">
          {t("Nombre")}
          <input
            name="invite-label"
            value={label}
            maxLength={80}
            required
            onChange={(event) => setLabel(event.target.value)}
            className={FIELD}
          />
        </label>
        <label className="flex min-w-56 flex-1 flex-col gap-1 text-sm">
          {t("Dirección de este Hub")}
          <input
            name="invite-url"
            type="url"
            value={url}
            placeholder="https://"
            required
            onChange={(event) => setUrl(event.target.value)}
            className={FIELD}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("Vence en")}
          <select
            value={hours}
            onChange={(event) => setHours(Number(event.target.value))}
            className={FIELD}
          >
            <option value={1}>{t("1 hora")}</option>
            <option value={24}>{t("1 día")}</option>
            <option value={168}>{t("7 días")}</option>
          </select>
        </label>
        <button type="submit" disabled={busy || !state.self.keyId} className={PRIMARY}>
          {t("Crear código")}
        </button>
      </form>
      {code ? (
        <div className="space-y-2">
          <p className="text-sm">
            {t(
              "Envía este código al otro administrador por un medio seguro. No se vuelve a mostrar.",
            )}
          </p>
          <code
            data-ui="join-code"
            className="block rounded-md border border-line bg-inset p-3 font-mono text-xs break-all select-all"
          >
            {code}
          </code>
          <button
            type="button"
            onClick={() => void copyText(code).then(setCopied)}
            className={PLAIN}
          >
            {copied ? t("Copiado") : t("Copiar")}
          </button>
        </div>
      ) : null}
      {state.invites.length ? (
        <ul className="divide-y divide-line text-sm">
          {state.invites.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-3 py-2">
              <span className="min-w-0 flex-1">
                {item.label}
                <span className="ml-2 text-xs text-muted">
                  {t("Vence {0}", { 0: when(item.expiresAt) })}
                </span>
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(() => cancelInvite({ data: { id: item.id } }))}
                className={PLAIN}
              >
                {t("Cancelar invitación")}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}
