import type { Sql } from "@/lib/db";
import {
  rankTopics,
  termsOf,
  type Terms,
  type TopicRequest,
  type TopicResult,
} from "@/domain/vault/topics";
import { encoder, endpoint, withEmbeddings } from "./embeddings";
import { bucketKeys, profiles, recentIds, targetedIds } from "./profiles";
import { eligible, unchanged } from "./eligibility";
import { preparePassages } from "./passage-store";
import { citePassages, passageMatches, selectPassages } from "./passage-search";
import { connectPassages, connectionCandidates } from "./passage-connections";
import { documentsEnabled } from "./run";

export const noTopics = (state: TopicResult["state"]): TopicResult => ({
  state,
  limited: false,
  matches: [],
});

/** Recent documents provide context while the persistent index catches up. Retrieve older
 * candidates by their word and vector buckets, then score using the actual features. */
export async function topicMatches(
  sql: Sql,
  owner: string,
  request: TopicRequest,
  mode: "explore" | "filing" = "explore",
): Promise<TopicResult> {
  if (!(await documentsEnabled(sql))) return noTopics("off");
  const source = "source" in request ? request.source : "";
  const model = encoder();
  const recent = await recentIds(sql, owner);
  const ids = source ? [source, ...recent.ids.filter((id) => id !== source)] : recent.ids;
  const rows = await eligible(sql, owner, ids);
  if (source && rows[0]?.id !== source) return noTopics("absent");
  const ready = await profiles(sql, owner, rows, model);
  if (source && !ready.has(source)) return noTopics("absent");
  const query = "query" in request ? termsOf(request.query) : ready.get(source)!.terms;
  const reference =
    "query" in request
      ? endpoint() && (rows.length || recent.limited)
        ? (await model.vectors(["query: " + request.query]))[0]
        : undefined
      : ready.get(source)?.vector;
  const anchor = "source" in request ? request.anchor : undefined;
  const pending = mode === "explore" && (await preparePassages(sql, owner, rows, model));
  const probe =
    source && mode === "explore"
      ? await connectionCandidates(
          sql,
          owner,
          rows[0]!,
          ready.get(source)!,
          !!endpoint() && !model.failed(),
          anchor,
        )
      : undefined;
  if (anchor && !probe?.parts.length) return noTopics("absent");
  const hits = source ? [] : await passageMatches(sql, owner, query, reference);
  if (recent.limited) {
    const keys = new Set([...(anchor ? [] : bucketKeys(query, reference)), ...(probe?.keys ?? [])]);
    const targets = await targetedIds(sql, owner, [...keys]);
    const seen = new Set(ids);
    const extra = await eligible(
      sql,
      owner,
      [...new Set([...targets, ...(probe?.hits ?? hits).map((h) => h.id)])].filter(
        (id) => !seen.has(id),
      ),
    );
    for (const [id, p] of await profiles(sql, owner, extra, model)) ready.set(id, p);
    rows.push(...extra);
  }
  const corpus = new Map<string, Terms>();
  const vectors = new Map<string, Float32Array>();
  for (const row of rows) {
    const p = ready.get(row.id);
    if (!p) continue;
    corpus.set(row.id, p.terms);
    if (p.vector) vectors.set(row.id, p.vector);
  }
  const choices = selectPassages(hits, rows, query, corpus, vectors, reference);
  const { matches, embedded } = withEmbeddings(
    anchor ? [] : rankTopics(corpus, request),
    request,
    vectors,
    anchor || model.failed() ? undefined : reference,
  );
  const connected = probe
    ? await connectPassages(
        sql,
        owner,
        probe,
        rows,
        ready,
        !!endpoint() && !model.failed(),
        !!anchor,
      )
    : undefined;
  if (anchor && !connected?.focus) return noTopics("absent");
  const paired = connected?.matches ?? [];
  const pairedIds = new Set(paired.map((hit) => hit.id));
  const visible = [...paired, ...matches.filter((hit) => !pairedIds.has(hit.id))].slice(
    0,
    source ? 12 : 500,
  );
  if (!source) await citePassages(sql, owner, rows, visible, choices);
  if (!(await documentsEnabled(sql)) || !(await unchanged(sql, owner, rows)))
    return noTopics("failed");
  return {
    state: "ok",
    matches: visible,
    limited: recent.limited || choices.limited || !!probe?.limited,
    ...(connected?.focus ? { focus: connected.focus } : {}),
    ...(pending ? { indexing: true } : {}),
    ...(embedded === undefined ? {} : { embedded: Math.max(embedded, connected?.compared ?? 0) }),
  };
}
