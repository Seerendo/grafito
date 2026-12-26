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
  for (const doc of documents) {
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
  return { rows, extensions, formats: [...extensions.keys()].sort(), byId, pathFor };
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

/** Only explicit field filters switch to local metadata search. */
export function parseFileQuery(query: string) {
  const words: string[] = [];
  const formats = new Set<string>();
  let folder = "";
  for (const part of parts(plain(query))) {
    const suffix = suffixes(part);
    if (suffix.length) for (const format of suffix) formats.add(format);
    else if (part.startsWith("in:") && part.length > 3)
      folder = part.slice(3).replace(/^"|"$/g, "");
    else words.push(part);
  }
  return { words, formats, folder, metadataOnly: !!(formats.size || folder) };
}

/** Exact, prefix, other name matches and paths. Stable ties, no full sort or unbounded result DOM. */
export function searchFiles(
  index: Pick<ReturnType<typeof fileIndex>, "rows" | "extensions">,
  query: ReturnType<typeof parseFileQuery>,
  limit: number,
) {
  const { words, formats, folder } = query;
  const ext = formats.size === 1 ? formats.values().next().value : undefined;
  const rows = ext ? (index.extensions.get(ext) ?? []) : index.rows;
  const phrase = words.join(" ");
  const groups: string[][] = [[], [], [], []];
  let count = 0;
  next: for (const row of rows) {
    if (formats.size > 1 && !formats.has(row.ext)) continue;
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
