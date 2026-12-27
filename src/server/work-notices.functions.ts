import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { MAILS, WORK_NOTICES } from "@/domain/projects/told";
import { authMiddleware } from "@/lib/auth/middleware";
import { mailReady, readMailSettings } from "@/server/mail";
import { door } from "@/server/projects/door";
import { readChoices, saveChoices } from "@/server/projects/work-notices";

/** What each person wants to be told of their work (server/projects/work-notices.ts). */

const nothing = z.object({});
export const noticeChoices = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => nothing.parse(input ?? {}))
  .handler(
    door(nothing, async ({ sql, actor }) => {
      const [person] = await sql<{ email: string | null }>`
        select contact_email as email from app_profile where user_id = ${actor.id}
      `;
      return {
        choices: await readChoices(sql, actor.id),
        // Why no mail would come, whatever is chosen.
        mail: !mailReady(await readMailSettings(sql))
          ? ("off" as const)
          : person?.email?.trim()
            ? ("ready" as const)
            : ("missing" as const),
      };
    }),
  );

const choice = z.strictObject({ bell: z.boolean(), mail: z.enum(MAILS) });
const saveShape = z.object({ choices: z.partialRecord(z.enum(WORK_NOTICES), choice) });
export const noticeChoicesSave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => saveShape.parse(input))
  .handler(
    door(saveShape, async ({ sql, actor }, { choices }) => {
      await saveChoices(sql, actor.id, choices);
      return {};
    }),
  );
