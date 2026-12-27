/**
 * How far a project is (docs/PROJECTS-SCHEDULING.md, section 5). The methods give different true
 * figures, so each one comes with what it counted: the screen always says both.
 */

export type ProgressMethod = "packages" | "weighted" | "effort" | "deliverables";

export type ProgressItem = {
  /** By its state: finished, or out of the project. */
  state: "open" | "done" | "cancelled";
  /** With something under it: only what is under it counts, or it would count twice. */
  parent: boolean;
  milestone: boolean;
  archived: boolean;
  deliverable: boolean;
  approved: boolean;
  /** 0 to 100. */
  progress: number;
  weight: number;
  /** Minutes; null: not known, which is not zero. */
  estimated: number | null;
  remaining: number | null;
};

export type Progress = {
  method: ProgressMethod;
  /** Null: there is nothing to count, which is neither 0% nor 100%. */
  percent: number | null;
  counted: number;
  /** Of those that could count, how many do not say what the method needs. */
  missing: number;
};

const bounded = (value: number) => Math.min(100, Math.max(0, value));

export function progressOf(items: readonly ProgressItem[], method: ProgressMethod): Progress {
  const live = items.filter(
    (item) => item.state !== "cancelled" && !(item.archived && item.state === "open"),
  );
  const leaves = live.filter((item) => !item.parent);
  let done = 0;
  let whole = 0;
  let counted = 0;
  let missing = 0;
  const add = (part: number, of: number) => {
    done += part;
    whole += of;
    counted += 1;
  };
  if (method === "deliverables") {
    for (const item of live) if (item.deliverable) add(item.approved ? 1 : 0, 1);
  } else if (method === "weighted") {
    for (const item of leaves)
      if (item.weight > 0) {
        const share = item.state === "done" ? 100 : bounded(item.progress);
        add((share * item.weight) / 100, item.weight);
      }
  } else {
    for (const item of leaves) {
      if (item.milestone) continue;
      if (method === "packages") add(item.state === "done" ? 1 : 0, 1);
      else if (!item.estimated) missing += 1;
      else {
        const left = item.state === "done" ? 0 : (item.remaining ?? item.estimated);
        // More left than was estimated is nothing done, not less than nothing.
        add(Math.max(0, item.estimated - left), item.estimated);
      }
    }
  }
  // Rounded down: 100% is said only when everything is done.
  const percent = whole > 0 ? Math.floor((done * 100) / whole + 1e-9) : null;
  return { method, percent, counted, missing };
}
