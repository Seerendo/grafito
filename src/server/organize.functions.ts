import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { PERMISSION } from "@/domain/permissions";
import { authMiddleware } from "@/lib/auth/middleware";
import { requireLease } from "@/server/lease";
import { allows, readUserProfile } from "@/server/profile";
import { grafenoSearchUp } from "@/server/index/grafeno-text";
import { exactCopies, suggestFolder } from "@/server/index/organize";

const source = (input: unknown) =>
  z
    .object({ source: z.string().min(1).max(200) })
    .strict()
    .parse(input);

export const findCopies = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(source)
  .handler(async ({ context, data }) => {
    const owner = context.userId;
    const sql = await requireLease(owner);
    const profile = await readUserProfile(sql, owner);
    if (!allows(profile, PERMISSION.notesRead) || !allows(profile, PERMISSION.filesDownload))
      return null;
    return exactCopies(sql, owner, data.source);
  });

export const recommendFolder = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(source)
  .handler(async ({ context, data }) => {
    const owner = context.userId;
    const sql = await requireLease(owner);
    const profile = await readUserProfile(sql, owner);
    if (
      !allows(profile, PERMISSION.notesRead) ||
      !allows(profile, PERMISSION.discoveryUse) ||
      !allows(profile, PERMISSION.portfoliosManage) ||
      !(await grafenoSearchUp())
    )
      return null;
    return suggestFolder(sql, owner, data.source);
  });
