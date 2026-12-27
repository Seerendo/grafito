import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { chatOptions, linkChat, readChatLink } from "@/server/projects/chat-link";
import { door } from "@/server/projects/door";
import { day, id } from "@/server/projects/shapes";
import { showWorkCalendar, workDates } from "@/server/projects/work-calendar";

/** The projects in the chat and in the calendar (server/projects/chat-link.ts, work-calendar.ts). */

const projectShape = z.object({ projectId: id });
export const projectChat = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => projectShape.parse(input))
  .handler(
    door(projectShape, async ({ sql, actor }, { projectId }) =>
      readChatLink(sql, actor, projectId),
    ),
  );
export const projectChatOptions = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => projectShape.parse(input))
  .handler(
    door(projectShape, async ({ sql, actor }, { projectId }) => ({
      options: await chatOptions(sql, actor, projectId),
    })),
  );

const linkShape = z.object({ projectId: id, conversationId: id.nullable() });
export const projectChatLink = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => linkShape.parse(input))
  .handler(
    door(linkShape, async ({ sql, actor }, data) => {
      await linkChat(sql, actor, data.projectId, data.conversationId);
      return {};
    }),
  );

/** Every code, also those from before, of the projects of this person: what a text may name. */
const noShape = z.object({});
export const workCodes = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(({ context }) =>
    door(noShape, async ({ sql, actor }) => ({
      codes: (
        await sql<{ code: string }>`
          select c.code from project_code c join project_access(${actor.id}) a
            on a.project_id = c.project_id limit 5000
        `
      ).map((row) => row.code),
    }))({ context, data: {} }),
  );

const datesShape = z
  .object({ from: day, to: day })
  .refine(({ from, to }) => Date.parse(to) - Date.parse(from) <= 370 * 86_400_000);
export const workInCalendar = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => datesShape.parse(input))
  .handler(
    door(datesShape, async ({ sql, actor }, { from, to }) => workDates(sql, actor, from, to)),
  );

const showShape = z.object({ id: z.string().min(1).max(200), shown: z.boolean() });
export const workCalendarShow = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => showShape.parse(input))
  .handler(
    door(showShape, async ({ sql, actor }, data) => {
      await showWorkCalendar(sql, actor, data.id, data.shown);
      return {};
    }),
  );
