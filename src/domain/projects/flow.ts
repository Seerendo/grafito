import { z } from "zod";
import {
  type Draft,
  type Fault,
  type FormField,
  isColumn,
  isEmpty,
  nameOf,
  type Problem,
  shownFields,
  valueAt,
} from "./fields.ts";

/**
 * Workflows: which states a type of package has, who may take it from one to another and what that
 * asks for. A published version is one document that never changes; every condition is from a
 * closed list, with no expressions. The server and the browser ask the same functions, and the
 * server's answer is the one that counts.
 */

/**
 * What somebody is in a package. Watching is not here on purpose: anybody may start to watch, and
 * that would be a way to give oneself a transition.
 */
export const PEOPLE = [
  "author",
  "assignee",
  "responsible",
  "collaborator",
  "reviewer",
  "approver",
] as const;
export type Person = (typeof PEOPLE)[number];
const isPerson = (name: string): name is Person => (PEOPLE as readonly string[]).includes(name);

export const MAX_VOTES = 10;
/** The level in a project from which somebody works in it: 1 reads, 2 works, 3 manages. */
const WORKS = 2;

const id = z.string().regex(/^[\w-]{1,64}$/);
const roles = z.array(id).max(50).default([]);
const people = z.array(z.enum(PEOPLE)).max(PEOPLE.length).default([]);
const names = z.array(z.string().min(1).max(80)).max(100);

const transition = z.strictObject({
  id,
  name: z.string().trim().min(1).max(80),
  from: z.array(id).min(1).max(50),
  to: id,
  /** Any of these roles or people is enough; with none, anybody who works in the project. */
  roles,
  people,
  /** Roles or people who cannot, whatever else they are. */
  notBy: z.array(id).max(50).default([]),
  require: z
    .strictObject({
      fields: names.default([]),
      comment: z.boolean().default(false),
      evidence: z.number().int().min(0).max(20).default(0),
      childrenClosed: z.boolean().default(false),
    })
    .prefault({}),
  approval: z
    .strictObject({ votes: z.number().int().min(1).max(1000), roles, people })
    .nullable()
    .default(null),
  /** Whether a rule may make it; not unless somebody said so. */
  rules: z.boolean().optional(),
});

export const flowSchema = z.strictObject({
  start: z.string().max(64),
  statuses: z.array(id).max(50),
  transitions: z.array(transition).max(300),
  /** By state, the columns and custom fields that are not edited in it. */
  readOnly: z.record(id, names).default({}),
});
export type Flow = z.infer<typeof flowSchema>;
export type Transition = Flow["transitions"][number];
export type Approval = NonNullable<Transition["approval"]>;

/** The definition with everything it leaves out filled in, or null if it is not one. */
export function readFlow(raw: unknown): Flow | null {
  const read = flowSchema.safeParse(raw);
  return read.success ? read.data : null;
}

/** The custom fields its transitions ask for: a project cannot hide them (`needed` in `formOf`). */
export function neededFields(flow: Flow): Set<string> {
  const asked = flow.transitions.flatMap((item) => item.require.fields);
  return new Set(asked.filter((name) => name.startsWith("fields.")).map((name) => name.slice(7)));
}

/** Whether being that in a package lets do something in a flow, or stops it. */
export const countsIn = (flow: Flow, person: Person): boolean =>
  flow.transitions.some(
    (item) =>
      item.people.includes(person) ||
      item.notBy.includes(person) ||
      item.approval?.people.includes(person),
  );

// ---------------------------------------------------------------------------- Publishing

export type Category = "open" | "active" | "done" | "cancelled";
export const isClosed = (category: Category): boolean =>
  category === "done" || category === "cancelled";

/** What there is in the installation when a version is going to be published. */
export type Catalogue = {
  statuses: readonly { id: string; category: Category; archived: boolean }[];
  roles: readonly { id: string; level: number; archived: boolean }[];
  /** Ids of the custom fields in the forms of the types that use the flow. */
  fields: ReadonlySet<string>;
  /** Roles that somebody has in some project. */
  given: ReadonlySet<string>;
};
/** Where the editor shows it: a transition, a state, or the whole flow. */
export type FlowProblem = Fault & { transition?: string; status?: string };

/** All that can be reached from some states, them included. */
function reach(from: Iterable<string>, steps: ReadonlyMap<string, readonly string[]>): Set<string> {
  const seen = new Set(from);
  // A set also goes through what is added while it is being read.
  for (const status of seen) for (const next of steps.get(status) ?? []) seen.add(next);
  return seen;
}

/** What stops publishing a version, and what is only worth a look. */
export function checkFlow(
  flow: Flow,
  catalogue: Catalogue,
): { stops: FlowProblem[]; warns: FlowProblem[] } {
  const stops: FlowProblem[] = [];
  const warns: FlowProblem[] = [];
  const inFlow = new Set(flow.statuses);
  const statusOf = new Map(catalogue.statuses.map((item) => [item.id, item]));
  const roleOf = new Map(catalogue.roles.map((item) => [item.id, item]));
  const exists = (name: string) =>
    name.startsWith("fields.") ? catalogue.fields.has(name.slice(7)) : isColumn(name);

  if (!inFlow.has(flow.start)) stops.push({ message: "Elige el estado inicial del flujo." });
  if (inFlow.size < flow.statuses.length)
    stops.push({ message: "Hay un estado repetido en el flujo." });
  for (const status of inFlow)
    if (statusOf.get(status)?.archived !== false)
      stops.push({ status, message: "Ese estado no existe o está archivado." });

  const ids = new Set<string>();
  const forward = new Map<string, string[]>();
  const back = new Map<string, string[]>();
  for (const item of flow.transitions) {
    const stop = (message: string, vars?: Fault["vars"]) =>
      stops.push({ transition: item.id, message, ...(vars && { vars }) });
    if (ids.has(item.id)) stop("Hay dos transiciones con el mismo identificador.");
    ids.add(item.id);
    if (![...item.from, item.to].every((status) => inFlow.has(status)))
      stop("La transición usa un estado que no está en el flujo.");
    for (const status of item.from) {
      if (!inFlow.has(status) || !inFlow.has(item.to)) continue;
      forward.set(status, [...(forward.get(status) ?? []), item.to]);
      back.set(item.to, [...(back.get(item.to) ?? []), status]);
    }
    const named = new Set([
      ...item.roles,
      ...(item.approval?.roles ?? []),
      ...item.notBy.filter((name) => !isPerson(name)),
    ]);
    for (const role of named) {
      if (roleOf.get(role)?.archived !== false)
        stop("El rol «{role}» no existe o está archivado.", { role });
      else if (!catalogue.given.has(role) && !item.notBy.includes(role))
        warns.push({
          transition: item.id,
          message: "Nadie tiene todavía el rol «{role}» en ningún proyecto.",
          vars: { role },
        });
    }
    for (const field of item.require.fields)
      if (!exists(field))
        stop("Pide el campo «{field}», que no tiene ningún tipo de este flujo.", { field });

    const somebody = (who: Pick<Transition, "roles" | "people">) =>
      (!who.roles.length && !who.people.length) ||
      who.people.some((person) => !item.notBy.includes(person)) ||
      who.roles.some(
        // One that does not exist was told above.
        (role) => !item.notBy.includes(role) && (roleOf.get(role)?.level ?? WORKS) >= WORKS,
      );
    if (!somebody(item)) stop("Nadie podría hacer esta transición.");
    if (item.approval && !somebody(item.approval)) stop("Nadie podría aprobar esta transición.");
    if (item.approval && item.approval.votes > MAX_VOTES)
      stop("Una aprobación pide como máximo {max} votos.", { max: MAX_VOTES });
  }

  for (const [status, fields] of Object.entries(flow.readOnly)) {
    if (!inFlow.has(status))
      stops.push({ status, message: "Protege campos en un estado que no está en el flujo." });
    // A misspelt name would leave open what somebody believes is protected.
    for (const field of fields)
      if (!exists(field))
        stops.push({
          status,
          message: "Protege el campo «{field}», que no tiene ningún tipo de este flujo.",
          vars: { field },
        });
  }

  const closed = [...inFlow].filter((status) => {
    const category = statusOf.get(status)?.category;
    return category !== undefined && isClosed(category);
  });
  const reached = reach(inFlow.has(flow.start) ? [flow.start] : inFlow, forward);
  const ends = reach(closed, back);
  if (!closed.length) stops.push({ message: "El flujo no tiene ningún estado cerrado." });
  for (const status of inFlow) {
    if (!reached.has(status))
      stops.push({ status, message: "No se puede llegar a este estado desde el inicial." });
    if (closed.length && !ends.has(status))
      stops.push({ status, message: "Desde este estado no se puede llegar a ninguno cerrado." });
  }
  for (const status of closed)
    if ([...reach([status], forward)].every((next) => closed.includes(next)))
      warns.push({ status, message: "Lo que llegue a este estado no se podrá reabrir." });
  return { stops, warns };
}

/** What is new, gone and different in a version, by the ids of its states and transitions. */
export function flowDiff(old: Flow | null, next: Flow) {
  const was = new Map((old?.transitions ?? []).map((item) => [item.id, item]));
  const now = new Map(next.transitions.map((item) => [item.id, item]));
  const states = old?.statuses ?? [];
  return {
    states: {
      added: next.statuses.filter((status) => !states.includes(status)),
      removed: states.filter((status) => !next.statuses.includes(status)),
    },
    transitions: {
      added: next.transitions.filter((item) => !was.has(item.id)).map((item) => item.name),
      removed: [...was.values()].filter((item) => !now.has(item.id)).map((item) => item.name),
      changed: next.transitions
        .filter((item) => {
          const before = was.get(item.id);
          return before && JSON.stringify(before) !== JSON.stringify(item);
        })
        .map((item) => item.name),
    },
    protects: JSON.stringify(old?.readOnly ?? {}) !== JSON.stringify(next.readOnly),
  };
}

// ---------------------------------------------------------------------------- Transitions

/** Somebody before a package: their level and roles in its project, and what they are in it. */
export type Actor = {
  level: number;
  roles: readonly string[];
  people: readonly Person[];
  /** What they were in it before: who did the work does not stop having done it by giving it away. */
  been?: readonly Person[];
  /** The system's administrator: no role is asked of them, but what is `notBy` them still is not. */
  passes?: boolean;
};

/** Managing the project does not skip this: who manages can take the role, and that is seen. */
function may(
  actor: Actor,
  who: Pick<Transition, "roles" | "people">,
  notBy: readonly string[],
): boolean {
  if (actor.level < WORKS) return false;
  const isOrWas: readonly string[] = [...actor.roles, ...actor.people, ...(actor.been ?? [])];
  if (notBy.some((name) => isOrWas.includes(name))) return false;
  return (
    actor.passes === true ||
    (!who.roles.length && !who.people.length) ||
    who.roles.some((role) => actor.roles.includes(role)) ||
    who.people.some((person) => actor.people.includes(person))
  );
}

/** The transitions somebody may make from a state, for the buttons and the columns of a board. */
export function transitionsFor(flow: Flow, status: string, actor: Actor): Transition[] {
  return flow.transitions.filter(
    (item) => item.from.includes(status) && may(actor, item, item.notBy),
  );
}

/** Whether somebody may vote it. Who cannot make the transition cannot approve it either. */
export const mayVote = (item: Transition, actor: Actor): boolean =>
  item.approval !== null && may(actor, item.approval, item.notBy);

/** The package as it would be with what the transition carries, and what is known around it. */
export type Facts = {
  form: readonly FormField[];
  draft: Draft;
  comment: string;
  /** Files and documents given as evidence. */
  evidence: number;
  openChildren: number;
};

/**
 * All that a transition lacks, at once. A custom field that this type does not have, or that does
 * not apply with these values, is not asked for: nobody could fill it in.
 */
export function missingFor(item: Transition, facts: Facts): Problem[] {
  const { fields, comment, evidence, childrenClosed } = item.require;
  const missing: Problem[] = [];
  const shown = new Set(shownFields(facts.form, facts.draft).map(({ field }) => nameOf(field.id)));
  for (const field of new Set(fields))
    if ((isColumn(field) || shown.has(field)) && isEmpty(valueAt(facts.draft, field)))
      missing.push({ field, message: "Este campo es obligatorio." });
  if (comment && !facts.comment.trim())
    missing.push({ field: "comment", message: "Escribe un comentario." });
  if (facts.evidence < evidence)
    missing.push({
      field: "evidence",
      message: "Faltan evidencias: {have} de {need}.",
      vars: { have: facts.evidence, need: evidence },
    });
  if (childrenClosed && facts.openChildren > 0)
    missing.push({
      field: "children",
      message: "Quedan subtareas abiertas: {n}.",
      vars: { n: facts.openChildren },
    });
  return missing;
}

export type Outcome =
  | ({ kind: "refused"; reason: "unknown" | "state" | "person" } & Fault)
  | { kind: "missing"; missing: Problem[] }
  /** With an approval, the package waits in its state until the votes arrive. */
  | { kind: "ready"; to: string; approval: Approval | null };

/** Whether somebody may make a transition now. Asked again with the last vote of an approval. */
export function checkTransition(
  flow: Flow,
  transitionId: string,
  status: string,
  actor: Actor,
  facts: Facts,
): Outcome {
  const refused = (reason: "unknown" | "state" | "person", message: string): Outcome => ({
    kind: "refused",
    reason,
    message,
  });
  const item = flow.transitions.find((one) => one.id === transitionId);
  if (!item) return refused("unknown", "Esa transición no existe en este flujo.");
  if (!item.from.includes(status))
    return refused("state", "Esa transición no sale del estado en que está ahora.");
  if (!may(actor, item, item.notBy)) return refused("person", "No puedes hacer esa transición.");
  const missing = missingFor(item, facts);
  if (missing.length) return { kind: "missing", missing };
  return { kind: "ready", to: item.to, approval: item.approval };
}

/** How an approval stands. One rejection ends it, and each account counts once. */
export function countVotes(
  approval: Approval,
  votes: readonly { userId: string; approves: boolean }[],
): { state: "waiting" | "approved" | "rejected"; left: number } {
  const yes = new Set(votes.filter((vote) => vote.approves).map((vote) => vote.userId));
  const left = Math.max(0, approval.votes - yes.size);
  if (votes.some((vote) => !vote.approves)) return { state: "rejected", left };
  return { state: left ? "waiting" : "approved", left };
}

/**
 * Of some columns and custom fields, those that cannot be edited in a state. What a transition
 * asks for may be written with it, or a protected empty field would never let anybody through.
 */
export function lockedIn(
  flow: Flow,
  status: string,
  touched: Iterable<string>,
  item?: Transition,
): string[] {
  const locked = new Set(Object.hasOwn(flow.readOnly, status) ? flow.readOnly[status] : []);
  for (const name of item?.require.fields ?? []) locked.delete(name);
  return [...touched].filter((name) => locked.has(name));
}

// ---------------------------------------------------------------------------- Another version

/** Where the packages of each state that is no longer in the flow go. */
export type StatusMap = Readonly<Record<string, string>>;

/** The states with packages that the new version does not have. `counts`: packages by state. */
export function lostStatuses(
  counts: ReadonlyMap<string, number>,
  next: Flow,
): { status: string; count: number }[] {
  return [...counts]
    .filter(([status, count]) => count > 0 && !next.statuses.includes(status))
    .map(([status, count]) => ({ status, count }));
}

/** What stops moving a project to a version. */
export function checkMove(
  counts: ReadonlyMap<string, number>,
  next: Flow,
  map: StatusMap,
): FlowProblem[] {
  const problems: FlowProblem[] = lostStatuses(counts, next)
    .filter(({ status }) => !Object.hasOwn(map, status))
    .map(({ status }) => ({ status, message: "Elige a qué estado pasan sus paquetes." }));
  for (const [status, to] of Object.entries(map)) {
    // The map is not a way to change states that go on: that is what transitions are for.
    if (next.statuses.includes(status))
      problems.push({
        status,
        message: "Ese estado sigue en el flujo: sus paquetes no se mueven.",
      });
    else if (!next.statuses.includes(to))
      problems.push({ status, message: "El estado de destino no está en la versión nueva." });
  }
  return problems;
}

/** The state of a package in the new version; `checkMove` said before that there is one. */
export function movedStatus(status: string, next: Flow, map: StatusMap): string {
  if (next.statuses.includes(status)) return status;
  const to = Object.hasOwn(map, status) ? map[status] : undefined;
  if (to === undefined || !next.statuses.includes(to))
    throw new Error(`No destination for the state ${status}`);
  return to;
}
