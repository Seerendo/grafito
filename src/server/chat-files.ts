import { randomUUID } from "node:crypto";
import type { ChatFile } from "../domain/chat.ts";
import type { Sql } from "@/lib/db";

/**
 * Files sent in the chat. They live under chat/<person>/<uuid>, apart from the vault: a document
 * can never name one, nor a message a document's file. They are uploaded like any other
 * (routes/api/files/uploads*.ts: limits, space, antivirus) and only then written down here,
 * without a message until it is sent.
 */

/** An upload nobody sent stays a day: its message may be being written. */
const LOOSE_MS = 24 * 60 * 60 * 1000;
const BATCH = 200;

export type Erase = (sql: Sql, key: string) => Promise<void>;

export const newChatKey = (userId: string) => `chat/${userId}/${randomUUID()}`;

export const isChatKey = (key: string) => key.startsWith("chat/");

/** Whether an upload is theirs and still going on: once written down it is not written again. */
export async function mayUploadChat(sql: Sql, userId: string, key: string): Promise<boolean> {
  if (!key.startsWith(`chat/${userId}/`) || key.includes("..")) return false;
  const kept = await sql`select 1 from chat_file where storage_key = ${key}`;
  return kept.length === 0;
}

/** Write down a file whose bytes are stored and passed the antivirus. */
export async function keepFile(
  sql: Sql,
  userId: string,
  file: {
    conversationId: string;
    key: string;
    name: string;
    mime: string;
    size: number;
    width: number | null;
    height: number | null;
  },
): Promise<ChatFile> {
  const id = randomUUID();
  await sql`
    insert into chat_file (id, conversation_id, uploader_id, storage_key, name, mime, size, created_at)
    values (${id}, ${file.conversationId}, ${userId}, ${file.key}, ${file.name}, ${file.mime},
      ${file.size}, ${Date.now()})
  `;
  const { name, mime, size, width, height } = file;
  return { id, name, mime, size, width, height };
}

/** Of these files, the ones they uploaded for this conversation and are free, or of `messageId`. */
export async function filesToSend(
  sql: Sql,
  userId: string,
  conversationId: string,
  messageId: string,
  files: readonly Pick<ChatFile, "id" | "width" | "height">[],
): Promise<ChatFile[]> {
  if (!files.length) return [];
  const rows = await sql<{ id: string; name: string; mime: string; size: number }>`
    select id, name, mime, size from chat_file
    where id = any(string_to_array(${files.map((file) => file.id).join("\n")}, E'\\n'))
      and uploader_id = ${userId} and conversation_id = ${conversationId}
      and (message_id is null or message_id = ${messageId})
  `;
  const known = new Map(rows.map((row) => [row.id, row]));
  return files.flatMap((file) => {
    const row = known.get(file.id);
    // Only its measures are the browser's word: they save room on the screen, no more.
    return row
      ? [
          {
            id: row.id,
            name: row.name,
            mime: row.mime,
            size: Number(row.size),
            width: file.width,
            height: file.height,
          },
        ]
      : [];
  });
}

export async function attachFiles(sql: Sql, messageId: string, files: readonly ChatFile[]) {
  if (!files.length) return;
  await sql`
    update chat_file set message_id = ${messageId}
    where id = any(string_to_array(${files.map((file) => file.id).join("\n")}, E'\\n'))
  `;
}

/** A file of a message, by whoever is in its conversation (the caller has checked that). */
export async function fileOf(
  sql: Sql,
  conversationId: string,
  id: string,
): Promise<{ name: string; mime: string; key: string } | null> {
  const rows = await sql<{ name: string; mime: string; storage_key: string }>`
    select name, mime, storage_key from chat_file
    where id = ${id} and conversation_id = ${conversationId} and message_id is not null
  `;
  return rows[0] ? { name: rows[0].name, mime: rows[0].mime, key: rows[0].storage_key } : null;
}

async function erase(sql: Sql, rows: readonly { id: string; storage_key: string }[], gone: Erase) {
  for (const row of rows) {
    // The bytes first: written down as pending, they are asked for again until they are gone.
    await gone(sql, row.storage_key);
    await sql`delete from chat_file where id = ${row.id}`;
  }
}

/** Take away the files of a message that was deleted, or one that was not sent after all. */
export async function dropFiles(
  sql: Sql,
  what: { messageId: string } | { id: string; userId: string },
  gone: Erase,
): Promise<void> {
  const rows =
    "messageId" in what
      ? await sql<{ id: string; storage_key: string }>`
          select id, storage_key from chat_file where message_id = ${what.messageId}`
      : await sql<{ id: string; storage_key: string }>`
          select id, storage_key from chat_file
          where id = ${what.id} and uploader_id = ${what.userId} and message_id is null`;
  await erase(sql, rows, gone);
}

/** The ones left without a message: never sent, past the retention, or of a group that is gone. */
export async function sweepFiles(sql: Sql, gone: Erase, now = Date.now()): Promise<number> {
  let swept = 0;
  for (;;) {
    const rows = await sql<{ id: string; storage_key: string }>`
      select id, storage_key from chat_file
      where message_id is null and created_at < ${now - LOOSE_MS} order by created_at limit ${BATCH}
    `;
    await erase(sql, rows, gone);
    swept += rows.length;
    if (rows.length < BATCH) return swept;
  }
}
