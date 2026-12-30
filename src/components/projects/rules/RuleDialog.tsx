import { FlaskConical, Plus, X } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { usePluginEnabled } from "@/app/plugins";
import { CODE_EVENT } from "@/app/projects/code-look";
import { SLA_EVENT } from "@/app/projects/desk";
import { AREA, FIELD, PLAIN, PRIMARY } from "@/app/projects/look";
import {
  ACTION_NAME,
  changedFields,
  isAction,
  isWhole,
  saySaid,
  startAction,
  startTrigger,
  TOLD_NAME,
  TRIGGER_NAME,
  WEEK_DAYS,
} from "@/app/projects/rules";
import { says } from "@/app/projects/views";
import { QUIET } from "@/app/projects/setup";
import { failed } from "@/app/projects/work";
import { Modal } from "@/components/ui/Modal";
import { SLA_EVENTS, type SlaEvent } from "@/domain/desk/clock";
import { CODE_EVENTS, type CodeEvent } from "@/domain/projects/code";
import { Select } from "@/components/ui/Select";
import {
  ACTIONS,
  TOLD,
  TRIGGERS,
  type Action,
  type Rule,
  type Told,
  type Trigger,
} from "@/domain/projects/rules";
import type { WorkOptions } from "@/server/projects/query";
import type { RuleListed } from "@/server/projects/rules";
import { ruleSave, ruleTry } from "@/server/rules.functions";
import { Labeled } from "../parts";
import { Actions, Alert, Check, Checks } from "../setup/Bits";
import { ConditionList } from "../views/ViewDialogs";

type Hook = { id: string; name: string };
type State = { id: string; name: string; rules: boolean };
type Tried = Extract<Awaited<ReturnType<typeof ruleTry>>, { ok: true }>;

/** A rule: when, only if and then. It can be tried before it is saved, and that changes nothing. */
export function RuleDialog({
  projectId,
  rule: was,
  options,
  states,
  hooks,
  onClose,
  onSaved,
}: {
  projectId: string;
  rule: RuleListed | null;
  options: WorkOptions;
  states: State[];
  hooks: Hook[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const chat = usePluginEnabled("chat");
  const [name, setName] = useState(was?.name ?? "");
  const [rule, setRule] = useState<Rule>(
    was?.rule ?? {
      trigger: { on: "created" },
      where: [],
      actions: [{ do: "tell", who: ["assignee"] }],
    },
  );
  const [busy, setBusy] = useState<"save" | "try" | null>(null);
  const [error, setError] = useState("");
  const [tried, setTried] = useState<Tried | null>(null);
  const change = (next: Partial<Rule>) => {
    setRule((before) => ({ ...before, ...next }));
    setTried(null);
  };
  const ready = name.trim() !== "" && isWhole(rule);
  const sent = (): Rule => ({ ...rule, where: rule.where.filter(says) });
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !ready) return;
    setBusy("save");
    const answer = await ruleSave({
      data: { projectId, name, rule: sent(), ...(was ? { id: was.id, number: was.number } : {}) },
    }).catch(() => null);
    setBusy(null);
    if (answer?.ok) onSaved();
    else setError(failed(answer).error);
  };
  const trial = async () => {
    setBusy("try");
    setError("");
    const answer = await ruleTry({ data: { projectId, name, rule: sent() } }).catch(() => null);
    setBusy(null);
    if (answer?.ok) setTried(answer);
    else setError(failed(answer).error);
  };
  return (
    <Modal title={was ? t("Editar regla") : t("Nueva regla")} onClose={onClose} keepOpen wide>
      <form data-ui="rule-form" onSubmit={(event) => void save(event)} className="grid gap-5">
        <Labeled label={t("Nombre")}>
          <input
            autoFocus
            maxLength={60}
            value={name}
            onChange={(event) => setName(event.target.value)}
            className={FIELD}
          />
        </Labeled>
        <section className="grid gap-3">
          <h3 className="text-sm font-semibold">{t("Cuándo")}</h3>
          <When
            value={rule.trigger}
            options={options}
            states={states}
            onChange={(trigger) => change({ trigger })}
          />
        </section>
        <section className="grid gap-3">
          <h3 className="text-sm font-semibold">{t("Solo si")}</h3>
          {rule.where.length ? null : (
            <p className="text-sm text-muted">{t("Sin condiciones, sirve cualquier paquete.")}</p>
          )}
          <ConditionList
            list={rule.where}
            options={options}
            one
            onChange={(where) => change({ where })}
          />
        </section>
        <section className="grid gap-3">
          <h3 className="text-sm font-semibold">{t("Entonces")}</h3>
          <ol className="grid gap-3">
            {rule.actions.map((action, index) => (
              <li
                key={`${index} ${action.do}`}
                className="grid items-start gap-2 rounded-lg border border-line p-3 sm:grid-cols-[13rem_1fr_auto]"
              >
                <Select
                  label={t("Qué hace")}
                  value={action.do}
                  onChange={(kind) =>
                    isAction(kind) &&
                    change({
                      actions: rule.actions.map((one, at) =>
                        at === index
                          ? startAction(
                              kind,
                              options,
                              states.map((state) => state.id),
                              hooks,
                            )
                          : one,
                      ),
                    })
                  }
                  className="text-sm"
                >
                  {ACTIONS.filter(
                    (kind) =>
                      action.do === kind ||
                      (kind === "webhook" ? hooks.length > 0 : kind !== "chat" || chat),
                  ).map((kind) => (
                    <option key={kind} value={kind}>
                      {t(ACTION_NAME[kind])}
                    </option>
                  ))}
                </Select>
                <Then
                  action={action}
                  options={options}
                  states={states}
                  hooks={hooks}
                  onChange={(next) =>
                    change({
                      actions: rule.actions.map((one, at) => (at === index ? next : one)),
                    })
                  }
                />
                <button
                  type="button"
                  aria-label={t("Quitar acción")}
                  title={t("Quitar acción")}
                  disabled={rule.actions.length === 1}
                  onClick={() => change({ actions: rule.actions.filter((_, at) => at !== index) })}
                  className="grid size-11 place-items-center justify-self-end rounded-md text-muted hover:bg-elevated hover:text-fg disabled:opacity-30"
                >
                  <X className="size-4" />
                </button>
              </li>
            ))}
          </ol>
          <button
            type="button"
            disabled={rule.actions.length >= 10}
            onClick={() =>
              change({ actions: [...rule.actions, startAction("label", options, [], [])] })
            }
            className={`${PLAIN} justify-self-start`}
          >
            <Plus className="size-4" />
            {t("Añadir acción")}
          </button>
        </section>
        <p className="text-xs text-muted">
          {t(
            "Actúa con tu acceso: si dejas de dirigir el proyecto, se para. Si una acción no se puede hacer, no se hace ninguna.",
          )}
        </p>
        {tried ? (
          <Trials tried={tried} dated={["due", "weekly"].includes(rule.trigger.on)} />
        ) : null}
        <Alert text={error} />
        <Actions>
          <button
            type="button"
            disabled={busy !== null || !isWhole(rule)}
            onClick={() => void trial()}
            className={`${PLAIN} mr-auto`}
          >
            <FlaskConical className="size-4" />
            {busy === "try" ? t("Probando…") : t("Probar sin cambiar nada")}
          </button>
          <button type="button" onClick={onClose} className={QUIET}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy !== null || !ready} className={PRIMARY}>
            {busy === "save" ? t("Guardando…") : t("Guardar")}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}

function When({
  value,
  options,
  states,
  onChange,
}: {
  value: Trigger;
  options: WorkOptions;
  states: State[];
  onChange: (next: Trigger) => void;
}) {
  const desk = usePluginEnabled("mesa");
  return (
    <>
      <Select
        label={t("Cuándo")}
        value={value.on}
        onChange={(on) => onChange(startTrigger(on as Trigger["on"]))}
      >
        {TRIGGERS.filter((on) => on !== "sla" || desk || value.on === "sla").map((on) => (
          <option key={on} value={on}>
            {t(TRIGGER_NAME[on])}
          </option>
        ))}
      </Select>
      {value.on === "changed" ? (
        <Scroll>
          <Checks
            legend={t("Qué campos. Si no eliges ninguno, cualquiera.")}
            options={changedFields(options)}
            chosen={value.fields}
            onChange={(fields) => onChange({ ...value, fields })}
          />
        </Scroll>
      ) : value.on === "moved" ? (
        <Scroll>
          <Checks
            legend={t("A qué estados. Si no eliges ninguno, a cualquiera.")}
            options={states.map((state) => ({ id: state.id, label: t(state.name) }))}
            chosen={value.to}
            onChange={(to) => onChange({ ...value, to })}
          />
        </Scroll>
      ) : value.on === "due" ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Labeled label={t("Días")}>
            <input
              type="number"
              min={0}
              max={60}
              required
              value={Math.abs(value.days)}
              onChange={(event) => {
                const days = Math.min(60, Math.max(0, Math.trunc(event.target.valueAsNumber || 0)));
                onChange({ ...value, days: value.days < 0 ? -days : days });
              }}
              className={FIELD}
            />
          </Labeled>
          <Labeled label={t("Antes o después")}>
            <Select
              value={value.days < 0 ? "before" : "after"}
              onChange={(side) =>
                onChange({
                  ...value,
                  days: (Math.abs(value.days) || 1) * (side === "before" ? -1 : 1),
                })
              }
            >
              <option value="before">{t("Antes de su fecha")}</option>
              <option value="after">{t("Después de su fecha")}</option>
            </Select>
          </Labeled>
          <p className="text-xs text-muted sm:col-span-2">
            {t("Cuenta desde su fecha límite o, si no tiene, desde el día en que termina.")}
          </p>
        </div>
      ) : value.on === "weekly" ? (
        <>
          <Checks
            legend={t("Qué días")}
            options={WEEK_DAYS.map((day) => ({ id: day.id, label: t(day.name) }))}
            chosen={value.days.map(String)}
            onChange={(days) => onChange({ ...value, days: days.map(Number) })}
          />
          <p className="text-xs text-muted">
            {t("Una vez ese día para cada paquete que cumpla las condiciones, hasta 200.")}
          </p>
        </>
      ) : value.on === "code" ? (
        <>
          <Scroll>
            <Checks
              legend={t("Qué pasa")}
              options={CODE_EVENTS.map((one) => ({ id: one, label: t(CODE_EVENT[one]) }))}
              chosen={value.what}
              onChange={(what) => onChange({ ...value, what: what as CodeEvent[] })}
            />
          </Scroll>
          <p className="text-xs text-muted">
            {t(
              "En un repositorio enlazado en Ajustes, con algo que nombra el paquete. Si falla varias veces seguidas en la misma rama, cuenta una.",
            )}
          </p>
        </>
      ) : value.on === "sla" ? (
        <>
          <Checks
            legend={t("Qué pasa")}
            options={SLA_EVENTS.map((one) => ({ id: one, label: t(SLA_EVENT[one]) }))}
            chosen={value.what}
            onChange={(what) => onChange({ ...value, what: what as SlaEvent[] })}
          />
          <p className="text-xs text-muted">
            {t("Una vez para cada ticket, según los plazos de su cola en Soporte.")}
          </p>
        </>
      ) : null}
    </>
  );
}

const Scroll = ({ children }: { children: ReactNode }) => (
  <div className="max-h-56 overflow-y-auto rounded-lg border border-line p-3">{children}</div>
);

function Then({
  action,
  options,
  states,
  hooks,
  onChange,
}: {
  action: Action;
  options: WorkOptions;
  states: State[];
  hooks: Hook[];
  onChange: (next: Action) => void;
}) {
  const pick = (
    label: string,
    value: string | null,
    list: { id: string; name: string }[],
    none: string | null,
    onPick: (id: string | null) => void,
  ) => (
    <Select
      label={label}
      value={value ?? ""}
      onChange={(id) => onPick(id || null)}
      className="text-sm"
    >
      {none === null ? null : <option value="">{none}</option>}
      {/* One that is no longer among them. */}
      {value && !list.some((one) => one.id === value) ? (
        <option value={value}>{t("Sin acceso")}</option>
      ) : null}
      {list.map((one) => (
        <option key={one.id} value={one.id}>
          {one.name}
        </option>
      ))}
    </Select>
  );
  const named = <T extends { id: string; name: string }>(list: T[]) =>
    list.map((one) => ({ id: one.id, name: t(one.name) }));
  switch (action.do) {
    case "move":
      return (
        <div className="grid gap-2">
          {pick(t("Estado"), action.to, named(states), null, (to) =>
            onChange({ ...action, to: to ?? "" }),
          )}
          {states.find((state) => state.id === action.to)?.rules === false ? (
            <p role="status" className="text-xs text-danger">
              {t(
                "Ninguna transición a ese estado deja pasar a las reglas. Se permite en el flujo, al editar la transición.",
              )}
            </p>
          ) : null}
        </div>
      );
    case "assign":
      return pick(t("Persona"), action.userId, options.people, t("Nadie"), (userId) =>
        onChange({ ...action, userId }),
      );
    case "team":
      return pick(t("Equipo"), action.teamId, options.teams, t("Ninguno"), (teamId) =>
        onChange({ ...action, teamId }),
      );
    case "priority":
      return pick(
        t("Prioridad"),
        action.priorityId,
        named(options.choices.filter((one) => one.kind === "priority")),
        t("Ninguna"),
        (priorityId) => onChange({ ...action, priorityId }),
      );
    case "label":
      return (
        <input
          aria-label={t("Etiqueta")}
          placeholder={t("Etiqueta")}
          maxLength={40}
          value={action.label}
          onChange={(event) => onChange({ ...action, label: event.target.value })}
          className={FIELD}
        />
      );
    case "deadline":
      return (
        <Labeled label={t("Días desde que actúa")}>
          <input
            type="number"
            min={0}
            max={365}
            required
            value={action.days}
            onChange={(event) =>
              onChange({
                ...action,
                days: Math.min(365, Math.max(0, Math.trunc(event.target.valueAsNumber || 0))),
              })
            }
            className={FIELD}
          />
        </Labeled>
      );
    case "comment":
      return (
        <textarea
          aria-label={t("Comentario")}
          placeholder={t("Comentario")}
          rows={3}
          maxLength={2000}
          value={action.text}
          onChange={(event) => onChange({ ...action, text: event.target.value })}
          className={AREA}
        />
      );
    case "create":
      return (
        <div className="grid gap-2">
          <input
            aria-label={t("Título")}
            placeholder={t("Título")}
            maxLength={300}
            value={action.title}
            onChange={(event) => onChange({ ...action, title: event.target.value })}
            className={FIELD}
          />
          {pick(t("Tipo"), action.typeId, named(options.types), null, (typeId) =>
            onChange({ ...action, typeId: typeId ?? "" }),
          )}
          <Check
            label={t("Dentro de este paquete")}
            checked={action.inside}
            onChange={(inside) => onChange({ ...action, inside })}
          />
        </div>
      );
    case "webhook":
      return (
        <div className="grid gap-2">
          {pick(t("Webhook"), action.hookId, hooks, null, (hookId) =>
            onChange({ ...action, hookId: hookId ?? "" }),
          )}
          <input
            aria-label={t("Nota (opcional)")}
            placeholder={t("Nota (opcional)")}
            maxLength={500}
            value={action.note}
            onChange={(event) => onChange({ ...action, note: event.target.value })}
            className={FIELD}
          />
        </div>
      );
    case "tell":
      return (
        <Checks
          legend={t("A quién")}
          options={TOLD.map((who) => ({ id: who, label: t(TOLD_NAME[who]) }))}
          chosen={action.who}
          onChange={(who) => onChange({ ...action, who: who as Told[] })}
        />
      );
  }
}

/** What it would have done. */
function Trials({ tried: { trials, looked }, dated }: { tried: Tried; dated: boolean }) {
  return (
    <section
      data-ui="rule-trials"
      aria-live="polite"
      className="grid gap-2 rounded-lg border border-line p-3 text-sm"
    >
      <h3 className="font-semibold">{t("Lo que haría")}</h3>
      <p className="text-muted">
        {!trials.length
          ? dated
            ? t("Con lo que hay ahora no haría nada.")
            : t("No habría hecho nada con los últimos {0} cambios.", { 0: looked })
          : dated
            ? t("Con estos paquetes, tal como están ahora. No se ha cambiado nada.")
            : t(
                "Con los últimos {0} cambios y los paquetes tal como están ahora. No se ha cambiado nada.",
                {
                  0: looked,
                },
              )}
      </p>
      <ul className="max-h-64 divide-y divide-line overflow-y-auto">
        {trials.map((trial) => (
          <li key={trial.package.ref} className="grid gap-0.5 py-2 [overflow-wrap:anywhere]">
            <span>
              <span className="font-mono text-xs">{trial.package.ref}</span> {trial.package.title}
            </span>
            <span className={trial.ok ? "text-muted" : "text-danger"}>
              {trial.ok ? "" : `${t("No podría")}: `}
              {trial.detail.map(saySaid).join(" ")}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
