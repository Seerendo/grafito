import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { isTimeZone } from "@/domain/calendar/time";
import { authMiddleware } from "@/lib/auth/middleware";
import { readCalendar, saveCalendar } from "@/server/projects/calendars";
import { audit, configured, door, noteReading } from "@/server/projects/door";
import { tellPlanned, tellWork } from "@/server/projects/package-news";
import { changePlan, readPlan, type Planned } from "@/server/projects/planning";
import type { Context } from "@/server/projects/door";
import { day, id, packageFields } from "@/server/projects/shapes";

/** The plan of the projects and the working calendars it counts with (server/projects/planning.ts). */

const projectShape = z.object({ projectId: id });
export const planRead = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => projectShape.parse(input))
  .handler(
    door(projectShape, async (context, { projectId }) => {
      const plan = await readPlan(context.sql, context.actor, projectId);
      await noteReading(context, projectId);
      return { plan };
    }),
  );

const { startDate, endDate, deadline, scheduleMode, durationDays, durationFrom } = packageFields;
const { notBefore, actualStart, actualEnd, estimatedMinutes, remainingMinutes } = packageFields;
const planPatch = z
  .strictObject({
    startDate,
    endDate,
    deadline,
    scheduleMode,
    durationDays,
    durationFrom,
    notBefore,
    actualStart,
    actualEnd,
    estimatedMinutes,
    remainingMinutes,
    allocationPercent: packageFields.allocationPercent,
  })
  .partial();
const linkShape = z.strictObject({
  from: id,
  to: id,
  type: z.enum(["FS", "SS", "FF", "SF"]),
  lag: z.number().int().min(-366).max(366).default(0),
  lagUnit: z.enum(["working", "calendar"]).default("working"),
});
const changeShape = z.object({
  projectId: id,
  items: z
    .array(
      z.object({
        id,
        version: z.number().int().positive(),
        patch: planPatch.default({}),
        place: z
          .strictObject({ start: day, finish: day, since: day })
          .partial()
          .refine((place) => place.start || place.finish)
          .optional(),
      }),
    )
    .max(200)
    .default([]),
  link: z.array(linkShape).max(100).default([]),
  unlink: z.array(id).max(100).default([]),
  from: day.nullable().default(null),
  free: z.boolean().default(false),
  accept: z.string().max(80).nullable().default(null),
  replan: z.boolean().default(false),
  simulate: z.boolean().default(false),
});
/**
 * Change the plan, or plan it again. What moves others comes back as a preview; sent again with
 * its fingerprint in `accept`, it is written if it still says the same.
 */
export const planChange = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => changeShape.parse(input))
  .handler(
    door(changeShape, async (context, { projectId, ...ask }): Promise<Planned> => {
      const done = await changePlan(context.sql, context.actor, projectId, ask);
      await noteReading(context, projectId);
      if (done.state === "done") await planned(context, projectId, done);
      return done;
    }),
  );

async function planned(
  context: Context,
  projectId: string,
  { moved, changed }: Extract<Planned, { state: "done" }>,
): Promise<void> {
  if (!changed.length) return;
  tellWork(projectId, changed.length === 1 ? changed[0]! : null);
  await tellPlanned(context, projectId, moved);
}

const whose = {
  scope: z.enum(["instance", "org", "project", "person"]),
  ownerId: id.nullable().default(null),
};
const calendarShape = z.object(whose);
export const workCalendar = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => calendarShape.parse(input))
  .handler(
    door(calendarShape, async (context, { scope, ownerId }) => {
      const calendar = await readCalendar(context.sql, context.actor, scope, ownerId);
      if (scope === "project") await noteReading(context, ownerId!);
      return { calendar };
    }),
  );

const minute = z.number().int().min(0).max(1440);
const hours = z.array(z.tuple([minute, minute])).max(8);
const saveShape = z.object({
  ...whose,
  version: z.number().int().min(0),
  week: z.array(hours).length(7).nullable(),
  timeZone: z
    .string()
    .max(60)
    .refine((zone) => isTimeZone(zone))
    .nullable(),
  exceptions: z
    .array(
      z.object({
        from: day,
        to: day,
        hours: hours.nullable(),
        label: z.string().max(200).default(""),
      }),
    )
    .max(1000),
  reservedPercent: z.number().int().min(0).max(90).default(0),
});
export const workCalendarSave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => saveShape.parse(input))
  .handler(
    door(saveShape, async (context, data) => {
      const done = await saveCalendar(context.sql, context.actor, data);
      if (data.scope === "project")
        await audit(context, data.ownerId!, "Cambia el calendario laboral del proyecto");
      else if (data.scope !== "person") await configured(context, "Calendario laboral");
      else if (data.ownerId !== context.actor.id)
        await audit(context, data.ownerId!, "Cambia el calendario laboral de una persona");
      return done;
    }),
  );
