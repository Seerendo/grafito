import { useEffect, useMemo, useState } from "react";
import { exactPhraseFilter, passageFinder, type Passage } from "@/domain/search-text";
import { useTopics } from "./use-topics";
import { extractTags } from "@/domain/vault/links";
import { inScope, fileIndex, parseFileQuery, searchFiles } from "@/domain/vault/quick-search";
import type { Document, Portfolio } from "@/domain/vault/types";

const tagsByNote = new WeakMap<Document, string[]>();

function noteTags(note: Document) {
  const cached = tagsByNote.get(note);
  if (cached) return cached;
  const tags = extractTags(note.content);
  tagsByNote.set(note, tags);
  return tags;
}

const indexes = new WeakMap<
  Document[],
  {
    folders: Portfolio[];
    root: string;
    index: ReturnType<typeof fileIndex<Document>>;
  }
>();

function namesFor(documents: Document[], folders: Portfolio[], root: string) {
  const previous = indexes.get(documents);
  if (previous?.folders === folders && previous.root === root) return previous.index;
  const index = fileIndex(documents, folders, root, documents.length > 12000);
  indexes.set(documents, { folders, root, index });
  return index;
}

type Matches = {
  passages: Map<string, { items: Passage[]; more: number }>;
  tags: string[];
  more: boolean;
};

/** Show names now. On a pause scan local notes and tables, yielding between small batches. */
export function useLocalSearch(
  documents: Document[],
  folders: Portfolio[],
  root: string,
  tables: Record<string, string>,
  query: string | null,
  limit: number,
  byTopic = false,
  personalOnly = false,
) {
  const building = query === null ? null : namesFor(documents, folders, root);
  const [, refresh] = useState(0);
  const index = building?.rows.length === documents.length ? building : null;
  useEffect(() => {
    if (!building || index) return;
    let timer: number;
    const fill = () => {
      const stop = performance.now() + 5;
      do {
        if (building.append()) {
          refresh((n) => n + 1);
          return;
        }
      } while (performance.now() < stop);
      timer = window.setTimeout(fill, 0);
    };
    timer = window.setTimeout(fill, 0);
    return () => window.clearTimeout(timer);
  }, [building, index]);
  useEffect(() => {
    if (!index || index.rows.length < 1024) return;
    // Keep typing responsive during construction. Queries fall back to the complete list.
    let timer: number;
    const work = () => {
      const stop = performance.now() + 5;
      do {
        if (index.advance()) return;
      } while (performance.now() < stop);
      timer = window.setTimeout(work, 8);
    };
    timer = window.setTimeout(work, 0);
    return () => window.clearTimeout(timer);
  }, [index]);
  const search = useMemo(() => {
    if (!index || query === null) return null;
    const parsed = parseFileQuery(query);
    const names = byTopic ? undefined : searchFiles(index, parsed, limit);
    const topic = byTopic ? parsed.words.join(" ") : "";
    const scope =
      parsed.filtered || personalOnly
        ? { formats: [...parsed.formats], folder: parsed.folder, root }
        : undefined;
    const accepts = (id: string) => {
      const doc = index.byId.get(id);
      return (
        !!doc &&
        (!scope || inScope(doc, index.pathFor(doc.portfolioId).key, parsed.formats, parsed.folder))
      );
    };
    return {
      query: parsed.phrase,
      accepts,
      tables,
      limit,
      names,
      topic,
      scope,
      formats: [...parsed.formats].join(","),
      metadataOnly: byTopic || parsed.metadataOnly,
    };
  }, [index, query, tables, limit, byTopic, root, personalOnly]);
  const [answer, setAnswer] = useState<{ search: typeof search; matches: Matches } | null>(null);

  useEffect(() => {
    if (!search?.names || search.metadataOnly) return;
    const { query, tables, limit, names } = search;
    const visible = new Set(names.ids);
    const tags = new Map<string, string>();
    const passages: Matches["passages"] = new Map();
    const find = query.trim().length >= 2 ? passageFinder(query) : null;
    let cursor = 0;
    let more = false;
    let timer: number;
    const batch = () => {
      const until = performance.now() + 6;
      while (cursor < documents.length) {
        const doc = documents[cursor++]!;
        if (cursor % 64 === 0 && performance.now() >= until) {
          cursor--;
          break;
        }
        if (doc.kind !== "markdown" && !doc.content && !tables[doc.id]) continue;
        if (!search.accepts(doc.id)) continue;
        if (!search.scope && doc.kind === "markdown" && tags.size <= limit) {
          for (const tag of noteTags(doc)) {
            if (!query || exactPhraseFilter(`etiqueta ${tag}`, query))
              tags.set(tag.toLowerCase(), tag);
            if (tags.size > limit) break;
          }
        }
        if (find && (!more || visible.has(doc.id))) {
          const table = tables[doc.id];
          const found = find(table ? `${doc.content}\n${table}` : doc.content);
          if (found.items.length) {
            if (visible.has(doc.id) || passages.size < limit) passages.set(doc.id, found);
            else more = true;
          }
        }
        if (performance.now() >= until) break;
      }
      if (cursor < documents.length) {
        timer = window.setTimeout(batch, 0);
        return;
      }
      setAnswer({
        search,
        matches: {
          passages,
          tags: [...tags.values()].slice(0, limit),
          more: more || tags.size > limit,
        },
      });
    };
    timer = window.setTimeout(batch, 140);
    return () => window.clearTimeout(timer);
  }, [search, documents]);

  const matches = answer?.search === search ? answer.matches : null;
  const topic = search?.topic ?? "";
  const validTopic = topic.length >= 3 && topic.length <= 160;
  const result = useTopics(validTopic ? { query: topic } : null);
  const topics = new Map(
    result?.matches.filter((hit) => search?.accepts(hit.id)).map((hit) => [hit.id, hit]),
  );
  const names = byTopic
    ? { ids: [...topics.keys()].slice(0, limit), more: topics.size > limit }
    : search?.names;
  return {
    index,
    names,
    topics,
    result,
    validTopic,
    formats: search?.formats ?? "",
    phrase: search?.query ?? "",
    scope: search?.scope,
    accepts: search?.accepts,
    metadataOnly: search?.metadataOnly ?? false,
    building: !!building && !index,
    pending: !!search && !search.metadataOnly && !matches && search.query.trim().length >= 2,
    matches,
  };
}
