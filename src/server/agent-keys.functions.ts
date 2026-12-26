import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { AGENT_KEY_DAYS } from "@/domain/federation/agents";
import { authMiddleware } from "@/lib/auth/middleware";
import {
  agentKeys,
  agentsFor,
  makeAgentKey as make,
  revokeAgentKey as revoke,
} from "@/server/federation/agents";
import { requireLease } from "@/server/lease";

/** The keys for an assistant of whoever visits from another instance (federation/agents.ts). */

export const myAgentKeys = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    const [self] = await sql<{ name: string }>`select name from federation_self`;
    return {
      on: await agentsFor(sql, context.userId),
      host: self?.name ?? "",
      keys: await agentKeys(sql, context.userId),
    };
  });

export const makeAgentKey = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        name: z.string().max(60),
        days: z
          .number()
          .int()
          .refine((days) => (AGENT_KEY_DAYS as readonly number[]).includes(days)),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) =>
    make(await requireLease(context.userId), context.userId, data),
  );

export const revokeAgentKey = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.uuid() }).parse(input))
  .handler(async ({ context, data }) => {
    await revoke(await requireLease(context.userId), context.userId, data.id);
    return { ok: true as const };
  });
