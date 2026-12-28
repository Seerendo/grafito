import { t } from "@/app/i18n";
import { CODE_EVENT } from "@/app/projects/code-look";
import { SLA_EVENT } from "@/app/projects/desk";
import { choicesOf, nameOfField, sayCondition } from "@/app/projects/views";
import { ACTIONS, type Action, type Rule, type Told, type Trigger } from "@/domain/projects/rules";
import type { WorkOptions } from "@/server/projects/query";
import type { RuleState, RunListed, Said } from "@/server/projects/rules";

/** How the rules of a project are said. */

export const TRIGGER_NAME: Record<Trigger["on"], string> = {
  created: "Se crea un paquete",
  changed: "Cambia un campo",
  moved: "Cambia de estado",
  commented: "Alguien comenta",
  due: "Se acerca o pasa su fecha",
  weekly: "Llega un día de la semana",
  code: "Pasa algo en el código",
  sla: "Se acaba el plazo de un ticket",
};
export const ACTION_NAME: Record<Action["do"], string> = {
  move: "Pasar a un estado",
  assign: "Asignar a",
  team: "Dar a un equipo",
  priority: "Poner prioridad",
  label: "Añadir una etiqueta",
  deadline: "Poner fecha límite",
  comment: "Escribir un comentario",
  create: "Crear otro paquete",
  tell: "Avisar a",
  chat: "Avisar en el chat del proyecto",
  webhook: "Avisar a un webhook",
};
export const TOLD_NAME: Record<Told, string> = {
  assignee: "La persona asignada",
  responsible: "El responsable",
  author: "Quién lo creó",
  watchers: "Quienes le siguen",
  managers: "Quienes dirigen el proyecto",
};
export const RULE_STATE: Record<RuleState, string> = {
  on: "Encendida",
  off: "Apagada",
  paused: "Parada",
};
export const RUN_STATE: Record<RunListed["state"], string> = {
  done: "Hecho",
  refused: "No se pudo",
  failed: "Falló",
  skipped: "No se hizo",
  expired: "Llegó tarde",
};
/** Monday first, as the work calendars. */
export const WEEK_DAYS = [
  { id: "1", name: "Lunes" },
  { id: "2", name: "Martes" },
  { id: "3", name: "Miércoles" },
  { id: "4", name: "Jueves" },
  { id: "5", name: "Viernes" },
  { id: "6", name: "Sábado" },
  { id: "0", name: "Domingo" },
];

/** The fields whose change is written with their name. */
const CHANGED = [
  "statusId",
  "assigneeId",
  "responsibleId",
  "teamId",
  "priorityId",
  "severityId",
  "resolutionId",
  "typeId",
  "title",
  "description",
  "acceptance",
  "labels",
  "startDate",
  "endDate",
  "deadline",
  "estimatedMinutes",
  "remainingMinutes",
  "progress",
  "sprintId",
  "storyPoints",
  "targetVersionId",
  "foundVersionId",
  "classification",
  "reserved",
];
export const changedFields = (options: WorkOptions) =>
  [
    ...CHANGED,
    ...options.fields.filter((field) => !field.archived).map((field) => `fields.${field.id}`),
  ].map((id) => ({ id, label: nameOfField(id, options.fields) }));

/** A rule has no reader: nobody is «me» in it. */
export const forRules = (options: WorkOptions): WorkOptions => ({ ...options, me: "" });

const daysText = (days: number): string =>
  days === 0
    ? t("El día de su fecha")
    : days === -1
      ? t("Un día antes de su fecha")
      : days === 1
        ? t("Un día después de su fecha, si sigue abierto")
        : days < 0
          ? t("{0} días antes de su fecha", { 0: -days })
          : t("{0} días después de su fecha, si sigue abierto", { 0: days });

const nameIn = (field: string, id: string | null, options: WorkOptions): string =>
  id === null
    ? t("Nadie")
    : (choicesOf(field, options)?.find((one) => one.id === id)?.name ?? t("Sin acceso"));

export function sayTrigger(when: Trigger, options: WorkOptions): string {
  switch (when.on) {
    case "changed":
      return when.fields.length
        ? t("Cambia: {0}", {
            0: when.fields.map((name) => nameOfField(name, options.fields)).join(", "),
          })
        : t("Cambia cualquier campo");
    case "moved":
      return when.to.length
        ? t("Pasa a {0}", { 0: when.to.map((id) => nameIn("statusId", id, options)).join(", ") })
        : t(TRIGGER_NAME.moved);
    case "due":
      return daysText(when.days);
    case "weekly":
      return WEEK_DAYS.filter((day) => when.days.includes(Number(day.id)))
        .map((day) => t(day.name))
        .join(", ");
    case "code":
      return when.what.map((one) => t(CODE_EVENT[one])).join(" / ");
    case "sla":
      return when.what.map((one) => t(SLA_EVENT[one])).join(" / ");
    default:
      return t(TRIGGER_NAME[when.on]);
  }
}

type Named = { id: string; name: string };
export function sayAction(action: Action, options: WorkOptions, hooks: Named[]): string {
  const with_ = (what: string) => `${t(ACTION_NAME[action.do])}: ${what}`;
  switch (action.do) {
    case "move":
      return with_(nameIn("statusId", action.to, options));
    case "assign":
      return with_(nameIn("assigneeId", action.userId, options));
    case "team":
      return with_(nameIn("teamId", action.teamId, options));
    case "priority":
      return with_(
        action.priorityId === null
          ? t("Ninguna")
          : nameIn("priorityId", action.priorityId, options),
      );
    case "label":
      return with_(action.label);
    case "deadline":
      return with_(
        action.days === 0
          ? t("Hoy")
          : action.days === 1
            ? t("Mañana")
            : t("En {0} días", { 0: action.days }),
      );
    case "comment":
      return with_(`«${action.text.length > 80 ? `${action.text.slice(0, 80)}…` : action.text}»`);
    case "create":
      return with_(`«${action.title}»${action.inside ? ` (${t("dentro de este")})` : ""}`);
    case "webhook":
      return with_(hooks.find((one) => one.id === action.hookId)?.name ?? t("Sin acceso"));
    case "chat":
      return t(ACTION_NAME.chat);
    case "tell":
      return with_(action.who.map((who) => t(TOLD_NAME[who])).join(", "));
  }
}

export const sayRule = (rule: Rule, options: WorkOptions, hooks: Named[]) => ({
  when: sayTrigger(rule.trigger, options),
  where: rule.where.map((one) => sayCondition(one, options)),
  then: rule.actions.map((one) => sayAction(one, options, hooks)),
});

/** What the server said of what it did. */
export const saySaid = ({ text, vars }: Said): string => t(text, vars);

export function startTrigger(on: Trigger["on"]): Trigger {
  switch (on) {
    case "changed":
      return { on, fields: ["statusId"] };
    case "moved":
      return { on, to: [] };
    case "due":
      return { on, days: -1 };
    case "weekly":
      return { on, days: [1] };
    case "code":
      return { on, what: ["opened"] };
    case "sla":
      return { on, what: ["first-breached", "solve-breached"] };
    default:
      return { on };
  }
}

export function startAction(
  kind: Action["do"],
  options: WorkOptions,
  states: string[],
  hooks: Named[],
): Action {
  switch (kind) {
    case "move":
      return { do: kind, to: states[0] ?? "" };
    case "assign":
      return { do: kind, userId: options.people[0]?.id ?? null };
    case "team":
      return { do: kind, teamId: options.teams[0]?.id ?? null };
    case "priority":
      return {
        do: kind,
        priorityId: options.choices.find((one) => one.kind === "priority")?.id ?? null,
      };
    case "label":
      return { do: kind, label: "" };
    case "deadline":
      return { do: kind, days: 7 };
    case "comment":
      return { do: kind, text: "" };
    case "create":
      return { do: kind, typeId: options.types[0]?.id ?? "", title: "", inside: true };
    case "chat":
      return { do: kind };
    case "tell":
      return { do: kind, who: ["assignee"] };
    case "webhook":
      return { do: kind, hookId: hooks[0]?.id ?? "", note: "" };
  }
}
export const isAction = (kind: string): kind is Action["do"] =>
  (ACTIONS as readonly string[]).includes(kind);

/** Whether everything that has to be written is there. */
export const isWhole = ({ trigger, actions }: Rule): boolean =>
  (trigger.on !== "weekly" || trigger.days.length > 0) &&
  ((trigger.on !== "code" && trigger.on !== "sla") || trigger.what.length > 0) &&
  actions.length > 0 &&
  actions.every((action) =>
    action.do === "label"
      ? action.label.trim() !== ""
      : action.do === "comment"
        ? action.text.trim() !== ""
        : action.do === "create"
          ? action.title.trim() !== "" && action.typeId !== ""
          : action.do === "tell"
            ? action.who.length > 0
            : action.do === "webhook"
              ? action.hookId !== ""
              : action.do !== "move" || action.to !== "",
  );
