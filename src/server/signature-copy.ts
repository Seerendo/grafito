import { randomUUID } from "node:crypto";
import type { Sql } from "@/lib/db";
import { signingName } from "@/domain/signature-copy";
import type { Document } from "@/domain/vault/types";
import { deleteBlob, putBlob, readBlob } from "@/server/blobs";
import { newFileKey } from "@/server/files";
import { checkSpace } from "@/server/space";
import { deleteDoc, purgeTrash, registerImportedDoc } from "@/server/vault";
import { copyDocumentAccess } from "@/server/workspace-access";

/**
 * Signatures go on a copy of the PDF, never on the original: the first request on a document
 * makes "Contrato (firmas)" beside it, shared with the same people, and everything about
 * signing (rectangles, stamps, rejections) happens there. See migration 0068.
 */

/** Whether this document is itself a copy made to be signed. */
export async function isSigningCopy(sql: Sql, ownerId: string, docId: string): Promise<boolean> {
  const rows = await sql`
    select 1 from doc_signature_document where owner_id = ${ownerId} and doc_id = ${docId} limit 1
  `;
  return rows.length > 0;
}

/** The copy in use for an original; with sourceKey, only one made from that same PDF. */
export async function signingCopyOf(
  sql: Sql,
  ownerId: string,
  docId: string,
  sourceKey?: string,
): Promise<{ docId: string; title: string } | null> {
  const rows = await sql<{ id: string; title: string }>`
    select d.id, d.title from doc_signature_document s
    join vault_doc d on d.user_id = s.owner_id and d.id = s.doc_id and not d.deleted
    where s.owner_id = ${ownerId} and s.source_doc_id = ${docId} and s.current
      and (${sourceKey ?? ""} = '' or s.source_key = ${sourceKey ?? ""})
    order by s.created_at desc
    limit 1
  `;
  return rows[0] ? { docId: rows[0].id, title: rows[0].title } : null;
}

/** A workspace document and its copies for signing: what opens one opens the others. */
export async function withSigningCopies(
  sql: Sql,
  ownerId: string,
  docId: string,
): Promise<string[]> {
  const rows = await sql<{ doc_id: string }>`
    select s.doc_id from doc_signature_document s
    join vault_doc d on d.user_id = s.owner_id and d.id = s.doc_id and not d.deleted
    where s.owner_id = ${ownerId} and s.source_doc_id = ${docId}
  `;
  return [docId, ...rows.map((row) => row.doc_id).filter((id) => id !== docId)];
}

/**
 * Share the copy with whoever the original itself was shared with. What reaches the original
 * through its folder already reaches the copy, which is in the same folder; what the original has
 * of its own in a workspace, the copy has too. A public link stays the original's alone.
 */
async function shareCopy(
  sql: Sql,
  ownerId: string,
  sourceId: string,
  copyId: string,
  title: string,
): Promise<void> {
  await copyDocumentAccess(sql, ownerId, sourceId, copyId);
  const source = await sql<{ id: string }>`
    select id from share_item
    where owner_id = ${ownerId} and kind = 'document' and target_id = ${sourceId}
      and visibility = 'shared'
  `;
  if (!source[0]) return;
  await sql`
    insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
    select ${randomUUID()}, owner_id, kind, ${copyId}, ${title}, visibility, access
    from share_item where id = ${source[0].id}
    on conflict (owner_id, kind, target_id) do nothing
  `;
  const copy = await sql<{ id: string }>`
    select id from share_item
    where owner_id = ${ownerId} and kind = 'document' and target_id = ${copyId}
  `;
  if (!copy[0]) return;
  await sql`
    insert into share_grant (share_id, user_id, access, granted_at, expires_at)
    select ${copy[0].id}, user_id, access, granted_at, expires_at
    from share_grant where share_id = ${source[0].id}
    on conflict (share_id, user_id) do nothing
  `;
  await sql`
    insert into share_org_grant (share_id, org_id, access, granted_at, expires_at)
    select ${copy[0].id}, org_id, access, granted_at, expires_at
    from share_org_grant where share_id = ${source[0].id}
    on conflict (share_id, org_id) do nothing
  `;
}

/** The share that opens the copy for someone who came to the original through shareId. */
export async function signingShare(
  sql: Sql,
  ownerId: string,
  shareId: string | undefined,
  copyId: string,
): Promise<string | undefined> {
  if (!shareId) return undefined;
  const rows = await sql<{ id: string }>`
    select c.id from share_item s
    join share_item c on c.owner_id = s.owner_id and c.kind = 'document' and c.target_id = ${copyId}
    where s.id = ${shareId} and s.owner_id = ${ownerId} and s.kind = 'document'
  `;
  return rows[0]?.id ?? shareId;
}

/** Requests still open on an original go to its copy, where they can be signed. */
async function moveRequests(sql: Sql, ownerId: string, from: string, to: string): Promise<void> {
  await sql`
    update doc_signature set doc_id = ${to}
    where owner_id = ${ownerId} and doc_id = ${from} and page is not null and status <> 'signed'
  `;
}

/**
 * The copy of this PDF to ask for signatures on, made now if there is none. reach: the people
 * who must be able to open it; a copy from before somebody got the original is shared again.
 */
export async function signingCopy(
  sql: Sql,
  input: {
    ownerId: string;
    doc: Document;
    requesterId: string;
    actor: string;
    reach: (copyId: string) => Promise<boolean>;
  },
): Promise<{ ok: true; docId: string } | { ok: false; error: string }> {
  const { ownerId, doc } = input;
  const file = doc.file;
  if (!file?.key) return { ok: false, error: "Ese archivo no existe." };
  const known = await signingCopyOf(sql, ownerId, doc.id, file.key);
  const copy = known ? { ok: true as const, ...known } : await makeCopy(sql, input, file.key);
  if (!copy.ok) return copy;
  if (!known || !(await input.reach(copy.docId)))
    await shareCopy(sql, ownerId, doc.id, copy.docId, copy.title);
  await moveRequests(sql, ownerId, doc.id, copy.docId);
  return { ok: true, docId: copy.docId };
}

async function makeCopy(
  sql: Sql,
  input: { ownerId: string; doc: Document; requesterId: string; actor: string },
  sourceKey: string,
): Promise<{ ok: true; docId: string; title: string } | { ok: false; error: string }> {
  const { ownerId, doc } = input;
  const file = doc.file!;
  const bytes = await readBlob(sql, sourceKey);
  if (!bytes) return { ok: false, error: "Ese archivo no existe." };
  const full = await checkSpace(sql, {
    ownerId,
    portfolioId: doc.portfolioId,
    uploaderId: input.requesterId,
    bytes: bytes.byteLength,
  });
  if (full) return { ok: false, error: full };
  const siblings = await sql<{ title: string; file_name: string | null }>`
    select title, file_name from vault_doc
    where user_id = ${ownerId} and not deleted and kind = 'file'
      and portfolio_id is not distinct from ${doc.portfolioId}
  `;
  const title = signingName(
    doc.title,
    siblings.map((row) => row.title),
  );
  const name = signingName(
    file.name,
    siblings.map((row) => row.file_name ?? ""),
  );
  const key = newFileKey(ownerId);
  await putBlob(sql, key, bytes, file.mime || "application/pdf");
  const id = randomUUID();
  const now = Date.now();
  await copyDocumentAccess(sql, ownerId, doc.id, id);
  try {
    await registerImportedDoc(sql, ownerId, {
      id,
      title,
      kind: "file",
      portfolioId: doc.portfolioId,
      content: "",
      file: { name, mime: file.mime || "application/pdf", key, size: bytes.byteLength },
      links: [],
      pinned: false,
      createdAt: now,
      updatedAt: now,
      createdBy: input.actor,
      updatedBy: input.actor,
    });
  } catch (error) {
    await deleteBlob(sql, key).catch(() => undefined);
    throw error;
  }
  // As any upload, it counts for who made it.
  if (input.requesterId !== ownerId)
    await sql`update vault_doc set uploaded_by = ${input.requesterId} where user_id = ${ownerId} and id = ${id}`;
  // A copy in the trash is not the one in use any more.
  await sql`
    update doc_signature_document s set current = false
    where s.owner_id = ${ownerId} and s.source_doc_id = ${doc.id} and s.source_key = ${sourceKey}
      and s.current and not exists (
        select 1 from vault_doc d where d.user_id = s.owner_id and d.id = s.doc_id and not d.deleted
      )
  `;
  const mine = await sql<{ doc_id: string }>`
    insert into doc_signature_document (owner_id, doc_id, source_doc_id, source_key, created_at)
    values (${ownerId}, ${id}, ${doc.id}, ${sourceKey}, ${now})
    on conflict (owner_id, source_doc_id, source_key) where current do nothing
    returning doc_id
  `;
  if (mine[0]) return { ok: true, docId: id, title };
  // Somebody else asked at the same moment: theirs is the one, and this one goes.
  await deleteDoc(sql, ownerId, id);
  await purgeTrash(sql, ownerId, [id]);
  const other = await signingCopyOf(sql, ownerId, doc.id, sourceKey);
  return other ? { ok: true, ...other } : { ok: false, error: "No se pudieron pedir las firmas." };
}
