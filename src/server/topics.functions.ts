import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { MAX_SPANS } from "@/domain/vault/passages";
import { PERMISSION } from "@/domain/permissions";
import { authMiddleware } from "@/lib/auth/middleware";
import { requireLease } from "@/server/lease";
import { allows, readUserProfile } from "@/server/profile";
import { graphOnline } from "@/server/graph/read";
import { grafenoSearchUp } from "@/server/index/grafeno-text";
import { noTopics, topicMatches } from "@/server/index/topics";

/** Only personal, never shared or federated. The session supplies the owner. */
export const searchTopics = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .union([
        z.object({ query: z.string().trim().min(3).max(160) }).strict(),
        z
          .object({
            source: z.string().min(1).max(200),
            anchor: z
              .object({
                seq: z
                  .number()
                  .int()
                  .min(0)
                  .max(MAX_SPANS - 1)
                  .nullable(),
                rev: z.string().regex(/^\d{1,20}$/),
                stamp: z.string().regex(/^\d{1,20}$/),
              })
              .strict()
              .optional(),
          })
          .strict(),
      ])
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    if (!allows(profile, PERMISSION.notesRead) || !allows(profile, PERMISSION.discoveryUse))
      return noTopics("off");
    if ("source" in data) {
      if (!allows(profile, PERMISSION.graphView) || !(await graphOnline(sql)))
        return noTopics("off");
    } else if (!(await grafenoSearchUp())) return noTopics("off");
    const result = await topicMatches(sql, context.userId, data);
    if ("source" in data) {
      const current = await readUserProfile(sql, context.userId);
      if (
        !allows(current, PERMISSION.notesRead) ||
        !allows(current, PERMISSION.discoveryUse) ||
        !allows(current, PERMISSION.graphView) ||
        !(await graphOnline(sql))
      )
        return noTopics("off");
    }
    return result;
  });
