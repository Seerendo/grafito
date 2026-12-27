import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { door, noteReading } from "./projects/door";
import {
  applyProposal,
  discardProposal,
  lookAtProposal,
  readProposals,
} from "./projects/proposals";
import { id } from "./projects/shapes";

const place = z.object({ projectId: id });
export const proposalsRead = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => place.parse(input))
  .handler(
    door(place, async (context, { projectId }) => {
      const proposals = await readProposals(context.sql, context.actor, projectId);
      await noteReading(context, projectId);
      return { proposals };
    }),
  );

const one = z.object({ id });
/** What applying it would do now. POST: it is done and undone. */
export const proposalLook = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => one.parse(input))
  .handler(
    door(one, async ({ sql, actor }, input) => ({
      effects: await lookAtProposal(sql, actor, input.id),
    })),
  );

const accepted = z.object({ id, accept: z.string().max(80) });
export const proposalApply = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => accepted.parse(input))
  .handler(door(accepted, (context, input) => applyProposal(context, input.id, input.accept)));

export const proposalDiscard = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => one.parse(input))
  .handler(
    door(one, async ({ sql, actor }, input) => {
      await discardProposal(sql, actor, input.id);
      return {};
    }),
  );
