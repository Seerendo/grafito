import type { Sql } from "@/lib/db";
import { noteAccess, requestIp } from "@/server/audit";

/** Audit what left the trash for good: who, from where and how much. */
export async function notePurge(
  sql: Sql,
  input: {
    actorId: string;
    ownerId: string;
    all: boolean;
    gone: { documents: number; folders: number };
  },
): Promise<void> {
  const { documents, folders } = input.gone;
  if (!documents && !folders) return;
  const { getRequest } = await import("@tanstack/react-start/server");
  noteAccess(sql, {
    actorId: input.actorId,
    action: "purge",
    outcome: "ok",
    area: "Papelera",
    target: input.ownerId,
    detail: `${input.all ? "Vacía la papelera" : "Elimina definitivamente"}: ${documents} documentos y ${folders} carpetas`,
    ip: requestIp(getRequest()),
  });
}
