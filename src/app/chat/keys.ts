import { create } from "zustand";
import {
  backUp,
  conversationNumber,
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
type Way = Pick<KeyState, "epoch" | "waiting" | "people"> & {
  /** Compared here: with these same people, or with somebody whose key is another. */
  check: "none" | "same" | "changed";
};
type State = { status: KeyStatus; ways: Record<string, Way> };
export const useKeys = create<State>(() => ({ status: "loading", ways: {} }));

type Ring = Map<
  number,
  { sealed: SealedKey; opened?: ReturnType<typeof unwrap>; key?: Promise<CryptoKey> }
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

/**
 * What this browser remembers of a conversation, whatever the server says later: whom it gave the
 * key in use, and the public keys there were when the person compared the number.
 */
type Memory = { epoch: number; to: string[]; checked: string[] | null; strict: boolean };
const memories = new Map<string, Memory>();
const memoryOf = async (conversationId: string): Promise<Memory> => {
  const name = `${owner}|${conversationId}`;
  const saved = await inStore<Memory>("readonly", (store) => store.get(name));
  return saved ?? memories.get(name) ?? { epoch: 0, to: [], checked: null, strict: false };
};
async function remember(conversationId: string, change: Partial<Memory>): Promise<void> {
  const name = `${owner}|${conversationId}`;
  const next = { ...(await memoryOf(conversationId)), ...change };
  memories.set(name, next);
  await inStore("readwrite", (store) => store.put(next, name));
}
/** Before it is given: a key that went to somebody counts for the number, though it is hidden. */
async function rememberGiven(conversationId: string, epoch: number, to: string[]): Promise<void> {
  const old = await memoryOf(conversationId);
  const before = old.epoch === epoch ? old.to : [];
  await remember(conversationId, { epoch, to: [...new Set([...before, ...to])] });
}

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

/** Whoever left takes nothing from what was compared; whoever came, or has another key, does. */
const checkOf = (people: KeyState["people"], checked: string[] | null): Way["check"] =>
  !checked ? "none" : people.every((one) => checked.includes(one.publicKey)) ? "same" : "changed";

/** Compared, of two, and one of the keys is another: nothing goes to it until it is looked at. */
async function onHold(conversationId: string, way: KeyState): Promise<boolean> {
  const { checked, strict } = await memoryOf(conversationId);
  return strict && checkOf(way.people, checked) === "changed";
}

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
    const { epoch, waiting, people } = answer;
    const check = checkOf(people, (await memoryOf(conversationId)).checked);
    useKeys.setState((state) => ({
      ways: { ...state.ways, [conversationId]: { epoch, waiting, people, check } },
    }));
    if (pair && answer.missing.length) void give(conversationId, answer);
    return answer;
  })();
  known.set(conversationId, asked);
  return asked;
}

const openedOf = (conversationId: string, epoch: number) => {
  const item = rings.get(conversationId)?.get(epoch);
  if (!item || !pair) return null;
  return (item.opened ??= unwrap(item.sealed, pair));
};

function keyOf(conversationId: string, epoch: number): Promise<CryptoKey> | null {
  const item = rings.get(conversationId)?.get(epoch);
  const opened = openedOf(conversationId, epoch);
  return item && opened ? (item.key ??= opened.then(({ raw }) => cipherOf(raw))) : null;
}

/** A key as it is here, and whether it is sure that somebody of the conversation gave it. */
async function sureKey(conversationId: string, epoch: number, people: KeyState["people"]) {
  const opened = await openedOf(conversationId, epoch)?.catch(() => null);
  if (!opened) return null;
  const sure = opened.from !== null && people.some((one) => one.publicKey === opened.from);
  return { raw: opened.raw, sure };
}

async function give(conversationId: string, way: KeyState): Promise<void> {
  // Only to those who count for the number, and in a compared conversation of two, not to a new one.
  if (await onHold(conversationId, way)) return;
  const missing = way.missing.filter((one) =>
    way.people.some((who) => who.userId === one.userId && who.publicKey === one.publicKey),
  );
  const keys: NewKey[] = [];
  for (const { userId, publicKey: theirs, epoch } of missing) {
    const mine = await sureKey(conversationId, epoch, way.people);
    // What nobody vouches for is given as it came: signing it would.
    if (mine)
      keys.push({
        userId,
        publicKey: theirs,
        epoch,
        wrapped: await wrap(mine.raw, theirs, conversationId, epoch, mine.sure ? pair : null),
      });
  }
  const now = keys.filter((key) => key.epoch === way.epoch).map((key) => key.publicKey);
  if (now.length) await rememberGiven(conversationId, way.epoch, now);
  if (keys.length)
    await chatPutKeys({ data: { conversationId, fresh: null, keys } }).catch(() => undefined);
}

/** Make the next key of a conversation, for those who are in it now. */
async function renew(conversationId: string, way: KeyState): Promise<void> {
  const raw = makeKey();
  const fresh = way.epoch + 1;
  const to = way.people.map((one) => one.publicKey);
  await rememberGiven(conversationId, fresh, to);
  const keys = await Promise.all(
    way.people.map(async ({ userId, publicKey: theirs }) => ({
      userId,
      publicKey: theirs,
      epoch: fresh,
      wrapped: await wrap(raw, theirs, conversationId, fresh, pair),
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

/**
 * The number to compare, or null when there is none yet. A key that nobody vouches for, or that has
 * to change, is changed first: with it, the number would say more than what is known.
 */
export async function numberOf(
  conversationId: string,
): Promise<{ number: string; people: KeyState["people"] } | null> {
  for (const again of [true, false]) {
    const way = await wayOf(conversationId);
    if (!way?.epoch || !pair || way.people.length < 2) return null;
    const mine = way.people.find((one) => one.userId === owner);
    if (mine?.publicKey !== pair.publicKey || (await onHold(conversationId, way))) return null;
    const key = await sureKey(conversationId, way.epoch, way.people);
    if (key?.sure && !way.stale) {
      const { epoch, to } = await memoryOf(conversationId);
      const keys = way.people.map((one) => one.publicKey);
      const given = epoch === way.epoch ? to : [];
      const number = await conversationNumber(conversationId, [...keys, ...given], key.raw);
      return { number, people: way.people };
    }
    if (!again) return null;
    await renew(conversationId, way);
  }
  return null;
}

/**
 * The person says that the number is the same, or takes it back (null). In a conversation of two,
 * `strict`, nothing is written to another key until they look at it again.
 */
export async function setChecked(
  conversationId: string,
  compared: { keys: string[]; strict: boolean } | null,
): Promise<void> {
  await remember(conversationId, {
    checked: compared?.keys ?? null,
    strict: compared?.strict ?? false,
  });
  channel?.postMessage(1);
  forget(conversationId);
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
  const { checked } = await memoryOf(conversationId);
  /** Of what was compared, each answer of the server is looked at: the one after a new key too. */
  const sure = async (now: KeyState) =>
    Boolean((await sureKey(conversationId, now.epoch, now.people))?.sure);
  const changed = {
    error: "El número de esta conversación cambió. Míralo en el candado antes de escribir.",
  };
  if (checked && (!way.epoch || (await onHold(conversationId, way)))) return changed;
  const mine = way.people.some((one) => one.userId === owner);
  const old = way.stale || (checked && !(await sure(way)));
  if (pair && mine && (way.epoch ? old : !way.waiting.length)) {
    await renew(conversationId, way);
    way = await wayOf(conversationId);
    if (!way) return { error: "No se pudo enviar el mensaje." };
    if (checked && ((await onHold(conversationId, way)) || !(await sure(way)))) return changed;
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
  if (!lack) {
    // An open padlock shows the number of the new one.
    await wayOf(conversationId);
    return reopen();
  }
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

/**
 * Encrypted messages with some words, the latest first. `closed`: there are others this browser
 * cannot open, so it is not known what they say.
 */
export async function searchSealed(
  words: string,
  most: number,
): Promise<{ hits: Read[]; closed: boolean }> {
  await ready();
  if (!pair) {
    const any = await chatSealed({ data: { before: null } }).catch(() => null);
    return { hits: [], closed: !!any?.ok && any.messages.length > 0 };
  }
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
  return { hits: hits(), closed: [...read.values()].some((one) => one.said === null) };
}

/** With the window closed nothing that was read stays. */
export const forgetRead = () => read.clear();
