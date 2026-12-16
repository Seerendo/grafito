import type { Sql } from "@/lib/db";
import { noteAccess, requestIp, startsDownload } from "@/server/audit";

/**
 * Audit a download. A signed link does not say who is using it (shared links are cached for
 * everyone who sees the folder), so the browser's session does; without one, only the kind of
 * link is known.
 */
export async function noteDownload(
  sql: Sql,
  request: Request,
  input: { target: string; detail: string; actorId?: string; area?: string },
): Promise<void> {
  if (!startsDownload(request)) return;
  let actorId = input.actorId;
  if (!actorId) {
    const { sessionUser } = await import("@/lib/auth/verify.server");
    actorId = (await sessionUser(request.headers).catch(() => null))?.id;
  }
  noteAccess(sql, {
    actorId,
    action: "download",
    outcome: "ok",
    area: input.area ?? "Archivos",
    target: input.target,
    detail: input.detail,
    ip: requestIp(request),
  });
}
