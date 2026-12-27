import { foldText } from "../search-text.ts";
import { extensionOf } from "../file-extensions.ts";
import type { Document, Portfolio } from "./types";

type Source = Pick<Document, "id" | "title" | "file" | "portfolioId" | "kind">;
type Folder = Pick<Portfolio, "id" | "name" | "parentId">;
type Row = {
  id: string;
  title: string;
  name: string;
  path: string;
  kind: string;
  ext: string;
};

function plain(text: string) {
  const value = /\s\s|[^\S ]/.test(text) ? text.trim().replace(/\s+/g, " ") : text.trim();
  return /[^\p{ASCII}]/u.test(value) ? foldText(value) : value.toLowerCase();
}

/** Metadata only. Reuse each folder's breadcrumb across rows and keystrokes. */
export function fileIndex<T extends Source>(
  documents: readonly T[],
  folders: readonly Folder[],
  root: string,
  defer = false,
) {
  const byFolder = new Map(folders.map((folder) => [folder.id, folder]));
  const paths = new Map<string | null, { label: string; key: string }>();
  function pathFor(id: string | null) {
    const cached = paths.get(id);
    if (cached) return cached;
    const seen = new Set<string>();
    const steps: string[] = [];
    let step = id ? byFolder.get(id) : undefined;
    while (step && !seen.has(step.id)) {
      seen.add(step.id);
      steps.push(step.name);
      step = step.parentId ? byFolder.get(step.parentId) : undefined;
    }
    const label = [root, ...steps.reverse()].join(" › ");
    const path = { label, key: plain(label) };
    paths.set(id, path);
    return path;
  }

  const rows: Row[] = [];
  const extensions = new Map<string, Row[]>();
  const byId = new Map<string, T>();
  const formats: string[] = [];
  function append(batch = 512) {
    const end = Math.min(documents.length, rows.length + batch);
    while (rows.length < end) {
      const doc = documents[rows.length]!;
      const title = plain(doc.title);
      const name = doc.file?.name === doc.title ? title : plain(doc.file?.name ?? "");
      const ext = doc.kind === "markdown" ? "md" : extensionOf(name);
      const row = {
        ext,
        id: doc.id,
        title,
        name,
        path: pathFor(doc.portfolioId).key,
        kind: doc.kind,
      };
      rows.push(row);
      byId.set(doc.id, doc);
      if (!ext || !FORMAT.test(ext)) continue;
      const bucket = extensions.get(ext);
      if (bucket) bucket.push(row);
      else extensions.set(ext, [row]);
    }
    if (rows.length !== documents.length) return false;
    if (!formats.length) for (const ext of [...extensions.keys()].sort()) formats.push(ext);
    return true;
  }
  if (!defer) append(documents.length);
  // Sparse postings refer to row numbers in the original order. Hot trigrams are
  // deliberately dropped. Missing postings are never treated as negative evidence.
  const grams = new Map<string, number[] | null>();
  const cap = Math.min(10000, Math.max(128, Math.ceil(documents.length / 12)));
  let cursor = 0;
  let entries = 0;
  let sealed = false;
  function advance(batch = 512): boolean {
    const end = Math.min(rows.length, cursor + batch);
    for (; cursor < end; cursor++) {
      const row = rows[cursor]!;
      for (const value of [row.title, row.name, row.path, row.kind]) {
        for (let i = 2; i < value.length; i++) {
          const key = value.slice(i - 2, i + 1);
          const list = grams.get(key);
          if (list === undefined) {
            if (grams.size >= 100_000 || entries >= 12_000_000) sealed = true;
            if (!sealed) {
              grams.set(key, [cursor]);
              entries++;
            }
          } else if (list && list.at(-1) !== cursor) {
            if (list.length >= cap || entries >= 12_000_000) {
              // Keep the tombstone: a partial list could hide earlier matches.
              entries -= list.length;
              grams.set(key, null);
            } else {
              list.push(cursor);
              entries++;
            }
          }
        }
      }
    }
    return cursor === rows.length;
  }
  function shortlist(words: string[]) {
    if (cursor < rows.length) return;
    let best: number[] | undefined;
    for (const word of words) {
      for (let i = 2; i < word.length; i++) {
        const list = grams.get(word.slice(i - 2, i + 1));
        if (list && (!best || list.length < best.length)) best = list;
      }
    }
    return best;
  }
  return {
    rows,
    advance,
    shortlist,
    extensions,
    formats,
    append,
    byId,
    pathFor,
  };
}

const FORMAT = /^[\p{L}\p{N}_+-]+$/u;
const parts = (query: string) => query.match(/in:"[^"]+"|\S+/gi) ?? [];

function suffixes(part: string) {
  if (!/^(?:ext:|\*?\.)/i.test(part)) return [];
  const formats = part
    .replace(/^ext:/i, "")
    .split(",")
    .map((item) => item.replace(/^\*?\./, ""));
  return formats.every((format) => FORMAT.test(format)) ? formats : [];
}

/** The menu edits the same query people can type, preserving spelling and folder quotes. */
export function withExtension(query: string, extension: string) {
  const keep = parts(query).filter((part) => !suffixes(part).length);
  if (extension) keep.push(`ext:${extension}`);
  return keep.join(" ");
}

/** The content service receives the original words, without the local operators. */
export function parseFileQuery(query: string) {
  const words: string[] = [];
  const formats = new Set<string>();
  let folder = "";
  const text: string[] = [];
  for (const raw of parts(query)) {
    const part = plain(raw);
    const suffix = suffixes(part);
    if (suffix.length) for (const format of suffix) formats.add(format);
    else if (part.startsWith("in:") && part.length > 3)
      folder = part.slice(3).replace(/^"|"$/g, "");
    else {
      words.push(part);
      text.push(raw);
    }
  }
  const filtered = !!(formats.size || folder);
  return {
    words,
    formats,
    folder,
    filtered,
    phrase: filtered ? text.join(" ") : query.trim(),
    metadataOnly: filtered && !words.length,
  };
}

export type FileScope = { formats: string[]; folder: string; root: string };
export function inScope(doc: Source, path: string, formats: ReadonlySet<string>, folder: string) {
  const ext = doc.kind === "markdown" ? "md" : extensionOf(plain(doc.file?.name ?? ""));
  return (!formats.size || formats.has(ext)) && (!folder || path.includes(folder));
}

/** Exact, prefix, other name matches and paths. Stable ties, no full sort or unbounded result DOM. */
export function searchFiles(
  index: Pick<ReturnType<typeof fileIndex>, "rows" | "extensions" | "shortlist">,
  query: ReturnType<typeof parseFileQuery>,
  limit: number,
) {
  const { words, formats, folder } = query;
  const ext = formats.size === 1 ? formats.values().next().value : undefined;
  const rows = ext ? (index.extensions.get(ext) ?? []) : index.rows;
  const list = index.shortlist(folder ? [...words, folder] : words);
  const useList = list && list.length < rows.length ? list : null;
  const phrase = words.join(" ");
  const groups: string[][] = [[], [], [], []];
  let count = 0;
  const size = useList?.length ?? rows.length;
  next: for (let i = 0; i < size; i++) {
    const row = useList ? index.rows[useList[i]!]! : rows[i]!;
    if (formats.size && !formats.has(row.ext)) continue;
    if (folder && !row.path.includes(folder)) continue;
    let viaPath = false;
    for (const word of words) {
      if (row.title.includes(word) || row.name.includes(word)) continue;
      if (!row.path.includes(word) && !row.kind.includes(word)) continue next;
      viaPath = true;
    }
    let rank = 2;
    if (viaPath) rank = 3;
    else if (!phrase || row.title === phrase || row.name === phrase) rank = 0;
    else if (row.title.startsWith(phrase) || row.name.startsWith(phrase)) rank = 1;
    if (groups[rank]!.length < limit) groups[rank]!.push(row.id);
    count++;
    if (groups[0]!.length === limit && count > limit) break;
  }
  return { ids: groups.flat().slice(0, limit), more: count > limit };
}
