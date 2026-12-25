import { t } from "@/app/i18n";
import { ACTION_LABEL, type ClassAction, type Level, LEVEL_LABEL } from "@/domain/classification";
import {
  isRule,
  type PolicyState,
  type RuleName,
  type RuleState,
  type RuleValue,
} from "@/domain/federation/policies";
import { SESSION_PRESETS } from "@/domain/session";

/** How the rules of a policy are said, on both sides. */

export const RULE_LABEL: Record<RuleName, string> = {
  "session.max": "Duración máxima de la sesión",
  "audit.keep": "Conservar la auditoría al menos",
  "classes.forbid": "Lo que la clasificación no permite",
  "antivirus.on": "Antivirus encendido",
  "documents.keep": "No borrar documentos antes de",
  "files.encrypted": "Archivos cifrados",
  "backups.every": "Copia de seguridad cada",
  "version.min": "Versión mínima de Grafito",
  "password.min": "Longitud mínima de la contraseña",
  "secondfactor.all": "Segundo factor para todas las personas",
  "tokens.max": "Duración máxima de los tokens",
};

export const ruleLabel = (name: string) => (isRule(name) ? t(RULE_LABEL[name]) : name);

const seconds = (value: number) => {
  const known = SESSION_PRESETS.find((item) => item.seconds === value);
  return known ? t(known.label) : t("{0} min", { 0: Math.round(value / 60) });
};

export function valueText(name: string, value: RuleValue | null): string {
  if (value === null || value === true) return "";
  switch (name as RuleName) {
    case "session.max":
      return seconds(Number(value));
    case "audit.keep":
    case "documents.keep":
    case "tokens.max":
      return t("{0} días", { 0: Number(value) });
    case "backups.every":
      return t("{0} horas", { 0: Number(value) });
    case "password.min":
      return t("{0} caracteres", { 0: Number(value) });
    case "classes.forbid":
      return (value as string[])
        .map((cell) => {
          const [level, action] = cell.split(".") as [Level, ClassAction];
          return `${t(LEVEL_LABEL[level])}: ${t(ACTION_LABEL[action])}`;
        })
        .join(", ");
    default:
      return String(value);
  }
}

/** What the instance has, for the rules with a figure. */
export function nowText(name: string, now: number | null): string {
  if (now === null) return "";
  return name === "secondfactor.all"
    ? t("Sin segundo factor: {0}", { 0: now })
    : t("Ahora: {0}", { 0: valueText(name, now) });
}

export const ruleState = (item: {
  state: RuleState;
  applied: boolean;
  declined: boolean;
}): string => {
  if (item.state === "compliant") return item.applied ? "Se cumple por la política" : "Se cumple";
  if (item.state === "non_compliant")
    return item.declined ? "No se cumple: rechazada allí" : "No se cumple";
  return {
    pending: "Pendiente",
    excepted: "Con excepción",
    not_supported: "Grafito no puede aplicarla",
    unknown: "No se sabe",
  }[item.state];
};

export const POLICY_STATE: Record<PolicyState, string> = {
  compliant: "Se cumple",
  partially_compliant: "Se cumple en parte",
  non_compliant: "No se cumple",
  not_supported: "Grafito no puede aplicarla",
  pending: "Pendiente",
  unknown: "No se sabe",
};
