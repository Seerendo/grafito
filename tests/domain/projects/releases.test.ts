import assert from "node:assert/strict";
import { test } from "node:test";
import {
  draftNotes,
  groupOf,
  isLate,
  markdownText,
  noteGroupOf,
  roadmapDays,
  roadmapOf,
  versionMethod,
  type NoteItem,
  type ReleaseItem,
} from "../../../src/domain/projects/releases.ts";

const item = (more: Partial<ReleaseItem> = {}): ReleaseItem => ({
  state: "open",
  issue: false,
  planning: "work",
  icon: "task",
  ...more,
});

test("each package in its group: the kind first, then whether it is finished", () => {
  assert.equal(groupOf(item()), "planned");
  assert.equal(groupOf(item({ state: "done" })), "done");
  assert.equal(groupOf(item({ issue: true, icon: "bug" })), "pending");
  assert.equal(groupOf(item({ issue: true, icon: "bug", state: "done" })), "fixed");
  assert.equal(groupOf(item({ icon: "requirement", state: "done" })), "requirements");
  assert.equal(groupOf(item({ icon: "deliverable" })), "deliverables");
  assert.equal(groupOf(item({ planning: "milestone", icon: "milestone" })), "milestones");
  assert.equal(groupOf(item({ state: "cancelled", issue: true })), null, "cancelled: in none");
  assert.equal(versionMethod("manual"), "packages");
  assert.equal(versionMethod("effort"), "effort");
});

test("the notes: finished ones by group, with reference and title, nothing that formats", () => {
  const note = (ref: string, title: string, more: Partial<ReleaseItem> = {}): NoteItem => ({
    ...item({ state: "done", ...more }),
    ref,
    title,
  });
  const headings = { features: "Novedades", fixes: "Errores corregidos", others: "Otros" };
  const items = [
    note("WEB-1", "Pantalla [nueva](http://x)"),
    note("WEB-2", "Fallo\nal guardar", { issue: true, icon: "bug" }),
    note("WEB-3", "Manual", { icon: "deliverable" }),
    note("WEB-4", "Fase uno", { planning: "summary", icon: "phase" }),
    note("WEB-5", "Requisito", { icon: "requirement" }),
    note("WEB-6", "Hito", { planning: "milestone", icon: "milestone" }),
    { ...note("WEB-7", "Sin terminar"), state: "open" as const },
  ];
  assert.equal(
    draftNotes(items, headings),
    [
      "## Novedades",
      "",
      "- WEB-1 Pantalla \\[nueva\\](http://x)",
      "- WEB-5 Requisito",
      "",
      "## Errores corregidos",
      "",
      "- WEB-2 Fallo al guardar",
      "",
      "## Otros",
      "",
      "- WEB-3 Manual",
      "- WEB-4 Fase uno",
      "",
    ].join("\n"),
  );
  assert.equal(noteGroupOf(items[5]!), null, "a milestone is no change");
  assert.equal(draftNotes([items[6]!], headings), "", "nothing finished: nothing");
  assert.equal(markdownText("a*b_c`d<e>"), "a\\*b\\_c\\`d\\<e\\>");
});

test("in the roadmap: a strip from its start, a mark alone, and those without a date apart", () => {
  const { placed, undated } = roadmapOf([
    { id: "a", state: "open", startDate: "2027-01-01", dueDate: "2027-03-01" },
    { id: "b", state: "open", startDate: null, dueDate: "2027-02-01" },
    { id: "c", state: "open", startDate: "2027-01-01", dueDate: null },
    { id: "d", state: "released", startDate: "2027-05-01", dueDate: "2027-04-01" },
    { id: "e", state: "closed", startDate: null, dueDate: null },
  ]);
  assert.deepEqual(placed, [
    { id: "b", kind: "mark", start: "2027-02-01", finish: "2027-02-01" },
    { id: "a", kind: "strip", start: "2027-01-01", finish: "2027-03-01" },
    { id: "d", kind: "mark", start: "2027-04-01", finish: "2027-04-01" },
  ]);
  assert.deepEqual(undated, ["c", "e"], "a start alone is no date to place");
  assert.deepEqual(roadmapDays(placed.slice(0, 1), "2026-12-27"), [
    "2026-12-27",
    "2027-02-01",
    "2027-02-01",
  ]);
});

test("late: open and past its date, not on it, nor released", () => {
  assert.equal(isLate({ state: "open", dueDate: "2026-12-26" }, "2026-12-27"), true);
  assert.equal(isLate({ state: "open", dueDate: "2026-12-27" }, "2026-12-27"), false);
  assert.equal(isLate({ state: "released", dueDate: "2026-12-01" }, "2026-12-27"), false);
  assert.equal(isLate({ state: "open", dueDate: null }, "2026-12-27"), false);
});
