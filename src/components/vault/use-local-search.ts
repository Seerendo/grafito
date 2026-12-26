import { useEffect, useMemo, useState } from "react";
import { exactPhraseFilter, passageFinder, type Passage } from "@/domain/search-text";
import { extractTags } from "@/domain/vault/links";
import { fileIndex, parseFileQuery, searchFiles } from "@/domain/vault/quick-search";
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
  const index = fileIndex(documents, folders, root);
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
) {
  const index = query === null ? null : namesFor(documents, folders, root);
  const search = useMemo(() => {
    if (!index || query === null) return null;
    const parsed = parseFileQuery(query);
    const names = searchFiles(index, parsed, limit);
    return {
      query,
      tables,
      limit,
      names,
      formats: [...parsed.formats].join(","),
      metadataOnly: parsed.metadataOnly,
    };
  }, [index, query, tables, limit]);
  const [answer, setAnswer] = useState<{ search: typeof search; matches: Matches } | null>(null);

  useEffect(() => {
    if (!search || search.metadataOnly) return;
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
        if (doc.kind === "markdown" && tags.size <= limit) {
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
  return {
    index,
    names: search?.names,
    formats: search?.formats ?? "",
    metadataOnly: search?.metadataOnly ?? false,
    pending: !!search && !search.metadataOnly && !matches && search.query.trim().length >= 2,
    matches,
  };
}
