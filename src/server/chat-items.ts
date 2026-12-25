import type { ChatItem, ItemView } from "@/domain/chat";
import { descendantIds } from "@/domain/vault/portfolios";
import { documentLevel, folderLevel } from "@/domain/workspace-view";
import type { Sql } from "@/lib/db";
import { PERMISSION } from "@/domain/permissions";
import { apiError } from "@/server/api";
import { ChatError, conversationFor, requirePosting, type Found } from "@/server/chat";
import { allows } from "@/server/profile";
import { outsideRule } from "@/server/classification";
import { guestsAmong } from "@/server/guests";
import { opensOutside, ownerShares, shareForUser, sharedWith, writeShare } from "@/server/share";
import { maySharePast } from "@/server/share-access";
import { vaultIndex } from "@/server/vault-index";
import { workspaceGrants } from "@/server/workspace";

/**
 * Documents and folders of Grafito in a chat message. The message only says which one it is: its
 * title and the way in are looked up for each reader, with the rules of what is shared with them,
 * so who may not open it is not even told what it is called.
 */

export type ItemPick = { kind: ChatItem["kind"]; id: string; shareId: string | null };

const keyOf = (item: Pick<ChatItem, "ownerId" | "id">) => `${item.ownerId}\n${item.id}`;

/** For the routes of files: the conversation, or the answer that says it is not theirs. */
export async function requireConversation(
  sql: Sql,
  userId: string,
  id: string,
  /** To send a file in it, not only to read it. */
  attaching = false,
): Promise<Found> {
  try {
    const found = await conversationFor(sql, userId, id);
    if (attaching) requirePosting(found, true);
    return found;
  } catch (error) {
    throw error instanceof ChatError ? apiError(403, error.message) : error;
  }
}

/** For each item, how this person sees it; null when they may not. In the order given. */
export async function viewItems(
  sql: Sql,
  userId: string,
  items: readonly ChatItem[],
): Promise<(ItemView | null)[]> {
  const found = new Map<string, ItemView>();
  const shares = items.some((item) => item.ownerId !== userId) ? await sharedWith(sql, userId) : [];
  for (const ownerId of new Set(items.map((item) => item.ownerId))) {
    const wanted = items.filter((item) => item.ownerId === ownerId);
    const index = await vaultIndex(sql, ownerId);
    if (!index) continue;
    const folders = new Map(index.portfolios.map((folder) => [folder.id, folder]));
    const put = (item: ChatItem, shareId: string | null) => {
      if (item.kind === "portfolio") {
        const folder = folders.get(item.id);
        if (folder)
          found.set(keyOf(item), {
            title: folder.name,
            type: "folder",
            view: shareId
              ? { kind: "share", shareId, portfolioId: item.id }
              : { kind: "folder", folderId: item.id },
          });
        return;
      }
      const document = index.docById.get(item.id);
      if (document)
        found.set(keyOf(item), {
          title: document.title,
          type: document.kind === "file" ? "file" : "note",
          view: shareId
            ? { kind: "shared-doc", shareId, docId: item.id }
            : { kind: "document", docId: item.id },
        });
    };
    if (ownerId === userId) {
      for (const item of wanted) put(item, null);
      continue;
    }
    for (const share of shares.filter((one) => one.ownerId === ownerId)) {
      const left = wanted.filter((item) => !found.has(keyOf(item)));
      if (!left.length) break;
      const target = (await shareForUser(sql, userId, share.id))?.targetId;
      if (!target) continue;
      const inside = share.kind === "document" ? null : descendantIds(index.portfolios, target);
      const grants =
        share.workspace && share.access !== "admin" && share.access !== "edit"
          ? await workspaceGrants(sql, ownerId, userId)
          : null;
      const opens = await outsideRule(sql, ownerId, userId);
      for (const item of left) {
        if (item.kind === "portfolio") {
          if (
            inside?.has(item.id) &&
            (!opens || opens(item.id)) &&
            (!grants || folderLevel(grants, item.id))
          )
            put(item, share.id);
          continue;
        }
        const document = index.docById.get(item.id);
        if (!document || (opens && !opens(document.portfolioId))) continue;
        const covered = inside ? inside.has(document.portfolioId ?? "") : target === item.id;
        if (covered && (!grants || documentLevel(grants, document))) put(item, share.id);
      }
    }
  }
  // Its owner had it public when it was sent: whoever has the message has the link.
  const links = items.filter((item) => item.link && !found.has(keyOf(item)));
  if (links.length) {
    const rows = await sql<{
      owner_id: string;
      kind: string;
      target_id: string;
      title: string;
      public_token: string;
    }>`
      select owner_id, kind, target_id, title, public_token from share_item
      where public_token = any(string_to_array(${links.map((item) => item.link).join("\n")}, E'\\n'))
        and visibility = 'public' and link_revoked_at is null
        and (link_expires_at is null or link_expires_at > ${Date.now()})
    `;
    for (const row of rows)
      found.set(keyOf({ ownerId: row.owner_id, id: row.target_id }), {
        title: row.title,
        type: row.kind === "portfolio" ? "folder" : "note",
        href: `/p/${encodeURIComponent(row.public_token)}`,
      });
  }
  return items.map((item) => found.get(keyOf(item)) ?? null);
}

/**
 * The items of a message about to be sent, checked: the sender may open each one. With `give`,
 * those of their own vault are also shared, to read, with whoever is in the conversation.
 */
export async function itemsToSend(
  sql: Sql,
  userId: string,
  conversation: Found,
  picks: readonly ItemPick[],
  give: boolean,
  grants: Parameters<typeof allows>[0],
): Promise<ChatItem[]> {
  if (!picks.length) return [];
  const items: ChatItem[] = [];
  for (const { kind, id, shareId } of picks) {
    const ownerId = shareId ? (await shareForUser(sql, userId, shareId))?.ownerId : userId;
    if (ownerId) items.push({ kind, ownerId, id });
  }
  const views = await viewItems(sql, userId, items);
  if (items.length < picks.length || views.includes(null))
    throw new ChatError("Uno de los elementos ya no está, o no puedes abrirlo.");
  const own = items.filter((item) => item.ownerId === userId);
  if (!own.length) return items;
  const shares = await ownerShares(sql, userId);
  const shareOf = (item: ChatItem) =>
    shares.find((share) => share.kind === item.kind && share.targetId === item.id);
  for (const item of own) {
    const token = shareOf(item)?.publicToken;
    if (token) item.link = token;
  }
  if (!give || !allows(grants, PERMISSION.notesShare)) return items;
  const people = conversation.orgId
    ? []
    : (
        await sql<{ user_id: string }>`
          select user_id from chat_member
          where conversation_id = ${conversation.id} and user_id <> ${userId}
        `
      ).map((row) => row.user_id);
  const orgs = conversation.orgId ? [conversation.orgId] : [];
  const guests = await guestsAmong(sql, people);
  const outside = guests.size > 0 && (await maySharePast(sql, userId));
  for (const item of own) {
    const share = shareOf(item);
    // Sharing it with people would take its public link away.
    if (share?.visibility === "public") continue;
    // Whoever is of another instance gets the message, and what is in it only if it may go out.
    const out =
      outside && (await opensOutside(sql, userId, { kind: item.kind, targetId: item.id }));
    const given = people.filter((id) => out || !guests.has(id));
    if (!given.length && !orgs.length) continue;
    const written = await writeShare(sql, userId, {
      outside: out,
      kind: item.kind,
      targetId: item.id,
      title: views[items.indexOf(item)]!.title,
      visibility: "shared",
      access: share?.access ?? "read",
      userIds: [...(share?.grants.map((grant) => grant.id) ?? []), ...given],
      orgIds: [...(share?.orgGrants.map((grant) => grant.id) ?? []), ...orgs],
    });
    if (!written.shareId || (share?.access ?? "read") === "read") continue;
    // What is given here is to read, also when others were given more.
    await sql`
      update share_grant set access = 'read' where share_id = ${written.shareId}
        and user_id = any(string_to_array(${written.addedUserIds.join("\n")}, E'\\n'))
    `;
    await sql`
      update share_org_grant set access = 'read' where share_id = ${written.shareId}
        and org_id = any(string_to_array(${written.addedOrgIds.join("\n")}, E'\\n'))
    `;
  }
  return items;
}
