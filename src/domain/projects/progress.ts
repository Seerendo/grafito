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
  /** Of those counted, how many are finished, or approved. */
  finished: number;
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
  let finished = 0;
  let missing = 0;
  const add = (part: number, of: number) => {
    done += part;
    whole += of;
    counted += 1;
    if (part >= of) finished += 1;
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
  return { method, percent, counted, finished, missing };
}

export type ProgressNode = {
  id: string;
  parentId: string | null;
  state: ProgressItem["state"];
  progress: number;
  weight: number;
};

/**
 * How far each package is: one with others inside, the mean of theirs by their weight, level by
 * level; the rest, what is written in it. Finished is 100, and what is cancelled does not count.
 */
export function progressInside(
  nodes: readonly ProgressNode[],
): Map<string, { percent: number; own: boolean }> {
  const inside = new Map<string, ProgressNode[]>();
  for (const node of nodes) {
    if (!node.parentId || node.state === "cancelled") continue;
    const list = inside.get(node.parentId);
    if (list) list.push(node);
    else inside.set(node.parentId, [node]);
  }
  const said = new Map<string, { percent: number; own: boolean }>();
  /** Not rounded until the end, so that many levels do not lose what they had. */
  const exact = new Map<string, number>();
  // Without recursion: a chain of parents may be as long as the project.
  const waiting = [...nodes];
  const open = new Set<string>();
  while (waiting.length) {
    const node = waiting.at(-1)!;
    if (exact.has(node.id)) {
      waiting.pop();
      continue;
    }
    const children = inside.get(node.id) ?? [];
    const missing = children.filter((child) => !exact.has(child.id) && !open.has(child.id));
    if (missing.length && !open.has(node.id)) {
      open.add(node.id);
      waiting.push(...missing);
      continue;
    }
    waiting.pop();
    const known = children.filter((child) => exact.has(child.id));
    // All of them without weight: as if they weighed the same.
    const weigh = known.some((child) => child.weight > 0)
      ? (child: ProgressNode) => child.weight
      : () => 1;
    const whole = known.reduce((sum, child) => sum + weigh(child), 0);
    const value =
      node.state === "done"
        ? 100
        : whole
          ? known.reduce((sum, child) => sum + exact.get(child.id)! * weigh(child), 0) / whole
          : bounded(node.progress);
    exact.set(node.id, value);
    said.set(node.id, { percent: Math.floor(value + 1e-9), own: !known.length });
  }
  return said;
}
