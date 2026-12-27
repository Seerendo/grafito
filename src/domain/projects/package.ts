import type { Person } from "./flow.ts";

/** Work packages: their fields, how they are related and who is in them. No database here. */

/** What may be edited, and the column of each. The state is not here: only a transition moves it. */
export const PACKAGE_COLUMN = {
  title: "title",
  description: "description",
  acceptance: "acceptance",
  typeId: "type_id",
  parentId: "parent_id",
  priorityId: "priority_id",
  severityId: "severity_id",
  resolutionId: "resolution_id",
  assigneeId: "assignee_id",
  responsibleId: "responsible_id",
  teamId: "team_id",
  classification: "level",
  startDate: "start_date",
  endDate: "end_date",
  deadline: "deadline",
  labels: "labels",
  foundVersionId: "found_version_id",
  targetVersionId: "target_version_id",
  reserved: "reserved",
  scheduleMode: "schedule_mode",
  durationDays: "duration_days",
  durationFrom: "duration_from",
  notBefore: "not_before",
  actualStart: "actual_start",
  actualEnd: "actual_end",
  estimatedMinutes: "estimated_minutes",
  remainingMinutes: "remaining_minutes",
  allocationPercent: "allocation_percent",
  sprintId: "sprint_id",
  storyPoints: "story_points",
} as const;
export type PackageField = keyof typeof PACKAGE_COLUMN;
export const PACKAGE_FIELDS = Object.keys(PACKAGE_COLUMN) as PackageField[];

/** What a change of dates may come from: whoever writes one of these waits for the plan. */
export const PLANNING_FIELDS: ReadonlySet<string> = new Set<PackageField>([
  "typeId",
  "parentId",
  "assigneeId",
  "startDate",
  "endDate",
  "deadline",
  "scheduleMode",
  "durationDays",
  "durationFrom",
  "notBefore",
  "actualStart",
  "actualEnd",
  "estimatedMinutes",
  "allocationPercent",
]);

/** What somebody may be in a package besides its author, its assignee and its responsible. */
export const PERSON_ROLES = ["collaborator", "reviewer", "approver", "watcher"] as const;
export type PersonRole = (typeof PERSON_ROLES)[number];

/** Each relation is one row, read from both ends: this one to the other, and back. */
export const RELATIONS = {
  blocks: ["Bloquea a", "Bloqueado por"],
  relates: ["Relacionado con", "Relacionado con"],
  duplicates: ["Duplica a", "Duplicado por"],
  implements: ["Implementa", "Implementado por"],
  fixes: ["Corrige", "Corregido por"],
  verifies: ["Verifica", "Verificado por"],
  replaces: ["Sustituye a", "Sustituido por"],
  causes: ["Causa", "Causado por"],
  affects: ["Afecta a", "Afectado por"],
  requires: ["Requiere", "Requerido por"],
  delivers: ["Entrega", "Entregado por"],
} as const satisfies Record<string, readonly [string, string]>;
export type RelationKind = keyof typeof RELATIONS;
export const RELATION_KINDS = Object.keys(RELATIONS) as RelationKind[];
/** The same from both ends: it is kept once, whoever wrote it. */
export const isMutual = (kind: RelationKind): boolean => kind === "relates";

export const PURPOSES = ["reference", "evidence", "deliverable"] as const;
export type Purpose = (typeof PURPOSES)[number];

type Placed = {
  authorId: string | null;
  assigneeId: string | null;
  responsibleId: string | null;
  people: readonly { userId: string; role: PersonRole }[];
};

/** What a person is in a package, as the workflows ask for it. Watching counts for nothing. */
export function roleIn(item: Placed, userId: string): Person[] {
  const found: Person[] = [];
  if (item.authorId === userId) found.push("author");
  if (item.assigneeId === userId) found.push("assignee");
  if (item.responsibleId === userId) found.push("responsible");
  for (const { userId: id, role } of item.people)
    if (id === userId && role !== "watcher") found.push(role);
  return found;
}

type Written = { version: number | null; actorName: string; changes: readonly { field: string }[] };

/**
 * Two people at once: of the fields somebody changes on an old version, those that others have
 * changed since, and who. None: both changes stand.
 */
export function clashes(
  fields: Iterable<string>,
  since: readonly Written[],
): { field: string; by: string }[] {
  const by = new Map<string, string>();
  for (const { changes, actorName } of since)
    for (const { field } of changes) by.set(field, actorName);
  return [...fields]
    .filter((field) => by.has(field))
    .map((field) => ({ field, by: by.get(field)! }));
}

/** Rows as a tree, in their order; whose parent is not among them goes at the top. */
export function treeOf<T extends { id: string; parentId: string | null }>(
  rows: readonly T[],
): { item: T; depth: number }[] {
  const here = new Set(rows.map((row) => row.id));
  const inside = new Map<string | null, T[]>();
  for (const row of rows) {
    const parent = row.parentId && here.has(row.parentId) ? row.parentId : null;
    const list = inside.get(parent);
    if (list) list.push(row);
    else inside.set(parent, [row]);
  }
  const tree: { item: T; depth: number }[] = [];
  // Without recursion: a chain of parents may be as long as the project.
  const waiting = (inside.get(null) ?? []).map((item) => ({ item, depth: 0 })).reverse();
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    tree.push(next);
    const depth = next.depth + 1;
    for (const item of [...(inside.get(next.item.id) ?? [])].reverse())
      waiting.push({ item, depth });
  }
  return tree;
}
