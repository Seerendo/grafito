import { useState } from "react";
import { t } from "@/app/i18n";
import type { Received } from "@/server/federation/inbox";
import { decideReceived } from "@/server/federation.functions";
import {
  DANGER,
  OPERATION_LABEL,
  PRIMARY,
  type Result,
  STATE_LABEL,
  tomorrowNight,
  when,
} from "./board";
import { Card } from "./shared";
import { WhenField } from "./Updates";

/** On a node: what the Hub asked for, first what waits for somebody here to say yes. */
export function Inbox({
  received,
  hub,
  busy,
  run,
}: {
  received: Received[];
  hub: string;
  busy: boolean;
  run: (action: () => Promise<Result>) => Promise<unknown>;
}) {
  /** For an update, whoever approves it says when. */
  const [day, setDay] = useState(tomorrowNight);
  const waiting = received.filter((item) => item.described);
  const rest = received.filter((item) => !item.described);
  if (!received.length) return null;
  const decide = (id: string, approve: boolean, at: number | null = null) =>
    void run(() => decideReceived({ data: { id, approve, at } }));
  return (
    <Card title={t("Órdenes del Hub")}>
      {waiting.length ? (
        <ul data-ui="to-approve" className="space-y-3">
          {waiting.map((item) => (
            <li
              key={item.id}
              data-operation={item.operation}
              className="space-y-3 rounded-md border border-line p-4 text-sm"
            >
              <div>
                <p className="font-medium break-words">
                  {t(OPERATION_LABEL[item.operation])}: {item.described!.subject}
                </p>
                <p className="text-xs text-muted">
                  {t("Lo pide {0}, de {1}", { 0: item.actor, 1: hub })}
                  {item.secondFactor ? "" : ` · ${t("sin segundo factor")}`} ·{" "}
                  {t("Vence {0}", { 0: when(item.expiresAt) })}
                </p>
              </div>
              <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr]">
                {item.described!.changes.map((change, index) => (
                  <div key={index} className="contents">
                    <dt className="text-muted">{t(change.what)}</dt>
                    <dd className="break-words">
                      {change.before === null ? null : (
                        <del className="text-danger">{value(change.what, change.before)}</del>
                      )}
                      {change.before !== null && change.after !== null ? " → " : null}
                      {change.after === null ? null : (
                        <ins className="no-underline">{value(change.what, change.after)}</ins>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
              {item.operation === "updates.request" ? (
                <WhenField value={day} onChange={setDay} />
              ) : null}
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={busy || (item.operation === "updates.request" && !day)}
                  onClick={() =>
                    decide(
                      item.id,
                      true,
                      item.operation === "updates.request" ? +new Date(day) : null,
                    )
                  }
                  className={PRIMARY}
                >
                  {t("Aprobar")}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => decide(item.id, false)}
                  className={DANGER}
                >
                  {t("Rechazar")}
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {rest.length ? (
        <ul data-ui="received" className="max-h-64 divide-y divide-line overflow-y-auto text-sm">
          {rest.map((item) => (
            <li key={item.id} data-state={item.state} className="py-2">
              {t(OPERATION_LABEL[item.operation])}
              <span className="text-muted">
                {" · "}
                {t(STATE_LABEL[item.state])}
                {item.decidedBy ? ` · ${item.decidedBy}` : ""}
              </span>
              <span className="block text-xs text-faint">
                {item.actor} · {when(item.at)}
              </span>
              {item.result?.mailed === false ? (
                <span className="block text-xs">
                  {t("El correo de acceso no salió: reenvíalo desde Usuarios.")}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}

/** Words of the interface and dates; the rest is of the installation, and shown as it is. */
const value = (what: string, text: string) =>
  (what === "Espacio" && text === "Sin límite") || what === "Urgente"
    ? t(text)
    : what === "Antes del"
      ? when(Number(text))
      : text || "—";
