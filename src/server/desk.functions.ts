import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { readQueues, saveQueue, switchQueue } from "@/server/desk/queues";
import { saveSla } from "@/server/desk/sla";
import { eraseRequester, listTickets, openTicket, ticketOf } from "@/server/desk/tickets";
import { audit, door } from "@/server/projects/door";
import { tellWork } from "@/server/projects/package-news";
import { id, text } from "@/server/projects/shapes";
import { deskAt, requireDesk } from "@/server/desk/place";

/** The service desk, for the people of the project (server/desk). */

const ofShape = z.object({ projectId: id });
export const deskQueues = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => ofShape.parse(input))
  .handler(
    door(ofShape, async ({ sql, actor }, data) => {
      await requireDesk(sql, data);
      return readQueues(sql, actor, data.projectId);
    }),
  );

const listShape = z.object({
  projectId: id,
  queueId: id.nullable(),
  closed: z.boolean(),
  query: z.string().max(200),
});
export const deskTickets = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => listShape.parse(input))
  .handler(
    door(listShape, async ({ sql, actor }, data) => {
      await requireDesk(sql, data);
      return listTickets(sql, actor, data);
    }),
  );

const queueShape = z.object({
  projectId: id,
  id: id.optional(),
  name: z.string().max(200),
  typeId: id,
  teamId: id.nullable(),
  mailAccountId: id.nullable(),
  authserv: z.string().max(253),
  portal: z.boolean(),
  slug: z.string().max(60),
  intro: z.string().max(2000),
  portalFields: z.array(id).max(20),
});
export const deskQueueSave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => queueShape.parse(input))
  .handler(
    door(queueShape, async ({ sql, actor }, data) => {
      await requireDesk(sql, data);
      return saveQueue(sql, actor, data);
    }),
  );

const minutes = z.number().int().min(1).max(1_000_000).nullable();
const slaShape = z.object({
  queueId: id,
  pauses: z.array(id).max(50),
  promises: z
    .array(z.object({ priorityId: id.nullable(), first: minutes, solve: minutes }))
    .max(50),
});
export const deskSlaSave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => slaShape.parse(input))
  .handler(
    door(slaShape, async ({ sql, actor }, { queueId, ...sla }) => {
      await requireDesk(sql, { queueId });
      await saveSla(sql, actor, queueId, sla);
      return {};
    }),
  );

const switchShape = z.object({ id, state: z.enum(["on", "off"]) });
export const deskQueueSwitch = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => switchShape.parse(input))
  .handler(
    door(switchShape, async ({ sql, actor }, data) => {
      await requireDesk(sql, { queueId: data.id });
      await switchQueue(sql, actor, data.id, data.state);
      return {};
    }),
  );

const openShape = z.object({
  queueId: id,
  email: z.string().max(254),
  name: z.string().max(120),
  title: z.string().max(500),
  description: text,
});
/** An agent writes down what somebody asked them for. */
export const deskTicketOpen = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => openShape.parse(input))
  .handler(
    door(openShape, async ({ sql, actor }, data) => {
      await requireDesk(sql, data);
      const made = await openTicket(sql, actor, { ...data, channel: "agent", verified: false });
      tellWork(made.projectId, made.id);
      return { ref: made.ref };
    }),
  );

const ticketShape = z.object({ packageId: id });
export const deskTicket = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => ticketShape.parse(input))
  .handler(
    door(ticketShape, async ({ sql, actor }, data) => ({
      ticket: (await deskAt(sql, data)) ? await ticketOf(sql, actor, data.packageId) : null,
    })),
  );

const eraseShape = z.object({ projectId: id, requesterId: id });
export const deskRequesterErase = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => eraseShape.parse(input))
  .handler(
    door(eraseShape, async (context, data) => {
      await eraseRequester(context.sql, context.actor, data.projectId, data.requesterId);
      await audit(context, data.projectId, "Borra los datos de un solicitante");
      return {};
    }),
  );
