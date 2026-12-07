import { grafenoQuery, type TextFragment } from "@/domain/search-text";
import type { Sql } from "@/lib/db";
import {
  grafeno,
  grafenoReachable,
  markGrafenoDown,
  namespacePrefix,
} from "@/server/graph/grafeno";
import { namespaceFor, nodeId } from "@/server/graph/model";

/**
 * Grafeno is the search engine: the indexing pass writes each document's title and text there,
 * and searches ask it which documents hold a phrase. Postgres keeps the documents and answers
 * only by id, never a text query. One namespace per vault owner, apart from the graph's: its
 * name starts with `search~`, so the graph sync, which drops and copies its own namespaces,
 * never touches it. Without Grafeno nothing is indexed and search finds nothing.
 */

/**
 * The `simple` analyzer keeps every word ("the", "de" and one-letter words too) and ignores case
 * and accents; `standard` drops common English and Spanish words, so a phrase holding one of
 * them found nothing.
 */
const INDEX = "text";

/** Grafeno is configured (GRAFENO_URL). */
export function grafenoSearchConfigured(): boolean {
  return grafeno() !== null;
}

/** Configured and answering: indexing runs and search works. */
export async function grafenoSearchUp(): Promise<boolean> {
  return grafenoSearchConfigured() && (await grafenoReachable());
}

export function textNamespace(ownerId: string): string {
  return namespaceFor(`search~${namespacePrefix()}`, ownerId);
}

export const textNodeId = (docId: string) => nodeId(`search:${docId}`);

/** Grafeno did not take a write or a read: indexing waits, search reports it unavailable. */
export class GrafenoUnavailable extends Error {}

const ready = new Set<string>();

async function ensureNamespace(name: string): Promise<void> {
  if (ready.has(name)) return;
  const engine = grafeno()!;
  const held = (await engine.namespaces()).some((item) => item.name === name);
  if (!held) await engine.createNamespace(name, { indexing: { mode: "manual" } });
  await engine
    .namespace(name)
    .query(
      `CREATE FULLTEXT INDEX ${INDEX} IF NOT EXISTS FOR (d:Doc) ON EACH [d.title, d.body] ` +
        `OPTIONS {analyzer: 'simple'}`,
    );
  ready.add(name);
}

function unavailable(error: unknown): GrafenoUnavailable {
  markGrafenoDown();
  return new GrafenoUnavailable(
    `Grafeno: ${error instanceof Error ? error.message : String(error)}`,
  );
}

/** Store or replace a document's text. Throws GrafenoUnavailable when Grafeno does not take it. */
export async function upsertGrafenoText(
  ownerId: string,
  doc: { id: string; title: string; body: string },
): Promise<void> {
  if (!grafenoSearchConfigured()) throw new GrafenoUnavailable("Sin Grafeno (GRAFENO_URL).");
  const name = textNamespace(ownerId);
  try {
    await ensureNamespace(name);
    await grafeno()!
      .namespace(name)
      .putNode(textNodeId(doc.id), {
        labels: ["Doc"],
        props: { gid: doc.id, title: doc.title, body: doc.body },
      });
  } catch (error) {
    ready.delete(name);
    throw unavailable(error);
  }
}

function notFound(error: unknown): boolean {
  return (
    error instanceof Error && "code" in error && (error as { code: string }).code === "not_found"
  );
}

/** Remove a document's text; a document Grafeno never had is already gone. */
export async function deleteGrafenoText(ownerId: string, docId: string): Promise<void> {
  if (!grafenoSearchConfigured()) return;
  try {
    await grafeno()!.namespace(textNamespace(ownerId)).deleteNode(textNodeId(docId));
  } catch (error) {
    if (!notFound(error)) throw unavailable(error);
  }
}

/** One document Grafeno found, best first, with the pieces of text around the matched words. */
export type GrafenoHit = { node: string; fragments: TextFragment[] };

/**
 * Documents of the owner holding the phrase, best first; null when Grafeno is not configured or
 * does not answer. A vault Grafeno does not hold yet (first start, a new or restored volume) is
 * queued for indexing and finds nothing until then.
 */
export async function searchGrafenoText(
  sql: Sql,
  ownerId: string,
  phrase: string,
  limit: number,
): Promise<GrafenoHit[] | null> {
  if (!(await grafenoSearchUp())) return null;
  const query = grafenoQuery(phrase);
  if (!query) return [];
  const name = textNamespace(ownerId);
  try {
    const hits = await grafeno()!
      .namespace(name)
      .searchText(query, { index: INDEX, limit, fragments: true });
    return hits.map((hit) => ({ node: hit.node, fragments: hit.fragments ?? [] }));
  } catch {
    // Grafeno answers 400 alike for a namespace and for an index it does not have: ask.
    const held = await grafeno()!
      .namespace(name)
      .indexes()
      .then((list) => list.some((index) => index.name === INDEX))
      .catch(() => null);
    if (held === null) {
      markGrafenoDown();
      return null;
    }
    if (!held) {
      ready.delete(name);
      await sql`delete from content_index where user_id = ${ownerId}`.catch(() => undefined);
    }
    return [];
  }
}

/**
 * Drop the search namespaces of owners that no longer exist; `owners` are the vaults that do.
 * Called by the graph sync's periodic check.
 */
export async function dropOrphanTextNamespaces(
  held: readonly string[],
  owners: readonly string[],
): Promise<void> {
  if (!grafenoSearchConfigured()) return;
  const prefix = `search~${namespacePrefix()}`;
  const known = new Set(owners.map(textNamespace));
  for (const name of held) {
    if (name.startsWith(prefix) && !known.has(name)) {
      await grafeno()!
        .dropNamespace(name)
        .catch(() => undefined);
    }
  }
}
