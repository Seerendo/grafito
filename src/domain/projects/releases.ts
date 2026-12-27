import { dayNumber } from "../calendar/time.ts";
import type { ProgressMethod } from "./progress.ts";

/**
 * Versions as a plan (docs/PROJECTS-SCHEDULING.md, 10): what goes in each group of one, the draft
 * of its notes and where it sits in the roadmap. A target date warns and moves nothing.
 */

/** What a package says about itself that decides its group. */
export type ReleaseItem = {
  /** By the category of its state. */
  state: "open" | "done" | "cancelled";
  issue: boolean;
  planning: "work" | "summary" | "milestone";
  icon: string;
};

/** In the order they are shown. */
export const RELEASE_GROUPS = [
  "planned",
  "pending",
  "fixed",
  "done",
  "requirements",
  "deliverables",
  "milestones",
] as const;
export type ReleaseGroup = (typeof RELEASE_GROUPS)[number];

/**
 * Its group; null if cancelled, which goes in none. The kind goes first: a requirement or a
 * deliverable stays in its group, open or finished, and so does a milestone.
 */
export function groupOf(item: ReleaseItem): ReleaseGroup | null {
  if (item.state === "cancelled") return null;
  if (item.planning === "milestone") return "milestones";
  if (item.icon === "deliverable") return "deliverables";
  if (item.icon === "requirement") return "requirements";
  if (item.issue) return item.state === "done" ? "fixed" : "pending";
  return item.state === "done" ? "done" : "planned";
}

/** The progress of a version counts as its project does; a manual figure is of the whole project. */
export const versionMethod = (method: ProgressMethod | "manual"): ProgressMethod =>
  method === "manual" ? "packages" : method;

export const NOTE_GROUPS = ["features", "fixes", "others"] as const;
export type NoteGroup = (typeof NOTE_GROUPS)[number];
export type NoteItem = ReleaseItem & { ref: string; title: string };

/** Of a finished one, where it goes in the notes; null: not finished, or a milestone, which is no change. */
export function noteGroupOf(item: ReleaseItem): NoteGroup | null {
  if (item.state !== "done" || item.planning === "milestone") return null;
  if (item.issue) return "fixes";
  if (item.icon === "deliverable" || item.planning === "summary") return "others";
  return "features";
}

/** A title as plain text inside Markdown: on one line, and nothing in it makes a link or a format. */
export const markdownText = (text: string) =>
  text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\`*_[\]<>|~]/g, (found) => `\\${found}`);

/**
 * The draft of the notes: one heading for each group that has something, a line for each package
 * with its reference and title, in the order given. Empty: nothing finished.
 */
export function draftNotes(
  items: readonly NoteItem[],
  headings: Readonly<Record<NoteGroup, string>>,
): string {
  const parts: string[] = [];
  for (const group of NOTE_GROUPS) {
    const lines = items
      .filter((item) => noteGroupOf(item) === group)
      .map((item) => `- ${item.ref} ${markdownText(item.title)}`);
    if (lines.length) parts.push(`## ${markdownText(headings[group])}\n\n${lines.join("\n")}`);
  }
  return parts.length ? `${parts.join("\n\n")}\n` : "";
}

export type VersionDates = {
  id: string;
  state: "open" | "released" | "closed";
  startDate: string | null;
  dueDate: string | null;
};

/** Open, and its target date is gone. */
export const isLate = (version: Pick<VersionDates, "state" | "dueDate">, today: string) =>
  version.state === "open" && version.dueDate !== null && version.dueDate < today;

/** Where it goes in the roadmap: a strip from its start, or only a mark on its target date. */
export type Placed = { id: string; kind: "strip" | "mark"; start: string; finish: string };

/**
 * Those with a target date, by it, and the rest apart: a start alone is no date to place. A start
 * after its target is drawn as the mark alone.
 */
export function roadmapOf(versions: readonly VersionDates[]): {
  placed: Placed[];
  undated: string[];
} {
  const placed: Placed[] = [];
  const undated: string[] = [];
  for (const version of versions) {
    const due = version.dueDate;
    if (!due) undated.push(version.id);
    else if (version.startDate && version.startDate <= due)
      placed.push({ id: version.id, kind: "strip", start: version.startDate, finish: due });
    else placed.push({ id: version.id, kind: "mark", start: due, finish: due });
  }
  placed.sort(
    (a, b) => dayNumber(a.finish) - dayNumber(b.finish) || dayNumber(a.start) - dayNumber(b.start),
  );
  return { placed, undated };
}

/** The days the drawing holds: every version placed, and today. */
export const roadmapDays = (placed: readonly Placed[], today: string): string[] => [
  today,
  ...placed.flatMap((one) => [one.start, one.finish]),
];
