import { useState } from "react";
import { t } from "@/app/i18n";
import type { ShownReceived, ShownRule } from "@/server/federation/received";
import { askException, decideRule } from "@/server/federation.functions";
import { FIELD, PLAIN, PRIMARY, type Result, when } from "./board";
import { nowText, ruleLabel, ruleState, valueText } from "./rules";
import { Card } from "./shared";

type Run = (action: () => Promise<Result>) => Promise<unknown>;

/** On a node: what the policies of the Hub ask for, and what is decided here about each rule. */
export function ReceivedPolicies({
  policies,
  busy,
  run,
}: {
  policies: ShownReceived[];
  busy: boolean;
  run: Run;
}) {
  if (!policies.length) return null;
  return (
    <Card title={t("Políticas del Hub")}>
      <p className="text-sm text-muted">
        {t(
          "Tus ajustes no se tocan: cuenta lo más estricto de los dos. Si rechazas una regla o el Hub la retira, vuelve a contar lo tuyo.",
        )}
      </p>
      <ul data-ui="received-policies" className="space-y-4">
        {policies.map((policy) => (
          <li key={policy.id} data-policy={policy.name} className="text-sm">
            <p className="font-medium break-words">
              {policy.name}
              <span className="ml-2 text-xs font-normal text-muted">
                {t("Versión {0}", { 0: policy.version })} ·{" "}
                {t("Desde {0}", { 0: when(policy.startsAt) })}
              </span>
            </p>
            <ul className="divide-y divide-line">
              {policy.rules.map((rule) => (
                <Rule key={rule.rule} policy={policy} item={rule} busy={busy} run={run} />
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Rule({
  policy,
  item,
  busy,
  run,
}: {
  policy: ShownReceived;
  item: ShownRule;
  busy: boolean;
  run: Run;
}) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const about = { id: policy.id, version: policy.version, rule: item.rule };
  const exception = policy.exceptions.find((one) => one.rule === item.rule);
  const missing = item.state === "pending" || item.state === "non_compliant";
  const decide = (accept: boolean) => void run(() => decideRule({ data: { ...about, accept } }));
  const ask = (text: string | null) =>
    run(() => askException({ data: { ...about, reason: text } }));
  return (
    <li data-rule={item.rule} data-state={item.state} className="space-y-2 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-56 flex-1">
          <p className="break-words">
            {[ruleLabel(item.rule), valueText(item.rule, item.value)].filter(Boolean).join(": ")}
          </p>
          <p className={`text-xs ${item.state === "non_compliant" ? "text-danger" : "text-muted"}`}>
            {[
              item.declined ? t("No se cumple: rechazada aquí") : t(ruleState(item)),
              nowText(item.rule, item.now),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {exception ? (
            <p className="text-xs text-muted">
              {exception.state === "asked"
                ? t("Excepción pedida")
                : exception.state === "approved" && exception.until
                  ? t("Excepción aprobada hasta {0}", { 0: when(exception.until) })
                  : t("Excepción rechazada por el Hub")}
            </p>
          ) : null}
        </div>
        {item.applies && missing ? (
          <button type="button" disabled={busy} onClick={() => decide(true)} className={PRIMARY}>
            {t("Aceptar")}
          </button>
        ) : null}
        {item.applies && (item.applied || (missing && !item.declined)) ? (
          <button type="button" disabled={busy} onClick={() => decide(false)} className={PLAIN}>
            {t("Rechazar")}
          </button>
        ) : null}
        {exception ? (
          <button type="button" disabled={busy} onClick={() => void ask(null)} className={PLAIN}>
            {t("Quitar la excepción")}
          </button>
        ) : (missing || item.applied) && !asking ? (
          <button type="button" onClick={() => setAsking(true)} className={PLAIN}>
            {t("Pedir una excepción")}
          </button>
        ) : null}
      </div>
      {asking && !exception ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void ask(reason).then((done) => {
              if (done) setAsking(false);
            });
          }}
          className="flex flex-wrap items-end gap-3"
        >
          <label className="flex min-w-56 flex-1 flex-col gap-1">
            {t("Motivo, que verá el Hub")}
            <input
              name="exception-reason"
              value={reason}
              maxLength={300}
              required
              onChange={(event) => setReason(event.target.value)}
              className={FIELD}
            />
          </label>
          <button type="submit" disabled={busy} className={PRIMARY}>
            {t("Pedir")}
          </button>
          <button type="button" onClick={() => setAsking(false)} className={PLAIN}>
            {t("Cancelar")}
          </button>
        </form>
      ) : null}
    </li>
  );
}
