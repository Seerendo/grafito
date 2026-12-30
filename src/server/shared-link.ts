import type { Sql } from "@/lib/db";
import { coveredBy, linkKept } from "@/domain/share";
import type { TextAnchor } from "@/domain/vault/anchor";
import { withManualLink, withoutManualLink } from "@/domain/vault/manual-link";
import type { ManualLink } from "@/domain/vault/types";
import { editableTarget, mayReadDocument, mayReadInPortfolio, shareForUser } from "@/server/share";
import { getDoc, nextRevision } from "@/server/vault";
import { vaultIndex } from "@/server/vault-index";
import { MODULE_OFF, moduleOnFor } from "@/server/switches";

/**
 * Create/remove a manual link in the owner's shared/workspace vault. Caller must edit the
 * source and read the target, both within the same shared item.
 */

type Change = {
  userId: string;
  actor: string;
  canLink: boolean;
  shareId: string;
  docId: string;
  add?: ManualLink;
  remove?: { targetId: string; anchor?: TextAnchor };
};

export async function changeSharedLink(
  sql: Sql,
  input: Change,
): Promise<{ ok: true; links: ManualLink[] } | { ok: false; error: string }> {
  if (!input.canLink) return { ok: false, error: "Tu rol no puede vincular." };
  const editable = await editableTarget(sql, input.userId, input.shareId, input.docId);
  if (!editable) return { ok: false, error: "Ya no puedes editar este documento." };
  if (!(await moduleOnFor(sql, "vinculos", editable.ownerId)))
    return { ok: false, error: MODULE_OFF };
  const share = await shareForUser(sql, input.userId, input.shareId);
  if (!share || share.ownerId !== editable.ownerId)
    return { ok: false, error: "Ya no puedes editar este documento." };
  const index = await vaultIndex(sql, editable.ownerId);
  if (!index) return { ok: false, error: "Ya no puedes editar este documento." };
  const covered = coveredBy(share, index.portfolios, index.documents);
  if (input.add) {
    if (input.add.targetId === input.docId && input.add.target !== "portfolio") {
      return { ok: false, error: "Ese destino no está en este espacio." };
    }
    if (!linkKept(input.add, covered))
      return { ok: false, error: "Ese destino no está en este espacio." };
    const mayRead = input.add.target === "portfolio" ? mayReadInPortfolio : mayReadDocument;
    const through = { ownerId: editable.ownerId, access: share.access };
    if (!(await mayRead(sql, through, input.userId, input.add.targetId))) {
      return { ok: false, error: "Ese destino no está en este espacio." };
    }
  } else if (!input.remove) {
    return { ok: false, error: "Nada que cambiar." };
  }
  const rev = await nextRevision(sql, editable.ownerId);
  // The list is written whole: one change at a time, or two people linking at once lose one.
  return sql.transaction(async (tx) => {
    await tx`
      select 1 from vault_doc where user_id = ${editable.ownerId} and id = ${input.docId} for update
    `;
    const current = await getDoc(tx, editable.ownerId, input.docId);
    if (!current) return { ok: false as const, error: "Ya no puedes editar este documento." };
    const links = input.add
      ? withManualLink(current.links, input.add)
      : withoutManualLink(current.links, input.remove!);
    if (links === "full")
      return { ok: false as const, error: "Hay demasiados vínculos en este documento." };
    // Two at once take their revisions in one order and write in the other: never go back.
    await tx`
      update vault_doc
      set links_json = ${JSON.stringify(links)}, rev = greatest(rev, ${rev}),
        updated_at = greatest(updated_at + 1, ${Date.now()}), updated_by = ${input.actor}
      where user_id = ${editable.ownerId} and id = ${input.docId}
    `;
    return { ok: true as const, links };
  });
}
