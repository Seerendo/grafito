import { dateOf, dayNumber } from "../calendar/time.ts";
import {
  addLag,
  daysUntil,
  finishOf,
  nextDay,
  previousDay,
  startOf,
  startReaching,
  takeLag,
  type Amount,
  type CompiledCalendar,
} from "./calendar.ts";

/**
 * The dates of a project (docs/PROJECTS-SCHEDULING.md, section 3): those its dependencies and
 * calendars give, how far each package can slip and which ones set the end. It only calculates:
 * the preview, the simulation and the real change ask the same function, and the server writes
 * what comes out.
 *
 * Inside, a start is the number of its day and a finish that of the day after, so a finish and
 * the start that follows are the same number. A milestone is one of those limits, at the end of
 * its day.
 */

export type DependencyType = "FS" | "SS" | "FF" | "SF";

export type PlanItem = {
  id: string;
  parentId: string | null;
  mode: "manual" | "auto";
  amount: Amount | { kind: "milestone" };
  /** Key in `calendars`: «project», or the one of a person. */
  calendar: string;
  /** Those stored, both days included. Of a manual package they decide; null: it is not planned. */
  start: string | null;
  finish: string | null;
  notBefore: string | null;
  deadline: string | null;
  actualStart: string | null;
  actualFinish: string | null;
  cancelled: boolean;
  /** Of another project: its dates hold those here, and it is neither moved nor counted. */
  external?: boolean;
};

export type Dependency = {
  id: string;
  from: string;
  to: string;
  type: DependencyType;
  /** Positive: lag. Negative: lead. */
  lag: number;
  lagUnit: "working" | "calendar";
};

export type PlanInput = {
  projectStart: string;
  /** Null: the passing of time moves nothing. A date: what is left is planned from that day on. */
  statusDate: string | null;
  /** «project», which also counts the lags, and those of people. */
  calendars: ReadonlyMap<string, CompiledCalendar>;
  items: readonly PlanItem[];
  dependencies: readonly Dependency[];
};

export type PlannedItem = {
  start: string;
  finish: string;
  /** Null, like the floats, for finished work, for parents and for whoever has no hours. */
  lateStart: string | null;
  lateFinish: string | null;
  /** Working days of its calendar it may slip: without moving the end, a deadline or a manual date… */
  totalFloat: number | null;
  /** …and without moving any other package. */
  freeFloat: number | null;
  critical: boolean;
  /** Its dates are those of what is under it. */
  parent: boolean;
};

export type PlanWarning = {
  code:
    | "conflict"
    | "out_of_sequence"
    | "deadline"
    | "non_working"
    | "undated"
    | "no_capacity"
    | "no_effort"
    | "ignored_dependency";
  /** Of the package; of the dependency in the last one. */
  id: string;
};

export type PlanFailure = {
  ok: false;
  code: "cycle" | "own_ancestor" | "parent_dependency" | "horizon";
  /** The packages; those of a cycle, in its order. */
  path: string[];
};
export type Plan = {
  ok: true;
  finish: string | null;
  items: ReadonlyMap<string, PlannedItem>;
  criticalDependencies: readonly string[];
  warnings: readonly PlanWarning[];
};
export type PlanResult = PlanFailure | Plan;

/** `a` and `b` are nodes: a package, or the entry (its index) and exit (index + count) of a parent. */
type Edge = { a: number; b: number; type: DependencyType; lag: number; days: boolean; id?: string };
type Graph = {
  ok: true;
  isParent: boolean[];
  parent: number[];
  into: Edge[][];
  outOf: Edge[][];
  /** Every node after those it depends on. */
  order: number[];
  warnings: PlanWarning[];
};

const finished = (item: PlanItem) => item.actualFinish !== null;
const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const finishes = (type: DependencyType) => type === "FF" || type === "SF";
const fromFinish = (type: DependencyType) => type === "FS" || type === "FF";

/** In a manual package without dates there is nothing to plan: that is how an incident enters. */
function planned(item: PlanItem): boolean {
  if (item.cancelled) return false;
  return (
    finished(item) || !(item.mode === "manual" || item.external) || !!(item.start && item.finish)
  );
}

function graphOf({
  items,
  dependencies,
}: Pick<PlanInput, "items" | "dependencies">): Graph | PlanFailure {
  const count = items.length;
  const index = new Map(items.map((item, at) => [item.id, at]));
  // Whatever is under a cancelled package goes under the one above it.
  const above = (at: number) => {
    let up = index.get(items[at].parentId ?? "") ?? -1;
    for (let step = 0; up >= 0 && items[up].cancelled && step < count; step += 1)
      up = index.get(items[up].parentId ?? "") ?? -1;
    return up;
  };
  const parent = items.map((_, at) => above(at));
  // A parent is whoever has something planned under it: until then it is planned as any other.
  const isParent: boolean[] = Array(count).fill(false);
  const own = items.map(planned);
  own.forEach((yes, at) => {
    for (let up = parent[at]; yes && up >= 0 && !isParent[up]; up = parent[up]) isParent[up] = true;
  });
  const inside = (at: number, other: number) => {
    let up = parent[at];
    for (let step = 0; up >= 0 && step < count; step += 1) {
      if (up === other) return true;
      up = parent[up];
    }
    return false;
  };

  const into: Edge[][] = Array.from({ length: count * 2 }, () => []);
  const outOf: Edge[][] = Array.from({ length: count * 2 }, () => []);
  const join = (edge: Edge) => {
    outOf[edge.a].push(edge);
    into[edge.b].push(edge);
  };
  const exit = (at: number) => (isParent[at] ? at + count : at);
  const alive = (at: number) => own[at] || isParent[at];
  const nodes: number[] = [];
  for (let at = 0; at < count; at += 1) {
    if (!alive(at)) continue;
    nodes.push(at);
    if (isParent[at]) nodes.push(at + count);
    const up = parent[at];
    if (up < 0) continue;
    join({ a: up, b: at, type: "SS", lag: 0, days: true });
    join({ a: exit(at), b: up + count, type: "FF", lag: 0, days: true });
  }

  const warnings: PlanWarning[] = [];
  const undated = new Set<string>();
  for (const { id, from, to, type, lag, lagUnit } of dependencies) {
    const a = index.get(from) ?? -1;
    const b = index.get(to) ?? -1;
    if (a >= 0 && b >= 0 && (a === b || inside(a, b) || inside(b, a)))
      return { ok: false, code: "own_ancestor", path: [from, to] };
    if (a < 0 || b < 0 || !alive(a) || !alive(b)) {
      warnings.push({ code: "ignored_dependency", id });
      for (const at of [a, b])
        if (at >= 0 && !items[at].cancelled && !alive(at)) undated.add(items[at].id);
      continue;
    }
    // A dependency of a parent is that of everything under it. These would be of «one of them».
    if ((isParent[b] && finishes(type)) || (isParent[a] && !fromFinish(type)))
      return { ok: false, code: "parent_dependency", path: [from, to] };
    join({ a: exit(a), b, type, lag, days: lagUnit === "calendar", id });
  }
  for (const id of undated) warnings.push({ code: "undated", id });

  const waits = into.map((edges) => edges.length);
  const order = nodes.filter((node) => !waits[node]);
  for (let at = 0; at < order.length; at += 1)
    for (const { b } of outOf[order[at]]) if (!(waits[b] -= 1)) order.push(b);
  if (order.length < nodes.length) return { ok: false, code: "cycle", path: cycleIn() };
  return { ok: true, isParent, parent, into, outOf, order, warnings };

  /** Back from one that never got its turn, always through others like it: it has to repeat. */
  function cycleIn(): string[] {
    const name = (node: number) => items[node % count].id;
    const first = (list: number[]) =>
      list.reduce((best, node) => (byId(name(node), name(best)) < 0 ? node : best));
    const path: number[] = [];
    const seen = new Map<number, number>();
    let node = first(nodes.filter((item) => waits[item] > 0));
    while (!seen.has(node)) {
      seen.set(node, path.length);
      path.push(node);
      node = first(into[node].map((edge) => edge.a).filter((item) => waits[item] > 0));
    }
    const names = [...new Set(path.slice(seen.get(node)).reverse().map(name))];
    const start = names.indexOf([...names].sort(byId)[0]);
    return [...names.slice(start), ...names.slice(0, start)];
  }
}

/** The days calendars must cover: a year before the first date and twenty after the last. */
export function planRange(input: Pick<PlanInput, "projectStart" | "statusDate" | "items">): {
  from: string;
  to: string;
} {
  let first = dayNumber(input.projectStart);
  let last = first;
  for (const date of [
    input.statusDate,
    ...input.items.flatMap((item) => [
      item.start,
      item.finish,
      item.notBefore,
      item.actualStart,
      item.actualFinish,
    ]),
  ]) {
    if (!date) continue;
    first = Math.min(first, dayNumber(date));
    last = Math.max(last, dayNumber(date));
  }
  return { from: dateOf(first - 366), to: dateOf(last + 20 * 366) };
}

export function schedule(input: PlanInput): PlanResult {
  const graph = graphOf(input);
  if (!graph.ok) return graph;
  const { items } = input;
  const { isParent, parent, into, outOf, order, warnings } = graph;
  const count = items.length;
  const project = input.calendars.get("project");
  if (!project) throw new Error("schedule: no project calendar");
  const calendars = items.map((item) => input.calendars.get(item.calendar) ?? project);
  const number = (date: string | null) => (date === null ? null : dayNumber(date));
  const projectStart = dayNumber(input.projectStart);
  const status = number(input.statusDate) ?? -Infinity;
  const warn = (code: PlanWarning["code"], at: number) => warnings.push({ code, id: items[at].id });

  const forward = (at: number, edge: Edge) =>
    edge.days ? at + edge.lag : addLag(project, at, edge.lag);
  const backward = (at: number, edge: Edge) =>
    edge.days ? at - edge.lag : takeLag(project, at, edge.lag);

  /** NaN: it has no dates, and holds nobody. */
  const starts = new Float64Array(count * 2).fill(NaN);
  const ends = new Float64Array(count * 2).fill(NaN);
  /** Dates the engine does not choose: manual, begun, finished, or without a way to work them out. */
  const fixed: boolean[] = Array(count).fill(false);
  /** The first day each one may start on: its own, and that of whatever it is under. */
  const lows: number[] = Array(count);
  const lasts: Amount[] = items.map(({ amount }) =>
    amount.kind === "milestone" ? { kind: "days", days: 1 } : amount,
  );
  const isPoint = (at: number) => items[at].amount.kind === "milestone";

  /** Its start is a fact, and its finish still a plan. */
  const begun = (at: number) => {
    const item = items[at];
    return item.mode === "auto" && !!item.actualStart && !finished(item) && !isPoint(at);
  };

  /** Where a package would start if only this held it. */
  const startFor = (at: number, limit: number, finish: boolean) => {
    if (isPoint(at)) return nextDay(calendars[at], limit - 1) + 1;
    return finish
      ? startReaching(calendars[at], limit - 1, lasts[at])
      : nextDay(calendars[at], limit);
  };

  for (const node of order) {
    let start = -Infinity;
    let finish = -Infinity;
    for (const edge of into[node]) {
      const from = fromFinish(edge.type) ? ends[edge.a] : starts[edge.a];
      if (Number.isNaN(from)) continue;
      const limit = forward(from, edge);
      if (finishes(edge.type)) finish = Math.max(finish, limit);
      else start = Math.max(start, limit);
    }
    if (node >= count) {
      if (finish > -Infinity) ends[node] = finish;
      continue;
    }
    const item = items[node];
    lows[node] = Math.max(
      parent[node] < 0 ? Math.max(projectStart, status) : lows[parent[node]],
      number(item.notBefore) ?? -Infinity,
    );
    if (isParent[node]) {
      starts[node] = start;
      continue;
    }
    const calendar = calendars[node];
    const place = (from: number, last: number) => {
      ends[node] = last + 1;
      starts[node] = isPoint(node) ? last + 1 : from;
    };
    /** Its stored dates, whatever holds it. */
    const keep = () => {
      fixed[node] = true;
      const from = number(item.start);
      const last = number(item.finish);
      if (from === null || last === null) return;
      place(from, last);
      const days = daysUntil(calendar, last + 1) - daysUntil(calendar, from);
      lasts[node] = { kind: "days", days: Math.max(1, days) };
    };
    const { amount } = item;
    if (finished(item)) {
      fixed[node] = true;
      const last = dayNumber(item.actualFinish!);
      place(Math.min(last, number(item.actualStart ?? item.start) ?? last), last);
    } else if (item.external) keep();
    else if (item.mode === "manual") {
      keep();
      if (starts[node] < start || ends[node] < finish) warn("conflict", node);
      const days = isPoint(node) ? [ends[node] - 1] : [starts[node], ends[node] - 1];
      if (days.some((day) => nextDay(calendar, day) !== day)) warn("non_working", node);
    } else if (amount.kind === "effort" && !(amount.minutes > 0)) {
      keep();
      warn("no_effort", node);
    } else if (!calendar.nth.length) {
      keep();
      warn("no_capacity", node);
    } else if (begun(node)) {
      fixed[node] = true;
      const from = dayNumber(item.actualStart!);
      if (from < start) warn("out_of_sequence", node);
      const last = Math.max(finishOf(calendar, from, lasts[node]), status, finish - 1);
      place(from, nextDay(calendar, last));
    } else {
      const low = lows[node];
      if (isPoint(node)) {
        const day = nextDay(calendar, Math.max(low, start - 1, finish - 1));
        place(day, day);
      } else {
        const reach = finish > -Infinity ? startFor(node, finish, true) : -Infinity;
        const from = Math.max(nextDay(calendar, Math.max(low, start)), reach);
        place(from, finishOf(calendar, from, lasts[node]));
      }
    }
    if (ends[node] === Infinity) return { ok: false, code: "horizon", path: [item.id] };
  }

  const leaf = (node: number) => node < count && !isParent[node] && !Number.isNaN(ends[node]);
  const leaves = order.filter((node) => leaf(node) && !items[node].external);
  const end = leaves.reduce((last, node) => Math.max(last, ends[node]), -Infinity);

  // Back from the end: how late each one may be for the late dates of what follows (`total`), and
  // for the dates it has now (`free`).
  type Side = { starts: Float64Array; ends: Float64Array };
  const side = (): Side => ({
    starts: new Float64Array(count * 2).fill(Infinity),
    ends: new Float64Array(count * 2).fill(Infinity),
  });
  const total = side();
  const free = side();
  const out = new Map<string, PlannedItem>();
  const rows: (PlannedItem | undefined)[] = Array(count);

  for (let at = order.length - 1; at >= 0; at -= 1) {
    const node = order[at];
    const item = items[node % count];
    const due = (number(item.deadline) ?? Infinity) + 1;
    /** The latest limits of its start and of its finish. */
    const limits = (late: Side) => {
      let start = Infinity;
      let finish = finished(item) ? Infinity : due;
      for (const edge of outOf[node]) {
        const to = finishes(edge.type) ? late.ends[edge.b] : late.starts[edge.b];
        if (to === Infinity) continue;
        const limit = backward(to, edge);
        if (fromFinish(edge.type)) finish = Math.min(finish, limit);
        else start = Math.min(start, limit);
      }
      return { start, finish };
    };
    if (node >= count || isParent[node]) {
      for (const late of [total, free]) {
        const { start, finish } = limits(late);
        if (node >= count) late.ends[node] = finish;
        else late.starts[node] = start;
      }
      if (node >= count && ends[node] > due) warn("deadline", node - count);
      continue;
    }
    if (!leaf(node) || item.external) continue;
    const calendar = calendars[node];
    const started = begun(node);
    // Whoever never works has no working days to slip.
    const known = !finished(item) && calendar.nth.length > 0;
    const latest = (late: Side) => {
      if (!known) return { start: starts[node], finish: ends[node] };
      const limit = limits(late);
      const last = Math.min(limit.finish, end) - 1;
      if (isPoint(node)) {
        const day = previousDay(calendar, Math.min(last, limit.start - 1)) + 1;
        return { start: day, finish: day };
      }
      const finish = previousDay(calendar, last);
      // What has begun can only finish later.
      if (started) return { start: starts[node], finish: finish + 1 };
      const start = Math.min(
        startOf(calendar, finish, lasts[node]),
        previousDay(calendar, limit.start),
      );
      return { start, finish: finishOf(calendar, start, lasts[node]) + 1 };
    };
    const late = latest(total);
    const near = latest(free);
    const slip = (to: { start: number; finish: number }) =>
      started
        ? daysUntil(calendar, to.finish) - daysUntil(calendar, ends[node])
        : daysUntil(calendar, to.start) - daysUntil(calendar, starts[node]);
    // A fixed one does not make room: what comes before may slip only until it meets it. But what
    // has already happened holds nobody: slipping cannot spoil it.
    if (!finished(item)) {
      total.ends[node] = fixed[node] && !started ? Math.min(ends[node], late.finish) : late.finish;
      free.ends[node] = ends[node];
      if (!started) {
        total.starts[node] = fixed[node] ? Math.min(starts[node], late.start) : late.start;
        free.starts[node] = starts[node];
      }
    }
    const point = isPoint(node) ? 1 : 0;
    const totalFloat = known ? slip(late) : null;
    if (!finished(item) && ends[node] > due) warn("deadline", node);
    rows[node] = {
      start: dateOf(starts[node] - point),
      finish: dateOf(ends[node] - 1),
      lateStart: known ? dateOf(late.start - point) : null,
      lateFinish: known ? dateOf(late.finish - 1) : null,
      totalFloat,
      freeFloat: known ? Math.max(0, slip(near)) : null,
      critical: totalFloat !== null && totalFloat <= 0,
      parent: false,
    };
  }

  // The dates of a parent are those of what is under it: from the inside out, by its exit.
  for (const node of order) {
    if (node < count) continue;
    const under = into[node].flatMap((edge) => rows[edge.a % count] ?? []);
    if (!under.length) continue;
    rows[node - count] = {
      start: under.map((row) => row.start).sort()[0],
      finish: under
        .map((row) => row.finish)
        .sort()
        .at(-1)!,
      lateStart: null,
      lateFinish: null,
      totalFloat: null,
      freeFloat: null,
      critical: under.some((row) => row.critical),
      parent: true,
    };
  }
  items.forEach((item, at) => {
    const row = rows[at];
    if (row) out.set(item.id, row);
  });

  /** Whether this edge is the one that sets the date after it. */
  const sets = (edge: Edge) => {
    const from = fromFinish(edge.type) ? ends[edge.a] : starts[edge.a];
    const limit = forward(from, edge);
    const { b } = edge;
    if (b >= count) return limit === ends[b];
    if (isParent[b]) return limit === starts[b];
    const last = finishes(edge.type);
    if (begun(b)) return last && nextDay(calendars[b], limit - 1) + 1 === ends[b];
    if (fixed[b]) return limit >= (last ? ends[b] : starts[b]);
    return startFor(b, limit, last) === starts[b];
  };
  // Through a parent, the critical ones are those under it that set its date, or take it from it.
  const hot: boolean[] = Array(count * 2).fill(false);
  for (const node of leaves) hot[node] = rows[node]!.critical;
  for (const node of order)
    if (node >= count) hot[node] = into[node].some((edge) => hot[edge.a] && sets(edge));
  for (const node of [...order].reverse())
    if (node < count && isParent[node])
      hot[node] = outOf[node].some((edge) => !edge.id && hot[edge.b] && sets(edge));

  return {
    ok: true,
    finish: leaves.length ? dateOf(end - 1) : null,
    items: out,
    criticalDependencies: into
      .flat()
      .flatMap((edge) => (edge.id && hot[edge.a] && hot[edge.b] && sets(edge) ? [edge.id] : []))
      .sort(byId),
    warnings: warnings.sort((a, b) => byId(a.code, b.code) || byId(a.id, b.id)),
  };
}

type Dates = { start: string | null; finish: string | null };
export type PlanChange = { id: string; before: Dates; after: Dates };

/**
 * What has to be written: the packages whose dates are not those stored. The project is always
 * calculated whole, as a new end changes everybody's float; this is what makes it partial. A
 * manual package is never here: its dates are the person's.
 */
export function planChanges(items: readonly PlanItem[], plan: Plan): PlanChange[] {
  return items.flatMap(({ id, mode, start, finish }) => {
    const row = plan.items.get(id);
    if (!row || (row.start === start && row.finish === finish)) return [];
    if (mode === "manual" && !row.parent) return [];
    return [{ id, before: { start, finish }, after: { start: row.start, finish: row.finish } }];
  });
}

/** What is wrong in what waits for what, without working any date out. */
export function unsound(input: Pick<PlanInput, "items" | "dependencies">): PlanFailure | null {
  const graph = graphOf(input);
  return graph.ok ? null : graph;
}

/** The packages a change of one can reach, itself included. Empty when there is a cycle. */
export function reachedBy(input: PlanInput, id: string): Set<string> {
  const graph = graphOf(input);
  const at = input.items.findIndex((item) => item.id === id);
  if (!graph.ok || at < 0) return new Set();
  const count = input.items.length;
  const seen = new Set([at]);
  for (const node of seen) {
    for (const edge of graph.outOf[node]) seen.add(edge.b);
    if (node < count && graph.isParent[node]) seen.add(node + count);
  }
  return new Set([...seen].map((node) => input.items[node % count].id));
}

/** Two of these halves make a collision as good as impossible, without the crypto of either side. */
function hash(text: string, seed: number): string {
  let high = 0xdeadbeef ^ seed;
  let low = 0x41c6ce57 ^ seed;
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    high = Math.imul(high ^ code, 2654435761);
    low = Math.imul(low ^ code, 1597334677);
  }
  high = Math.imul(high ^ (high >>> 16), 2246822507) ^ Math.imul(low ^ (low >>> 13), 3266489909);
  low = Math.imul(low ^ (low >>> 16), 2246822507) ^ Math.imul(high ^ (high >>> 13), 3266489909);
  return [low, high].map((half) => (half >>> 0).toString(16).padStart(8, "0")).join("");
}

/**
 * What a preview showed, in a few letters: accepting it sends them back, and nothing is written
 * unless calculating again gives the same. It is not a signature: it proves nothing about who.
 */
export function planFingerprint(changes: readonly PlanChange[], finish: string | null): string {
  const text = JSON.stringify([
    finish,
    ...changes
      .map(({ id, after }) => [id, after.start, after.finish])
      .sort((a, b) => byId(String(a[0]), String(b[0]))),
  ]);
  return hash(text, 1) + hash(text, 2);
}

export type Simulation = {
  before: Plan;
  after: Plan;
  /** Against the plan as it would be without them, not against the dates stored. */
  changes: PlanChange[];
  becomeCritical: string[];
  noLongerCritical: string[];
};

/** What would happen if some packages were otherwise. Nothing it is given changes. */
export function simulate(
  input: PlanInput,
  overrides: ReadonlyMap<string, Partial<Omit<PlanItem, "id">>>,
): Simulation | PlanFailure {
  const before = schedule(input);
  if (!before.ok) return before;
  const items = input.items.map((item) => ({ ...item, ...overrides.get(item.id) }));
  const after = schedule({ ...input, items });
  if (!after.ok) return after;
  const ids = input.items.map((item) => item.id);
  const none = { start: null, finish: null };
  const dates = (row: PlannedItem | undefined): Dates =>
    row ? { start: row.start, finish: row.finish } : none;
  const critical = (plan: Plan, other: Plan) =>
    ids.filter((id) => plan.items.get(id)?.critical && !other.items.get(id)?.critical);
  return {
    before,
    after,
    changes: ids
      .map((id) => ({
        id,
        before: dates(before.items.get(id)),
        after: dates(after.items.get(id)),
      }))
      .filter(
        (change) =>
          change.before.start !== change.after.start ||
          change.before.finish !== change.after.finish,
      ),
    becomeCritical: critical(after, before),
    noLongerCritical: critical(before, after),
  };
}
