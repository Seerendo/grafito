import { useState } from "react";
import { t } from "@/app/i18n";
import { PLAIN, showTime } from "@/app/projects/look";
import { CLOCK_NAME } from "@/app/projects/desk";
import { showMinutes, tried } from "@/app/projects/work";
import { Sure } from "@/components/chat/Sure";
import { deskRequesterErase } from "@/server/desk.functions";
import type { ReadClock, Ticket } from "@/server/desk/tickets";
import { Section } from "../work/PackageParts";

const CHANNEL: Record<Ticket["channel"], string> = {
  mail: "Por correo",
  portal: "Por el portal",
  agent: "Lo apuntó alguien del proyecto",
};
const MAIL: Record<string, string> = {
  ack: "Aviso de recibido",
  reply: "Respuesta",
  survey: "Aviso de cierre",
};
const OUTCOME: Record<string, string> = {
  waiting: "por enviar",
  sent: "enviado",
  failed: "no se envió",
};

/** How a clock stands: what it took, when its time is over, or why it does not run. */
function sayClock(clock: ReadClock): string {
  const [used, target] = [showMinutes(clock.used), showMinutes(clock.target)];
  if (clock.blind) return t("sin calendario que diga qué horas se trabajan");
  if (clock.state === "ended")
    return clock.late
      ? t("tardó {0}, fuera del plazo de {1}", { 0: used, 1: target })
      : t("{0} de {1}, a tiempo", { 0: used, 1: target });
  if (clock.late) return t("fuera del plazo de {0}", { 0: target });
  if (clock.state === "paused") return t("en pausa, {0} de {1}", { 0: used, 1: target });
  return clock.dueAt
    ? t("hasta {0}", { 0: showTime(clock.dueAt) })
    : t("{0} de {1}", { 0: used, 1: target });
}

/** Who asks for a ticket, through where, and the mails they were sent. */
export function Requester({
  ticket,
  projectId,
  manages,
  onChange,
}: {
  ticket: Ticket;
  projectId: string;
  manages: boolean;
  onChange: () => void;
}) {
  const [erasing, setErasing] = useState(false);
  return (
    <Section
      title={t("Quién lo pide")}
      action={
        manages && !ticket.erased ? (
          <button type="button" onClick={() => setErasing(true)} className={PLAIN}>
            {t("Borrar sus datos")}
          </button>
        ) : null
      }
    >
      <div
        data-ui="requester"
        className="grid gap-2 rounded-xl border border-line bg-surface p-4 text-sm"
      >
        <p className="[overflow-wrap:anywhere]">
          {ticket.erased ? (
            <span className="text-muted">{t("Sus datos se borraron.")}</span>
          ) : (
            <>
              <span className="font-medium">{ticket.requester || ticket.email}</span>
              {ticket.requester ? <span className="ml-2 text-muted">{ticket.email}</span> : null}
            </>
          )}
        </p>
        <p className="text-xs text-muted">
          {[
            t(CHANNEL[ticket.channel]),
            ticket.queue,
            showTime(ticket.openedAt),
            ticket.firstReplyAt
              ? t("Primera respuesta: {0}", { 0: showTime(ticket.firstReplyAt) })
              : t("Sin responder"),
          ].join(" · ")}
        </p>
        {ticket.clocks.length ? (
          <ul aria-label={t("Plazos")} className="grid gap-1">
            {ticket.clocks.map((clock) => (
              <li key={clock.kind} className={clock.late ? "text-danger" : ""}>
                {t(CLOCK_NAME[clock.kind])}: {sayClock(clock)}
              </li>
            ))}
          </ul>
        ) : null}
        {!ticket.verified && ticket.channel === "mail" ? (
          <p role="note" className="text-danger">
            {t(
              "No se ha comprobado que quien escribe sea esa dirección: no le des datos que no deba tener.",
            )}
          </p>
        ) : null}
        {ticket.rating ? (
          <p className="[overflow-wrap:anywhere]">
            {t("Valoración: {0} de 5", { 0: ticket.rating })}
            {ticket.ratingNote ? (
              <span className="block text-muted">{ticket.ratingNote}</span>
            ) : null}
          </p>
        ) : null}
        {ticket.mails.length ? (
          <ul aria-label={t("Correos")} className="grid gap-1 text-xs text-muted">
            {ticket.mails.map((mail) => (
              <li
                key={`${mail.at} ${mail.kind}`}
                className={mail.outcome === "failed" ? "text-danger" : ""}
              >
                {[
                  t(MAIL[mail.kind] ?? mail.kind),
                  t(OUTCOME[mail.outcome] ?? mail.outcome),
                  showTime(mail.at),
                  mail.reason ? t(mail.reason) : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {erasing ? (
        <Sure
          title={t("¿Borrar los datos de esta persona?")}
          text={t(
            "Se van para siempre su nombre y su correo de todos sus tickets de este proyecto, y dejan de valer sus enlaces. Lo que escribió en ellos se queda.",
          )}
          action={t("Borrar sus datos")}
          onClose={() => setErasing(false)}
          onYes={async () => {
            const done = await tried(
              deskRequesterErase({ data: { projectId, requesterId: ticket.requesterId } }),
            );
            setErasing(false);
            if (done) onChange();
          }}
        />
      ) : null}
    </Section>
  );
}
