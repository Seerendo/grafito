import { createHash, randomUUID } from "node:crypto";
import type { Sql } from "@/lib/db";
import { signatureMaterial } from "@/domain/signature";
import { isPdfFile, validBox, type SignatureBox } from "@/domain/signature-box";
import { keepSigners } from "@/domain/signature-people";
import {
  canRemoveBox,
  placementBlocked,
  rejectPlan,
  signatureStale,
  type Stamp,
} from "@/domain/signature-rules";
import { deleteBlob, readBlob, putBlob } from "@/server/blobs";
import { openedTo } from "@/server/classification";
import { newFileKey } from "@/server/files";
import { editableTarget, grantedDocOwner, portfolioMembers, sharedWith } from "@/server/share";
import { isSystemAdmin } from "@/server/profile";
import { orgMemberIds, workspaceByOwner, workspaceDocumentReaders } from "@/server/workspace";
import {
  decodeCertificate,
  hasCertificateSignature,
  stampCertificate,
} from "@/server/signature-p12";
import { decodeSignatureImage, pdfPageCount, stampSignature } from "@/server/signature-stamp";
import { isSigningCopy, signingCopy, signingCopyOf } from "@/server/signature-copy";
import { getDoc, replaceFile, VaultError } from "@/server/vault";
import type { Document } from "@/domain/vault/types";
import { MODULE_OFF, moduleOnFor } from "@/server/switches";

/**
 * PDF signatures from migrations 0030/0033. Editors assign rectangles; recipients sign once
 * with an image or .p12. Discard supplied signing material and report later unrelated PDF
 * changes. Each stamp records the PDF before and after it (migration 0057) so the file owner can
 * reject a signature and take its stamp out again; see src/domain/signature-rules.ts. All of it
 * happens on a copy of the PDF made for signing (signature-copy.ts): the original stays as it was.
 */

export type SignatureStatus = "pending" | "signed" | "declined";

export type SignatureRow = {
  id: string;
  signerId: string;
  signerName: string;
  status: SignatureStatus;
  requestedByName: string;
  requestedAt: number;
  decidedAt: number | null;
  note: string;
  stale: boolean;
  page: number | null;
  x: number | null;
  y: number | null;
  w: number | null;
  h: number | null;
};

const MAX_NOTE = 500;

function fingerprintOf(doc: Document): string {
  const fileKey = doc.file?.key || (doc.file ? `${doc.file.name}:${doc.file.size ?? 0}` : "");
  return createHash("sha256")
    .update(signatureMaterial({ kind: doc.kind, title: doc.title, content: doc.content, fileKey }))
    .digest("hex");
}

function statusOf(value: string): SignatureStatus {
  return value === "signed" || value === "declined" ? value : "pending";
}

/** Document owner when userId owns or has shared access. */
export async function signatureOwner(
  sql: Sql,
  userId: string,
  docId: string,
  shareId?: string,
): Promise<string | null> {
  if (!shareId) return (await getDoc(sql, userId, docId)) ? userId : null;
  return grantedDocOwner(sql, userId, shareId, docId);
}

/** Rectangle placement requires a PDF and ownership or edit access. */
export async function canRequestSignatures(
  sql: Sql,
  userId: string,
  ownerId: string,
  docId: string,
  shareId?: string,
): Promise<boolean> {
  const doc = await getDoc(sql, ownerId, docId);
  if (!doc?.file || !isPdfFile(doc.file.name, doc.file.mime)) return false;
  if (userId === ownerId) return true;
  if (!shareId) return false;
  const target = await editableTarget(sql, userId, shareId, docId);
  return target?.ownerId === ownerId;
}

async function readableBy(
  sql: Sql,
  userId: string,
  ownerId: string,
  docId: string,
): Promise<boolean> {
  if (userId === ownerId) return Boolean(await getDoc(sql, ownerId, docId));
  const shares = await sql<{ id: string }>`
    with recursive mine(id) as (
      select org_id from app_org_member where user_id = ${userId}
      union
      select o.parent_id from app_org o join mine m on o.id = m.id where o.parent_id is not null
    )
    select s.id from share_item s
    where s.owner_id = ${ownerId} and s.visibility = 'shared'
      and (
        (${await isSystemAdmin(sql, userId)} and exists (select 1 from workspace w where w.share_id = s.id))
        or exists (
          select 1 from share_grant g
          where g.share_id = s.id and g.user_id = ${userId} and (g.expires_at is null or g.expires_at > ${Date.now()})
        )
        or exists (
          select 1 from share_org_grant g
          where g.share_id = s.id and g.org_id in (select id from mine) and (g.expires_at is null or g.expires_at > ${Date.now()})
        )
      )
  `;
  for (const share of shares) {
    if (await grantedDocOwner(sql, userId, share.id, docId)) return true;
  }
  return false;
}

export type SignaturePerson = { id: string; name: string; loginName: string; self: boolean };

/**
 * Eligible signers are existing document/portfolio recipients, owners, authorized workspace
 * members and administrators, plus the requesting reader. This is not the entire user
 * directory.
 */
export async function signatureAudience(
  sql: Sql,
  ownerId: string,
  docId: string,
  callerId: string,
): Promise<SignaturePerson[]> {
  const doc = await getDoc(sql, ownerId, docId);
  if (!doc) return [];
  const hidden = new Set(
    (await sql<{ owner_id: string }>`select owner_id from workspace`).map((row) => row.owner_id),
  );
  const granted = new Map<string, { id: string; name: string; loginName: string }>();
  const add = (id: string, name: string, loginName: string) => {
    if (!id || hidden.has(id) || granted.has(id)) return;
    granted.set(id, {
      id,
      name: name.trim() || loginName || "Sin nombre",
      loginName: loginName ?? "",
    });
  };
  const workspace = await workspaceByOwner(sql, ownerId);
  if (workspace) {
    const org = await orgMemberIds(sql, workspace.org_id);
    const now = Date.now();
    const admins = await sql<{ id: string; name: string; login_name: string | null }>`
      select u.id, u.name, coalesce(r.login_name, a.login_name) as login_name
      from workspace w
      join share_grant g on g.share_id = w.share_id
      join "user" u on u.id = g.user_id
      left join app_user_role r on r.user_id = u.id
      left join app_admin a on a.user_id = u.id
      where w.owner_id = ${ownerId} and g.access in ('admin', 'edit')
        and (g.expires_at is null or g.expires_at > ${now})
    `;
    for (const row of admins)
      if (org.has(row.id)) add(row.id, row.name ?? "", row.login_name ?? "");
    {
      const readers = await sql<{ id: string; name: string; login_name: string | null }>`
        select u.id, u.name, coalesce(r.login_name, a.login_name) as login_name
        from "user" u
        left join app_user_role r on r.user_id = u.id
        left join app_admin a on a.user_id = u.id
        where u.id = any(string_to_array(
          ${(await workspaceDocumentReaders(sql, ownerId, docId)).join("\n")}, E'\\n'))
      `;
      for (const row of readers)
        if (org.has(row.id)) add(row.id, row.name ?? "", row.login_name ?? "");
    }
  } else {
    if (doc.portfolioId) {
      for (const member of await portfolioMembers(sql, ownerId, doc.portfolioId))
        add(member.userId, member.name, member.loginName);
    }
    await addDocumentShare(sql, ownerId, docId, add);
  }
  const ids = keepSigners({
    ownerId,
    callerId,
    grantedIds: [...granted.keys()],
    hiddenIds: hidden,
  });
  const opened = await openedTo(sql, ownerId, doc.portfolioId, ids);
  const people: SignaturePerson[] = [];
  for (const id of ids) {
    if (!opened.has(id)) continue;
    const known = granted.get(id) ?? (await personById(sql, id));
    if (known) people.push({ ...known, self: id === callerId });
  }
  people.sort((a, b) => Number(b.self) - Number(a.self) || a.name.localeCompare(b.name, "es"));
  return people;
}

/** Recipients of the document itself, excluding containing-portfolio grants. */
async function addDocumentShare(
  sql: Sql,
  ownerId: string,
  docId: string,
  add: (id: string, name: string, loginName: string) => void,
): Promise<void> {
  const now = Date.now();
  const direct = await sql<{ id: string; name: string; login_name: string | null }>`
    select u.id, u.name, coalesce(r.login_name, a.login_name) as login_name
    from share_item s
    join share_grant g on g.share_id = s.id
    join "user" u on u.id = g.user_id
    left join app_user_role r on r.user_id = u.id
    left join app_admin a on a.user_id = u.id
    where s.owner_id = ${ownerId} and s.kind = 'document' and s.target_id = ${docId} and s.visibility = 'shared'
      and (g.expires_at is null or g.expires_at > ${now})
  `;
  for (const row of direct) add(row.id, row.name ?? "", row.login_name ?? "");
  const viaOrg = await sql<{ id: string; name: string; login_name: string | null }>`
    with recursive tree(id) as (
      select o.id from app_org o
      join share_org_grant g on g.org_id = o.id
      join share_item s on s.id = g.share_id
      where s.owner_id = ${ownerId} and s.kind = 'document' and s.target_id = ${docId} and s.visibility = 'shared'
        and (g.expires_at is null or g.expires_at > ${now})
      union
      select c.id from app_org c join tree t on c.parent_id = t.id
    )
    select distinct u.id, u.name, coalesce(r.login_name, a.login_name) as login_name
    from tree t
    join app_org_member m on m.org_id = t.id
    join "user" u on u.id = m.user_id
    left join app_user_role r on r.user_id = u.id
    left join app_admin a on a.user_id = u.id
  `;
  for (const row of viaOrg) add(row.id, row.name ?? "", row.login_name ?? "");
}

async function personById(
  sql: Sql,
  id: string,
): Promise<{ id: string; name: string; loginName: string } | null> {
  const rows = await sql<{ name: string; login_name: string | null }>`
    select u.name, coalesce(r.login_name, a.login_name) as login_name
    from "user" u
    left join app_user_role r on r.user_id = u.id
    left join app_admin a on a.user_id = u.id
    where u.id = ${id}
    limit 1
  `;
  const row = rows[0];
  if (!row || (!row.name?.trim() && !row.login_name)) return null;
  return {
    id,
    name: row.name?.trim() || row.login_name || "Sin nombre",
    loginName: row.login_name ?? "",
  };
}

function boxOf(value: unknown): number | null {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export async function listSignatures(
  sql: Sql,
  ownerId: string,
  docId: string,
): Promise<SignatureRow[]> {
  const doc = await getDoc(sql, ownerId, docId);
  const state = await stampState(sql, ownerId, docId, doc?.file?.key ?? "");
  const rows = await sql<{
    id: string;
    signer_id: string;
    signer_name: string;
    status: string;
    requested_by_name: string;
    requested_at: unknown;
    decided_at: unknown;
    note: string;
    page: unknown;
    box_x: unknown;
    box_y: unknown;
    box_w: unknown;
    box_h: unknown;
    file_after: string | null;
  }>`
    select id, signer_id, signer_name, status, requested_by_name, requested_at, decided_at, note,
      page, box_x, box_y, box_w, box_h, file_after
    from doc_signature
    where owner_id = ${ownerId} and doc_id = ${docId} and page is not null
    order by requested_at desc
  `;
  return rows.map((row) => ({
    id: row.id,
    signerId: row.signer_id,
    signerName: row.signer_name,
    status: statusOf(row.status),
    requestedByName: row.requested_by_name,
    requestedAt: Number(row.requested_at),
    decidedAt: row.decided_at == null ? null : Number(row.decided_at),
    note: row.note,
    page: boxOf(row.page),
    x: boxOf(row.box_x),
    y: boxOf(row.box_y),
    w: boxOf(row.box_w),
    h: boxOf(row.box_h),
    stale: staleIn(state, row),
  }));
}

/** Whether the signatures of this PDF go on it, not on a copy of it; see signedOn. */
async function signsItself(sql: Sql, ownerId: string, doc: Document): Promise<boolean> {
  if (await isSigningCopy(sql, ownerId, doc.id)) return true;
  const signed = await sql<{ status: string; file_after: string | null }>`
    select status, file_after from doc_signature
    where owner_id = ${ownerId} and doc_id = ${doc.id} and status = 'signed' and page is not null
  `;
  if (signed.length === 0) return false;
  const state = await stampState(sql, ownerId, doc.id, doc.file?.key ?? "");
  return signed.some((row) => !staleIn(state, row));
}

/**
 * Who can be given a rectangle on this PDF, and who cannot any more because their signature is
 * already in it (placeSignatureBox refuses them). Makes no copy.
 */
export async function signatureCandidates(
  sql: Sql,
  ownerId: string,
  docId: string,
  callerId: string,
): Promise<(SignaturePerson & { signed: boolean })[]> {
  const people = await signatureAudience(sql, ownerId, docId, callerId);
  const doc = await getDoc(sql, ownerId, docId);
  if (!doc?.file?.key) return people.map((person) => ({ ...person, signed: false }));
  const on = (await signsItself(sql, ownerId, doc))
    ? docId
    : (await signingCopyOf(sql, ownerId, docId, doc.file.key))?.docId;
  const rows = on ? await listSignatures(sql, ownerId, on) : [];
  return people.map((person) => ({
    ...person,
    signed: placementBlocked(rows.filter((row) => row.signerId === person.id)),
  }));
}

/**
 * The document this PDF is signed on: itself when it is already a copy made for that, or when
 * somebody signed it before there were copies (those signatures are in its pages); otherwise its
 * copy, made now if there is none.
 */
async function signedOn(
  sql: Sql,
  input: {
    ownerId: string;
    doc: Document;
    requesterId: string;
    actor: string;
    signerId: string;
  },
): Promise<{ ok: true; docId: string } | { ok: false; error: string }> {
  const { ownerId, doc } = input;
  if (await signsItself(sql, ownerId, doc)) return { ok: true, docId: doc.id };
  return signingCopy(sql, {
    ownerId,
    doc,
    requesterId: input.requesterId,
    actor: input.actor,
    reach: async (copyId) =>
      (await readableBy(sql, input.signerId, ownerId, copyId)) &&
      (await readableBy(sql, input.requesterId, ownerId, copyId)),
  });
}

/**
 * Editors assign rectangles only to users who can already read the PDF. docId in the answer is
 * the document the rectangle is on: the copy for signing.
 */
export async function placeSignatureBox(
  sql: Sql,
  input: {
    ownerId: string;
    docId: string;
    requesterId: string;
    requesterName: string;
    signerId: string;
    box: SignatureBox;
  },
): Promise<{ ok: true; docId: string } | { ok: false; error: string; who?: string }> {
  const doc = await getDoc(sql, input.ownerId, input.docId);
  if (!doc?.file?.key || !isPdfFile(doc.file.name, doc.file.mime))
    return { ok: false, error: "Solo se puede firmar un PDF." };
  const bytes = await readBlob(sql, doc.file.key);
  if (!bytes) return { ok: false, error: "Ese archivo no existe." };
  let pages = 0;
  try {
    pages = await pdfPageCount(bytes);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "No se pudo estampar la firma en el PDF.",
    };
  }
  if (!validBox(input.box, pages)) return { ok: false, error: "El recuadro no cabe en la página." };
  const people = await sql<{ name: string }>`select name from "user" where id = ${input.signerId}`;
  const name = people[0]?.name?.trim();
  if (!name) return { ok: false, error: "Esa persona ya no existe." };
  const audience = await signatureAudience(sql, input.ownerId, input.docId, input.requesterId);
  if (!audience.some((person) => person.id === input.signerId)) {
    return {
      ok: false,
      error: "Comparte el documento con {0} antes de pedirle la firma.",
      who: name,
    };
  }
  const on = await signedOn(sql, {
    ownerId: input.ownerId,
    doc,
    requesterId: input.requesterId,
    actor: input.requesterName,
    signerId: input.signerId,
  });
  if (!on.ok) return on;
  const { docId } = on;
  // A signature whose stamp is no longer in the current PDF (a restored version, say) does not
  // block a new rectangle for the same person.
  const signerRows = async () => {
    const current = (await getDoc(sql, input.ownerId, docId))?.file?.key ?? "";
    const state = await stampState(sql, input.ownerId, docId, current);
    const rows = await sql<{ id: string; status: string; file_after: string | null }>`
      select id, status, file_after from doc_signature
      where owner_id = ${input.ownerId} and doc_id = ${docId} and signer_id = ${input.signerId} and page is not null
      order by requested_at desc
    `;
    return rows.map((row) => ({ ...row, stale: staleIn(state, row) }));
  };
  const signed = { ok: false as const, error: "Esa persona ya firmó este PDF." };
  const existing = await signerRows();
  if (placementBlocked(existing)) return signed;
  const pending = existing.find((row) => row.status === "pending");
  const now = Date.now();
  if (pending) {
    // Only while still pending: a stamp being made right now keeps its rectangle.
    const moved = await sql<{ id: string }>`
      update doc_signature set page = ${input.box.page}, box_x = ${input.box.x}, box_y = ${input.box.y},
        box_w = ${input.box.w}, box_h = ${input.box.h}, signer_name = ${name},
        requested_by = ${input.requesterId}, requested_by_name = ${input.requesterName}, requested_at = ${now}
      where id = ${pending.id} and status = 'pending'
      returning id
    `;
    return moved[0] ? { ok: true, docId } : signed;
  }
  const id = randomUUID();
  await sql`
    insert into doc_signature (
      id, owner_id, doc_id, signer_id, signer_name, status, requested_by, requested_by_name, requested_at,
      fingerprint, note, page, box_x, box_y, box_w, box_h
    ) values (
      ${id}, ${input.ownerId}, ${docId}, ${input.signerId}, ${name}, 'pending',
      ${input.requesterId}, ${input.requesterName}, ${now}, '', '',
      ${input.box.page}, ${input.box.x}, ${input.box.y}, ${input.box.w}, ${input.box.h}
    )
  `;
  // The checks above read an earlier state: if the person signed in the meantime, against the
  // PDF that is current now, take the new rectangle back.
  if (placementBlocked(await signerRows())) {
    await sql`delete from doc_signature where id = ${id} and status = 'pending'`;
    return signed;
  }
  return { ok: true, docId };
}

type StampState = {
  currentKey: string;
  /** Last stamped PDF (doc_signature_file), for requests signed before stamps were recorded. */
  head: string;
  stamps: Stamp[];
  copies: Map<string, string>;
};

/** Stamp lineage of a document, to tell which signatures are part of currentKey. */
async function stampState(
  sql: Sql,
  ownerId: string,
  docId: string,
  currentKey: string,
): Promise<StampState> {
  const heads = await sql<{ file_key: string }>`
    select file_key from doc_signature_file where owner_id = ${ownerId} and doc_id = ${docId} limit 1
  `;
  const stamps = await sql<{ file_before: string; file_after: string }>`
    select file_before, file_after from doc_signature_stamp where owner_id = ${ownerId} and doc_id = ${docId}
  `;
  const copies = await sql<{ file_key: string; source_key: string }>`
    select file_key, source_key from doc_signature_copy where owner_id = ${ownerId} and doc_id = ${docId}
  `;
  return {
    currentKey,
    head: heads[0]?.file_key ?? "",
    stamps: stamps.map((row) => ({ before: row.file_before, after: row.file_after })),
    copies: new Map(copies.map((row) => [row.file_key, row.source_key])),
  };
}

function staleIn(state: StampState, row: { status: string; file_after: string | null }): boolean {
  return signatureStale({
    status: row.status,
    stampKey: row.file_after,
    currentKey: state.currentKey,
    head: state.head,
    stamps: state.stamps,
    copies: state.copies,
  });
}

/**
 * Record that fileKey holds a copy of sourceKey (a restored version), so signatures stamped on
 * the source are still recognised in the copy. Only documents with signature requests need it.
 */
export async function recordFileCopy(
  sql: Sql,
  input: { ownerId: string; docId: string; fileKey: string; sourceKey: string },
): Promise<void> {
  await sql`
    insert into doc_signature_copy (owner_id, doc_id, file_key, source_key)
    select ${input.ownerId}, ${input.docId}, ${input.fileKey}, ${input.sourceKey}
    where exists (
      select 1 from doc_signature where owner_id = ${input.ownerId} and doc_id = ${input.docId}
    )
    on conflict (owner_id, doc_id, file_key) do nothing
  `;
}

type Unstamped = { ok: true; reverted: boolean } | { ok: false; error: string };

/**
 * Take a signed request's stamp out of the PDF when that is still possible (see rejectPlan):
 * the file before the stamp goes back as a new version. The request row itself is left to the
 * caller. Declined and pending requests have no stamp.
 */
async function unstamp(
  sql: Sql,
  input: {
    ownerId: string;
    docId: string;
    id: string;
    status: string;
    stampKey: string | null;
    beforeKey: string | null;
    actor: string;
    actorId: string;
  },
): Promise<Unstamped> {
  if (input.status !== "signed") return { ok: true, reverted: false };
  const doc = await getDoc(sql, input.ownerId, input.docId);
  if (!doc?.file?.key) return { ok: false, error: "Ese archivo no existe." };
  const state = await stampState(sql, input.ownerId, input.docId, doc.file.key);
  const plan = rejectPlan({
    status: input.status,
    currentKey: doc.file.key,
    stampKey: input.stampKey,
    beforeKey: input.beforeKey,
    stamps: state.stamps,
    copies: state.copies,
  });
  if (plan === "later")
    return { ok: false, error: "Primero rechaza las firmas que se estamparon después de esta." };
  if (plan === "reopen" || !input.beforeKey) return { ok: true, reverted: false };
  const bytes = await readBlob(sql, input.beforeKey);
  // The version before the stamp was pruned from the history: keep the file, reopen the request.
  if (!bytes) return { ok: true, reverted: false };
  const key = newFileKey(input.ownerId);
  await putBlob(sql, key, bytes, doc.file.mime || "application/pdf");
  // Recorded before the file changes: if anything after this fails, a retry finds the copy in
  // the lineage, sees the stamp gone and only reopens the request.
  await sql`
    insert into doc_signature_copy (owner_id, doc_id, file_key, source_key)
    values (${input.ownerId}, ${input.docId}, ${key}, ${input.beforeKey})
    on conflict (owner_id, doc_id, file_key) do nothing
  `;
  try {
    // Only over the PDF the plan was made for: a stamp made meanwhile is never overwritten.
    await replaceFile(sql, input.ownerId, input.docId, {
      key,
      size: bytes.byteLength,
      actor: input.actor,
      actorId: input.actorId,
      separateVersion: true,
      expectedKey: doc.file.key,
    });
  } catch (error) {
    if (error instanceof VaultError) {
      await deleteBlob(sql, key).catch(() => undefined);
      return { ok: false, error: error.message };
    }
    throw error;
  }
  // Requests signed before stamps were recorded compare against the head.
  await sql`
    update doc_signature_file set file_key = ${key}
    where owner_id = ${input.ownerId} and doc_id = ${input.docId} and file_key = ${doc.file.key}
  `;
  return { ok: true, reverted: true };
}

type SignatureRecord = {
  doc_id: string;
  status: string;
  page: unknown;
  file_before: string | null;
  file_after: string | null;
};

async function rectangleOf(
  sql: Sql,
  ownerId: string,
  docId: string,
  id: string,
): Promise<SignatureRecord | null> {
  const rows = await sql<SignatureRecord>`
    select doc_id, status, page, file_before, file_after from doc_signature
    where id = ${id} and owner_id = ${ownerId} and doc_id = ${docId} limit 1
  `;
  const row = rows[0];
  return row && row.page != null ? row : null;
}

/**
 * Remove a rectangle. Editors remove pending ones; the file owner removes any (canRemoveBox).
 * Removing a signed one first takes its stamp out of the PDF when it can.
 */
export async function removeSignatureBox(
  sql: Sql,
  input: {
    ownerId: string;
    docId: string;
    id: string;
    isOwner: boolean;
    canRequest: boolean;
    actor: string;
    actorId: string;
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const row = await rectangleOf(sql, input.ownerId, input.docId, input.id);
  if (!row) return { ok: false, error: "Esa firma ya no está pendiente." };
  if (!canRemoveBox({ status: row.status, canRequest: input.canRequest, isOwner: input.isOwner }))
    return { ok: false, error: "Esa firma ya no está pendiente." };
  const cleared = await unstamp(sql, {
    ownerId: input.ownerId,
    docId: input.docId,
    id: input.id,
    status: row.status,
    stampKey: row.file_after,
    beforeKey: row.file_before,
    actor: input.actor,
    actorId: input.actorId,
  });
  if (!cleared.ok) return cleared;
  await sql`delete from doc_signature where id = ${input.id} and status = ${row.status}`;
  return { ok: true };
}

/**
 * The file owner rejects a signed or declined request: its stamp comes out of the PDF when
 * possible (rejectPlan) and the rectangle is pending again, empty and ready to be signed or
 * reassigned. Only the owner may call this; the caller checks that.
 */
export async function rejectSignatureBox(
  sql: Sql,
  input: { ownerId: string; docId: string; id: string; actor: string; actorId: string },
): Promise<
  | { ok: true; reverted: boolean; signerName: string; previous: string }
  | { ok: false; error: string }
> {
  const row = await rectangleOf(sql, input.ownerId, input.docId, input.id);
  if (!row || (row.status !== "signed" && row.status !== "declined"))
    return { ok: false, error: "Esa firma no se puede rechazar." };
  const cleared = await unstamp(sql, {
    ownerId: input.ownerId,
    docId: input.docId,
    id: input.id,
    status: row.status,
    stampKey: row.file_after,
    beforeKey: row.file_before,
    actor: input.actor,
    actorId: input.actorId,
  });
  if (!cleared.ok) return cleared;
  const names = await sql<{ signer_name: string }>`
    update doc_signature set status = 'pending', decided_at = null, fingerprint = '', note = '',
      file_before = null, file_after = null
    where id = ${input.id} and status = ${row.status}
    returning signer_name
  `;
  return {
    ok: true,
    reverted: cleared.reverted,
    signerName: names[0]?.signer_name ?? "",
    previous: row.status,
  };
}

/** Sign once with an image or .p12 without retaining image, certificate or password. */
export async function signPdfBox(
  sql: Sql,
  input: {
    userId: string;
    userName: string;
    id: string;
    image?: string;
    p12?: string;
    password?: string;
  },
): Promise<{ ok: true; ownerId: string; docId: string } | { ok: false; error: string }> {
  const rows = await sql<{
    owner_id: string;
    doc_id: string;
    signer_id: string;
    status: string;
    page: unknown;
    box_x: unknown;
    box_y: unknown;
    box_w: unknown;
    box_h: unknown;
    requested_by: string;
  }>`
    select owner_id, doc_id, signer_id, status, page, box_x, box_y, box_w, box_h, requested_by
    from doc_signature where id = ${input.id} limit 1
  `;
  const row = rows[0];
  if (!row || row.signer_id !== input.userId || row.status !== "pending" || row.page == null) {
    return { ok: false, error: "Esa firma ya no está pendiente." };
  }
  if (!(await readableBy(sql, input.userId, row.owner_id, row.doc_id))) {
    return { ok: false, error: "Ya no tienes acceso a este documento." };
  }
  if (!(await moduleOnFor(sql, "firmas", row.owner_id))) return { ok: false, error: MODULE_OFF };
  const box: SignatureBox = {
    page: Number(row.page),
    x: Number(row.box_x),
    y: Number(row.box_y),
    w: Number(row.box_w),
    h: Number(row.box_h),
  };
  let doc = await getDoc(sql, row.owner_id, row.doc_id);
  if (!doc?.file?.key || !isPdfFile(doc.file.name, doc.file.mime))
    return { ok: false, error: "Solo se puede firmar un PDF." };
  // Asked on the original, before copies were made for signing: it is signed on one too.
  const on = await signedOn(sql, {
    ownerId: row.owner_id,
    doc,
    requesterId: row.requested_by,
    actor: input.userName || "Alguien",
    signerId: input.userId,
  });
  if (!on.ok) return on;
  if (on.docId !== doc.id) {
    doc = await getDoc(sql, row.owner_id, on.docId);
    if (!doc?.file?.key) return { ok: false, error: "Ese archivo no existe." };
  }
  const docId = doc.id;
  const fileBefore = doc.file.key;
  const pdfBytes = await readBlob(sql, fileBefore);
  if (!pdfBytes) return { ok: false, error: "Ese archivo no existe." };
  let stamped: Uint8Array;
  try {
    if (input.p12 != null) {
      const certificate = decodeCertificate(input.p12);
      if (certificate === "big") return { ok: false, error: "La firma es demasiado grande." };
      if (!certificate) return { ok: false, error: "Ese archivo no es un certificado .p12." };
      stamped = await stampCertificate(pdfBytes, certificate, input.password ?? "", box);
    } else if (hasCertificateSignature(pdfBytes)) {
      return {
        ok: false,
        error: "Este PDF ya tiene una firma con certificado. Una imagen la invalidaría.",
      };
    } else {
      const image = decodeSignatureImage(input.image ?? "");
      if (image === "big") return { ok: false, error: "La firma es demasiado grande." };
      if (!image)
        return {
          ok: false,
          error: "La firma tiene que ser una imagen PNG o JPEG, o un certificado .p12.",
        };
      stamped = await stampSignature(pdfBytes, image, box);
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "No se pudo estampar la firma en el PDF.",
    };
  }
  const key = newFileKey(row.owner_id);
  await putBlob(sql, key, stamped, "application/pdf");
  try {
    await replaceFile(sql, row.owner_id, docId, {
      key,
      size: stamped.byteLength,
      actor: input.userName || "Alguien",
      actorId: input.userId,
      separateVersion: true,
      // Stamped on these bytes: never over a PDF that changed meanwhile.
      expectedKey: fileBefore,
    });
  } catch (error) {
    if (error instanceof VaultError) {
      await deleteBlob(sql, key).catch(() => undefined);
      return { ok: false, error: error.message };
    }
    throw error;
  }
  await sql`
    insert into doc_signature_stamp (owner_id, doc_id, file_after, file_before, signature_id)
    values (${row.owner_id}, ${docId}, ${key}, ${fileBefore}, ${input.id})
    on conflict (owner_id, doc_id, file_after) do nothing
  `;
  const fingerprint = createHash("sha256")
    .update(signatureMaterial({ kind: "file", title: doc.title, content: "", fileKey: key }))
    .digest("hex");
  const now = Date.now();
  await sql`
    update doc_signature set status = 'signed', decided_at = ${now}, fingerprint = ${fingerprint}, note = '',
      file_before = ${fileBefore}, file_after = ${key}
    where id = ${input.id} and status = 'pending'
  `;
  await sql`
    insert into doc_signature_file (owner_id, doc_id, file_key) values (${row.owner_id}, ${docId}, ${key})
    on conflict (owner_id, doc_id) do update set file_key = ${key}
  `;
  return { ok: true, ownerId: row.owner_id, docId };
}

/** Request signatures and return inaccessible recipients in blocked. */
export async function requestSignatures(
  sql: Sql,
  input: {
    ownerId: string;
    docId: string;
    requesterId: string;
    requesterName: string;
    userIds: string[];
  },
): Promise<{ blocked: string[] }> {
  const blocked: string[] = [];
  const now = Date.now();
  for (const signerId of [...new Set(input.userIds)]) {
    if (signerId === input.requesterId) continue;
    const people = await sql<{ name: string }>`select name from "user" where id = ${signerId}`;
    const name = people[0]?.name?.trim();
    if (!name) continue;
    if (!(await readableBy(sql, signerId, input.ownerId, input.docId))) {
      blocked.push(name);
      continue;
    }
    const pending = await sql<{ id: string }>`
      select id from doc_signature
      where owner_id = ${input.ownerId} and doc_id = ${input.docId} and signer_id = ${signerId} and status = 'pending'
      limit 1
    `;
    if (pending[0]) {
      await sql`
        update doc_signature set requested_by = ${input.requesterId}, requested_by_name = ${input.requesterName},
          requested_at = ${now}, signer_name = ${name}
        where id = ${pending[0].id}
      `;
      continue;
    }
    await sql`
      insert into doc_signature (
        id, owner_id, doc_id, signer_id, signer_name, status, requested_by, requested_by_name, requested_at, fingerprint, note
      ) values (
        ${randomUUID()}, ${input.ownerId}, ${input.docId}, ${signerId}, ${name}, 'pending',
        ${input.requesterId}, ${input.requesterName}, ${now}, '', ''
      )
    `;
  }
  return { blocked };
}

export async function decideSignature(
  sql: Sql,
  input: { userId: string; id: string; status: "signed" | "declined"; note: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const rows = await sql<{
    owner_id: string;
    doc_id: string;
    signer_id: string;
    status: string;
    page: unknown;
  }>`
    select owner_id, doc_id, signer_id, status, page from doc_signature where id = ${input.id} limit 1
  `;
  const row = rows[0];
  if (!row || row.signer_id !== input.userId)
    return { ok: false, error: "Esa firma ya no está pendiente." };
  if (row.status !== "pending") return { ok: false, error: "Esa firma ya no está pendiente." };
  if (input.status === "signed" && row.page != null)
    return { ok: false, error: "Sube la imagen de tu firma." };
  if (!(await readableBy(sql, input.userId, row.owner_id, row.doc_id))) {
    return { ok: false, error: "Ya no tienes acceso a este documento." };
  }
  if (input.status === "signed" && !(await moduleOnFor(sql, "firmas", row.owner_id)))
    return { ok: false, error: MODULE_OFF };
  const doc = await getDoc(sql, row.owner_id, row.doc_id);
  if (!doc) return { ok: false, error: "Esta nota ya no existe." };
  await sql`
    update doc_signature set status = ${input.status}, decided_at = ${Date.now()},
      fingerprint = ${fingerprintOf(doc)}, note = ${input.note.slice(0, MAX_NOTE)}
    where id = ${input.id} and status = 'pending'
  `;
  return { ok: true };
}

export type PendingSignature = {
  id: string;
  ownerId: string;
  docId: string;
  title: string;
  requester: string;
  shareId: string | null;
};

/** Pending signature requests for userId with document navigation metadata. */
export async function pendingSignatures(sql: Sql, userId: string): Promise<PendingSignature[]> {
  const rows = await sql<{
    id: string;
    owner_id: string;
    doc_id: string;
    title: string;
    requested_by_name: string;
  }>`
    select s.id, s.owner_id, s.doc_id, d.title, s.requested_by_name
    from doc_signature s
    join vault_doc d on d.user_id = s.owner_id and d.id = s.doc_id and not d.deleted
    where s.signer_id = ${userId} and s.status = 'pending' and s.page is not null
      and d.kind = 'file'
      and (lower(coalesce(d.file_mime, '')) = 'application/pdf' or lower(coalesce(d.file_name, '')) like '%.pdf')
    order by s.requested_at desc
  `;
  const shares = rows.some((row) => row.owner_id !== userId) ? await sharedWith(sql, userId) : [];
  const out: PendingSignature[] = [];
  for (const row of rows) {
    if (!(await moduleOnFor(sql, "firmas", row.owner_id))) continue;
    let shareId: string | null = null;
    if (row.owner_id !== userId) {
      for (const share of shares) {
        if ((await grantedDocOwner(sql, userId, share.id, row.doc_id)) === row.owner_id) {
          shareId = share.id;
          break;
        }
      }
      if (!shareId) continue;
    }
    out.push({
      id: row.id,
      ownerId: row.owner_id,
      docId: row.doc_id,
      title: row.title,
      requester: row.requested_by_name,
      shareId,
    });
  }
  return out;
}

export async function purgeSignatures(sql: Sql, ownerId: string, docId: string): Promise<void> {
  await sql`delete from doc_signature where owner_id = ${ownerId} and doc_id = ${docId}`;
  await sql`delete from doc_signature_file where owner_id = ${ownerId} and doc_id = ${docId}`;
  await sql`delete from doc_signature_stamp where owner_id = ${ownerId} and doc_id = ${docId}`;
  await sql`delete from doc_signature_copy where owner_id = ${ownerId} and doc_id = ${docId}`;
  await sql`delete from doc_signature_document where owner_id = ${ownerId} and doc_id = ${docId}`;
}
