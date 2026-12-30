import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { PERMISSION } from "@/domain/permissions";
import { authMiddleware } from "@/lib/auth/middleware";
import { requireLease } from "./lease";
import { allows, readUserProfile } from "./profile";
import { graphOnline } from "./graph/read";
import { documentsEnabled } from "./index/run";
import { readInbox, updateWatch } from "./index/discovery-watch";

const id = z.string().min(1).max(200);
const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }).strict(),
  z.object({ action: z.literal("follow"), source: id }).strict(),
  z.object({ action: z.literal("stop"), source: id }).strict(),
  z.object({ action: z.literal("dismiss"), source: id, target: id }).strict(),
]);
export type DiscoveryRequest = z.infer<typeof input>;
export const discoveryFeed = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((value: unknown) => input.parse(value))
  .handler(async ({ context, data }) => {
    const owner = context.userId;
    const sql = await requireLease(owner);
    const check = async () => {
      const profile = await readUserProfile(sql, owner);
      if (
        !allows(profile, PERMISSION.notesRead) ||
        !allows(profile, PERMISSION.discoveryUse) ||
        !allows(profile, PERMISSION.graphView) ||
        !(await documentsEnabled(sql)) ||
        !(await graphOnline(sql))
      )
        throw new Error("La exploración no está disponible.");
    };
    await check();
    await updateWatch(sql, owner, data);
    const inbox = await readInbox(sql, owner, data.action === "list");
    await check();
    return inbox;
  });
