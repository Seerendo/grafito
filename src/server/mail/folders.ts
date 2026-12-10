import type { Sql } from "@/lib/db";
import { folderNameError } from "@/domain/mail/message";
import { buildConnector, connectorAccount } from "./accounts";
import { listFolders, type FolderView } from "./messages";
import { MailError, type MailConnector } from "./providers/types";
import { enqueue } from "./queue";
import { remapFolder, upsertFolders } from "./store";

/**
 * Folders as the person manages them from Grafito (the mail screen and MCP): made, renamed and
 * deleted on the mail server first, then stored as the server lists them afterwards, so what
 * Grafito shows is what the server has. The worker's sync lists folders on every pass too, so
 * folders made in another client (Zimbra's web, Thunderbird) arrive with it; refreshFolders does
 * the same at once when the screen opens or an agent asks.
 */

const REFRESH_MS = 15_000;

async function ownAccount(sql: Sql, userId: string, accountId: string) {
  const rows = await sql<{ id: string; status: string }>`
    select id, status from mail_account where id = ${accountId} and user_id = ${userId} limit 1
  `;
  if (!rows[0]) throw new MailError("permanent", "Esa cuenta no existe.");
  if (rows[0].status === "deleting")
    throw new MailError("permanent", "Esa cuenta se está borrando.");
  const account = await connectorAccount(sql, accountId);
  if (!account?.secret) throw new MailError("permanent", "La cuenta está desconectada.");
  return account;
}

async function withConnector<T>(
  sql: Sql,
  userId: string,
  accountId: string,
  run: (connector: MailConnector) => Promise<T>,
): Promise<T> {
  const account = await ownAccount(sql, userId, accountId);
  const connector = await buildConnector(sql, account);
  try {
    return await run(connector);
  } finally {
    await connector.close();
  }
}

/** The server's folder list stored now: new ones appear, deleted ones go. */
async function store(sql: Sql, userId: string, accountId: string, connector: MailConnector) {
  await upsertFolders(sql, { id: accountId, userId }, await connector.listFolders());
}

/**
 * List the folders of the person's accounts on their servers now (each bounded in time; an
 * account that does not answer keeps what was stored). Returns how many accounts answered.
 */
export async function refreshFolders(
  sql: Sql,
  userId: string,
  accountIds?: string[],
): Promise<number> {
  const rows = await sql<{ id: string }>`
    select id from mail_account
    where user_id = ${userId} and sync_enabled and secret <> ''
      and status not in ('auth_error', 'expired', 'disconnected', 'deleting')
  `;
  const wanted = rows.filter((row) => !accountIds || accountIds.includes(row.id));
  const results = await Promise.all(
    wanted.map((row) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      return Promise.race([
        withConnector(sql, userId, row.id, (connector) =>
          store(sql, userId, row.id, connector),
        ).then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), REFRESH_MS);
        }),
      ])
        .catch(() => false)
        .finally(() => clearTimeout(timer));
    }),
  );
  return results.filter(Boolean).length;
}

async function ownFolder(sql: Sql, userId: string, folderId: string) {
  const rows = await sql<{
    id: string;
    account_id: string;
    remote_id: string;
    special_use: string;
  }>`
    select id, account_id, remote_id, special_use from mail_folder
    where id = ${folderId} and user_id = ${userId} and not removed limit 1
  `;
  if (!rows[0]) throw new MailError("permanent", "Esa carpeta no existe.");
  return rows[0];
}

async function view(sql: Sql, userId: string, folderId: string): Promise<FolderView> {
  const found = (await listFolders(sql, userId)).find((item) => item.id === folderId);
  if (!found) throw new MailError("temporary", "La carpeta no apareció en el servidor todavía.");
  return found;
}

/** Make a folder in an account, at the top or inside one of its folders. */
export async function createFolder(
  sql: Sql,
  userId: string,
  input: { accountId: string; name: string; parentId?: string | null },
): Promise<FolderView> {
  const name = input.name.trim();
  const parent = input.parentId ? await ownFolder(sql, userId, input.parentId) : null;
  if (parent && parent.account_id !== input.accountId)
    throw new MailError("permanent", "La carpeta de dentro tiene que ser de la misma cuenta.");
  const before = new Set(
    (
      await sql<{ remote_id: string }>`
        select remote_id from mail_folder where account_id = ${input.accountId} and not removed
      `
    ).map((row) => row.remote_id),
  );
  const made = await withConnector(sql, userId, input.accountId, async (connector) => {
    const problem = folderNameError(name, await connector.folderDelimiter());
    if (problem) throw new MailError("permanent", problem);
    await connector.createFolder(name, parent?.remote_id ?? null);
    const listed = await connector.listFolders();
    await upsertFolders(sql, { id: input.accountId, userId }, listed);
    return (
      listed.find((item) => !before.has(item.remoteId) && item.name === name) ??
      listed.find((item) => !before.has(item.remoteId)) ??
      listed.find(
        (item) =>
          item.name === name && (item.parentRemoteId ?? null) === (parent?.remote_id ?? null),
      )
    );
  });
  if (!made) throw new MailError("temporary", "La carpeta no apareció en el servidor todavía.");
  const rows = await sql<{ id: string }>`
    select id from mail_folder where account_id = ${input.accountId} and remote_id = ${made.remoteId} limit 1
  `;
  return view(sql, userId, rows[0]?.id ?? "");
}

/** Rename one of the person's own folders (not the inbox, sent, trash and the like). */
export async function renameFolder(
  sql: Sql,
  userId: string,
  folderId: string,
  name: string,
): Promise<FolderView> {
  const folder = await ownFolder(sql, userId, folderId);
  if (folder.special_use)
    throw new MailError("permanent", "Las carpetas del servidor no se cambian de nombre.");
  const clean = name.trim();
  await withConnector(sql, userId, folder.account_id, async (connector) => {
    const problem = folderNameError(clean, await connector.folderDelimiter());
    if (problem) throw new MailError("permanent", problem);
    const renamed = await connector.renameFolder(folder.remote_id, clean);
    if (renamed.delimiter && renamed.remoteId !== folder.remote_id)
      await remapFolder(
        sql,
        folder.account_id,
        folder.remote_id,
        renamed.remoteId,
        renamed.delimiter,
      );
    await store(sql, userId, folder.account_id, connector);
  });
  // A server that gives the renamed folder a new UIDVALIDITY: the next sync fetches it again.
  await enqueue(sql, { userId, accountId: folder.account_id, kind: "sync", priority: 9 });
  return view(sql, userId, folderId);
}

/** Delete one of the person's own folders: only an empty one without subfolders. */
export async function deleteFolder(sql: Sql, userId: string, folderId: string): Promise<void> {
  const folder = await ownFolder(sql, userId, folderId);
  if (folder.special_use)
    throw new MailError("permanent", "Las carpetas del servidor no se borran.");
  const inside = await sql<{ n: number }>`
    select count(*)::int as n from mail_message_location where folder_id = ${folder.id} and deleted_at is null
  `;
  if ((inside[0]?.n ?? 0) > 0)
    throw new MailError("permanent", "La carpeta tiene correos: muévelos antes de borrarla.");
  const children = await sql<{ n: number }>`
    select count(*)::int as n from mail_folder
    where account_id = ${folder.account_id} and parent_id = ${folder.remote_id} and not removed
  `;
  if ((children[0]?.n ?? 0) > 0)
    throw new MailError("permanent", "La carpeta tiene subcarpetas: bórralas antes.");
  await withConnector(sql, userId, folder.account_id, async (connector) => {
    await connector.deleteFolder(folder.remote_id);
    await store(sql, userId, folder.account_id, connector);
  });
}
