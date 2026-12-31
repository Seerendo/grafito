import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { CATALOGS } from "@/domain/clinic-agenda";
import { CODE_SYSTEMS } from "@/domain/clinic-codes";
import { FIRST_STEPS } from "@/domain/clinic-nursing";
import { REQUIRABLE } from "@/domain/clinic-fields";
import { storableText } from "@/domain/storable";
import { authMiddleware } from "@/lib/auth/middleware";
import { readCatalog, saveCatalogItem, saveRequired } from "@/server/clinic/catalog";
import { loadCodes, readCodes } from "@/server/clinic/codes";
import { clinicDoor } from "@/server/clinic/door";

/** The catalogues of Salud (server/clinic/catalog.ts). */

const id = z.string().min(1).max(80);
const text = (most: number) => z.string().trim().max(most).transform(storableText);

const orgShape = z.object({
  orgId: id,
  kinds: z.array(z.enum(CATALOGS)).max(50).optional(),
  cantons: z.array(id).max(20).optional(),
});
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
      firstStep: z.enum(FIRST_STEPS).optional(),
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

const codesShape = z.object({
  system: z.enum(CODE_SYSTEMS),
  query: z.string().max(120).default(""),
  page: z.number().int().min(0).max(10_000).default(0),
});
export const clinicCodes = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => codesShape.parse(input))
  .handler(clinicDoor("salud", codesShape, readCodes));

const loadShape = z.object({
  system: z.enum(CODE_SYSTEMS),
  loadId: z.uuid(),
  codes: z.array(z.object({ code: z.string().max(20), name: text(500) })).max(3_000),
  file: text(200).optional(),
});
export const loadClinicCodes = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => loadShape.parse(input))
  .handler(clinicDoor("salud", loadShape, loadCodes));
