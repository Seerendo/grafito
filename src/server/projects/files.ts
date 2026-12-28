import { randomUUID } from "node:crypto";
import type { Sql } from "@/lib/db";
import { stricter, type Level as ClassLevel } from "@/domain/classification";
import { readPolicy } from "../classification.ts";
import { LEVEL, ProjectError, writeChange, type Actor } from "./access.ts";
import { holdPackage, voidApproval } from "./packages.ts";

/**
 * Files put in a package: a screenshot, a log. They live under work/<person>/<uuid>, apart from the
 * vault and from the chat, and are uploaded like any other (routes/api/files/uploads*.ts: limits,
 * space, antivirus). Whoever sees the package opens them.
 */

const MOST = 200;

export type PackageFile = {
  id: string;
  name: string;
  mime: string;
  size: number;
  evidence: boolean;
  uploaderId: string | null;
  uploaderName: string;
  at: number;
};

/** Before the bytes are sent: that they will be taken. */
export const mayPutFile = (
  sql: Sql,
  actor: Actor,
  packageId: string,
  talk = false,
): Promise<void> =>
  sql.transaction(async (tx) => {
    await holdPackage(tx, actor, packageId, LEVEL.work, { right: talk ? "comments" : "edits" });
  });

/** Write down a file whose bytes are stored and passed the antivirus. */
export function keepWorkFile(
  sql: Sql,
  actor: Actor,
  file: {
    packageId: string;
    key: string;
    name: string;
    mime: string;
    size: number;
    evidence: boolean;
    /** Sent with a comment: whoever may comment may send it, and it changes nothing approved. */
    talk?: boolean;
  },
): Promise<{ file: PackageFile; projectId: string }> {
  return sql.transaction(async (tx) => {
    if (file.talk && file.evidence) throw new ProjectError("Una evidencia no va en un comentario.");
    const row = await holdPackage(tx, actor, file.packageId, LEVEL.work, {
      right: file.talk ? "comments" : "edits",
    });
    // The same upload finished twice, because the first answer was lost: it is there already.
    await tx`select pg_advisory_xact_lock(hashtext(${file.key}))`;
    const twin = (await filesOf(tx, row.id, file.key))[0];
    if (twin) return { file: twin, projectId: row.project_id };
    const [many] = await tx<{ n: number }>`
      select count(*)::int as n from work_file where package_id = ${row.id}
    `;
    if (Number(many!.n) >= MOST) throw new ProjectError("Este paquete tiene demasiados archivos.");
    const [id, at] = [randomUUID(), Date.now()];
    // What somebody without an account sent (server/desk) is of nobody here.
    const uploaderId = actor.via === "desk" ? null : actor.id;
    await tx`
      insert into work_file (id, package_id, uploader_id, uploader_name, storage_key, name, mime,
        size, evidence, created_at)
      values (${id}, ${row.id}, ${uploaderId}, ${actor.name}, ${file.key}, ${file.name}, ${file.mime},
        ${file.size}::bigint, ${file.evidence}, ${at}::bigint)
    `;
    if (!file.talk) await voidApproval(tx, row.id);
    await writeChange(
      tx,
      row.project_id,
      actor,
      file.evidence ? "evidence-added" : "file-added",
      [{ field: "file", to: file.name }],
      { packageId: row.id },
    );
    const { name, mime, size, evidence } = file;
    return {
      projectId: row.project_id,
      file: {
        id,
        name,
        mime,
        size,
        evidence,
        uploaderId,
        uploaderName: actor.name,
        at,
      },
    };
  });
}

export async function filesOf(
  sql: Sql,
  packageId: string,
  key: string | null = null,
): Promise<PackageFile[]> {
  const rows = await sql<Omit<PackageFile, "size" | "at"> & { size: number; at: number }>`
    select id, name, mime, size, evidence, uploader_id as "uploaderId",
      uploader_name as "uploaderName", created_at as at
    from work_file where package_id = ${packageId}
      and (${key}::text is null or storage_key = ${key}) order by created_at, id
  `;
  return rows.map((row) => ({ ...row, size: Number(row.size), at: Number(row.at) }));
}

/** Take one out: one's own, or any for who manages the project. Its bytes go right after. */
export function removeWorkFile(
  sql: Sql,
  actor: Actor,
  packageId: string,
  id: string,
): Promise<{ projectId: string }> {
  return sql.transaction(async (tx) => {
    const row = await holdPackage(tx, actor, packageId);
    const [file] = await tx<{ uploader_id: string | null; name: string }>`
      select uploader_id, name from work_file where id = ${id} and package_id = ${packageId}
    `;
    if (!file) throw new ProjectError("Ese archivo ya no está.", "missing");
    if (file.uploader_id !== actor.id && row.mine < LEVEL.manage)
      throw new ProjectError("Ese archivo no es tuyo.", "forbidden");
    await tx`update work_file set package_id = null where id = ${id}`;
    await voidApproval(tx, packageId);
    await writeChange(
      tx,
      row.project_id,
      actor,
      "file-removed",
      [{ field: "file", from: file.name, to: null }],
      { packageId },
    );
    return { projectId: row.project_id };
  });
}

/** A file, for who sees its package now; and whether its classification lets it be saved. */
export async function fileToOpen(
  sql: Sql,
  personId: string,
  id: string,
): Promise<{ name: string; mime: string; key: string; download: boolean } | null> {
  const [row] = await sql<{
    name: string;
    mime: string;
    storage_key: string;
    level: ClassLevel | null;
    project_level: ClassLevel;
  }>`
    select f.name, f.mime, f.storage_key, w.level, p.level as project_level
    from work_file f join work_package w on w.id = f.package_id
    join project p on p.id = w.project_id
    join project_access(${personId}) a on a.project_id = w.project_id
    where f.id = ${id} and (w.deleted_at is null or a.level >= ${LEVEL.work}::integer)
      and ((not w.reserved and (w.project_id, w.type_id) not in (select project_id, type_id from work_types_shut(${personId})))
        or work_reserved_for(w.id, ${personId}))
  `;
  if (!row) return null;
  const level = stricter(row.level ?? row.project_level, row.project_level);
  return {
    name: row.name,
    mime: row.mime,
    key: row.storage_key,
    download: (await readPolicy(sql))[level].download,
  };
}
