import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { requireLease } from "@/server/lease";
import { allows, readUserProfile } from "@/server/profile";
import { PERMISSION } from "@/domain/permissions";
import { parseFileQuery } from "@/domain/vault/quick-search";

const fields = {
  name: z.string().trim().min(1).max(64),
  query: z.string().trim().min(1).max(512),
  topic: z.boolean(),
};
const existing = { id: z.string().uuid(), revision: z.number().int().positive() };
const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }).strict(),
  z.object({ action: z.literal("create"), ...fields }).strict(),
  z.object({ action: z.literal("edit"), ...existing, ...fields }).strict(),
  z.object({ action: z.literal("remove"), ...existing }).strict(),
]);
export type SmartSpace = {
  id: string;
  revision: number;
  name: string;
  query: string;
  topic: boolean;
};
export type SpaceRequest = z.infer<typeof input>;

export const smartSpaces = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((value: unknown) => input.parse(value))
  .handler(async ({ context, data }) => {
    const owner = context.userId;
    const sql = await requireLease(owner);
    const profile = await readUserProfile(sql, owner);
    if (!allows(profile, PERMISSION.notesRead) || !allows(profile, PERMISSION.discoveryUse))
      throw new Error("Sin permiso.");
    if ("query" in data) {
      const rule = parseFileQuery(data.query);
      if (
        rule.formats.size > 32 ||
        [...rule.formats].some((x) => x.length > 64) ||
        (data.topic ? rule.phrase.length < 3 || rule.phrase.length > 160 : rule.phrase.length > 80)
      )
        throw new Error("Revisa los criterios de búsqueda.");
    }
    return sql.transaction(async (tx) => {
      if (data.action !== "list") {
        // One writer per owner. A stale tab cannot update or delete a newer rule.
        await tx`select id from "user" where id=${owner} for update`;
        if (data.action === "remove") {
          const removed =
            await tx`delete from smart_space where owner_id=${owner} and id=${data.id} and revision=${data.revision} returning id`;
          if (!removed.length) throw new Error("El espacio cambió.");
        } else if (data.action === "create") {
          const inserted = await tx`insert into smart_space(owner_id,id,name,query,topic)
           select ${owner},${crypto.randomUUID()},${data.name},${data.query},${data.topic}
           where (select count(*) from smart_space where owner_id=${owner})<40
           on conflict do nothing returning id`;
          if (!inserted.length) throw new Error("Nombre repetido o límite de espacios alcanzado.");
        } else {
          const changed =
            await tx`update smart_space set name=${data.name},query=${data.query},topic=${data.topic},revision=revision+1
           where owner_id=${owner} and id=${data.id} and revision=${data.revision}
           and not exists(select 1 from smart_space where owner_id=${owner} and id<>${data.id} and lower(name)=lower(${data.name}))
           returning id`;
          if (!changed.length) throw new Error("El espacio cambió.");
        }
      }
      return tx<SmartSpace>`select id,name,query,topic,revision from smart_space where owner_id=${owner} order by lower(name),id`;
    });
  });
