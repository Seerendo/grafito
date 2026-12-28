import { showMinutes } from "@/app/projects/time";
import {
  AlertTriangle,
  BookOpen,
  Bug,
  CircleDot,
  Diamond,
  FileCheck,
  Flame,
  Inbox,
  Layers,
  ListChecks,
  Mountain,
  Package,
  ServerCrash,
  ShieldAlert,
  type LucideIcon,
} from "lucide-react";
import { createElement, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { onChatEvent } from "@/app/chat/live";
import { intl, t } from "@/app/i18n";
import { showDay } from "@/app/projects/look";
import { toast } from "@/app/toast";
import { Sure } from "@/components/chat/Sure";
import type { ChatEvent } from "@/domain/chat";
import {
  isEmpty,
  isLink,
  nameOf,
  type Draft,
  type Field,
  type FieldValue,
  type FormField,
} from "@/domain/projects/fields";
import type { Risk } from "@/domain/projects/risk";
import { looksSecret } from "@/domain/projects/secrets";
import type { ReadPackage } from "@/server/projects/package-parts";
import {
  PACKAGE_COLUMN,
  RELATION_KINDS,
  RELATIONS,
  isMutual,
  type PackageField,
  type PersonRole,
  type Purpose,
  type RelationKind,
} from "@/domain/projects/package";

/** How the work packages are named and shown, for all their screens. */

const ICONS: Record<string, LucideIcon> = {
  task: ListChecks,
  phase: Layers,
  milestone: Diamond,
  deliverable: Package,
  requirement: FileCheck,
  bug: Bug,
  incident: Flame,
  request: Inbox,
  risk: AlertTriangle,
  epic: Mountain,
  story: BookOpen,
  vulnerability: ShieldAlert,
  infrastructure: ServerCrash,
};
export { showMinutes };

export const iconOf = (icon: string): LucideIcon => ICONS[icon] ?? CircleDot;

export const SHOWS = { open: "Abiertos", all: "Todos", trash: "Papelera" } as const;
export type Show = keyof typeof SHOWS;

/** What a step is called: «Cancelar» alone, beside a form, would seem to be about the form. */
export const stepName = (step: { name: string; to: { category: string | null } }): string =>
  step.to.category === "cancelled" && step.name === "Cancelar" ? t("Cancelar tarea") : t(step.name);

export const PERSON_LABEL: Record<PersonRole, string> = {
  collaborator: "Colaboradores",
  reviewer: "Revisores",
  approver: "Aprobadores",
  watcher: "Le siguen",
};

export const PURPOSE_LABEL: Record<Purpose, string> = {
  reference: "De referencia",
  evidence: "Evidencia",
  deliverable: "Entregable",
};

export const FIELD_LABEL: Record<
  PackageField | "statusId" | "ref" | "path" | "progress" | "weight",
  string
> = {
  title: "Título",
  description: "Descripción",
  acceptance: "Criterios de aceptación",
  typeId: "Tipo",
  parentId: "Dentro de",
  priorityId: "Prioridad",
  severityId: "Gravedad",
  resolutionId: "Resolución",
  assigneeId: "Asignado",
  responsibleId: "Responsable",
  teamId: "Equipo",
  classification: "Clasificación",
  startDate: "Empieza",
  endDate: "Termina",
  deadline: "Fecha límite",
  labels: "Etiquetas",
  foundVersionId: "Encontrado en",
  targetVersionId: "Previsto para",
  reserved: "Reservado",
  scheduleMode: "Planificación",
  durationDays: "Duración en días",
  durationFrom: "Duración según",
  notBefore: "No antes de",
  actualStart: "Inicio real",
  actualEnd: "Fin real",
  estimatedMinutes: "Esfuerzo estimado",
  remainingMinutes: "Esfuerzo restante",
  allocationPercent: "Dedicación (%)",
  sprintId: "Sprint",
  storyPoints: "Puntos de historia",
  progress: "Avance (%)",
  weight: "Peso",
  statusId: "Estado",
  ref: "Referencia",
  path: "Camino",
};

const BY_COLUMN = new Map(
  Object.entries(PACKAGE_COLUMN).map(([field, column]) => [column as string, field]),
);
/** A field of a package from its name or its column; the server speaks of both. */
export const fieldOf = (name: string): string => BY_COLUMN.get(name) ?? name;
export const fieldLabel = (name: string): string =>
  FIELD_LABEL[fieldOf(name) as keyof typeof FIELD_LABEL] ?? name;

/** Every name of a relation, from both ends; one that reads the same both ways, once. */
export const RELATION_CHOICES = RELATION_KINDS.flatMap((kind: RelationKind) =>
  (isMutual(kind) ? [false] : [false, true]).map((back) => ({
    value: `${kind}:${back ? 1 : 0}`,
    kind,
    back,
    label: RELATIONS[kind][back ? 1 : 0],
  })),
);

/** What a server function answers when it fails. */
export type Failure = {
  ok: false;
  error: string;
  code: string;
  fields: { field: string; message: string; vars?: Record<string, string | number> }[];
};
export const failed = (answer: { ok: boolean } | null): Failure =>
  answer && !answer.ok
    ? (answer as Failure)
    : { ok: false, error: "No se pudo completar.", code: "failed", fields: [] };

/** Do something that only needs saying when it fails. */
export async function tried(call: Promise<{ ok: boolean }>): Promise<boolean> {
  const answer = await call.catch(() => null);
  if (!answer?.ok) toast(t(failed(answer).error), "danger");
  return answer?.ok === true;
}

type WorkEvent = Extract<ChatEvent, { type: "work" }>;
/** How long a change waits for others that come with it before the screen reads again. */
const GATHER_MS = 300;

/**
 * Read again when the server says something changed: those `wants` picks, or anything after a
 * connection that starts again. Several at once read once.
 */
export function useWorkNews(wants: (event: WorkEvent) => boolean, run: () => void): void {
  const latest = useRef({ wants, run });
  latest.current = { wants, run };
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = onChatEvent((event) => {
      const heard =
        event.type === "work"
          ? latest.current.wants(event)
          : event.type === "hello" || event.type === "resync";
      if (!heard) return;
      clearTimeout(timer);
      timer = setTimeout(() => latest.current.run(), GATHER_MS);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, []);
}

/** Commas between labels, as they are written and read. */
export const labelsOf = (text: string): string[] =>
  text
    .split(",")
    .map((label) => label.trim())
    .filter(Boolean);

// ── Custom fields ────────────────────────────────────────────────────────────

/** What a refusal or a step names, in words: a column, or a custom field of the form. */
export function labelOf(name: string, form: readonly FormField[] = []): string {
  if (!name.startsWith("fields.")) return t(fieldLabel(name));
  return t(form.find((item) => nameOf(item.field.id) === name)?.field.name ?? "Un campo propio");
}

/** How a field of the form is labelled: its name, and whether it has to be filled. */
export const fieldName = (item: FormField): string =>
  item.required ? t("{0} (obligatorio)", { 0: t(item.field.name) }) : t(item.field.name);

/** A package as the forms and their conditions see it. */
export function packageDraft(pkg: ReadPackage): Draft {
  const own = pkg as unknown as Record<string, unknown>;
  const columns: Record<string, unknown> = {};
  for (const [field, column] of Object.entries(PACKAGE_COLUMN))
    columns[column] = own[field] ?? null;
  columns.parent_id = pkg.parent?.id ?? null;
  columns.found_version_id = pkg.foundVersion?.id ?? null;
  columns.target_version_id = pkg.targetVersion?.id ?? null;
  columns.sprint_id = pkg.sprint?.id ?? null;
  return { columns, fields: pkg.fields };
}

/** Whether a column (by its field) or a custom field (`fields.<id>`) is protected in this state. */
export const isLocked = (pkg: Pick<ReadPackage, "locked">, name: string): boolean =>
  pkg.locked.includes(PACKAGE_COLUMN[name as keyof typeof PACKAGE_COLUMN] ?? name);

/** The day it is where the person is. */
export function localDay(at = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** An instant kept in UTC, as a datetime-local field writes it, and back. */
export function localInstant(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${localDay(at)}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}
export function utcInstant(local: string): string | null {
  const at = new Date(local);
  return local && !Number.isNaN(at.getTime()) ? at.toISOString() : null;
}

/** «1h 30m», «90», «1:30», «2h», «45m» or «1,5h» as minutes; NaN when it is none of them. */
export function readMinutes(text: string): number | null {
  const clean = text.trim().toLowerCase();
  if (!clean) return null;
  if (/^\d+$/.test(clean)) return Number(clean);
  const clock = /^(\d+):([0-5]\d)$/.exec(clean);
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
  const parts = /^(?:(\d+(?:[.,]\d+)?)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?$/.exec(clean);
  if (!parts || (!parts[1] && !parts[2])) return Number.NaN;
  return Math.round(Number(parts[1]?.replace(",", ".") ?? 0) * 60) + Number(parts[2] ?? 0);
}

/** Only links to the web are opened: «javascript:» would run in the page. */
export const safeUrl = (text: string): string | null =>
  /^https?:\/\/[^\s/]/i.test(text) && URL.canParse(text) ? text : null;

/** How a value of a custom field is read; `names` names the ids of people, teams and the rest. */
export function fieldText(
  field: Field,
  value: FieldValue | null | undefined,
  names: Record<string, string>,
): string {
  if (value === null || value === undefined || isEmpty(value)) return "—";
  if (Array.isArray(value)) return value.map((one) => fieldText(field, one, names)).join(", ");
  const { type, options } = field;
  if (type === "boolean") return value ? t("Sí") : t("No");
  if (type === "select")
    return options.choices?.find((choice) => choice.id === value)?.name ?? t("Sin acceso");
  if (isLink(type)) return names[String(value)] ?? t("Sin acceso");
  if (type === "date") return showDay(String(value));
  if (type === "datetime")
    return new Date(String(value)).toLocaleString(intl(), {
      dateStyle: "medium",
      timeStyle: "short",
    });
  if (typeof value !== "number") return String(value);
  if (type === "minutes") return showMinutes(value);
  const decimals = options.decimals;
  if (type === "money" && options.currency)
    return new Intl.NumberFormat(intl(), {
      style: "currency",
      currency: options.currency,
      minimumFractionDigits: decimals ?? 2,
    }).format(value);
  if (type === "percent")
    return new Intl.NumberFormat(intl(), {
      style: "percent",
      maximumFractionDigits: decimals ?? 6,
    }).format(value / 100);
  return new Intl.NumberFormat(intl(), { maximumFractionDigits: decimals ?? 6 }).format(value);
}

export const RISK_SAYS: Record<Risk["level"], string> = {
  low: "Riesgo estimado: bajo ({score} de {max})",
  medium: "Riesgo estimado: medio ({score} de {max})",
  high: "Riesgo estimado: alto ({score} de {max})",
};

/** What the tracker shows. */
export const ONLY = { issues: "Todos los del tracker", triage: "Por clasificar" } as const;
export type Only = keyof typeof ONLY;

// ── Before something that may carry a password ───────────────────────────────

const SECRET_ASKS = {
  upload: {
    text: "Parece que lleva una contraseña o una clave. ¿Subirlo igualmente?",
    action: "Subirlo igualmente",
  },
  send: {
    text: "Parece que lleva una contraseña o una clave. ¿Enviarlo igualmente?",
    action: "Enviarlo igualmente",
  },
  save: {
    text: "Parece que lleva una contraseña o una clave. ¿Guardarlo igualmente?",
    action: "Guardarlo igualmente",
  },
} as const;

/**
 * Ask before sending what looks like a password or a key (`looksSecret`). `check` answers whether
 * to go on; `element` is the question, to be drawn by whoever uses it.
 */
export function useSecretCheck(): {
  check: (texts: readonly string[], kind: keyof typeof SECRET_ASKS) => Promise<boolean>;
  element: ReactNode;
} {
  const [asking, setAsking] = useState<{
    kind: keyof typeof SECRET_ASKS;
    answer: (yes: boolean) => void;
  } | null>(null);
  const check = useCallback(
    (texts: readonly string[], kind: keyof typeof SECRET_ASKS) =>
      texts.some(looksSecret)
        ? new Promise<boolean>((resolve) =>
            setAsking({
              kind,
              answer: (yes) => {
                setAsking(null);
                resolve(yes);
              },
            }),
          )
        : Promise.resolve(true),
    [],
  );
  const element = asking
    ? createElement(Sure, {
        title: t("Puede que lleve una clave"),
        text: t(SECRET_ASKS[asking.kind].text),
        action: t(SECRET_ASKS[asking.kind].action),
        onClose: () => asking.answer(false),
        onYes: async () => asking.answer(true),
      })
    : null;
  return { check, element };
}
