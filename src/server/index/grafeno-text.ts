import { candidateQuery } from "@/domain/search-text";
import type { Sql } from "@/lib/db";
import {
  grafeno,
  grafenoReachable,
  markGrafenoDown,
  namespacePrefix,
} from "@/server/graph/grafeno";
import { namespaceFor, nodeId } from "@/server/graph/model";

/**
 * Document text in Grafeno, as a full-text index that finds search candidates (prototype, on
 * with GRAFITO_SEARCH=grafeno). Postgres stays the source of truth: the index only narrows which
 * documents `queryContent` reads, and the exact phrase is still checked there. One namespace per
 * vault owner, apart from the graph's: its name starts with `search~`, so the graph sync, which
 * drops and copies its own namespaces, never touches it.
 */

/**
 * The `simple` analyzer keeps every word ("the", "de" and one-letter words too) and ignores case
 * and accents; `standard` drops common English and Spanish words, so a phrase holding one of
 * them found nothing.
 */
const INDEX = "text";
/** Candidates asked for; more than the 40 results `queryContent` lists, since some will not hold the exact phrase. */
const CANDIDATES = 400;

export function grafenoTextEnabled(): boolean {
  return process.env.GRAFITO_SEARCH?.trim().toLowerCase() === "grafeno" && grafeno() !== null;
}

export function textNamespace(ownerId: string): string {
  return namespaceFor(`search~${namespacePrefix()}`, ownerId);
}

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

/** Store or replace a document's text. Throws when Grafeno does not take it. */
export async function upsertGrafenoText(
  ownerId: string,
  doc: { id: string; title: string; body: string },
): Promise<void> {
  if (!grafenoTextEnabled()) return;
  const name = textNamespace(ownerId);
  try {
    await ensureNamespace(name);
    await grafeno()!
      .namespace(name)
      .putNode(nodeId(`search:${doc.id}`), {
        labels: ["Doc"],
        props: { gid: doc.id, title: doc.title, body: doc.body },
      });
  } catch (error) {
    ready.delete(name);
    markGrafenoDown();
    throw new Error(`Grafeno: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function notFound(error: unknown): boolean {
  return (
    error instanceof Error && "code" in error && (error as { code: string }).code === "not_found"
  );
}

/** Remove a document's text; a document Grafeno never had is already gone. */
export async function deleteGrafenoText(ownerId: string, docId: string): Promise<void> {
  if (!grafenoTextEnabled()) return;
  try {
    await grafeno()!
      .namespace(textNamespace(ownerId))
      .deleteNode(nodeId(`search:${docId}`));
  } catch (error) {
    if (!notFound(error)) markGrafenoDown();
  }
}

/**
 * Ids of the owner's documents that may hold the phrase, or null when Grafeno cannot say (off,
 * not answering, a query of symbols only, a namespace it lost). With null the caller reads every
 * document, as without the index.
 */
export async function grafenoCandidates(
  sql: Sql,
  ownerId: string,
  phrase: string,
): Promise<string[] | null> {
  if (!grafenoTextEnabled()) return null;
  const query = candidateQuery(phrase);
  if (!query || !(await grafenoReachable())) return null;
  const name = textNamespace(ownerId);
  try {
    const hits = await grafeno()!
      .namespace(name)
      .searchText(query, { index: INDEX, limit: CANDIDATES });
    // As many as asked for: the index may know more than it returned, so read everything.
    if (hits.length >= CANDIDATES) return null;
    if (hits.length === 0) return [];
    // Node ids come from the document ids (nodeId), so map them back without reading the nodes,
    // which made each search ten times slower.
    const wanted = new Set(hits.map((hit) => hit.node));
    const docs = await sql<{ id: string }>`
      select id from vault_doc where user_id = ${ownerId} and not deleted
    `;
    return docs.map((doc) => doc.id).filter((id) => wanted.has(nodeId(`search:${id}`)));
  } catch {
    // Grafeno answers 400 alike for a namespace and for an index it does not have: ask.
    const held = await grafeno()!
      .namespace(name)
      .indexes()
      .then((list) => list.some((index) => index.name === INDEX))
      .catch(() => null);
    if (held === false) {
      // Never indexed here, or the engine lost this vault's text (a new or restored volume):
      // index it again. Until then every search reads Postgres.
      ready.delete(name);
      await sql`delete from content_index where user_id = ${ownerId}`.catch(() => undefined);
    } else {
      markGrafenoDown();
    }
    return null;
  }
}
