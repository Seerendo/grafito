/**
 * Reading what was dropped onto the page: files with their paths inside the drop, every folder
 * (empty ones included), and what the browser listed but could not read. Kept apart from the
 * upload itself so it can be tested without a browser.
 */

/** Local file with its relative folder path; empty means a loose file. */
export type IncomingFile = { file: File; relativePath: string };

/**
 * Something in a drop the browser could not read: a file (kind "file", a path too long for the
 * system, a file removed meanwhile) or the rest of a folder's listing (kind "listing", path is
 * the folder). The kind is kept apart from the path, so no file name can pass for the other.
 */
export type Unreadable = { path: string; kind: "file" | "listing" };

/**
 * What a drop holds: its files, and every folder path in it (empty folders included).
 * unreadable are the parts the browser could not read; the upload reports each one instead of
 * stopping. more: the rest of a large drop, still being read, in pieces of the same shape; the
 * upload starts with what is here and takes each piece as it comes.
 */
export type Dropped = {
  files: IncomingFile[];
  folders: string[];
  unreadable?: Unreadable[];
  more?: AsyncIterable<Dropped>;
};

export function asIncoming(input: File | IncomingFile): IncomingFile {
  if (input instanceof File)
    return { file: input, relativePath: input.webkitRelativePath || input.name };
  return {
    file: input.file,
    relativePath: input.relativePath || input.file.webkitRelativePath || input.file.name,
  };
}

/** The part of a FileSystemEntry this module uses. */
export type DroppedEntry = {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (ok: (file: File) => void, err?: (error: unknown) => void) => void;
  createReader?: () => {
    readEntries: (ok: (entries: DroppedEntry[]) => void, err?: (error: unknown) => void) => void;
  };
};

/**
 * A folder's entries, batch by batch. failed: a batch could not be read; the entries of the
 * batches read before it are still returned.
 */
export function readDirectory(
  entry: DroppedEntry,
): Promise<{ entries: DroppedEntry[]; failed: boolean }> {
  const reader = entry.createReader?.();
  if (!reader) return Promise.resolve({ entries: [], failed: false });
  const all: DroppedEntry[] = [];
  return new Promise((resolve) => {
    const read = () => {
      try {
        reader.readEntries(
          (batch) => {
            if (batch.length === 0) resolve({ entries: all, failed: false });
            else {
              all.push(...batch);
              read();
            }
          },
          () => resolve({ entries: all, failed: true }),
        );
      } catch {
        resolve({ entries: all, failed: true });
      }
    };
    read();
  });
}

/** Add an entry, and everything under it, to out; read is called after each file. */
export async function walkEntry(
  entry: DroppedEntry,
  prefix: string,
  out: Dropped,
  read?: () => void,
): Promise<void> {
  const path = prefix ? `${prefix}/${entry.name}` : entry.name;
  if (entry.isFile) {
    try {
      const file = await new Promise<File>((resolve, reject) => {
        if (!entry.file) {
          reject(new Error("Sin archivo"));
          return;
        }
        entry.file(resolve, reject);
      });
      out.files.push({ file, relativePath: prefix ? `${prefix}/${file.name}` : file.name });
      read?.();
    } catch {
      // Chromium on Windows cannot open some files whose full path is past the system limit:
      // that file is reported, the rest of the drop goes on.
      (out.unreadable ??= []).push({ path, kind: "file" });
    }
    return;
  }
  if (!entry.isDirectory) return;
  out.folders.push(path);
  const { entries, failed } = await readDirectory(entry);
  for (const child of entries) await walkEntry(child, path, out, read);
  // The folder is still created with what was listed; the rest is reported once.
  if (failed) (out.unreadable ??= []).push({ path, kind: "listing" });
}

/** Read every entry of a drop, in order. */
export async function walkEntries(entries: readonly DroppedEntry[]): Promise<Dropped> {
  const out: Dropped = { files: [], folders: [] };
  for (const entry of entries) await walkEntry(entry, "", out);
  return out;
}

/** Files read before the first piece of a drop goes to the upload. */
export const DROP_PIECE = 100;

/**
 * Read a drop in pieces: resolves with the first DROP_PIECE files (or all of a smaller drop) and
 * the folders seen so far, and gives the rest in `more` while it is still being read. A folder
 * of thousands of files starts uploading at once instead of after reading every one of them.
 */
export async function streamEntries(
  entries: readonly DroppedEntry[],
  piece = DROP_PIECE,
): Promise<Dropped> {
  const out: Dropped = { files: [], folders: [] };
  const ready: Dropped[] = [];
  let ended = false;
  let wake: (() => void) | null = null;
  const signal = () => {
    const next = wake;
    wake = null;
    next?.();
  };
  // Moves what was read so far into a piece; out keeps being filled.
  const take = () => {
    const part: Dropped = {
      files: out.files.splice(0),
      folders: out.folders.splice(0),
      unreadable: (out.unreadable ?? []).splice(0),
    };
    if (!droppedNothing(part)) ready.push(part);
    signal();
  };
  void (async () => {
    try {
      for (const entry of entries)
        await walkEntry(entry, "", out, () => {
          if (out.files.length >= piece) take();
        });
    } finally {
      take();
      ended = true;
      signal();
    }
  })();
  const next = async (): Promise<Dropped | null> => {
    while (ready.length === 0 && !ended) await new Promise<void>((resolve) => (wake = resolve));
    return ready.shift() ?? null;
  };
  const first = await next();
  if (!first) return { files: [], folders: [] };
  if (ended && ready.length === 0) return first;
  return {
    ...first,
    more: {
      async *[Symbol.asyncIterator]() {
        for (let part = await next(); part; part = await next()) yield part;
      },
    },
  };
}

/** Nothing to upload or report. */
export function droppedNothing(dropped: Dropped): boolean {
  return (
    !dropped.more &&
    dropped.files.length === 0 &&
    dropped.folders.length === 0 &&
    (dropped.unreadable?.length ?? 0) === 0
  );
}

/**
 * Dropped files and folders. Filesystem entries preserve paths and empty folders lost by
 * dataTransfer.files; fall back to files when entries are unavailable.
 */
export async function readDroppedEntries(data: DataTransfer): Promise<Dropped> {
  const entries = [...data.items]
    .map((item) => {
      const read = (item as DataTransferItem & { webkitGetAsEntry?: () => DroppedEntry | null })
        .webkitGetAsEntry;
      return item.kind === "file" && read ? read.call(item) : null;
    })
    .filter((entry): entry is DroppedEntry => Boolean(entry));
  const plain = () => ({ files: [...data.files].map((file) => asIncoming(file)), folders: [] });
  if (entries.length === 0) return plain();
  const out = await streamEntries(entries);
  return droppedNothing(out) ? plain() : out;
}
