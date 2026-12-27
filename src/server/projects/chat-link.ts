import { PERMISSION } from "@/domain/permissions";
import type { ChatMessage } from "@/domain/chat";
import type { Sql } from "@/lib/db";
import {
  ChatError,
  conversationFor,
  listConversations,
  noteFrom,
  requirePosting,
  type Found,
} from "../chat.ts";
import { allows, readUserProfile } from "../profile.ts";
import {
  holdOpenProject,
  LEVEL,
  ProjectError,
  requireLevel,
  writeChange,
  type Actor,
} from "./access.ts";

/**
 * The conversation of a project (docs/PROJECTS-ENGINE.md, 6.9). Nothing written in it is read here:
 * between people it may be encrypted, and the server could not.
 */

export type ChatOption = { id: string; name: string };

/** The one it names, if this person may use the chat and is in it. */
async function reached(sql: Sql, personId: string, id: string): Promise<Found | null> {
  if (!allows(await readUserProfile(sql, personId), PERMISSION.chatUse)) return null;
  try {
    return await conversationFor(sql, personId, id);
  } catch (error) {
    if (error instanceof ChatError) return null;
    throw error;
  }
}

/** `linked` without `chat`: there is one, and this person is not in it. */
export async function readChatLink(
  sql: Sql,
  actor: Actor,
  projectId: string,
): Promise<{ linked: boolean; chat: ChatOption | null }> {
  await requireLevel(sql, actor.id, projectId, LEVEL.read);
  const [row] = await sql<{ id: string }>`
    select conversation_id as id from project_chat where project_id = ${projectId}
  `;
  const found = row ? await reached(sql, actor.id, row.id) : null;
  return { linked: !!row, chat: found && { id: found.id, name: found.name } };
}

/** The groups and channels where this person may write. */
export async function chatOptions(
  sql: Sql,
  actor: Actor,
  projectId: string,
): Promise<ChatOption[]> {
  await requireLevel(sql, actor.id, projectId, LEVEL.manage);
  if (!allows(await readUserProfile(sql, actor.id), PERMISSION.chatUse)) return [];
  return (await listConversations(sql, actor.id))
    .filter((one) => one.kind !== "direct" && one.posting !== "read")
    .map(({ id, name }) => ({ id, name }));
}

export function linkChat(
  sql: Sql,
  actor: Actor,
  projectId: string,
  conversationId: string | null,
): Promise<void> {
  return sql.transaction(async (tx) => {
    await holdOpenProject(tx, projectId);
    await requireLevel(tx, actor.id, projectId, LEVEL.manage);
    if (!conversationId) {
      const [gone] = await tx`
        delete from project_chat where project_id = ${projectId} returning 1 as yes`;
      if (gone) await writeChange(tx, projectId, actor, "chat-unlinked");
      return;
    }
    const found = await reached(tx, actor.id, conversationId);
    if (!found || found.kind === "direct" || found.posting === "read")
      throw new ProjectError("Elige un grupo o un canal en el que estés.");
    await tx`
      insert into project_chat (project_id, conversation_id, linked_by, linked_at)
      values (${projectId}, ${conversationId}, ${actor.id}, ${Date.now()}::bigint)
      on conflict (project_id) do update set conversation_id = excluded.conversation_id,
        linked_by = excluded.linked_by, linked_at = excluded.linked_at
    `;
    // Its name stays out of the history: who reads it may not be in the conversation.
    await writeChange(tx, projectId, actor, "chat-linked");
  });
}

/**
 * What a rule says there: its name and the reference, and no more. Who is in the conversation may
 * not see the project. As a note of the system, which is not encrypted, as those of the chat.
 */
export async function noteInChat(
  tx: Sql,
  personId: string,
  projectId: string,
  rule: string,
  ref: string,
): Promise<{ conversation: Found; message: ChatMessage }> {
  const [row] = await tx<{ id: string }>`
    select conversation_id as id from project_chat where project_id = ${projectId}
  `;
  if (!row) throw new ProjectError("El proyecto no tiene un chat enlazado.");
  const conversation = await reached(tx, personId, row.id);
  if (!conversation)
    throw new ProjectError("Quien responde de la regla ya no está en el chat del proyecto.");
  try {
    requirePosting(conversation);
  } catch (error) {
    if (error instanceof ChatError) throw new ProjectError(error.message);
    throw error;
  }
  return { conversation, message: await noteFrom(tx, row.id, rule, `${rule}: ${ref}`) };
}
