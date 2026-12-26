import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  MAX_EXTRAS,
  MAX_KEEP_DAYS,
  MAX_KEEP_MESSAGES,
  MAX_MEMBERS,
  MAX_MENTIONS,
  MIN_KEEP_MESSAGES,
  type ChatMessage,
  type Conversation,
} from "@/domain/chat";
import { MAX_SEALED } from "@/domain/chat-crypto";
import type { Sql } from "@/lib/db";
import { authMiddleware } from "@/lib/auth/middleware";
import { logActivity } from "@/server/audit";
import {
  addMembers,
  audienceOf,
  changeMessage,
  ChatError,
  conversationFor,
  KeyError,
  createGroup,
  listConversations,
  markRead,
  membersOf,
  noteMentions,
  openDirect,
  othersIn,
  peersOf,
  react,
  readLater,
  readMessages,
  readKeep,
  removeMember,
  renameGroup,
  requirePosting,
  searchMessages,
  sendMessage,
  setAdmin,
  setMuted,
  writeKeep,
  type Actor,
  type Found,
} from "@/server/chat";
import { dropFiles, filesToSend } from "@/server/chat-files";
import { answerBackup, askBackup, backupPage, backupState } from "@/server/chat-backup";
import {
  createIdentity,
  keyHolders,
  keysOf,
  putKeys,
  resetIdentity,
  saveBackup,
  sealedMessages,
  vaultOf,
} from "@/server/chat-keys";
import { readPosting, setPosting } from "@/server/chat-posting";
import { onlineAmong, tell } from "@/server/chat-hub";
import { itemsToSend, viewItems } from "@/server/chat-items";
import { deleteBlob } from "@/server/blobs";
import { signToken } from "@/server/file-links";
import { vaultChoices } from "@/server/vault-choices";
import { readNotices } from "@/server/notices";
import {
  invite,
  invitePlaces,
  shownInvitations,
  withdrawInvitation,
} from "@/server/federation/invitations";
import { isGuest } from "@/server/guests";
import { requireLease } from "@/server/lease";
import { maySharePast } from "@/server/share-access";
import { peopleAllowed, peopleNames } from "@/server/people";
import { allows, readPermissionGrants, readUserProfile } from "@/server/profile";

/**
 * Server functions of the chat. Each one needs chat.use, looks up again what the person may see
 * (server/chat.ts) and tells the browsers of the others (server/chat-hub.ts).
 */

const id = z.string().min(1).max(80);
const seq = z.number().int().min(0);
/** The number of the key a text is closed with. */
const epoch = z.number().int().min(1).optional();

async function open(userId: string): Promise<{
  sql: Sql;
  actor: Actor;
  grants: Awaited<ReturnType<typeof readPermissionGrants>>;
}> {
  const sql = await requireLease(userId);
  // Not the whole profile: it is several queries, and a message is written often.
  const [grants, rows] = await Promise.all([
    readPermissionGrants(sql, userId),
    sql<{ name: string }>`select name from "user" where id = ${userId}`,
  ]);
  if (!allows(grants, "chat.use")) throw new ChatError("No tienes permiso para usar el chat.");
  return { sql, grants, actor: { id: userId, name: rows[0]?.name?.trim() || "Alguien" } };
}

function failure(error: unknown): { ok: false; error: string; keys?: true } {
  if (error instanceof KeyError) return { ok: false, error: error.message, keys: true };
  if (error instanceof ChatError) return { ok: false, error: error.message };
  console.error("[chat]", error);
  return { ok: false, error: "No se pudo completar." };
}

/** What a person writes in half a minute; past this it is a script. */
const BURST = 60;
const BURST_MS = 30_000;
const SEALED_PAGE = 500;
const written = new Map<string, { from: number; count: number }>();

function notTooFast(userId: string): void {
  const now = Date.now();
  const mine = written.get(userId);
  if (!mine || now - mine.from > BURST_MS) {
    if (written.size > 10_000) written.clear();
    written.set(userId, { from: now, count: 1 });
  } else if (++mine.count > BURST)
    throw new ChatError("Vas demasiado rápido: espera unos segundos.");
}

const shown = ({ orgId: _org, first: _first, ...conversation }: Found): Conversation =>
  conversation;

async function tellMessage(
  sql: Sql,
  conversation: Pick<Found, "id" | "orgId" | "kind" | "name">,
  message: ChatMessage,
): Promise<void> {
  tell(await audienceOf(sql, conversation), {
    type: "message",
    message,
    // Whom a direct one is with depends on who looks: the author says it.
    name: conversation.kind === "direct" ? "" : conversation.name,
  });
}

/** A change of a group: what was written about it, and that its people or its name are others. */
async function tellGroup(sql: Sql, conversationId: string, message: ChatMessage | null) {
  const rows = await sql<{ name: string }>`
    select name from chat_conversation where id = ${conversationId}
  `;
  const conversation = {
    id: conversationId,
    orgId: null,
    kind: "group" as const,
    name: rows[0]?.name ?? "",
  };
  if (message) await tellMessage(sql, conversation, message);
  tell(await audienceOf(sql, conversation), { type: "conversation", conversationId });
}

export const chatList = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const { sql } = await open(context.userId);
      const [found, guest] = await Promise.all([
        listConversations(sql, context.userId),
        isGuest(sql, context.userId),
      ]);
      /** `guest`: of another instance, where this chat is not kept. */
      return { ok: true as const, conversations: found.map(shown), guest };
    } catch (error) {
      return failure(error);
    }
  });

const PASS_SECONDS = 60 * 60;

/** Opens the files of one conversation to one person: pictures cannot carry the session. */
const passFor = (userId: string, conversationId: string) => {
  const { token, expiresAt } = signToken({ chat: conversationId, u: userId }, PASS_SECONDS);
  return { pass: token, passUntil: expiresAt };
};

/** Another one, when the conversation has been open for so long that the first one expired. */
export const chatPass = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ conversationId: id }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      await conversationFor(sql, context.userId, data.conversationId);
      return { ok: true as const, ...passFor(context.userId, data.conversationId) };
    } catch (error) {
      return failure(error);
    }
  });

export const chatMessages = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        conversationId: id,
        /** The page before this one, */
        before: seq.nullable(),
        /** or the one after this other. */
        after: seq.optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      const { conversationId, before, after } = data;
      const page =
        after === undefined
          ? { ...(await readMessages(sql, context.userId, conversationId, before)), later: false }
          : { ...(await readLater(sql, context.userId, conversationId, after)), more: false };
      return { ok: true as const, ...page, ...passFor(context.userId, data.conversationId) };
    } catch (error) {
      return failure(error);
    }
  });

const measure = z.number().int().min(1).max(100_000).nullable();
const mentions = z
  .array(z.object({ id, name: z.string().max(200) }))
  .max(MAX_MENTIONS)
  .default([]);
const pick = z.object({ kind: z.enum(["document", "portfolio"]), id, shareId: id.nullable() });

export const chatSend = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        conversationId: id,
        id: z.string().uuid(),
        text: z.string().max(MAX_SEALED),
        epoch,
        files: z
          .array(z.object({ id, width: measure, height: measure }))
          .max(MAX_EXTRAS)
          .default([]),
        items: z.array(pick).max(MAX_EXTRAS).default([]),
        mentions,
        /** The number of the message it answers. */
        reply: z.number().int().min(1).optional(),
        /** Also share the items of one's own with whoever is in the conversation. */
        give: z.boolean().default(false),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const { sql, actor, grants } = await open(context.userId);
      notTooFast(context.userId);
      const files = await filesToSend(sql, actor.id, data.conversationId, data.id, data.files);
      if (files.length < data.files.length)
        throw new ChatError("Uno de los archivos ya no está: súbelo otra vez.");
      const conversation = data.items.length
        ? await conversationFor(sql, actor.id, data.conversationId)
        : null;
      // Before anything is shared with those of the conversation.
      if (conversation) requirePosting(conversation, true);
      const items = conversation
        ? await itemsToSend(sql, actor.id, conversation, data.items, data.give, grants)
        : [];
      const sent = await sendMessage(sql, actor, data.conversationId, { ...data, files, items });
      if (!sent.again) {
        await tellMessage(sql, sent.conversation, sent.message);
        await noteMentions(sql, actor, sent.conversation, sent.message);
      }
      return { ok: true as const, message: sent.message };
    } catch (error) {
      return failure(error);
    }
  });

/** Change what one wrote; without text, delete it. */
export const chatChange = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        conversationId: id,
        seq,
        text: z.string().max(MAX_SEALED).nullable(),
        epoch,
        mentions,
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      const { message, conversation } = await changeMessage(
        sql,
        context.userId,
        data.conversationId,
        data.seq,
        data.text,
        deleteBlob,
        data,
      );
      tell(await audienceOf(sql, conversation), { type: "changed", message });
      return { ok: true as const, message };
    } catch (error) {
      return failure(error);
    }
  });

export const chatRead = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ conversationId: id, seq }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      const read = await markRead(sql, context.userId, data.conversationId, data.seq);
      await readNotices(sql, context.userId, { conversationId: data.conversationId });
      // The person's other windows and devices stop counting it.
      if (read !== null)
        tell(
          { people: [context.userId] },
          { type: "read", conversationId: data.conversationId, seq: read },
        );
      return { ok: true as const };
    } catch (error) {
      return failure(error);
    }
  });

/** Put or take away one's reaction to a message. */
export const chatReact = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ conversationId: id, seq, emoji: z.string().max(32), on: z.boolean() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      notTooFast(context.userId);
      const { conversationId, seq: at, emoji, on } = data;
      const done = await react(sql, context.userId, conversationId, at, emoji, on);
      tell(await audienceOf(sql, done.conversation), done.event);
      return { ok: true as const, event: done.event };
    } catch (error) {
      return failure(error);
    }
  });

/** What was written with these words in all of one's conversations. */
export const chatSearch = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ query: z.string().max(200) }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      const hits = await searchMessages(sql, context.userId, data.query);
      return { ok: true as const, hits };
    } catch (error) {
      return failure(error);
    }
  });

/** Say that one is writing. The browser asks at most every few seconds. */
export const chatTyping = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ conversationId: id }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql, actor } = await open(context.userId);
      const { conversationId } = data;
      const people = await othersIn(sql, actor.id, conversationId);
      const { id: userId, name } = actor;
      if (people.length) tell({ people }, { type: "typing", conversationId, userId, name });
      return { ok: true as const };
    } catch (error) {
      return failure(error);
    }
  });

/** Of the people one has a direct conversation with, who has Grafito open. */
export const chatOnline = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const { sql } = await open(context.userId);
      const online = await onlineAmong(await peersOf(sql, context.userId));
      return { ok: true as const, online };
    } catch (error) {
      return failure(error);
    }
  });

/** How the person sees the items of the messages on screen; null for those they may not open. */
export const chatItems = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        items: z
          .array(
            z.object({
              kind: z.enum(["document", "portfolio"]),
              ownerId: id,
              id,
              link: z.string().max(100).optional(),
            }),
          )
          .max(MAX_EXTRAS * 50),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      return { ok: true as const, views: await viewItems(sql, context.userId, data.items) };
    } catch (error) {
      return failure(error);
    }
  });

/** Documents and folders to put in a message. */
export const chatChoices = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ query: z.string().max(200) }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      return { ok: true as const, ...(await vaultChoices(sql, context.userId, data.query)) };
    } catch (error) {
      return failure(error);
    }
  });

/** Take away a file that was uploaded and in the end is not sent. */
export const chatDropFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      await dropFiles(sql, { id: data.id, userId: context.userId }, deleteBlob);
      return { ok: true as const };
    } catch (error) {
      return failure(error);
    }
  });

/** People to write to: those whose role has the chat. */
export const chatPeople = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ query: z.string().max(120) }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      const ids = await peopleAllowed(sql, "chat.use", data.query, context.userId);
      return { ok: true as const, people: await peopleNames(sql, ids) };
    } catch (error) {
      return failure(error);
    }
  });

export const chatOpenDirect = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ userId: id }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql, actor } = await open(context.userId);
      const conversationId = await openDirect(sql, actor, data.userId);
      const found = await conversationFor(sql, context.userId, conversationId);
      return { ok: true as const, conversation: shown(found) };
    } catch (error) {
      return failure(error);
    }
  });

/** Whom of other instances may be invited to talk, and those invited who did not come yet. */
export const chatOutside = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const nothing = { places: [], invitations: [] };
    try {
      const { sql } = await open(context.userId);
      const [may, invitations] = await Promise.all([
        maySharePast(sql, context.userId),
        shownInvitations(sql, { userId: context.userId }),
      ]);
      return { places: may ? await invitePlaces(sql) : [], invitations };
    } catch (error) {
      failure(error);
      return nothing;
    }
  });

export const chatInvite = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ instanceId: z.uuid(), login: z.string().max(200) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const { sql, actor } = await open(context.userId);
      notTooFast(actor.id);
      if (!(await maySharePast(sql, actor.id)))
        throw new ChatError("No tienes permiso para compartir con otras instancias.");
      return await invite(sql, actor, data);
    } catch (error) {
      return failure(error);
    }
  });

/** Taking one back asks for no permission. */
export const chatUninvite = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.uuid() }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const [who] = await sql<{ name: string }>`select name from "user" where id = ${context.userId}`;
    return withdrawInvitation(sql, { id: context.userId, name: who?.name ?? "" }, data.id);
  });

export const chatCreateGroup = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ name: z.string().max(200), people: z.array(id).max(MAX_MEMBERS) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const { sql, actor } = await open(context.userId);
      const made = await createGroup(sql, actor, data);
      await tellGroup(sql, made.id, made.message);
      const found = await conversationFor(sql, context.userId, made.id);
      return { ok: true as const, conversation: shown(found) };
    } catch (error) {
      return failure(error);
    }
  });

export const chatMembers = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ conversationId: id, query: z.string().max(100).default("") }).parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      const { members, total } = await membersOf(
        sql,
        context.userId,
        data.conversationId,
        data.query,
      );
      const online = new Set(await onlineAmong(members.map((member) => member.id)));
      return {
        ok: true as const,
        members: members.map((member) => ({ ...member, online: online.has(member.id) })),
        total,
      };
    } catch (error) {
      return failure(error);
    }
  });

/** Everything that can be done to a group, and muting any conversation. */
const groupChange = z.discriminatedUnion("do", [
  z.object({ do: z.literal("rename"), name: z.string().max(200) }),
  z.object({ do: z.literal("add"), people: z.array(id).min(1).max(MAX_MEMBERS) }),
  z.object({ do: z.literal("remove"), userId: id }),
  z.object({ do: z.literal("admin"), userId: id, admin: z.boolean() }),
  z.object({ do: z.literal("leave") }),
  z.object({ do: z.literal("mute"), muted: z.boolean() }),
]);

export type GroupChange = z.output<typeof groupChange>;

export const chatChangeGroup = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ conversationId: id, change: groupChange }).parse(input))
  .handler(async ({ context, data }) => {
    const { conversationId, change } = data;
    try {
      const { sql, actor } = await open(context.userId);
      switch (change.do) {
        case "mute":
          tell(
            { people: [actor.id] },
            {
              type: "conversation",
              conversationId,
              mark: await setMuted(sql, actor.id, conversationId, change.muted),
            },
          );
          break;
        case "rename":
          await tellGroup(
            sql,
            conversationId,
            await renameGroup(sql, actor, conversationId, change.name),
          );
          break;
        case "add":
          await tellGroup(
            sql,
            conversationId,
            await addMembers(sql, actor, conversationId, change.people),
          );
          // Whoever added them has the keys at hand.
          tell({ people: [actor.id] }, { type: "keys", conversationId, lack: true });
          break;
        case "admin":
          await setAdmin(sql, actor, conversationId, change.userId, change.admin);
          await tellGroup(sql, conversationId, null);
          break;
        case "remove":
        case "leave": {
          const who = change.do === "leave" ? actor.id : change.userId;
          const message = await removeMember(sql, actor, conversationId, who);
          tell({ people: [who] }, { type: "gone", conversationId });
          if (message) await tellGroup(sql, conversationId, message);
        }
      }
      return { ok: true as const };
    } catch (error) {
      return failure(error);
    }
  });

// ── Who may write ────────────────────────────────────────────────────────────

const place = z.union([z.object({ conversationId: id }), z.object({ orgId: id })]);

export const chatPosting = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ place, query: z.string().max(100).default("") }).parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      const state = await readPosting(sql, context.userId, data.place, data.query);
      return { ok: true as const, state };
    } catch (error) {
      return failure(error);
    }
  });

export const chatSetPosting = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        place,
        /** Null, everybody. */
        person: id.nullable(),
        /** Null, the same as everybody. */
        posting: z.enum(["read", "write", "all"]).nullable(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const { sql, actor } = await open(context.userId);
      const done = await setPosting(sql, actor, data.place, data.person, data.posting);
      await logActivity(sql, {
        actorId: actor.id,
        actorName: actor.name,
        area: "Chat",
        message: done.said,
      });
      tell(await audienceOf(sql, done), { type: "conversation", conversationId: done.id });
      return { ok: true as const };
    } catch (error) {
      return failure(error);
    }
  });

// ── Copies ───────────────────────────────────────────────────────────────────

export const chatBackup = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ conversationId: id }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      return {
        ok: true as const,
        state: await backupState(sql, context.userId, data.conversationId),
      };
    } catch (error) {
      return failure(error);
    }
  });

/** Ask to be let save a copy, or answer somebody who asked. */
export const chatChangeBackup = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        conversationId: id,
        what: z.discriminatedUnion("do", [
          z.object({ do: z.literal("ask") }),
          z.object({ do: z.literal("answer"), userId: id, yes: z.boolean() }),
        ]),
      })
      .parse(input),
  )
  .handler(async ({ context, data: { conversationId, what } }) => {
    try {
      const { sql, actor } = await open(context.userId);
      if (what.do === "ask") await askBackup(sql, actor, conversationId);
      else
        await logActivity(sql, {
          actorId: actor.id,
          actorName: actor.name,
          area: "Chat",
          message: await answerBackup(sql, actor, conversationId, what.userId, what.yes),
        });
      return { ok: true as const };
    } catch (error) {
      return failure(error);
    }
  });

export const chatBackupPage = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ conversationId: id, after: seq }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      const { conversationId, after } = data;
      const page = await backupPage(sql, context.userId, conversationId, after);
      return { ok: true as const, ...page };
    } catch (error) {
      return failure(error);
    }
  });

// ── Encryption ───────────────────────────────────────────────────────────────

const base64 = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/);
const identity = z.object({ publicKey: base64(100), backup: base64(1000) });

/** Somebody has a key now: a few of those who are here and could give them others are told. */
async function askForKeys(sql: Sql, userId: string): Promise<void> {
  const shared = await keyHolders(sql, userId);
  const online = new Set(await onlineAmong([...new Set(shared.flatMap((one) => one.people))]));
  for (const { conversationId, people } of shared) {
    const here = people.filter((one) => online.has(one)).slice(0, 5);
    if (here.length) tell({ people: here }, { type: "keys", conversationId, lack: true });
  }
}

/** The keys of the person, all of them closed. */
export const chatVault = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const { sql } = await open(context.userId);
      return { ok: true as const, ...(await vaultOf(sql, context.userId)) };
    } catch (error) {
      return failure(error);
    }
  });

/** The person's own key: the first one, another recovery code for it, or a new one. */
export const chatIdentity = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    identity.extend({ how: z.enum(["create", "code", "reset"]) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const { sql, actor } = await open(context.userId);
      if (data.how === "code") {
        await saveBackup(sql, actor.id, data);
        return { ok: true as const };
      }
      if (data.how === "create") {
        if (!(await createIdentity(sql, actor.id, data)))
          throw new ChatError("Ya creaste tu clave en otro navegador. Vuelve a abrir el chat.");
      } else
        for (const message of await resetIdentity(sql, actor, data)) {
          const conversation = await conversationFor(sql, actor.id, message.conversationId);
          await tellMessage(sql, conversation, message);
        }
      await askForKeys(sql, actor.id);
      return { ok: true as const };
    } catch (error) {
      return failure(error);
    }
  });

export const chatKeys = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ conversationId: id }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      return { ok: true as const, ...(await keysOf(sql, context.userId, data.conversationId)) };
    } catch (error) {
      return failure(error);
    }
  });

export const chatPutKeys = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        conversationId: id,
        fresh: z.number().int().min(1).nullable(),
        keys: z
          .array(
            z.object({
              userId: id,
              publicKey: base64(100),
              epoch: z.number().int().min(1),
              wrapped: base64(400),
            }),
          )
          .min(1)
          .max(MAX_MEMBERS * 2),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      const { conversationId } = data;
      const people = await putKeys(sql, context.userId, conversationId, data);
      if (people.length) tell({ people }, { type: "keys", conversationId });
      return { ok: true as const, kept: people.includes(context.userId) };
    } catch (error) {
      return failure(error);
    }
  });

/** Encrypted messages, for the browser to look for words in them. */
export const chatSealed = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ before: z.number().int().nullable() }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const { sql } = await open(context.userId);
      return {
        ok: true as const,
        messages: await sealedMessages(sql, context.userId, data.before, SEALED_PAGE),
      };
    } catch (error) {
      return failure(error);
    }
  });

// ── Administration ───────────────────────────────────────────────────────────

/** How long and how many messages are kept; needs security.manage. */
export const chatRetention = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    if (!allows(await readUserProfile(sql, context.userId), "security.manage"))
      return { ok: false as const };
    return { ok: true as const, keep: await readKeep(sql) };
  });

export const saveChatRetention = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        days: z.number().int().min(0).max(MAX_KEEP_DAYS),
        messages: z.union([
          z.literal(0),
          z.number().int().min(MIN_KEEP_MESSAGES).max(MAX_KEEP_MESSAGES),
        ]),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    if (!allows(profile, "security.manage")) return { ok: false as const, error: "Sin permiso." };
    await writeKeep(sql, data);
    const limits = [
      ...(data.days ? [`a los ${data.days} días`] : []),
      ...(data.messages ? [`al pasar de ${data.messages} en una conversación`] : []),
    ];
    await logActivity(sql, {
      actorId: context.userId,
      actorName: profile.loginName || profile.displayName,
      area: "Seguridad",
      message: limits.length
        ? `Los mensajes del chat se borran ${limits.join(" y ")}`
        : "Los mensajes del chat se guardan siempre",
    });
    return { ok: true as const };
  });
