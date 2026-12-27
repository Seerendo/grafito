import { z } from "zod";

/**
 * A plan proposed for a project: packages to make, what to change in those there are and what waits
 * for what. It takes in only what a plan is made of. Nothing is deleted, closed, approved nor
 * opened to anybody with it.
 */

const name = z.string().trim().min(1).max(80);
const day = z.iso.date();
const person = z.string().min(1).max(80).nullable();
const planned = {
  assignee: person,
  responsible: person,
  start: day.nullable(),
  end: day.nullable(),
  deadline: day.nullable(),
  /** Working days: it goes by itself in the plan. */
  days: z.number().int().min(1).max(3660),
  hours: z.number().min(0).max(100_000),
};
/** `parent`, `package`, `from` and `to`: a package, or the `key` of one that is made before. */
export const proposalItem = z.discriminatedUnion("do", [
  z.strictObject({
    do: z.literal("create"),
    key: name,
    title: z.string().trim().min(1).max(500),
    type: name.default("task"),
    description: z.string().max(20_000).default(""),
    parent: name.optional(),
    ...z.object(planned).partial().shape,
  }),
  z.strictObject({
    do: z.literal("change"),
    package: name,
    parent: name.nullable().optional(),
    ...z.object(planned).partial().shape,
  }),
  z.strictObject({
    do: z.literal("link"),
    from: name,
    to: name,
    lag: z.number().int().min(-366).max(366).default(0),
  }),
]);
export type ProposalItem = z.infer<typeof proposalItem>;
export const PROPOSED_MOST = 100;
export const proposalItems = z.array(proposalItem).min(1).max(PROPOSED_MOST);

/** What is wrong in it by itself, and in which item; null when nothing is. */
export function proposalProblem(
  items: readonly ProposalItem[],
): { at: number; message: string } | null {
  const made = new Set<string>();
  for (const [at, item] of items.entries()) {
    const wrong = (message: string) => ({ at, message });
    if (item.do === "create") {
      if (made.has(item.key)) return wrong("Esa key ya está más arriba.");
      made.add(item.key);
    }
    if (item.do === "link") {
      if (item.from === item.to) return wrong("Un paquete no depende de sí mismo.");
      continue;
    }
    if (item.days !== undefined && (item.start || item.end))
      return wrong("Con duración, las fechas las pone el plan.");
    if (item.start && item.end && item.end < item.start)
      return wrong("La fecha de fin es anterior a la de inicio.");
    if (item.do === "change" && Object.keys(item).length === 2) return wrong("No cambia nada.");
  }
  return null;
}

/** The packages it names that are not of its own. */
export function packagesNamed(items: readonly ProposalItem[]): string[] {
  const made = new Set(items.flatMap((item) => (item.do === "create" ? [item.key] : [])));
  const named = items.flatMap((item) =>
    item.do === "link"
      ? [item.from, item.to]
      : [item.do === "change" ? item.package : undefined, item.parent],
  );
  return [...new Set(named.filter((one): one is string => Boolean(one) && !made.has(one!)))];
}

/** The same with those names put in place of others: references by their ids. */
export function renamed(
  items: readonly ProposalItem[],
  by: ReadonlyMap<string, string>,
): ProposalItem[] {
  const to = (value: string) => by.get(value) ?? value;
  return items.map((item) =>
    item.do === "link"
      ? { ...item, from: to(item.from), to: to(item.to) }
      : {
          ...item,
          ...(item.do === "change" ? { package: to(item.package) } : { key: to(item.key) }),
          ...(item.parent ? { parent: to(item.parent) } : {}),
        },
  );
}
