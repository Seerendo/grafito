import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { chatOptions, linkChat, readChatLink } from "@/server/projects/chat-link";
import { MAX_REFS } from "@/domain/projects/refs";
import { LEVEL } from "@/server/projects/access";
import { door, noteReading } from "@/server/projects/door";
import { offerPackages, packagesByRef } from "@/server/projects/packages";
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

const cardsShape = z.object({ refs: z.array(z.string().max(30)).min(1).max(MAX_REFS) });
/**
 * What the packages named in a text are, for the cards of the chat. The browser asks for the
 * references alone: what the message says stays closed. Each person sees what they reach.
 */
export const workCards = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => cardsShape.parse(input))
  .handler(
    door(cardsShape, async (context, { refs }) => {
      const cards = await packagesByRef(context.sql, context.actor, refs);
      for (const projectId of new Set(cards.map((card) => card.package.projectId)))
        await noteReading(context, projectId);
      return { cards, me: context.actor.id };
    }),
  );

const offerShape = z.object({ query: z.string().max(200), conversationId: id.optional() });
export const workOffer = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => offerShape.parse(input))
  .handler(
    door(offerShape, async ({ sql, actor }, ask) => ({
      packages: await offerPackages(sql, actor, ask),
    })),
  );

/** Where a package may be made from the chat: the projects one works in, that of the chat first. */
const placesShape = z.object({ conversationId: id });
export const workPlaces = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => placesShape.parse(input))
  .handler(
    door(placesShape, async ({ sql, actor }, { conversationId }) => ({
      places: await sql<{ id: string; name: string; code: string; linked: boolean }>`
        select p.id, p.name, c.code, exists (select 1 from project_chat h
            where h.project_id = p.id and h.conversation_id = ${conversationId}) as linked
        from project_access(${actor.id}) a join project p on p.id = a.project_id
        join project_code c on c.project_id = p.id and c.current
        where a.level >= ${LEVEL.work} and p.archived_at is null and not p.template
        order by linked desc, lower(p.name), p.id limit 500
      `,
      me: actor.id,
    })),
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
