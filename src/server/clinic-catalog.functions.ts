import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { CATALOGS } from "@/domain/clinic-agenda";
import { REQUIRABLE } from "@/domain/clinic-fields";
import { storableText } from "@/domain/storable";
import { authMiddleware } from "@/lib/auth/middleware";
import { readCatalog, saveCatalogItem, saveRequired } from "@/server/clinic/catalog";
import { clinicDoor } from "@/server/clinic/door";

/** The catalogues of Salud (server/clinic/catalog.ts). */

const id = z.string().min(1).max(80);
const text = (most: number) => z.string().trim().max(most).transform(storableText);

const orgShape = z.object({ orgId: id, kinds: z.array(z.enum(CATALOGS)).max(50).optional() });
export const clinicCatalog = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => orgShape.parse(input))
  .handler(clinicDoor("salud", orgShape, readCatalog));

const minute = z.number().int().min(0).max(1440);
const itemShape = z.object({
  id: id.optional(),
  orgId: id,
  kind: z.enum(CATALOGS),
  code: text(20).default(""),
  name: z.string().trim().min(1).max(120).transform(storableText),
  active: z.boolean().default(true),
  details: z
    .object({
      parentId: id.optional(),
      specialtyId: id.optional(),
      serviceIds: z.array(id).max(500).optional(),
      hours: z
        .array(z.object({ day: z.number().int().min(1).max(7), from: minute, to: minute }))
        .max(50)
        .optional(),
      zone: z.string().max(80).optional(),
      minutes: z.number().int().min(5).max(720).optional(),
    })
    .default({}),
});
export const saveClinicCatalog = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => itemShape.parse(input))
  .handler(clinicDoor("salud", itemShape, saveCatalogItem));

const requiredShape = z.object({
  orgId: id,
  required: z.array(z.enum(REQUIRABLE as [string, ...string[]])).max(200),
});
export const saveClinicRequired = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => requiredShape.parse(input))
  .handler(clinicDoor("salud", requiredShape, saveRequired));
