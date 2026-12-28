import { useState, type FormEvent, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import { fingerprint } from "@/domain/federation/join-code";
import type { ShownEvent } from "@/server/federation/events";
import { renameInstance, saveKeptDays } from "@/server/federation.functions";
import { DANGER, FIELD, OPERATION_LABEL, PLAIN, type Result, when } from "./board";

/** Pieces of the two screens of the federation (HubBoard and NodeBoard). */

export function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-4 rounded-lg border border-line bg-surface p-4">
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export function Failure({ text }: { text: string }) {
  return text ? (
    <p role="alert" className="text-sm text-danger">
      {t(text)}
    </p>
  ) : null;
}

export function Fingerprint({ keyId }: { keyId: string }) {
  return (
    <code data-ui="fingerprint" className="font-mono text-xs break-words select-all">
      {fingerprint(keyId)}
    </code>
  );
}

/** The name the others see and the fingerprint they compare. */
export function SelfCard({
  self,
  busy,
  run,
  onRotate,
  missing = "La clave de esta instancia no está en este servidor. Si restauraste una copia de seguridad, hay que vincularla otra vez.",
}: {
  self: { name: string; keyId: string | null };
  busy: boolean;
  run: (action: () => Promise<Result>) => Promise<unknown>;
  onRotate?: () => void;
  /** What to do when its key is not here. */
  missing?: string;
}) {
  const [name, setName] = useState(self.name);
  const save = (event: FormEvent) => {
    event.preventDefault();
    void run(() => renameInstance({ data: { name } }));
  };
  return (
    <Card title={t("Esta instancia")}>
      <form onSubmit={save} className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-56 flex-1 flex-col gap-1 text-sm">
          {t("Nombre que ven las demás")}
          <input
            name="instance-name"
            value={name}
            maxLength={80}
            required
            onChange={(event) => setName(event.target.value)}
            className={FIELD}
          />
        </label>
        <button type="submit" disabled={busy || name.trim() === self.name} className={PLAIN}>
          {t("Guardar")}
        </button>
      </form>
      {self.keyId ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 text-sm text-muted">
            {t("Huella")}: <Fingerprint keyId={self.keyId} />
          </p>
          {onRotate ? (
            <button type="button" disabled={busy} onClick={onRotate} className={PLAIN}>
              {t("Cambiar la clave")}
            </button>
          ) : null}
        </div>
      ) : (
        <p role="alert" className="text-sm text-danger">
          {t(missing)}
        </p>
      )}
    </Card>
  );
}

export function Confirm({
  title,
  text,
  action,
  onClose,
  onConfirm,
}: {
  title: string;
  text: string;
  action: string;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Modal title={title} onClose={onClose}>
      <p className="text-sm text-muted">{text}</p>
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" onClick={onClose} className={PLAIN}>
          {t("Cancelar")}
        </button>
        <button type="button" onClick={onConfirm} className={DANGER}>
          {action}
        </button>
      </div>
    </Modal>
  );
}

const OPERATION: Record<string, string> = {
  "identity.create": "Identidad creada",
  "identity.key": "Clave cambiada",
  "invite.create": "Invitación creada",
  "invite.cancel": "Invitación cancelada",
  "trust.enroll": "Solicitud de vinculación",
  "trust.active": "Instancia activa",
  "trust.suspended": "Instancia suspendida",
  "trust.revoked": "Instancia revocada",
  "trust.disconnected": "Instancia desvinculada",
  "trust.duplicate": "Posible copia de una instancia: suspendida",
  "trust.key": "Una instancia cambió su clave",
  "link.join": "Vinculación con el Hub",
  "link.leave": "Desvinculación del Hub",
  "link.pause": "Hub suspendido aquí",
  "link.resume": "Hub reanudado aquí",
  "link.delegation": "Delegación cambiada",
  "link.key": "Cambio de clave pedido",
  "link.active": "El Hub aprobó esta instancia",
  "link.suspended": "El Hub suspendió esta instancia",
  "link.revoked": "El Hub revocó esta instancia",
  "link.hubkey": "El Hub cambió su clave",
  "hub.restored": "El Hub volvió desde una copia",
  "hub.recovery": "Código de recuperación creado",
  "hub.recover": "Hub recuperado con su código",
  "operator.set": "Cambio de quién puede pedir",
  "operation.cancel": "Orden cancelada",
  "inbox.approve": "Orden del Hub aprobada",
  "inbox.decline": "Orden del Hub rechazada",
  "policy.publish": "Política publicada",
  "policy.delete": "Política eliminada",
  "policy.assign": "Política asignada",
  "policy.withdraw": "Política retirada a una instancia",
  "policy.except": "Excepción aprobada",
  "policy.refuse": "Excepción rechazada",
  "policy.receive": "Política recibida",
  "policy.gone": "El Hub retiró una política",
  "policy.accept": "Regla aceptada",
  "policy.decline": "Regla rechazada",
  "policy.ask": "Excepción pedida",
  "policy.unask": "Excepción quitada",
  "policy.apply": "Ajustes según las políticas",
  "policy.keep": "Las políticas quedan como ajustes propios",
  "update.look": "Búsqueda de versiones nuevas",
  "update.move": "Cambio del día de la actualización",
  "update.drop": "Actualización quitada del plan",
  "update.done": "Actualización hecha",
  "people.on": "Personas de otras instancias, activadas",
  "people.off": "Personas de otras instancias, desactivadas",
  "people.introduce": "Instancias presentadas",
  "people.separate": "Presentación retirada",
  "people.accept": "Cambio de quién puede entrar de otra instancia",
  "people.key": "Otra instancia cambió su clave",
  "people.go": "Alguien fue a otra instancia",
  "people.enter": "Entrada desde otra instancia",
  "people.wait": "Alguien de otra instancia espera entrar",
  "people.admit": "Persona de otra instancia aprobada",
  "people.close": "Persona de otra instancia cerrada",
  "people.ended": "Otra instancia terminó una visita",
  "offer.send": "Algo compartido con otra instancia",
  "search.pass": "Alguien buscó en otra instancia",
  "search.answer": "Alguien de otra instancia buscó aquí",
  "news.pass": "Alguien escucha los avisos de otra instancia",
  "news.answer": "Alguien de otra instancia escucha los avisos de aquí",
  "invite.send": "Invitación a conversar enviada a otra instancia",
  "invite.take": "Alguien de otra instancia aceptó una invitación a conversar",
  "invite.withdraw": "Retirada una invitación a conversar",
  "calendar.pass": "Alguien ve aquí sus calendarios de otra instancia",
  "calendar.answer": "Alguien de otra instancia ve desde allí los calendarios de aquí",
  "calendar.send": "Calendario compartido con otra instancia",
  "calendar.take": "Alguien de otra instancia recogió un calendario compartido",
  "calendar.withdraw": "Retirado un calendario compartido con otra instancia",
  "projects.shown": "Cambió lo que un proyecto muestra al Hub",
  "work.pass": "Alguien ve aquí paquetes de otra instancia",
  "work.answer": "Alguien de otra instancia ve desde allí paquetes de aquí",
  "agents.key": "Alguien de otra instancia creó una clave para su asistente",
  "agents.revoke": "Alguien de otra instancia revocó la clave de su asistente",
  "offer.take": "Alguien de otra instancia recogió lo compartido",
  "offer.withdraw": "Retirado algo compartido con otra instancia",
  "offer.receive": "Otra instancia comparte algo con alguien de aquí",
  "offer.gone": "Otra instancia retiró algo compartido",
  ...OPERATION_LABEL,
};

export function Events({
  events,
  days,
  busy,
  run,
}: {
  events: ShownEvent[];
  days: number;
  busy: boolean;
  /** Without it, how long it is kept is not for this person. */
  run?: (action: () => Promise<Result>) => Promise<unknown>;
}) {
  const [kept, setKept] = useState(String(days));
  const save = (event: FormEvent) => {
    event.preventDefault();
    void run?.(() => saveKeptDays({ data: { days: Number(kept) } }));
  };
  return (
    <Card title={t("Actividad")}>
      <ul data-ui="federation-events" className="divide-y divide-line text-sm">
        {events.map((event) => (
          <li key={event.id} className="flex flex-wrap justify-between gap-x-4 py-2">
            <span className={event.outcome === "ok" ? "" : "text-danger"}>
              {t(OPERATION[event.operation] ?? event.operation)}
              {event.outcome === "denied" && event.operation !== "trust.duplicate"
                ? ` · ${t("rechazada")}`
                : event.outcome === "error"
                  ? ` · ${t("falló")}`
                  : ""}
              {event.actor ? <span className="text-muted"> · {event.actor}</span> : null}
            </span>
            <time className="text-xs text-faint">{when(event.at)}</time>
          </li>
        ))}
      </ul>
      {run ? (
        <form onSubmit={save} className="flex flex-wrap items-end gap-3 border-t border-line pt-4">
          <label className="flex flex-col gap-1 text-sm">
            {t("Días que se guarda")}
            <input
              name="kept-days"
              type="number"
              min={7}
              max={3650}
              required
              value={kept}
              onChange={(event) => setKept(event.target.value)}
              className={FIELD}
            />
          </label>
          <button type="submit" disabled={busy || kept === String(days)} className={PLAIN}>
            {t("Guardar")}
          </button>
        </form>
      ) : null}
    </Card>
  );
}
