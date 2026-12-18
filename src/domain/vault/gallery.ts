import { folderEntries, sortEntries, type EntryDocument, type Sort } from "./desktop.ts";

/** Whether the file viewer shows it as a picture. */
export function isPicture(mime: string, name: string): boolean {
  return mime.startsWith("image/") || /\.(svg|png|jpe?g|gif|webp|avif)$/i.test(name);
}

/** The pictures of the folder a document is in, in the order the folder shows them. */
export function folderPictures(
  documents: readonly (EntryDocument & { file?: { name: string; mime?: string } | null })[],
  docId: string,
  sort: Sort,
  locale = "es",
): string[] {
  const folder = documents.find((item) => item.id === docId)?.portfolioId;
  if (folder === undefined) return [];
  const pictures = documents.filter(
    (item) =>
      item.portfolioId === folder && item.file && isPicture(item.file.mime ?? "", item.file.name),
  );
  return sortEntries(folderEntries([], pictures, folder, locale), sort, locale).map(
    (entry) => entry.id,
  );
}

/** The picture `by` places from this one; past the last comes the first. */
export function stepPicture(ids: readonly string[], docId: string, by: number): string | null {
  const at = ids.indexOf(docId);
  if (at < 0 || ids.length < 2) return null;
  return ids[(at + by + ids.length) % ids.length] ?? null;
}
