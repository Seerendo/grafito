import type { TopicMatch } from "./topics";
import { foldText } from "../search-text.ts";
import { extractWikiLinks } from "./links.ts";
import type { Document } from "./types";

type Source = Pick<Document, "id" | "title" | "file" | "kind" | "content" | "links">;
export type Connection = {
  id: string;
  reason: "out" | "in" | "both" | "neighbors" | "name" | "content" | "context" | "semantic";
  terms: string[];
};

const generic = new Set([
  "con",
  "del",
  "las",
  "los",
  "para",
  "por",
  "una",
  "the",
  "and",
  "for",
  "with",
  "copia",
  "copy",
  "final",
  "borrador",
  "draft",
  "informe",
  "report",
  "documento",
  "document",
  "archivo",
  "file",
  "nota",
  "note",
]);

function termsOf(doc: Source) {
  const title = doc.kind === "file" ? doc.title.replace(/\.[a-z0-9]{1,10}$/i, "") : doc.title;
  const name = (doc.file?.name ?? "").replace(/\.[^./\\]+$/, "");
  const words = foldText(`${title} ${name}`).match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  return new Set(words.filter((word) => !generic.has(word) && /\p{L}/u.test(word)));
}

// The vault replaces the document array on edits. Keep one index per immutable snapshot,
// shared by the palette and the details pane, even when selecting a different file remounts it.
const snapshots = new WeakMap<readonly Source[], ReturnType<typeof buildIndex>>();

export function connectionIndex(documents: readonly Source[]) {
  const previous = snapshots.get(documents);
  if (previous) return previous;
  const index = buildIndex(documents);
  snapshots.set(documents, index);
  return index;
}

/** Index only the personal documents the caller can see. No remote account or full graph fetch. */
function buildIndex(documents: readonly Source[]) {
  const byId = new Map(documents.map((doc) => [doc.id, doc]));
  const titles = new Map<string, string | null>();
  const names = new Map<string, string[]>();
  const incoming = new Map<string, Set<string>>();
  for (const doc of documents) {
    const title = doc.title.trim().toLowerCase();
    // A duplicate local title cannot establish an unambiguous wiki edge.
    titles.set(title, titles.has(title) ? null : doc.id);
    for (const word of termsOf(doc)) {
      const ids = names.get(word);
      if (ids) ids.push(doc.id);
      else names.set(word, [doc.id]);
    }
    for (const link of doc.links) {
      if (link.target || link.shareId || !byId.has(link.targetId)) continue;
      const sources = incoming.get(link.targetId) ?? new Set<string>();
      sources.add(doc.id);
      incoming.set(link.targetId, sources);
    }
  }
  // Parse a note only when it actually enters the diagram.
  const visited = new Map<string, ReadonlySet<string>>();
  const outgoing = (id: string): ReadonlySet<string> => {
    const existing = visited.get(id);
    if (existing) return existing;
    const doc = byId.get(id);
    const targets = new Set<string>();
    if (!doc) return targets;
    for (const link of doc.links) {
      if (!link.target && !link.shareId && byId.has(link.targetId)) targets.add(link.targetId);
    }
    if (doc.kind === "markdown") {
      for (const title of extractWikiLinks(doc.content)) {
        const target = titles.get(title.toLowerCase());
        if (target) targets.add(target);
      }
    }
    targets.delete(id);
    visited.set(id, targets);
    return targets;
  };
  return { byId, names, incoming, outgoing };
}

type Index = ReturnType<typeof connectionIndex>;
type Graph = { items: readonly { source: string }[]; related: readonly string[] };

export function connectionsFor(
  index: Index,
  id: string,
  graph: Graph | null,
  suggest = true,
  topics: readonly TopicMatch[] = [],
) {
  const source = index.byId.get(id);
  if (!source) return [];
  const out = index.outgoing(id);
  const sources = new Set(index.incoming.get(id));
  for (const hit of graph?.items ?? []) sources.add(hit.source);
  const matches = new Map<string, Connection>();
  function add(other: string, reason: Connection["reason"], terms: string[] = []) {
    if (other === id || matches.has(other) || !index.byId.has(other)) return;
    matches.set(other, { id: other, reason, terms });
  }
  for (const other of out) add(other, sources.has(other) ? "both" : "out");
  for (const other of sources) add(other, "in");
  if (!suggest) return [...matches.values()];

  for (const hit of topics)
    add(hit.id, hit.semantic ? "semantic" : hit.indirect ? "context" : "content", hit.terms);
  for (const other of graph?.related ?? []) add(other, "neighbors");
  // Rarer shared terms carry more weight. Ignore very common words and cap weak suggestions.
  const names = new Map<string, { score: number; words: string[] }>();
  for (const word of termsOf(source)) {
    const ids = index.names.get(word);
    if (!ids || ids.length > Math.max(30, index.byId.size / 10)) continue;
    for (const other of ids) {
      if (other === id || matches.has(other)) continue;
      const match = names.get(other) ?? { score: 0, words: [] };
      match.score += 1 / ids.length;
      match.words.push(word);
      names.set(other, match);
    }
  }
  const ranked = [...names].sort((a, b) => b[1].score - a[1].score);
  for (const [other, match] of ranked.slice(0, 12)) add(other, "name", match.words);
  return [...matches.values()];
}

/** Only draw real links between the visible neighbours. Never join two inferred matches by proximity. */
export function crossLinks(index: Index, nodes: readonly Connection[]) {
  const position = new Map(nodes.map((node, i) => [node.id, i]));
  const lines = new Map<string, [number, number]>();
  nodes.forEach((node, i) => {
    for (const id of index.outgoing(node.id)) {
      const j = position.get(id);
      if (j === undefined || i === j) continue;
      const pair: [number, number] = [Math.min(i, j), Math.max(i, j)];
      lines.set(pair.join("-"), pair);
    }
  });
  return [...lines.values()];
}

/** A second hop follows explicit local edges only. Keep separate paths to a common descendant.
 * Resolve the topic by evidence, then by recurring words in titles. */
export function branchesFor(index: Index, center: string, nodes: readonly Connection[]) {
  const words = nodes.map((node) => {
    const file = index.byId.get(node.id);
    return [...new Set([...node.terms, ...(file ? termsOf(file) : [])])];
  });
  const counts = new Map<string, number>();
  for (const keys of words) for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  const groups = new Map<string, { node: Connection; children: Connection[]; more: number }[]>();
  nodes.forEach((node, i) => {
    if (node.id === center || !index.byId.has(node.id)) return;
    const common = words[i]!.filter((term) => counts.get(term)! > 1).sort(
      (a, b) => counts.get(b)! - counts.get(a)!,
    );
    const group = node.terms[0] ?? common[0] ?? "";
    const children = connectionsFor(index, node.id, null, false).filter((hit) => hit.id !== center);
    const list = groups.get(group) ?? [];
    list.push({ node, children: children.slice(0, 4), more: Math.max(0, children.length - 4) });
    groups.set(group, list);
  });
  return [...groups].map(([topic, items]) => ({ topic, items }));
}
