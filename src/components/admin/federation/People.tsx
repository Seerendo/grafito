import { useState, type FormEvent } from "react";
import { intl, t } from "@/app/i18n";
import {
  decideGuest,
  introduceInstances,
  savePeer,
  turnPeople,
} from "@/server/federation.functions";
import type { hubState, nodeState } from "@/server/federation.functions";
import { DANGER, FIELD, PLAIN, PRIMARY, type Result } from "./board";
import { Card, Confirm, Fingerprint } from "./shared";

/**
 * People of other instances: on the Hub, which ones it introduces to each other; on each
 * instance, from which of them they may come, to which ones ours may go, and who came.
 */

type HubState = Extract<Awaited<ReturnType<typeof hubState>>, { ok: true }>;
type People = Extract<Awaited<ReturnType<typeof nodeState>>, { ok: true }>["people"];
type Peer = People["peers"][number];
type Guest = People["guests"][number];
type Run = (action: () => Promise<Result>) => Promise<unknown>;

export function Introductions({
  state,
  busy,
  run,
}: {
  state: NonNullable<HubState["introduced"]>;
  busy: boolean;
  run: Run;
}) {
  const [one, setOne] = useState("");
  const [other, setOther] = useState("");
  const [separating, setSeparating] = useState<(typeof state.pairs)[number] | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(() => introduceInstances({ data: { one, other, introduced: true } })).then(() =>
      setOther(""),
    );
  };
  return (
    <Card title={t("Presentaciones")}>
      <p className="text-sm text-muted">
        {t(
          "Dos instancias presentadas pueden dejar que la gente de una entre en la otra. Lo aceptan sus administradores; el Hub no ve quién entra.",
        )}
      </p>
      {state.pairs.length ? (
        <ul className="divide-y divide-line text-sm">
          {state.pairs.map((pair) => (
            <li
              key={pair.a + pair.b}
              data-ui="introduction"
              className="flex flex-wrap items-center gap-3 py-2"
            >
              <span className="min-w-0 flex-1 break-words">
                {pair.aName} ↔ {pair.bName}
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => setSeparating(pair)}
                className={PLAIN}
              >
                {t("Quitar")}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {state.instances.length < 2 ? (
        <p className="text-sm text-muted">
          {t("Hacen falta dos instancias que hayan activado las personas de otras instancias.")}
        </p>
      ) : (
        <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
          {(
            [
              ["introduce-one", t("Una instancia"), one, setOne, other],
              ["introduce-other", t("La otra"), other, setOther, one],
            ] as const
          ).map(([name, label, value, set, taken]) => (
            <label key={name} className="flex min-w-48 flex-1 flex-col gap-1 text-sm">
              {label}
              <select
                name={name}
                value={value}
                required
                onChange={(event) => set(event.target.value)}
                className={FIELD}
              >
                <option value="">{t("Elegir…")}</option>
                {state.instances
                  .filter((item) => item.id !== taken)
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
              </select>
            </label>
          ))}
          <button type="submit" disabled={busy} className={PRIMARY}>
            {t("Presentar")}
          </button>
        </form>
      )}
      {separating ? (
        <Confirm
          title={t("Quitar la presentación")}
          text={t("Quien esté de visita en la otra instancia sale en el próximo contacto.")}
          action={t("Quitar")}
          onClose={() => setSeparating(null)}
          onConfirm={() => {
            const { a, b } = separating;
            setSeparating(null);
            void run(() => introduceInstances({ data: { one: a, other: b, introduced: false } }));
          }}
        />
      ) : null}
    </Card>
  );
}

export function PeopleCard({ people, busy, run }: { people: People; busy: boolean; run: Run }) {
  const [stopping, setStopping] = useState(false);
  const waiting = people.guests.filter((guest) => guest.state === "waiting");
  const known = people.guests.filter((guest) => guest.state !== "waiting");
  const from = new Map(people.peers.map((peer) => [peer.id, peer.name]));
  return (
    <Card title={t("Personas de otras instancias")}>
      <label className="flex min-h-11 items-center gap-3 text-sm">
        <input
          type="checkbox"
          name="people-on"
          checked={people.on}
          disabled={busy}
          onChange={(event) =>
            event.target.checked
              ? void run(() => turnPeople({ data: { on: true } }))
              : setStopping(true)
          }
          className="size-4"
        />
        {t("Dejar que el Hub presente esta instancia a otras")}
      </label>
      {people.on ? (
        people.peers.length ? (
          <ul className="divide-y divide-line">
            {people.peers.map((peer) => (
              <PeerItem
                // What is saved is what the form starts from.
                key={
                  peer.id +
                  peer.keyId +
                  peer.outgoing +
                  peer.incoming +
                  peer.approval +
                  peer.secondFactor +
                  peer.agents
                }
                peer={peer}
                receives={people.receives}
                busy={busy}
                run={run}
              />
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">
            {t("El administrador del Hub todavía no ha presentado a ninguna.")}
          </p>
        )
      ) : null}
      {waiting.length ? (
        <Guests title={t("Esperan entrar")} guests={waiting} from={from} busy={busy} run={run} />
      ) : null}
      {known.length ? (
        <Guests title={t("Han entrado aquí")} guests={known} from={from} busy={busy} run={run} />
      ) : null}
      {stopping ? (
        <Confirm
          title={t("Dejar las otras instancias")}
          text={t(
            "Quien esté aquí de visita sale ahora, y los nuestros salen de las otras. Lo que hicieron se queda.",
          )}
          action={t("Dejar")}
          onClose={() => setStopping(false)}
          onConfirm={() => {
            setStopping(false);
            void run(() => turnPeople({ data: { on: false } }));
          }}
        />
      ) : null}
    </Card>
  );
}

function PeerItem({
  peer,
  receives,
  busy,
  run,
}: {
  peer: Peer;
  receives: boolean;
  busy: boolean;
  run: Run;
}) {
  const [outgoing, setOutgoing] = useState(peer.outgoing);
  const [incoming, setIncoming] = useState(peer.incoming);
  const [approval, setApproval] = useState(peer.approval);
  const [secondFactor, setSecondFactor] = useState(peer.secondFactor);
  const [agents, setAgents] = useState(peer.agents);
  const accepted = peer.outgoing || peer.incoming;
  const trouble = !peer.introduced
    ? "El Hub ya no la presenta: nadie entra."
    : peer.keyChanged && accepted
      ? "Su clave cambió y no viene de la anterior: nadie entra hasta que compares la huella y guardes."
      : peer.stale
        ? "Sin noticias del Hub desde hace un día: nadie entra."
        : "";
  const box = (
    name: string,
    label: string,
    checked: boolean,
    set: (value: boolean) => void,
    inner = false,
  ) => (
    <label className={`flex min-h-11 items-center gap-3 text-sm ${inner ? "pl-7" : ""}`}>
      <input
        type="checkbox"
        name={name}
        checked={checked}
        onChange={(event) => set(event.target.checked)}
        className="size-4"
      />
      {label}
    </label>
  );
  const save = () =>
    void run(() =>
      savePeer({
        data: {
          id: peer.id,
          keyId: peer.keyId,
          outgoing,
          incoming,
          approval,
          secondFactor,
          agents,
        },
      }),
    );
  return (
    <li data-peer={peer.name} className="space-y-1 py-3">
      <p className="text-sm">
        {peer.name}
        <span className="ml-2 text-xs break-all text-muted">{peer.url}</span>
      </p>
      <p className="text-xs text-muted">
        {t("Huella")}: <Fingerprint keyId={peer.keyId} />
      </p>
      {peer.shared ? (
        <p className="text-xs text-muted">
          {peer.shared === 1
            ? t("1 elemento compartido con su gente")
            : t("{0} elementos compartidos con su gente", { 0: String(peer.shared) })}
        </p>
      ) : null}
      {trouble ? <p className="text-sm text-danger">{t(trouble)}</p> : null}
      {accepted && !peer.keyChanged ? null : (
        <p className="text-sm text-muted">
          {t("Antes de aceptar, comprueba con el otro administrador que la huella es la misma.")}
        </p>
      )}
      {box("outgoing", t("Los nuestros pueden entrar allí"), outgoing, setOutgoing)}
      {receives ? (
        <>
          {box("incoming", t("Los suyos pueden entrar aquí"), incoming, setIncoming)}
          {incoming
            ? box("approval", t("Aprobar a cada persona nueva"), approval, setApproval, true)
            : null}
          {incoming
            ? box(
                "second-factor",
                t("Pedir el segundo factor"),
                secondFactor,
                setSecondFactor,
                true,
              )
            : null}
          {incoming ? box("agents", t("Permitir asistentes (MCP)"), agents, setAgents, true) : null}
          {incoming && agents ? (
            <p className="pl-14 text-xs text-muted">
              {t(
                "Solo leen, y solo los niveles que permiten a la vez «Agentes (MCP)» y «Otras instancias». Lo que leen llega a la empresa del asistente que use cada persona.",
              )}
            </p>
          ) : null}
          {peer.keys ? (
            <p data-ui="agent-keys-count" className="pl-14 text-xs text-muted">
              {peer.keys === 1 ? t("1 clave") : t("{0} claves", { 0: peer.keys })}
              {" · "}
              {peer.keyUsedAt
                ? t("último uso: {0}", { 0: new Date(peer.keyUsedAt).toLocaleString(intl()) })
                : t("sin usar")}
            </p>
          ) : null}
          {incoming ? (
            <p className="pl-7 text-xs text-muted">
              {t("Lo que pueden hacer está en Roles, en «Personas de {0}».", { 0: peer.name })}
            </p>
          ) : null}
        </>
      ) : null}
      <button type="button" disabled={busy} onClick={save} className={PLAIN}>
        {accepted ? t("Guardar") : t("Aceptar")}
      </button>
    </li>
  );
}

function Guests({
  title,
  guests,
  from,
  busy,
  run,
}: {
  title: string;
  guests: Guest[];
  from: Map<string, string>;
  busy: boolean;
  run: Run;
}) {
  const decide = (id: string, to: "admitted" | "closed") =>
    void run(() => decideGuest({ data: { id, to } }));
  return (
    <div>
      <h3 className="text-sm font-medium">{title}</h3>
      <ul className="divide-y divide-line text-sm">
        {guests.map((guest) => (
          <li
            key={guest.id}
            data-guest={guest.name}
            data-state={guest.state}
            className="flex flex-wrap items-center gap-3 py-2"
          >
            <span className="min-w-0 flex-1 break-words">
              {guest.name}
              <span className="ml-2 text-xs text-muted">
                {[
                  // The name may be of before: the one of its instance today.
                  from.has(guest.instanceId) && !guest.name.endsWith(from.get(guest.instanceId)!)
                    ? from.get(guest.instanceId)
                    : "",
                  guest.here ? t("Dentro ahora") : "",
                  guest.state === "closed" ? t("Cerrada") : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
            {guest.state === "admitted" ? null : (
              <button
                type="button"
                disabled={busy}
                onClick={() => decide(guest.id, "admitted")}
                className={PLAIN}
              >
                {guest.state === "waiting" ? t("Aprobar") : t("Volver a admitir")}
              </button>
            )}
            {guest.state === "closed" ? null : (
              <button
                type="button"
                disabled={busy}
                onClick={() => decide(guest.id, "closed")}
                className={DANGER}
              >
                {guest.state === "waiting" ? t("Rechazar") : t("Cerrar")}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
