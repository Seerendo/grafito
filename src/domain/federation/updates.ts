import { z } from "zod";

/**
 * Asking an instance for a version of Grafito, and when it will be done. A person applies it at
 * the server: nothing here starts, stops nor downloads anything
 * (docs/FEDERATION-UPDATES-DESIGN.md).
 */

const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;
/** How far a day may be asked for or chosen. */
export const FARTHEST_MS = 366 * DAY_MS;
/** The people are told this long before, and for a while after the hour. */
export const TELL_MS = DAY_MS;
export const TELL_AFTER_MS = HOUR_MS;

export const versionSchema = z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/);
const time = z.number().int().positive().max(8.64e15);

/** Below zero when the first one is older. What follows a hyphen is not looked at. */
export function compareVersions(one: string, other: string): number {
  const parts = (text: string) => text.split("-")[0]!.split(".").map(Number);
  const [a, b] = [parts(one), parts(other)];
  for (let index = 0; index < 3; index += 1) {
    const by = (a[index] || 0) - (b[index] || 0);
    if (by) return by;
  }
  return 0;
}

export type Release = { version: string; at: number };
const releaseSchema = z.object({
  tag_name: z.string().regex(/^v\d{1,4}\.\d{1,4}\.\d{1,4}$/),
  published_at: z.iso.datetime(),
  draft: z.literal(false),
  prerelease: z.literal(false),
});

/** The number and the date of what GitHub answers, or null: the rest of it is not looked at. */
export function newestRelease(answer: unknown): Release | null {
  const read = releaseSchema.safeParse(answer);
  return read.success
    ? { version: read.data.tag_name.slice(1), at: Date.parse(read.data.published_at) }
    : null;
}

/** All that the Hub says. No text, address nor digest: it would be shown beside a terminal. */
export const updateRequestSchema = z.strictObject({
  version: versionSchema,
  before: time,
  urgent: z.boolean(),
});

/** The last migration a build knows: it tells apart two builds with the same version. */
export const migrationSchema = z.string().regex(/^\d{4}_[a-z0-9_]{1,80}\.sql$/);

export const PLAN_STATES = ["planned", "late", "done", "dropped"] as const;
export type PlanState = (typeof PLAN_STATES)[number];
/** What the Hub hears, while asking for updates is delegated. */
export const planSchema = z.object({
  version: versionSchema,
  at: time,
  state: z.enum(PLAN_STATES),
});
export type ToldPlan = z.infer<typeof planSchema>;

export const planState = (kept: "planned" | "done" | "dropped", at: number, now: number) =>
  kept === "planned" && at <= now ? ("late" as const) : kept;

/** The hour to show to everybody, or null when it is not time. */
export const toTell = (at: number, now: number): number | null =>
  now >= at - TELL_MS && now < at + TELL_AFTER_MS ? at : null;

/** Before updating. `ok` null: Grafito does not know, which is not a yes. */
export const CHECKS = ["database", "files", "restore", "space", "calls"] as const;
export type Check = { id: (typeof CHECKS)[number]; ok: boolean | null; at: number | null };

/** A copy for an update is of the same day. */
export const COPY_MS = DAY_MS;
export const FULL_PERCENT = 90;

type Copy = { okAt: number | null } | null;
export function checksOf(
  found: {
    database: Copy;
    files: Copy;
    check: { at: number; ok: boolean } | null;
    space: { total: number; used: number } | null;
    calls: number | null;
  },
  now: number,
): Check[] {
  const copy = (item: Copy) => item && item.okAt !== null && now - item.okAt <= COPY_MS;
  return [
    { id: "database", ok: copy(found.database), at: found.database?.okAt ?? null },
    { id: "files", ok: copy(found.files), at: found.files?.okAt ?? null },
    { id: "restore", ok: found.check && found.check.ok, at: found.check?.at ?? null },
    {
      id: "space",
      ok: found.space && (found.space.used / found.space.total) * 100 < FULL_PERCENT,
      at: null,
    },
    { id: "calls", ok: found.calls === null ? null : found.calls === 0, at: null },
  ];
}
