import { create } from "zustand";
import {
  backUp,
  makeCode,
  makeKey,
  makePair,
  openText,
  restore,
  sealText,
  unwrap,
  useKey as cipherOf,
  wrap,
  type Belongs,
  type KeyState,
  type NewKey,
  type Pair,
  type SealedKey,
} from "@/domain/chat-crypto";
import {
  chatIdentity,
  chatKeys,
  chatPutKeys,
  chatSealed,
  chatVault,
} from "@/server/chat.functions";
import type { SealedMessage } from "@/server/chat-keys";
import { useChatLive } from "./live";

/**
 * The keys of the encrypted conversations in this browser. The person's own is in IndexedDB, put
 * there by making it or by typing the recovery code; those of the conversations come closed from
 * the server and are opened when they are needed.
 */

export type KeyStatus =
  | "loading"
  /** Without https the browser brings no encryption. */
  | "unsupported"
  /** The person has no key yet. */
  | "none"
  /** They have one, and this browser does not. */
  | "locked"
  | "ready";

/** How each conversation is encrypted, for the ones looked at. */
type State = { status: KeyStatus; ways: Record<string, Pick<KeyState, "epoch" | "waiting">> };
export const useKeys = create<State>(() => ({ status: "loading", ways: {} }));

type Ring = Map<
  number,
  { sealed: SealedKey; raw?: Promise<Uint8Array<ArrayBuffer>>; key?: Promise<CryptoKey> }
>;

const FAILED = "No se pudo completar.";
let owner = "";
let pair: Pair | null = null;
let backup = "";
let publicKey = "";
let starting: Promise<void> | null = null;
const rings = new Map<string, Ring>();
/** What the server said of each conversation, until something changes in it. */
const known = new Map<string, Promise<KeyState | null>>();

// ── This browser ─────────────────────────────────────────────────────────────

const inStore = async <T>(
  mode: IDBTransactionMode,
  use: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | undefined> => {
  try {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const asked = indexedDB.open("grafito-chat", 1);
      asked.onupgradeneeded = () => asked.result.createObjectStore("keys");
      asked.onsuccess = () => resolve(asked.result);
      asked.onerror = () => reject(asked.error);
    });
    try {
      return await new Promise<T>((resolve, reject) => {
        const asked = use(db.transaction("keys", mode).objectStore("keys"));
        asked.onsuccess = () => resolve(asked.result);
        asked.onerror = () => reject(asked.error);
      });
    } finally {
      db.close();
    }
  } catch {
    // Private windows may have none: the key lasts as long as the page.
    return undefined;
  }
};

/** The other tabs of this browser are told that the key is here, or is not. */
const channel =
  typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("grafito.keys");
if (channel) channel.onmessage = () => void restart();

async function keep(next: Pair): Promise<void> {
  await inStore("readwrite", (store) => store.put(next, owner));
  channel?.postMessage(1);
}

async function start(me: string): Promise<void> {
  if (!globalThis.crypto?.subtle) {
    useKeys.setState({ status: "unsupported" });
    return;
  }
  const answer = await chatVault().catch(() => null);
  if (owner !== me) return;
  if (!answer?.ok) {
    // Asked again the next time something needs it.
    starting = null;
    return;
  }
  backup = answer.identity?.backup ?? "";
  publicKey = answer.identity?.publicKey ?? "";
  addKeys(answer.keys);
  const mine = publicKey ? await inStore<Pair>("readonly", (store) => store.get(me)) : undefined;
  if (owner !== me) return;
  pair = mine?.publicKey === publicKey ? mine : null;
  useKeys.setState({ status: pair ? "ready" : publicKey ? "locked" : "none" });
}

/** Look, once, at whether this browser has the key. */
export function ready(): Promise<void> {
  const { me } = useChatLive.getState();
  if (me !== owner) {
    owner = me;
    pair = null;
    starting = null;
    rings.clear();
    known.clear();
    read.clear();
    useKeys.setState({ status: "loading", ways: {} });
  }
  return (starting ??= start(me));
}

async function restart(): Promise<void> {
  if (!owner) return;
  starting = null;
  known.clear();
  await ready();
  if (pair) await reopen();
}

/** What was closed on the screen is read again. */
const reopen = async () => (await import("./store")).openLocked();

function addKeys(keys: readonly SealedKey[]): boolean {
  let some = false;
  for (const sealed of keys) {
    const ring: Ring = rings.get(sealed.conversationId) ?? new Map();
    rings.set(sealed.conversationId, ring);
    if (ring.get(sealed.epoch)?.sealed.wrapped === sealed.wrapped) continue;
    ring.set(sealed.epoch, { sealed });
    some = true;
  }
  return some;
}

// ── The person's own key ─────────────────────────────────────────────────────

/** A key and its code, not kept anywhere until the person says they have the code. */
export async function draftKey(): Promise<{ pair: Pair; code: string }> {
  return { pair: await makePair(), code: makeCode() };
}

/** Keep the first key of the person, or a new one in place of the one they lost. */
export async function takeKey(
  { pair: next, code }: { pair: Pair; code: string },
  how: "create" | "reset",
): Promise<string> {
  const closed = await backUp(next, code);
  const answer = await chatIdentity({
    data: { how, publicKey: next.publicKey, backup: closed },
  }).catch(() => null);
  if (!answer?.ok) return answer?.error ?? FAILED;
  if (how === "reset") rings.clear();
  await keep(next);
  await restart();
  return "";
}

export async function unlock(code: string): Promise<boolean> {
  const found = await restore(backup, publicKey, code);
  if (!found) return false;
  await keep(found);
  await restart();
  return true;
}

/** Another recovery code for the same key; the one before stops working. */
export async function saveCode(code: string): Promise<string> {
  if (!pair) return FAILED;
  const answer = await chatIdentity({
    data: { how: "code", publicKey: pair.publicKey, backup: await backUp(pair, code) },
  }).catch(() => null);
  if (!answer?.ok) return answer?.error ?? FAILED;
  await restart();
  return "";
}

/** Take the key away from this browser. */
export async function forgetKey(): Promise<void> {
  await inStore("readwrite", (store) => store.delete(owner));
  channel?.postMessage(1);
  await restart();
}

// ── The keys of the conversations ────────────────────────────────────────────

export const forget = (conversationId: string) => void known.delete(conversationId);

/** How a conversation is encrypted. On the way, whoever lacks a key that is here is given it. */
export function wayOf(conversationId: string): Promise<KeyState | null> {
  const old = known.get(conversationId);
  if (old) return old;
  const asked = (async () => {
    await ready();
    const answer = await chatKeys({ data: { conversationId } }).catch(() => null);
    if (!answer?.ok) {
      known.delete(conversationId);
      return null;
    }
    addKeys(answer.keys);
    const { epoch, waiting } = answer;
    useKeys.setState((state) => ({
      ways: { ...state.ways, [conversationId]: { epoch, waiting } },
    }));
    if (pair && answer.missing.length) void give(conversationId, answer.missing);
    return answer;
  })();
  known.set(conversationId, asked);
  return asked;
}

const rawOf = (conversationId: string, epoch: number) => {
  const item = rings.get(conversationId)?.get(epoch);
  if (!item || !pair) return null;
  return (item.raw ??= unwrap(item.sealed, pair));
};

function keyOf(conversationId: string, epoch: number): Promise<CryptoKey> | null {
  const item = rings.get(conversationId)?.get(epoch);
  const raw = rawOf(conversationId, epoch);
  return item && raw ? (item.key ??= raw.then(cipherOf)) : null;
}

async function give(conversationId: string, missing: KeyState["missing"]): Promise<void> {
  const keys: NewKey[] = [];
  for (const { userId, publicKey: theirs, epoch } of missing) {
    const raw = await rawOf(conversationId, epoch)?.catch(() => null);
    if (raw)
      keys.push({
        userId,
        publicKey: theirs,
        epoch,
        wrapped: await wrap(raw, theirs, conversationId, epoch),
      });
  }
  if (keys.length)
    await chatPutKeys({ data: { conversationId, fresh: null, keys } }).catch(() => undefined);
}

/** Make the next key of a conversation, for those who are in it now. */
async function renew(conversationId: string, way: KeyState): Promise<void> {
  const raw = makeKey();
  const fresh = way.epoch + 1;
  const keys = await Promise.all(
    way.people.map(async ({ userId, publicKey: theirs }) => ({
      userId,
      publicKey: theirs,
      epoch: fresh,
      wrapped: await wrap(raw, theirs, conversationId, fresh),
    })),
  );
  await chatPutKeys({ data: { conversationId, fresh, keys } }).catch(() => undefined);
  // Its own copy comes from the server: if somebody else was first, theirs is the one.
  forget(conversationId);
}

/** Encrypt a conversation though somebody in it has no key: they are given it when they do. */
export async function encryptNow(conversationId: string): Promise<void> {
  forget(conversationId);
  const way = await wayOf(conversationId);
  if (way && pair && !way.epoch) await renew(conversationId, way);
  await wayOf(conversationId);
}

/** The text of a message as it has to be sent: closed, when the conversation is encrypted. */
export async function seal(
  conversationId: string,
  id: string,
  text: string,
): Promise<{ text: string; epoch?: number } | { error: string }> {
  if (!text) return { text };
  let way = await wayOf(conversationId);
  if (!way) return { error: "No se pudo enviar el mensaje." };
  const mine = way.people.some((one) => one.userId === owner);
  if (pair && mine && (way.epoch ? way.stale : !way.waiting.length)) {
    await renew(conversationId, way);
    way = await wayOf(conversationId);
    if (!way) return { error: "No se pudo enviar el mensaje." };
  }
  if (!way.epoch) return { text };
  const key = await keyOf(conversationId, way.epoch)?.catch(() => null);
  if (!key)
    return {
      error: pair
        ? "Todavía no te llegó la clave de esta conversación."
        : "Escribe tu código de recuperación para escribir aquí.",
    };
  const of = { conversationId, id, authorId: owner, epoch: way.epoch };
  return { text: await sealText(key, text, of), epoch: way.epoch };
}

/** A key that is not here is asked for once in a while, not with every message. */
const ASK_MS = 5000;
const asked = new Map<string, number>();

/** What a message says, or null when it cannot be opened here. */
export async function readSealed(of: Belongs, sealed: string): Promise<string | null> {
  await ready();
  if (!pair) return null;
  const { conversationId, epoch } = of;
  let key = keyOf(conversationId, epoch);
  if (!key) {
    if (Date.now() - (asked.get(conversationId) ?? 0) > ASK_MS) {
      asked.set(conversationId, Date.now());
      forget(conversationId);
    }
    await wayOf(conversationId);
    key = keyOf(conversationId, epoch);
  }
  if (!key) return null;
  try {
    return await openText(await key, sealed, of);
  } catch {
    return null;
  }
}

/** Told by the server: keys arrived, or somebody lacks one that may be here. */
export async function heard({
  conversationId,
  lack,
}: {
  conversationId: string;
  lack?: boolean;
}): Promise<void> {
  forget(conversationId);
  asked.delete(conversationId);
  await ready();
  if (!pair) return;
  if (!lack) return reopen();
  // Several are told: the first one is enough, and the rest find nothing missing.
  await new Promise((resolve) => setTimeout(resolve, Math.random() * 1000));
  await wayOf(conversationId);
}

// ── Looking for words ────────────────────────────────────────────────────────

/** The server cannot look inside: the last ones are read here. */
const LOOKED = 5000;
type Read = SealedMessage & { sealed: string; said: string | null; plain: string };
const read = new Map<string, Read>();

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

async function readPage(before: number | null): Promise<Read[]> {
  const answer = await chatSealed({ data: { before } }).catch(() => null);
  if (!answer?.ok) return [];
  return Promise.all(
    answer.messages.map(async (message) => {
      const old = read.get(message.id);
      if (old && old.sealed === message.text && old.said !== null) return old;
      const said = await readSealed(message, message.text);
      return { ...message, sealed: message.text, said, plain: plain(said ?? "") };
    }),
  );
}

/** Encrypted messages with some words, the latest first. */
export async function searchSealed(words: string, most: number): Promise<Read[]> {
  await ready();
  if (!pair) return [];
  const wanted = plain(words);
  const hits = () =>
    [...read.values()]
      .filter((one) => one.plain.includes(wanted))
      .sort((a, b) => b.at - a.at)
      .slice(0, most);
  let before: number | null = null;
  for (let looked = 0; looked < LOOKED;) {
    const page: Read[] = await readPage(before);
    const fresh = page.filter((one) => !read.has(one.id));
    for (const one of page) read.set(one.id, one);
    if (!page.length || hits().length >= most) break;
    looked += page.length;
    // The rest was read before: on from the oldest one that was.
    const oldest: Read = fresh.length
      ? page.at(-1)!
      : [...read.values()].reduce((a, b) => (b.at < a.at ? b : a));
    if (before !== null && oldest.at >= before) break;
    before = oldest.at;
  }
  return hits();
}

/** With the window closed nothing that was read stays. */
export const forgetRead = () => read.clear();
