import { useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { ACTION_LABEL, ACTIONS, alwaysClosed, LEVEL_LABEL, LEVELS } from "@/domain/classification";
import { type Capability, takesPolicies } from "@/domain/federation/capabilities";
import {
  overall,
  RULE_NAMES,
  RULES,
  type RuleName,
  type RuleValue,
  type Values,
} from "@/domain/federation/policies";
import { SESSION_PRESETS } from "@/domain/session";
import type { ShownAssignment, ShownPolicy } from "@/server/federation/policies";
import {
  assignPolicy,
  decideException,
  deletePolicy,
  publishPolicy,
} from "@/server/federation.functions";
import { DANGER, FIELD, PLAIN, PRIMARY, type Result, when } from "./board";
import { nowText, POLICY_STATE, RULE_LABEL, ruleLabel, ruleState, valueText } from "./rules";
import { Card, Confirm } from "./shared";

/** On the Hub: the policies, who has each one and how it stands there. */

type Run = (action: () => Promise<Result>) => Promise<unknown>;
type Node = { id: string; name: string; trust: string; delegation: { capability: Capability }[] };
type Draft = { id: string | null; name: string; rules: Values };

const DAY = 86_400_000;

export function Policies({
  policies,
  nodes,
  may,
  busy,
  run,
}: {
  policies: ShownPolicy[];
  nodes: Node[];
  may: boolean;
  busy: boolean;
  run: Run;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [open, setOpen] = useState("");
  const [removing, setRemoving] = useState<ShownPolicy | null>(null);
  if (!policies.length && !may) return null;
  return (
    <Card title={t("Políticas")}>
      <p className="text-sm text-muted">
        {t(
          "Mínimos para las instancias. Cada una los compara con lo suyo y solo aplica lo que es más estricto; nada se borra por una política.",
        )}
      </p>
      {policies.length ? (
        <ul data-ui="policies" className="divide-y divide-line text-sm">
          {policies.map((policy) => (
            <li key={policy.id} data-policy={policy.name} className="space-y-3 py-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-56 flex-1">
                  <p className="break-words">
                    {policy.name}
                    <span className="ml-2 text-xs text-muted">
                      {t("Versión {0}", { 0: policy.version })}
                      {" · "}
                      {t("Asignada a {0}", { 0: policy.assignments.length })}
                    </span>
                  </p>
                  <p className="text-xs text-faint">
                    {t("Desde {0}", { 0: when(policy.startsAt) })} · {policy.versions[0]?.by}
                  </p>
                </div>
                <button
                  type="button"
                  aria-expanded={open === policy.id}
                  onClick={() => setOpen(open === policy.id ? "" : policy.id)}
                  className={PLAIN}
                >
                  {t("Detalles")}
                </button>
                {may ? (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({ id: policy.id, name: policy.name, rules: policy.rules })
                      }
                      className={PLAIN}
                    >
                      {t("Cambiar")}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setRemoving(policy)}
                      className={DANGER}
                    >
                      {t("Eliminar")}
                    </button>
                  </>
                ) : null}
              </div>
              {open === policy.id ? (
                <Details policy={policy} nodes={nodes} may={may} busy={busy} run={run} />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {draft ? (
        <PolicyForm
          key={draft.id ?? "new"}
          draft={draft}
          busy={busy}
          run={run}
          onClose={() => setDraft(null)}
        />
      ) : may ? (
        <button
          type="button"
          onClick={() => setDraft({ id: null, name: "", rules: {} })}
          className={PLAIN}
        >
          {t("Nueva política")}
        </button>
      ) : null}
      {removing ? (
        <Confirm
          title={t("Eliminar «{0}»", { 0: removing.name })}
          text={t("Se retira de todas las instancias, y cada una vuelve a su propio ajuste.")}
          action={t("Eliminar")}
          onClose={() => setRemoving(null)}
          onConfirm={() => {
            const { id } = removing;
            setRemoving(null);
            void run(() => deletePolicy({ data: { id } }));
          }}
        />
      ) : null}
    </Card>
  );
}

function Details({
  policy,
  nodes,
  may,
  busy,
  run,
}: {
  policy: ShownPolicy;
  nodes: Node[];
  may: boolean;
  busy: boolean;
  run: Run;
}) {
  const linked = nodes.filter((node) => node.trust === "active" || node.trust === "suspended");
  return (
    <div className="space-y-4 rounded-md border border-line p-4">
      <ul className="list-disc pl-5">
        {Object.entries(policy.rules).map(([name, value]) => (
          <li key={name}>
            {[ruleLabel(name), valueText(name, value)].filter(Boolean).join(": ")}
            {RULES[name as RuleName]?.apply ? null : (
              <span className="text-xs text-muted"> · {t("solo se comprueba")}</span>
            )}
          </li>
        ))}
      </ul>
      {linked.length ? (
        <ul className="divide-y divide-line">
          {linked.map((node) => {
            const given = policy.assignments.find((item) => item.nodeId === node.id);
            const takes = takesPolicies(node.delegation);
            return (
              <li key={node.id} data-policy-node={node.name} className="space-y-2 py-2">
                <label className="flex min-h-11 flex-wrap items-center gap-3">
                  <input
                    type="checkbox"
                    checked={!!given}
                    disabled={!may || busy || (!given && !takes)}
                    onChange={(event) => {
                      const assigned = event.target.checked;
                      void run(() =>
                        assignPolicy({ data: { id: policy.id, nodeId: node.id, assigned } }),
                      );
                    }}
                    className="size-4"
                  />
                  <span>{node.name}</span>
                  <span className="text-xs text-muted">{t(standing(given, takes))}</span>
                </label>
                {given && takes ? (
                  <Standing given={given} policy={policy} may={may} busy={busy} run={run} />
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {policy.versions.length > 1 ? (
        <details className="text-xs text-muted">
          <summary className="min-h-11 cursor-pointer content-center">{t("Versiones")}</summary>
          <ul className="list-disc pl-5">
            {policy.versions.map((item) => (
              <li key={item.version}>
                {t("Versión {0}", { 0: item.version })} · {when(item.at)} · {item.by}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function standing(given: ShownAssignment | undefined, takes: boolean): string {
  if (!takes) return "No delega políticas";
  if (!given) return "";
  if (!given.current) return "Todavía no la tiene";
  return POLICY_STATE[overall(given.results.map((item) => item.state))];
}

/** What the node says of each rule, and the exceptions it asks for. */
function Standing({
  given,
  policy,
  may,
  busy,
  run,
}: {
  given: ShownAssignment;
  policy: ShownPolicy;
  may: boolean;
  busy: boolean;
  run: Run;
}) {
  return (
    <div className="space-y-2 pl-7">
      <ul className="text-xs">
        {given.results.map((item) => (
          <li key={item.rule} data-rule={item.rule} data-state={item.state}>
            {ruleLabel(item.rule)}:{" "}
            <span className={item.state === "non_compliant" ? "text-danger" : "text-muted"}>
              {[t(ruleState(item)), nowText(item.rule, item.now)].filter(Boolean).join(" · ")}
            </span>
          </li>
        ))}
      </ul>
      {given.at ? (
        <p className="text-xs text-faint">
          {t("Según informó la instancia el {0}", { 0: when(given.at) })}
        </p>
      ) : null}
      {given.exceptions.map((item) => {
        const decide = (days: number | null) =>
          void run(() =>
            decideException({
              data: {
                id: policy.id,
                nodeId: given.nodeId,
                rule: item.rule,
                at: item.at,
                until: days && Date.now() + days * DAY,
              },
            }),
          );
        return (
          <div
            key={item.rule}
            data-exception={item.state}
            className="space-y-2 rounded-md border border-line p-3"
          >
            <p>
              {t("Pide una excepción")}: {ruleLabel(item.rule)}
            </p>
            <p className="text-xs break-words text-muted">{item.reason}</p>
            {item.state === "asked" ? null : (
              <p className="text-xs">
                {item.state === "approved" && item.until
                  ? t("Aprobada hasta {0}", { 0: when(item.until) })
                  : t("Rechazada")}
                {item.by ? ` · ${item.by}` : ""}
              </p>
            )}
            {!may ? null : item.state === "approved" ? (
              <button type="button" disabled={busy} onClick={() => decide(null)} className={DANGER}>
                {t("Retirar la excepción")}
              </button>
            ) : (
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy} onClick={() => decide(30)} className={PLAIN}>
                  {t("Aprobar 30 días")}
                </button>
                <button type="button" disabled={busy} onClick={() => decide(180)} className={PLAIN}>
                  {t("Aprobar 180 días")}
                </button>
                {item.state === "asked" ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => decide(null)}
                    className={DANGER}
                  >
                    {t("Rechazar")}
                  </button>
                ) : null}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** What a rule starts with when it is chosen, and how its number is asked for. */
const FIRST: Record<RuleName, RuleValue> = {
  "session.max": 28800,
  "audit.keep": 365,
  "classes.forbid": [],
  "antivirus.on": true,
  "documents.keep": 365,
  "files.encrypted": true,
  "backups.every": 24,
  "version.min": "",
  "password.min": 8,
  "secondfactor.all": true,
  "tokens.max": 90,
};
const NUMBER: Partial<Record<RuleName, { min: number; max: number; unit: string }>> = {
  "audit.keep": { min: 7, max: 3650, unit: "días" },
  "documents.keep": { min: 1, max: 36_500, unit: "días" },
  "backups.every": { min: 1, max: 720, unit: "horas" },
  "password.min": { min: 8, max: 64, unit: "caracteres" },
  "tokens.max": { min: 1, max: 3650, unit: "días" },
};

function PolicyForm({
  draft,
  busy,
  run,
  onClose,
}: {
  draft: Draft;
  busy: boolean;
  run: Run;
  onClose: () => void;
}) {
  const [name, setName] = useState(draft.name);
  const [rules, setRules] = useState<Values>(draft.rules);
  const [starts, setStarts] = useState("");
  const set = (rule: RuleName, value: RuleValue | undefined) =>
    setRules((before) => {
      const next = { ...before };
      if (value === undefined) delete next[rule];
      else next[rule] = value;
      return next;
    });
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const startsAt = starts ? +new Date(starts) : null;
    if (await run(() => publishPolicy({ data: { id: draft.id, name, startsAt, rules } })))
      onClose();
  };
  return (
    <form
      data-ui="policy-form"
      onSubmit={(event) => void save(event)}
      className="space-y-4 rounded-md border border-line p-4"
    >
      <label className="flex max-w-md flex-col gap-1 text-sm">
        {t("Nombre")}
        <input
          name="policy-name"
          value={name}
          maxLength={80}
          required
          onChange={(event) => setName(event.target.value)}
          className={FIELD}
        />
      </label>
      {[true, false].map((apply) => (
        <fieldset key={String(apply)}>
          <legend className="text-sm font-medium">
            {apply ? t("Se comprueba y se puede aplicar") : t("Solo se comprueba")}
          </legend>
          <ul className="divide-y divide-line">
            {RULE_NAMES.filter((rule) => RULES[rule].apply === apply).map((rule) => (
              <li key={rule} className="flex flex-wrap items-center gap-x-6 gap-y-2 py-1 text-sm">
                <label className="flex min-h-11 min-w-56 flex-1 items-center gap-3">
                  <input
                    type="checkbox"
                    name={`rule:${rule}`}
                    checked={rules[rule] !== undefined}
                    onChange={(event) => set(rule, event.target.checked ? FIRST[rule] : undefined)}
                    className="size-4"
                  />
                  {t(RULE_LABEL[rule])}
                </label>
                {rules[rule] === undefined ? null : (
                  <RuleField rule={rule} value={rules[rule]} onChange={(next) => set(rule, next)} />
                )}
              </li>
            ))}
          </ul>
        </fieldset>
      ))}
      <label className="flex max-w-xs flex-col gap-1 text-sm">
        {t("Empieza (vacío: al publicarla)")}
        <input
          name="policy-starts"
          type="datetime-local"
          value={starts}
          onChange={(event) => setStarts(event.target.value)}
          className={FIELD}
        />
      </label>
      <div className="flex gap-2">
        <button type="submit" disabled={busy || !Object.keys(rules).length} className={PRIMARY}>
          {t("Publicar")}
        </button>
        <button type="button" onClick={onClose} className={PLAIN}>
          {t("Cancelar")}
        </button>
      </div>
    </form>
  );
}

function RuleField({
  rule,
  value,
  onChange,
}: {
  rule: RuleName;
  value: RuleValue;
  onChange: (next: RuleValue) => void;
}) {
  const label = t(RULE_LABEL[rule]);
  const number = NUMBER[rule];
  if (number)
    return (
      <span className="flex items-center gap-2">
        <input
          name={`value:${rule}`}
          type="number"
          aria-label={label}
          min={number.min}
          max={number.max}
          required
          value={value === 0 ? "" : String(value)}
          onChange={(event) => onChange(Number(event.target.value))}
          className={`${FIELD} max-w-28`}
        />
        {t(number.unit)}
      </span>
    );
  if (rule === "session.max")
    return (
      <select
        name={`value:${rule}`}
        aria-label={label}
        value={String(value)}
        onChange={(event) => onChange(Number(event.target.value))}
        className={`${FIELD} max-w-40`}
      >
        {SESSION_PRESETS.map((item) => (
          <option key={item.seconds} value={item.seconds}>
            {t(item.label)}
          </option>
        ))}
      </select>
    );
  if (rule === "version.min")
    return (
      <input
        name={`value:${rule}`}
        aria-label={label}
        value={String(value)}
        placeholder="1.2.3"
        pattern="\d{1,4}\.\d{1,4}\.\d{1,4}"
        required
        onChange={(event) => onChange(event.target.value)}
        className={`${FIELD} max-w-40`}
      />
    );
  if (rule !== "classes.forbid") return null;
  const cells = value as string[];
  return (
    <div className="w-full space-y-2 pl-7">
      {LEVELS.map((level) => (
        <div key={level} className="flex flex-wrap items-center gap-x-4">
          <span className="min-w-28 text-muted">{t(LEVEL_LABEL[level])}</span>
          {ACTIONS.filter((action) => !alwaysClosed(level, action)).map((action) => {
            const cell = `${level}.${action}`;
            return (
              <label key={cell} className="flex min-h-11 items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  name={`cell:${cell}`}
                  checked={cells.includes(cell)}
                  onChange={(event) =>
                    onChange(
                      event.target.checked
                        ? [...cells, cell]
                        : cells.filter((item) => item !== cell),
                    )
                  }
                  className="size-4"
                />
                {t(ACTION_LABEL[action])}
              </label>
            );
          })}
        </div>
      ))}
    </div>
  );
}
