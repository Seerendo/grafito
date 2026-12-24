import { useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { CAPABILITIES, type Capability } from "@/domain/federation/capabilities";
import type { OperationName, OperationState } from "@/domain/federation/operations";
import type { Operator, ShownOperation } from "@/server/federation/asking";
import { cancelCommand, operatorCandidates, saveOperator } from "@/server/federation.functions";
import {
  CAPABILITY_LABEL,
  FIELD,
  OPERATION_LABEL,
  PLAIN,
  PRIMARY,
  type Result,
  STATE_LABEL,
  when,
} from "./board";
import { Card } from "./shared";

/** On the Hub: what was asked and how it went, and who may ask. */

type Run = (action: () => Promise<Result>) => Promise<unknown>;
type Named = { id: string; name: string };

const BAD: readonly OperationState[] = ["failed", "rejected", "expired", "unknown"];
const CANCELLABLE: readonly OperationState[] = [
  "pending",
  "dispatched",
  "acknowledged",
  "awaiting_approval",
];

export function Operations({
  operations,
  nodes,
  busy,
  run,
}: {
  operations: ShownOperation[];
  nodes: Named[];
  busy: boolean;
  run: Run;
}) {
  if (!operations.length) return null;
  const names = new Map(nodes.map((node) => [node.id, node.name]));
  return (
    <Card title={t("Operaciones")}>
      <ul data-ui="operations" className="max-h-96 divide-y divide-line overflow-y-auto text-sm">
        {operations.map((item) => (
          <li
            key={item.id}
            data-state={item.state}
            data-operation={item.operation}
            className="flex flex-wrap items-center gap-3 py-2"
          >
            <div className="min-w-56 flex-1">
              <p className="break-words">
                {t(OPERATION_LABEL[item.operation as OperationName] ?? item.operation)}
                {item.subject ? `: ${item.subject}` : ""}
                <span className="text-muted"> · {names.get(item.nodeId) ?? ""}</span>
              </p>
              <p className={`text-xs ${BAD.includes(item.state) ? "text-danger" : "text-muted"}`}>
                {t(STATE_LABEL[item.state])}
                {item.cancelling ? ` · ${t("cancelando")}` : ""}
                {item.message ? ` · ${t(item.message)}` : ""}
                {item.result?.mailed === false
                  ? ` · ${t("El acceso no se envió por correo: lo entrega quien administra la instancia.")}`
                  : ""}
              </p>
              <p className="text-xs text-faint">
                {item.actor} · {when(item.at)}
              </p>
            </div>
            {CANCELLABLE.includes(item.state) && !item.cancelling ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(() => cancelCommand({ data: { id: item.id } }))}
                className={PLAIN}
              >
                {t("Cancelar")}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}

const ALL = (Object.keys(CAPABILITIES) as Capability[]).filter((name) =>
  /\.(users|roles|organizations|workspaces|audit)\./.test(name),
);

export function Operators({
  operators,
  nodes,
  busy,
  run,
}: {
  operators: Operator[];
  nodes: Named[];
  busy: boolean;
  run: Run;
}) {
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<Named[]>([]);
  const [chosen, setChosen] = useState<{ userId: string; name: string; nodeId: string } | null>(
    null,
  );
  const [capabilities, setCapabilities] = useState<Capability[]>([]);
  useEffect(() => {
    let left = false;
    const timer = setTimeout(() => {
      if (query.trim())
        operatorCandidates({ data: { query } }).then(
          (found) => left || setPeople(found),
          () => undefined,
        );
      else setPeople([]);
    }, 300);
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [query]);
  const open = (userId: string, name: string, nodeId: string) => {
    const known = operators.find((item) => item.userId === userId && item.nodeId === nodeId);
    setCapabilities((known?.capabilities ?? []) as Capability[]);
    setChosen({ userId, name, nodeId });
    setQuery("");
  };
  const save = async () => {
    if (!chosen) return;
    const { userId, nodeId } = chosen;
    if (await run(() => saveOperator({ data: { userId, nodeId, capabilities } }))) setChosen(null);
  };
  if (!nodes.length) return null;
  const names = new Map(nodes.map((node) => [node.id, node.name]));
  return (
    <Card title={t("Operadores")}>
      <p className="text-sm text-muted">
        {t(
          "Quién puede consultar y dar órdenes a cada instancia. Su rol necesita además el permiso «Operar instancias». Los administradores del sistema no necesitan asignación.",
        )}
      </p>
      {operators.length ? (
        <ul data-ui="operators" className="divide-y divide-line text-sm">
          {operators.map((item) => (
            <li
              key={`${item.userId} ${item.nodeId}`}
              className="flex flex-wrap items-center gap-3 py-2"
            >
              <div className="min-w-56 flex-1">
                <p>
                  {item.name} <span className="text-muted">· {names.get(item.nodeId) ?? ""}</span>
                </p>
                <p className="text-xs text-muted">
                  {item.capabilities
                    .map((name) => t(CAPABILITY_LABEL[name as Capability]))
                    .join(" · ")}
                </p>
              </div>
              <button
                type="button"
                onClick={() => open(item.userId, item.name, item.nodeId)}
                className={PLAIN}
              >
                {t("Cambiar")}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {chosen ? (
        <div className="space-y-3 rounded-md border border-line p-4">
          <p className="text-sm font-medium">{chosen.name}</p>
          <label className="flex max-w-md flex-col gap-1 text-sm">
            {t("Instancia")}
            <select
              name="operator-node"
              value={chosen.nodeId}
              onChange={(event) => open(chosen.userId, chosen.name, event.target.value)}
              className={FIELD}
            >
              {nodes.map((node) => (
                <option key={node.id} value={node.id}>
                  {node.name}
                </option>
              ))}
            </select>
          </label>
          <div className="grid gap-x-4 sm:grid-cols-2">
            {ALL.map((name) => (
              <label key={name} className="flex min-h-11 items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  name={`operator:${name}`}
                  checked={capabilities.includes(name)}
                  onChange={(event) =>
                    setCapabilities((before) =>
                      event.target.checked
                        ? [...before, name]
                        : before.filter((item) => item !== name),
                    )
                  }
                  className="size-4"
                />
                {t(CAPABILITY_LABEL[name])}
              </label>
            ))}
          </div>
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => void save()} className={PRIMARY}>
              {t("Guardar")}
            </button>
            <button type="button" onClick={() => setChosen(null)} className={PLAIN}>
              {t("Cancelar")}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <input
            name="operator-search"
            type="search"
            value={query}
            maxLength={120}
            aria-label={t("Buscar a una persona")}
            placeholder={t("Buscar a una persona")}
            onChange={(event) => setQuery(event.target.value)}
            className={FIELD}
          />
          {query.trim() && people.length ? (
            <ul className="divide-y divide-line text-sm">
              {people.map((person) => (
                <li key={person.id}>
                  <button
                    type="button"
                    onClick={() => open(person.id, person.name, nodes[0]!.id)}
                    className="min-h-11 w-full px-2 text-left hover:bg-elevated"
                  >
                    {person.name}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
    </Card>
  );
}
