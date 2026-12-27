import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { failed, fieldLabel, type Failure } from "@/app/projects/work";
import { toast } from "@/app/toast";
import type { Choice, Field, FieldOptions, FieldType } from "@/domain/projects/fields";
import { COLUMNS } from "@/domain/projects/fields";
import type { Flow, Person } from "@/domain/projects/flow";
import { uuid } from "@/lib/uuid";
import { workSetup } from "@/server/work-setup.functions";

/** How the types, fields, forms and workflows of the packages are set up, for their screens. */

export type Setup = Extract<Awaited<ReturnType<typeof workSetup>>, { ok: true }>;
export type SetupType = Setup["types"][number];
export type SetupFlow = Setup["flows"][number];
export type SetupRow = Setup["rows"][number];

export const COLORS = ["slate", "blue", "green", "amber", "red", "violet"] as const;
export type Color = (typeof COLORS)[number];
export const asColor = (color: string): Color => COLORS.find((one) => one === color) ?? "slate";

export function colorName(color: string): string {
  if (color === "blue") return t("Azul");
  if (color === "green") return t("Verde");
  if (color === "amber") return t("Ámbar");
  if (color === "red") return t("Rojo");
  if (color === "violet") return t("Violeta");
  return t("Gris");
}

export const CATEGORIES = ["open", "active", "done", "cancelled"] as const;
export function categoryName(category: string | null): string {
  if (category === "active") return t("En curso");
  if (category === "done") return t("Terminado");
  if (category === "cancelled") return t("Cancelado");
  return t("Por empezar o en espera");
}

/** The icons `iconOf` knows, with their names. */
export const ICONS: Record<string, string> = {
  task: "Tarea",
  phase: "Fase",
  milestone: "Hito",
  deliverable: "Entregable",
  requirement: "Requerimiento",
  bug: "Error",
  incident: "Incidente",
  request: "Solicitud",
  risk: "Riesgo",
  epic: "Épica",
  story: "Historia de usuario",
  vulnerability: "Vulnerabilidad",
  infrastructure: "Problema de infraestructura",
};

export const PLANNING: Record<SetupType["planning"], string> = {
  work: "Trabajo con fechas",
  summary: "Agrupa a otros",
  milestone: "Un día",
};

export const PERSON_NAME: Record<Person, string> = {
  author: "Autor",
  assignee: "Asignado",
  responsible: "Responsable",
  collaborator: "Colaborador",
  reviewer: "Revisor",
  approver: "Aprobador",
};

export const FIELD_TYPE: Record<FieldType, string> = {
  text: "Texto corto",
  long: "Texto largo",
  integer: "Número entero",
  decimal: "Número con decimales",
  percent: "Porcentaje",
  money: "Dinero",
  date: "Fecha",
  datetime: "Fecha y hora",
  boolean: "Sí o no",
  select: "Lista de opciones",
  user: "Persona",
  team: "Equipo",
  project: "Proyecto",
  package: "Paquete",
  document: "Documento",
  url: "Enlace",
  email: "Correo",
  minutes: "Minutos",
};

export const VERSION_STATE = { open: "Abierta", released: "Publicada", closed: "Cerrada" } as const;

// Classes of these screens; the rest come from look.ts.
export const QUIET =
  "inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm text-muted hover:text-fg disabled:opacity-50";
export const SECTION = "grid gap-3 rounded-lg border border-line bg-surface p-4";
export const ICON_BUTTON =
  "grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg disabled:opacity-40";

/** The whole setup, of all projects or with what one project uses and changes. */
export function useSetup(projectId: string | null) {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async (): Promise<Setup | null> => {
    const answer = await workSetup({ data: { projectId } }).catch(() => null);
    if (answer?.ok) setSetup(answer);
    setError(answer?.ok ? "" : failed(answer).error);
    return answer?.ok ? answer : null;
  }, [projectId]);
  useEffect(() => {
    void load();
  }, [load]);
  return { setup, error, load };
}

type Answer = { ok: true } | { ok: false; error: string };
/** One save at a time; a failure is told, and what is shown read again when it went well. */
export function useSender(reload: () => Promise<unknown>) {
  const [busy, setBusy] = useState<string | null>(null);
  const sending = useRef(false);
  const send = useCallback(
    async (what: string, call: () => Promise<Answer>): Promise<boolean> => {
      if (sending.current) return false;
      sending.current = true;
      setBusy(what);
      const answer = await call().catch(() => failed(null));
      if (answer.ok) await reload();
      else toast(t(answer.error), "danger");
      sending.current = false;
      setBusy(null);
      return answer.ok;
    },
    [reload],
  );
  return { busy, send };
}

/** What the server says of one field, in the person's language. */
export const faultsOf = (failure: Failure | null, field: string): string[] =>
  (failure?.fields ?? [])
    .filter((one) => one.field === field)
    .map((one) => t(one.message, one.vars));

// ── Fields ───────────────────────────────────────────────────────────────────

const NUMBERS: ReadonlySet<FieldType> = new Set([
  "integer",
  "decimal",
  "percent",
  "money",
  "minutes",
]);
const WITH_DECIMALS: ReadonlySet<FieldType> = new Set(["decimal", "percent", "money"]);
const WRITTEN: ReadonlySet<FieldType> = new Set(["text", "long", "url", "email"]);
export const isNumber = (type: FieldType) => NUMBERS.has(type);
export const hasDecimals = (type: FieldType) => WITH_DECIMALS.has(type);
export const isWritten = (type: FieldType) => WRITTEN.has(type);

/** A field as its dialog edits it: numbers as written, the initial value as one text. */
export type FieldDraft = {
  id?: string;
  name: string;
  type: FieldType;
  multiple: boolean;
  min: string;
  max: string;
  decimals: string;
  currency: string;
  choices: Choice[];
  /** «true»/«false», «today», «now», «me», a number, a choice or a text. */
  initial: string;
  archived: boolean;
};

export function fieldDraft(field?: Field): FieldDraft {
  const options = field?.options ?? {};
  const value = options.default;
  const first = Array.isArray(value) ? value[0] : value;
  return {
    id: field?.id,
    name: field?.name ?? "",
    type: field?.type ?? "text",
    multiple: field?.multiple ?? false,
    min: options.min === undefined ? "" : String(options.min),
    max: options.max === undefined ? "" : String(options.max),
    decimals: options.decimals === undefined ? "" : String(options.decimals),
    currency: options.currency ?? "EUR",
    choices: options.choices ?? [],
    initial: first === undefined ? "" : String(first),
    archived: field?.archived ?? false,
  };
}

const numberOf = (text: string) => (text.trim() === "" ? undefined : Number(text));

/** The options as the server keeps them: only those the type has. */
export function optionsOf(draft: FieldDraft): FieldOptions {
  const { type, initial } = draft;
  const options: FieldOptions = {};
  const put = <K extends keyof FieldOptions>(key: K, value: FieldOptions[K] | undefined) => {
    if (value !== undefined) options[key] = value;
  };
  if (isNumber(type)) {
    put("min", numberOf(draft.min));
    put("max", numberOf(draft.max));
    put("default", numberOf(initial));
  }
  if (hasDecimals(type)) put("decimals", numberOf(draft.decimals));
  if (type === "money") put("currency", draft.currency.trim().toUpperCase());
  if (type === "select") {
    put("choices", draft.choices);
    if (initial) put("default", draft.multiple ? [initial] : initial);
  }
  if (type === "boolean" && initial) put("default", initial === "true");
  if ((type === "date" || type === "datetime" || type === "user" || isWritten(type)) && initial)
    put("default", initial);
  return options;
}

export const newChoice = (): Choice => ({ id: uuid(), name: "" });

// ── Workflows ────────────────────────────────────────────────────────────────

export const emptyFlow = (): Flow => ({ start: "", statuses: [], transitions: [], readOnly: {} });
export const newTransitionId = () => `t-${uuid()}`;

type Status = { id: string; name: string; category: string | null; archived: boolean };

/** The plain one: to start, to finish and to open again, with the first states of each kind. */
export function simpleFlow(statuses: readonly Status[]): Flow {
  const first = (category: string) =>
    statuses.find((one) => !one.archived && one.category === category)?.id;
  const [open, active, done] = [first("open"), first("active"), first("done")];
  const flow: Flow = emptyFlow();
  const step = (from: string | undefined, to: string | undefined, name: string) => {
    if (!from || !to) return;
    flow.transitions.push({
      id: newTransitionId(),
      name,
      from: [from],
      to,
      roles: [],
      people: [],
      notBy: [],
      require: { fields: [], comment: false, evidence: 0, childrenClosed: false },
      approval: null,
    });
  };
  flow.statuses = [open, active, done].filter((one) => one !== undefined);
  flow.start = flow.statuses[0] ?? "";
  step(open, active, t("Empezar"));
  step(active ?? open, done, t("Terminar"));
  step(done, active ?? open, t("Reabrir"));
  return flow;
}

/** What a transition or a state may name: the columns first, then the custom fields. */
export function nameables(fields: readonly Field[]): { name: string; label: string }[] {
  return [
    ...COLUMNS.map((column) => ({ name: column, label: t(fieldLabel(column)) })),
    ...fields
      .filter((field) => !field.archived)
      .map((field) => ({ name: `fields.${field.id}`, label: t(field.name) })),
  ];
}

/** A name for Mermaid: letters, digits and spaces as they are, the rest as character codes. */
const safe = (text: string) =>
  text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[^\p{L}\p{N} .,_-]/gu, (char) => `#${char.codePointAt(0)};`) || "-";

/** The drawing of a flow: ids s0, s1… so that no name can break it. */
export function flowChart(
  flow: Flow,
  nameOf: (status: string) => string,
  closed: (status: string) => boolean,
): string {
  const ids = new Map(flow.statuses.map((status, index) => [status, `s${index}`]));
  const lines = ["stateDiagram-v2"];
  for (const [status, id] of ids) lines.push(`  ${id} : ${safe(nameOf(status))}`);
  const start = ids.get(flow.start);
  if (start) lines.push(`  [*] --> ${start}`);
  for (const item of flow.transitions) {
    const to = ids.get(item.to);
    for (const from of item.from) {
      const at = ids.get(from);
      if (at && to) lines.push(`  ${at} --> ${to} : ${safe(item.name)}`);
    }
  }
  for (const [status, id] of ids) if (closed(status)) lines.push(`  ${id} --> [*]`);
  return lines.join("\n");
}
