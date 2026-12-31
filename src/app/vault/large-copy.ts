import { pendingDeletes } from "./pending-deletes";
import type { SettleMark } from "./settle-mark";
import type { Document, Portfolio } from "@/domain/vault/types";

/**
 * The browser's copy of a vault that does not fit in localStorage (about 5 MB), kept in
 * IndexedDB. Without it, every visit read the whole vault from the server again.
 *
 * One row per document and per folder, with the fingerprint it was synchronized with
 * (sync.ts), and one row with the rest. Each save writes only what changed, in a single
 * transaction, so contents and fingerprints never come from different moments. Only one tab
 * writes, the one holding the lock; the others read the copy and send their edits to the
 * server as always. A small vault stays in localStorage.
 */

/** What sync.ts knows of the server, by user. */
export type Meta = {
  rev: number;
  docs: Record<string, string>;
  portfolios: Record<string, string>;
  /** Where the next pull starts; see settle-mark.ts. Absent in what older versions saved. */
  mark?: SettleMark;
};

/** One live copy per user: every writer changes it in place, so none overwrites another. */
export const metas = new Map<string, Meta>();
export const META_PREFIX = "grafito.sync:";

const DB_NAME = "grafito-vault";
const MARK_PREFIX = "grafito.vault.large:";
const TAIL_PREFIX = "grafito.vault.tail:";
/** Characters from which a vault goes to IndexedDB; localStorage takes some five million. */
const LARGE = 4_000_000;

type Kind = "docs" | "portfolios";
const KINDS: Kind[] = ["docs", "portfolios"];
type Value = Document | Portfolio;
type Row = { owner: string; id: string; value?: Value; sig?: string };
type RestRow = { owner: string; rest: unknown; sync: Pick<Meta, "rev" | "mark"> | null };
type Tail = { docs: Document[]; portfolios: Portfolio[]; rest: unknown };

/** The vault to keep. `rest` is what the store saves besides documents and folders. */
export type LargeVault = { docs: Document[]; portfolios: Portfolio[]; rest: unknown };

/** What the database holds, for the tab that writes it. */
const written = new Map<string, Record<Kind, Map<string, Row>>>();
const large = new Set<string>();
const failed = new Set<string>();
const queued = new Map<string, () => LargeVault>();
const writing = new Map<string, Promise<void>>();
/** The lock of each open vault: whether this tab has it, and how to let it go. */
const locks = new Map<string, { held: boolean; release: () => void }>();

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function drop(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* Storage is unavailable: nothing was kept there. */
  }
}

const supported = () =>
  typeof indexedDB !== "undefined" && typeof navigator !== "undefined" && "locks" in navigator;

/** Whether this person's copy goes to IndexedDB instead of localStorage. */
export function isLarge(owner: string): boolean {
  return large.has(owner) || (supported() && read(MARK_PREFIX + owner) !== null);
}

/** Whether the vault is too big for localStorage; estimated, without building its text. */
export function tooLarge(owner: string, documents: Document[]): boolean {
  if (!supported() || failed.has(owner)) return false;
  let size = 0;
  for (const doc of documents) {
    size += 350 + doc.title.length + doc.content.length;
    if (size > LARGE) return true;
  }
  return false;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      for (const kind of KINDS)
        request.result.createObjectStore(kind, { keyPath: ["owner", "id"] });
      request.result.createObjectStore("rest", { keyPath: "owner" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("indexedDB"));
  });
}

function answer<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("indexedDB"));
  });
}

/** Run one transaction and wait until it is really stored. */
async function transact<T>(
  mode: IDBTransactionMode,
  work: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  const db = await openDatabase();
  try {
    const tx = db.transaction([...KINDS, "rest"], mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("indexedDB aborted"));
    });
    const [result] = await Promise.all([work(tx), done]);
    return result;
  } finally {
    db.close();
  }
}

const rowsOf = (owner: string) => IDBKeyRange.bound([owner, ""], [owner, "\uffff"]);

/** Ask for the right to write; true if this tab has it already. */
function lock(owner: string): Promise<boolean> {
  const mine = locks.get(owner);
  if (mine) return Promise.resolve(mine.held);
  const state = { held: false, release: () => undefined as void };
  const stop = new AbortController();
  const until = new Promise<void>((resolve) => {
    state.release = () => {
      resolve();
      stop.abort();
    };
  });
  locks.set(owner, state);
  const name = `grafito-vault:${owner}`;
  const hold = () => {
    if (locks.get(owner) !== state) return undefined;
    state.held = true;
    return until;
  };
  return new Promise((resolve) => {
    void navigator.locks
      .request(name, { ifAvailable: true }, (got) => {
        const kept = got ? hold() : undefined;
        resolve(state.held);
        return kept;
      })
      .then(() => {
        // Another tab writes. When it closes, this one takes over and writes everything anew.
        if (!state.held && locks.get(owner) === state)
          return navigator.locks.request(name, { signal: stop.signal }, hold);
      })
      .catch(() => resolve(false));
  });
}

/** The vault was closed here: let another tab write, once what was pending is stored. */
export async function releaseLarge(owner: string): Promise<void> {
  const mine = locks.get(owner);
  if (!mine) return;
  await writing.get(owner);
  if (locks.get(owner) !== mine) return;
  locks.delete(owner);
  written.delete(owner);
  mine.release();
}

/** The edits that tabs left when closing, which are taken only once. */
function takeTails(owner: string): Tail[] {
  const tails: Tail[] = [];
  try {
    const keys = Object.keys(localStorage).filter((key) =>
      key.startsWith(`${TAIL_PREFIX}${owner}:`),
    );
    for (const key of keys) {
      tails.push(JSON.parse(localStorage.getItem(key)!) as Tail);
      localStorage.removeItem(key);
    }
  } catch (error) {
    console.warn("[vault] the last changes could not be read", error);
  }
  return tails;
}

/**
 * Read the copy, with `clean` applied to every item as the store does with a small one. Null
 * when there is none or it cannot be read: the server has the vault.
 */
export async function readLarge(
  owner: string,
  clean: { docs: (value: Value) => Value | null; portfolios: (value: Value) => Value | null },
): Promise<LargeVault | null> {
  try {
    await writing.get(owner);
    const writer = await lock(owner);
    const [docs, portfolios, rest] = await transact("readonly", (tx) =>
      Promise.all([
        answer<Row[]>(tx.objectStore("docs").getAll(rowsOf(owner))),
        answer<Row[]>(tx.objectStore("portfolios").getAll(rowsOf(owner))),
        answer<RestRow | undefined>(tx.objectStore("rest").get(owner)),
      ]),
    );
    if (!rest) throw new Error("incomplete copy");
    const rows: Record<Kind, Row[]> = { docs, portfolios };
    const held = { docs: new Map<string, Row>(), portfolios: new Map<string, Row>() };
    const items = { docs: new Map<string, Value>(), portfolios: new Map<string, Value>() };
    const sigs: Record<Kind, Record<string, string>> = { docs: {}, portfolios: {} };
    // Deleted here, and perhaps not yet in the copy: back in the vault, it would be restored.
    const deleted = pendingDeletes(owner);
    for (const kind of KINDS)
      for (const row of rows[kind]) {
        const value = row.value ? (clean[kind](row.value) ?? undefined) : undefined;
        held[kind].set(row.id, { ...row, value });
        if (row.sig !== undefined) sigs[kind][row.id] = row.sig;
        if (value && !(row.id in deleted[kind])) items[kind].set(row.id, value);
      }
    let last = rest.rest;
    for (const tail of takeTails(owner)) {
      last = tail.rest;
      for (const kind of KINDS)
        for (const raw of tail[kind]) {
          const value = clean[kind](raw);
          if (value) items[kind].set(value.id, value);
        }
    }
    if (rest.sync) metas.set(owner, { ...rest.sync, ...sigs });
    else metas.delete(owner);
    if (writer) written.set(owner, held);
    large.add(owner);
    return {
      docs: [...items.docs.values()] as Document[],
      portfolios: [...items.portfolios.values()] as Portfolio[],
      rest: last,
    };
  } catch (error) {
    console.warn("[vault] the local copy could not be read; loading it from the server", error);
    await forgetLarge(owner);
    metas.delete(owner);
    return null;
  }
}

/** The rows that differ from `held`, and the ids that are no longer there. */
function changesOf(owner: string, vault: LargeVault, held?: Record<Kind, Map<string, Row>>) {
  const meta = metas.get(owner);
  const changes = {
    docs: { put: [] as Row[], gone: [] as string[] },
    portfolios: { put: [] as Row[], gone: [] as string[] },
  };
  for (const kind of KINDS) {
    const sigs = meta?.[kind] ?? {};
    const rows = new Map<string, Row>();
    for (const value of vault[kind])
      rows.set(value.id, { owner, id: value.id, value, sig: sigs[value.id] });
    // On the server and missing here: noted without contents, for sync.ts to fetch it again.
    for (const id of Object.keys(sigs))
      if (!rows.has(id)) rows.set(id, { owner, id, sig: sigs[id] });
    for (const [id, row] of rows) {
      const before = held?.[kind].get(id);
      if (!before || before.value !== row.value || before.sig !== row.sig)
        changes[kind].put.push(row);
    }
    for (const id of held?.[kind].keys() ?? []) if (!rows.has(id)) changes[kind].gone.push(id);
  }
  return changes;
}

async function write(owner: string, vault: LargeVault): Promise<void> {
  if (!(await lock(owner))) return;
  const held = written.get(owner);
  const meta = metas.get(owner);
  const changes = changesOf(owner, vault, held);
  const rest: RestRow = {
    owner,
    rest: vault.rest,
    sync: meta ? { rev: meta.rev, mark: meta.mark } : null,
  };
  const stored = await transact("readwrite", async (tx) => {
    // Removed from another tab, on signing out: adding a few rows would leave a partial copy.
    if (held && !(await answer(tx.objectStore("rest").getKey(owner)))) return false;
    for (const kind of KINDS) {
      const store = tx.objectStore(kind);
      if (!held) store.delete(rowsOf(owner));
      for (const id of changes[kind].gone) store.delete([owner, id]);
      for (const row of changes[kind].put) store.put(row);
    }
    tx.objectStore("rest").put(rest);
    return true;
  });
  if (!stored) {
    // Nor later from this tab, whose session is ending too.
    failed.add(owner);
    written.delete(owner);
    return;
  }
  const now = held ?? { docs: new Map<string, Row>(), portfolios: new Map<string, Row>() };
  for (const kind of KINDS) {
    for (const row of changes[kind].put) now[kind].set(row.id, row);
    for (const id of changes[kind].gone) now[kind].delete(id);
  }
  written.set(owner, now);
  localStorage.setItem(MARK_PREFIX + owner, "1");
}

/**
 * Save what changed. `current` is asked when its turn comes, so that contents and fingerprints
 * are of the same moment and several changes in a row are written once.
 */
export function saveLarge(owner: string, current: () => LargeVault): void {
  if (failed.has(owner)) return;
  if (!large.has(owner)) {
    large.add(owner);
    // The small copy is about to be out of date. Its fingerprints are kept in memory.
    drop(META_PREFIX + owner);
  }
  queued.set(owner, current);
  if (writing.has(owner)) return;
  const run = (async () => {
    try {
      for (let next = queued.get(owner); next; next = queued.get(owner)) {
        queued.delete(owner);
        // Not in the same task as the change that asked for it, which may still be under way.
        await Promise.resolve();
        await write(owner, next());
      }
    } catch (error) {
      // As when no copy could be kept: the next visit loads the vault from the server.
      console.warn("[vault] local copy not saved; the next visit loads it from the server", error);
      failed.add(owner);
      queued.delete(owner);
      await erase(owner);
    } finally {
      writing.delete(owner);
    }
  })();
  writing.set(owner, run);
}

const TAB = Math.random().toString(36).slice(2);

/**
 * The page is closing, and IndexedDB may not finish: leave what the server lacks where it is
 * certain to stay. `unsent` tells whether an item is so.
 */
export function saveTail(
  owner: string,
  vault: LargeVault,
  unsent: (kind: Kind, item: Value) => boolean,
): void {
  const key = `${TAIL_PREFIX}${owner}:${TAB}`;
  if (read(MARK_PREFIX + owner) === null) return;
  const deleted = pendingDeletes(owner);
  const keep = <T extends Value>(kind: Kind, items: T[]) =>
    items.filter((item) => unsent(kind, item) || item.id in deleted[kind]);
  const tail: Tail = {
    docs: keep("docs", vault.docs),
    portfolios: keep("portfolios", vault.portfolios),
    rest: vault.rest,
  };
  if (tail.docs.length + tail.portfolios.length === 0) return drop(key);
  try {
    localStorage.setItem(key, JSON.stringify(tail));
  } catch (error) {
    console.warn("[vault] the last changes could not be kept", error);
  }
}

/** The page was kept after all (back/forward cache): what it left is still open here. */
export function dropTail(owner: string): void {
  drop(`${TAIL_PREFIX}${owner}:${TAB}`);
}

async function erase(owner: string): Promise<void> {
  written.delete(owner);
  large.delete(owner);
  drop(MARK_PREFIX + owner);
  takeTails(owner);
  if (!supported()) return;
  try {
    await transact("readwrite", async (tx) => {
      for (const kind of KINDS) tx.objectStore(kind).delete(rowsOf(owner));
      tx.objectStore("rest").delete(owner);
    });
  } catch (error) {
    console.warn("[vault] the local copy could not be removed", error);
  }
}

/** Remove this person's copy from the browser, after whatever was being written. */
export async function forgetLarge(owner: string): Promise<void> {
  if (!isLarge(owner)) return;
  queued.delete(owner);
  await writing.get(owner);
  await erase(owner);
  await releaseLarge(owner);
}
