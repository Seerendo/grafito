import type { TextFragment } from "@/domain/search-text";
import {
  grafeno,
  grafenoReachable,
  grafenoSlow,
  markGrafenoDown,
  namespacePrefix,
} from "@/server/graph/grafeno";
import { namespaceFor, nodeId } from "@/server/graph/model";

/**
 * Grafeno is the search engine for what is uploaded to the vault: notes, tables and files, as the
 * administration panel allows (Fuentes → Documentos, the extensions kept out of the index).
 * Postgres keeps the documents and answers only by id, never a text query: the indexing pass
 * (server/index/run.ts) writes their text here, and searches ask Grafeno which documents hold the
 * words. Without Grafeno nothing is indexed and search is unavailable.
 *
 * One space per vault owner: namespace `text~<prefix>doc-<owner>` with a full-text index on the
 * `Doc` label. Names start with `text~`, so the graph sync, which drops and copies its own
 * namespaces, never touches them. The `simple` analyzer keeps every word ("the", "de", one
 * letter) and ignores case and accents; `standard` drops common English and Spanish words.
 */

export type TextSpace = {
  /** Grafeno namespace. */
  name: string;
  /** Full-text index name in that namespace. */
  index: string;
  label: string;
  fields: readonly string[];
};

const base = () => `text~${namespacePrefix()}`;

/** Old layout (one `search~` namespace per owner, hashed node ids): dropped on the next check. */
const legacyBase = () => `search~${namespacePrefix()}`;

export function docSpace(ownerId: string): TextSpace {
  return {
    name: namespaceFor(`${base()}doc-`, ownerId),
    index: "text",
    label: "Doc",
    fields: ["title", "body"],
  };
}

/** Grafeno is configured (GRAFENO_URL). */
export function grafenoSearchConfigured(): boolean {
  return grafeno() !== null;
}

/** Configured and answering: indexing runs and search works. */
export async function grafenoSearchUp(): Promise<boolean> {
  return grafenoSearchConfigured() && (await grafenoReachable());
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Node id of a record: its own id when it is a lowercase UUID, as almost every Grafito id is, so
 * a hit names the record without another read; otherwise a UUID derived from it (version 8),
 * and the record id is read back from the node's `gid`.
 */
export function textNodeId(id: string): string {
  return UUID.test(id) && id[14] !== "8" ? id : nodeId(`text:${id}`);
}

function derived(node: string): boolean {
  return node[14] === "8";
}

/** Grafeno did not take a write or a read: indexing waits, search reports it unavailable. */
export class GrafenoUnavailable extends Error {}

function unavailable(error: unknown): GrafenoUnavailable {
  markGrafenoDown();
  return new GrafenoUnavailable(
    `Grafeno: ${error instanceof Error ? error.message : String(error)}`,
  );
}

function code(error: unknown): string {
  return error instanceof Error && "code" in error ? String((error as { code: unknown }).code) : "";
}

const ready = new Set<string>();
const key = (space: TextSpace) => `${space.name}\u0000${space.index}`;

async function ensureSpace(space: TextSpace): Promise<void> {
  if (ready.has(key(space))) return;
  const engine = grafeno()!;
  const held = (await engine.namespaces()).some((item) => item.name === space.name);
  if (!held) {
    await engine.createNamespace(space.name, { indexing: { mode: "manual" } }).catch((error) => {
      // Another replica made it first.
      if (code(error) !== "conflict") throw error;
    });
  }
  const fields = space.fields.map((field) => `r.${field}`).join(", ");
  await engine
    .namespace(space.name)
    .query(
      `CREATE FULLTEXT INDEX ${space.index} IF NOT EXISTS FOR (r:${space.label}) ON EACH [${fields}] ` +
        `OPTIONS {analyzer: 'simple'}`,
    );
  ready.add(key(space));
}

export type TextRecord = { id: string; props: Record<string, string> };

/**
 * Store or replace records, in one request per call. Throws GrafenoUnavailable when Grafeno does
 * not take them; nothing is half written then, the batch is atomic.
 */
export async function putTexts(space: TextSpace, records: readonly TextRecord[]): Promise<void> {
  if (records.length === 0) return;
  if (!grafenoSearchConfigured()) throw new GrafenoUnavailable("Sin Grafeno (GRAFENO_URL).");
  try {
    await ensureSpace(space);
    // Background writes take the slow client: a large namespace takes seconds now and then,
    // which must not count as Grafeno being down.
    await grafenoSlow()!
      .namespace(space.name)
      .batch(
        records.map((record) => ({
          op: "upsert_node" as const,
          node: {
            id: textNodeId(record.id),
            labels: [space.label],
            props: { ...record.props, gid: record.id },
          },
        })),
      );
  } catch (error) {
    ready.delete(key(space));
    throw unavailable(error);
  }
}

/** Remove records; one Grafeno never had, or a space that does not exist, is already gone. */
export async function deleteTexts(space: TextSpace, ids: readonly string[]): Promise<void> {
  if (ids.length === 0 || !grafenoSearchConfigured()) return;
  const db = grafenoSlow()!.namespace(space.name);
  try {
    await db.batch(ids.map((id) => ({ op: "delete_node" as const, id: textNodeId(id) })));
  } catch (error) {
    if (code(error) !== "not_found" && code(error) !== "invalid") throw unavailable(error);
    // The batch stops at the first missing node: delete one by one.
    for (const id of ids) {
      try {
        await db.deleteNode(textNodeId(id));
      } catch (inner) {
        const reason = code(inner);
        if (reason !== "not_found" && reason !== "invalid") throw unavailable(inner);
      }
    }
  }
}

/** One record Grafeno found, best first, with the pieces of text around the matched words. */
export type TextHit = { id: string; fragments: TextFragment[] };

/**
 * Records of a space matching a query already in Grafeno's language (domain/search-text's
 * grafenoQuery), best first. Null when Grafeno is not configured or does not answer. A space
 * Grafeno does not hold (first start, a new or restored volume) finds nothing; `missing` then
 * queues its records for indexing again.
 */
export async function findTexts(
  space: TextSpace,
  query: string,
  limit: number,
  options: { fragments?: boolean; missing?: () => Promise<unknown> } = {},
): Promise<TextHit[] | null> {
  if (!(await grafenoSearchUp())) return null;
  const db = grafeno()!.namespace(space.name);
  let hits: { node: string; fragments?: TextFragment[] }[];
  try {
    hits = await db.searchText(query, {
      index: space.index,
      limit,
      fragments: options.fragments ?? false,
    });
  } catch (failure) {
    // Grafeno answers 400 alike for a namespace and for an index it does not have: ask.
    const held = await db
      .indexes()
      .then((list) => list.some((index) => index.name === space.index))
      .catch((error) => (code(error) === "not_found" || code(error) === "invalid" ? false : null));
    if (held === null) {
      markGrafenoDown();
      return null;
    }
    if (!held) {
      ready.delete(key(space));
      await options.missing?.().catch(() => undefined);
      return [];
    }
    // It took too long, or failed: that is not the same as finding nothing.
    return code(failure) === "invalid" ? [] : null;
  }
  // Records whose id is not a UUID: their id is the node's `gid`.
  const odd = hits.filter((hit) => derived(hit.node)).map((hit) => hit.node);
  const gids = new Map<string, string>();
  if (odd.length > 0) {
    try {
      const read = await db.readMany({ nodes: odd });
      read.nodes.forEach((node, index) => {
        const gid = node?.props?.gid;
        if (typeof gid === "string") gids.set(odd[index]!, gid);
      });
    } catch {
      markGrafenoDown();
      return null;
    }
  }
  const found: TextHit[] = [];
  for (const hit of hits) {
    const id = derived(hit.node) ? gids.get(hit.node) : hit.node;
    if (id) found.push({ id, fragments: hit.fragments ?? [] });
  }
  return found;
}

/**
 * Drop search namespaces nobody needs: the old layout, and the spaces of vault owners that no
 * longer exist. Called by the indexing pass every few minutes.
 */
export async function dropOrphanTextNamespaces(
  held: readonly string[],
  owners: readonly string[],
): Promise<void> {
  if (!grafenoSearchConfigured()) return;
  const known = new Set(owners.map((owner) => docSpace(owner).name));
  for (const name of held) {
    const stale = name.startsWith(legacyBase()) || (name.startsWith(base()) && !known.has(name));
    if (stale) {
      ready.forEach((item) => {
        if (item.startsWith(`${name}\u0000`)) ready.delete(item);
      });
      await grafeno()!
        .dropNamespace(name)
        .catch(() => undefined);
    }
  }
}
